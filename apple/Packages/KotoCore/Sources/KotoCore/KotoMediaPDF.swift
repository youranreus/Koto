import CoreGraphics
import Foundation
import Synchronization

extension KotoMediaReader {
    /// Resolve the cross-reference table and the selected page on a private
    /// queue. PDFKit receives only a self-contained page, never a synchronous
    /// network-backed provider that could block UIKit during zoom or rotation.
    public nonisolated func pdfPage(_ index: Int) async throws -> (data: Data, count: Int) {
        let source = PDFByteSource(reader: self)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                DispatchQueue.global(qos: .userInitiated).async {
                    continuation.resume(with: Result { try source.render(index) })
                }
            }
        } onCancel: {
            source.cancel()
        }
    }
}

private final class PDFByteSource: Sendable {
    let reader: KotoMediaReader
    private let stopped = Mutex(false)

    init(reader: KotoMediaReader) { self.reader = reader }
    func cancel() { stopped.withLock { $0 = true } }

    private func copy(to buffer: UnsafeMutableRawPointer, position: Int, count: Int) -> Int {
        guard position >= 0, position < reader.size else { return 0 }
        var done = 0
        let total = min(count, reader.size - position)
        while done < total {
            if stopped.withLock({ $0 }) { return 0 }
            let offset = position + done
            let length = min(KotoMediaReader.stride, total - done)
            let wait = DispatchSemaphore(value: 0)
            let result = Mutex<Data?>(nil)
            let task = Task.detached(priority: .userInitiated) { [reader] in
                let data = try? await reader.read(offset: offset, count: length)
                result.withLock { $0 = data }
                wait.signal()
            }
            while wait.wait(timeout: .now() + .milliseconds(100)) == .timedOut {
                if stopped.withLock({ $0 }) { task.cancel(); return 0 }
            }
            guard let data = result.withLock({ $0 }) else { cancel(); return 0 }
            data.copyBytes(to: buffer.advanced(by: done).assumingMemoryBound(to: UInt8.self), count: length)
            done += length
        }
        return done
    }

    func render(_ index: Int) throws -> (Data, Int) {
        var callbacks = CGDataProviderDirectCallbacks(version: 0, getBytePointer: nil, releaseBytePointer: nil,
            getBytesAtPosition: { info, buffer, position, count in
                guard let info else { return 0 }
                return Unmanaged<PDFByteSource>.fromOpaque(info).takeUnretainedValue()
                    .copy(to: buffer, position: Int(position), count: count)
            }, releaseInfo: { info in
                if let info { Unmanaged<PDFByteSource>.fromOpaque(info).release() }
            })
        let retained = Unmanaged.passRetained(self)
        guard let provider = CGDataProvider(directInfo: retained.toOpaque(), size: off_t(reader.size), callbacks: &callbacks) else {
            retained.release()
            throw KotoSessionFileFailure.damaged
        }
        guard let document = CGPDFDocument(provider), document.isUnlocked, index > 0,
              index <= document.numberOfPages, let page = document.page(at: index) else {
            throw KotoSessionFileFailure.damaged
        }
        let crop = page.getBoxRect(.cropBox)
        let sideways = page.rotationAngle % 180 != 0
        var box = CGRect(origin: .zero, size: sideways ? CGSize(width: crop.height, height: crop.width) : crop.size)
        let output = NSMutableData()
        guard !box.isEmpty, box.width.isFinite, box.height.isFinite,
              let sink = CGDataConsumer(data: output), let context = CGContext(consumer: sink, mediaBox: &box, nil)
        else { throw KotoSessionFileFailure.damaged }
        context.beginPDFPage(nil)
        context.concatenate(page.getDrawingTransform(.cropBox, rect: box, rotate: 0, preserveAspectRatio: true))
        context.drawPDFPage(page)
        context.endPDFPage()
        context.closePDF()
        guard !stopped.withLock({ $0 }) else { throw KotoSessionFileFailure.damaged }
        return (output as Data, document.numberOfPages)
    }
}
