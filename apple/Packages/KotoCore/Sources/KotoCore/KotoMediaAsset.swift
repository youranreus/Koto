import AVFoundation
import UniformTypeIdentifiers

/// AVFoundation drives reads and cancels obsolete ranges when seeking.
@MainActor public final class KotoMediaAsset: NSObject, @preconcurrency AVAssetResourceLoaderDelegate {
    public let asset: AVURLAsset
    private let reader: KotoMediaReader
    private let type: UTType
    private var pending = [ObjectIdentifier: Task<Void, Never>]()

    public init(reader: KotoMediaReader, fileExtension ext: String) throws {
        guard let type = UTType(filenameExtension: ext),
              type.conforms(to: .audio) || type.conforms(to: .movie),
              let url = URL(string: "koto-playback://asset/\(UUID()).\(ext)") else {
            throw KotoSessionFileFailure.damaged
        }
        self.reader = reader
        self.type = type
        asset = AVURLAsset(url: url, options: [
            AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue
        ])
        super.init()
        asset.resourceLoader.setDelegate(self, queue: .main)
    }

    public func cancel() {
        asset.cancelLoading()
        for task in pending.values { task.cancel() }
        pending.removeAll()
    }

    public func resourceLoader(_ resourceLoader: AVAssetResourceLoader,
                               didCancel loadingRequest: AVAssetResourceLoadingRequest) {
        pending.removeValue(forKey: ObjectIdentifier(loadingRequest))?.cancel()
    }

    public func resourceLoader(_ resourceLoader: AVAssetResourceLoader,
                               shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        guard request.request.url == asset.url else { return false }
        let key = ObjectIdentifier(request)
        let size = reader.size
        if let info = request.contentInformationRequest {
            info.contentType = type.identifier
            info.contentLength = Int64(size)
            info.isByteRangeAccessSupported = true
            request.finishLoading()
            return true
        }
        guard let data = request.dataRequest else { return false }
        pending[key] = Task { [weak self, reader] in
            defer { self?.pending[key] = nil }
            do {
                let start = Int(data.requestedOffset)
                guard start >= 0, start <= size, data.requestedLength >= 0 else { throw KotoSessionFileFailure.damaged }
                let end = data.requestsAllDataToEndOfResource ? size : start + min(size - start, data.requestedLength)
                var offset = max(start, Int(data.currentOffset))
                while offset < end {
                    let bytes = try await reader.read(offset: offset, count: min(end - offset, KotoMediaReader.stride))
                    try Task.checkCancellation()
                    guard !request.isCancelled else { return }
                    data.respond(with: bytes)
                    offset += bytes.count
                }
                if !request.isCancelled { request.finishLoading() }
            } catch {
                if !request.isCancelled { request.finishLoading(with: error) }
            }
        }
        return true
    }
}
