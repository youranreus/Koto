import Foundation
import Testing
@testable import KotoCore

@Test func mediaSeekReadsOnlyRequestedBlocksAndReusesHeader() async throws {
    let size = 256 * 1024
    actor Calls { var offsets: [Int] = []; func add(_ n: Int) { offsets.append(n) } }
    let calls = Calls()
    let reader = try await KotoMediaReader.open { offset, revision in
        await calls.add(offset)
        #expect(revision == (offset == 0 ? nil : "one"))
        return KotoMediaBlock(data: Data(repeating: UInt8(offset / size), count: size),
                              size: 200 * size, revision: "one")
    }
    #expect(try await reader.read(offset: 101 * size - 1, count: 2) == Data([100, 101]))
    #expect(try await reader.read(offset: 2, count: 2) == Data([0, 0]))
    #expect(await calls.offsets == [0, 100 * size, 101 * size])
}

@Test func mediaInternetResponseMustMatchRequestedRange() throws {
    let url = URL(string: "https://example.org/voice.mp3")!
    let response = Data("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 262144-262146/262147\r\nETag: \"v1\"\r\n\r\nxyz".utf8)
    let bytes = try KotoReaderNetwork.response(response, base: url, offset: 262144)
    #expect(bytes.size == 262147)
    #expect(bytes.body == Data("xyz".utf8))
    #expect(bytes.revision == "\"v1\"")
    #expect(throws: URLError.self) { try KotoReaderNetwork.response(response, base: url, offset: 0) }
}

import CoreGraphics

@Test func mediaPDFReadsSelectedPage() async throws {
    let output = NSMutableData()
    let consumer = try #require(CGDataConsumer(data: output))
    let context = try #require(CGContext(consumer: consumer, mediaBox: nil, nil))
    for width in [200, 300] {
        var box = CGRect(x: 0, y: 0, width: width, height: 240)
        context.beginPage(mediaBox: &box)
        context.fill(box)
        context.endPage()
    }
    context.closePDF()
    let data = output as Data
    let reader = try await KotoMediaReader.open { _, _ in KotoMediaBlock(data: data, size: data.count, revision: "a") }
    let page = try await reader.pdfPage(2)
    #expect(page.count == 2)
    let doc = try #require(CGPDFDocument(CGDataProvider(data: page.data as CFData)!))
    #expect(doc.numberOfPages == 1)
    #expect(doc.page(at: 1)?.getBoxRect(.mediaBox).width == 300)
}

import AVFoundation

@MainActor @Test func mediaAudioPlayerLoadsPCMThroughCustomAsset() async throws {
    // One second of mono 8 kHz silence.
    let header = Data("RIFF".utf8) + Data([0xa4, 0x3e, 0, 0]) + Data("WAVEfmt ".utf8)
    let format = Data([16,0,0,0, 1,0,1,0, 0x40,0x1f,0,0, 0x80,0x3e,0,0, 2,0,16,0])
    let samples = Data("data".utf8) + Data([0x80,0x3e,0,0]) + Data(count: 16000)
    let data = header + format + samples
    let reader = try await KotoMediaReader.open { _, _ in KotoMediaBlock(data: data, size: data.count, revision: "a") }
    let media = try KotoMediaAsset(reader: reader, fileExtension: "wav")
    let duration = try await media.asset.load(.duration)
    #expect(duration.seconds == 1)
    media.cancel()
}

@Test func mediaAttachmentDetectsAudioAndPDFAndPreservesLineLinks() async throws {
    #expect(KotoMediaKind(source: "https://example.org/demo.MP4?raw=1") == .video)
    #expect(KotoMediaKind(source: "/a/voice.MP3") == .audio)
    #expect(KotoMediaKind(source: "report.pdf") == .pdf)
    #expect(KotoMediaKind(source: "report.pdf#L2") == nil)
    #expect(KotoMediaKind(source: "https://localhost:3000/music.mp3") == nil)
    #expect(KotoMediaKind(source: "https://127.0.0.2:3000/music.mp3") == nil)
    let reader = try await KotoMediaReader.attachment(Data(count: 300000))
    #expect(try await reader.read(offset: 299999, count: 1) == Data([0]))
}

import ImageIO

@MainActor @Test func mediaSVGProducesBoundedBitmapWithoutRunningScript() async throws {
    let xml = """
    <svg xmlns="http://www.w3.org/2000/svg" width="1000" height="500">
      <rect width="1000" height="500" fill="red"/>
      <script>document.documentElement.setAttribute("width", 1)</script>
    </svg>
    """
    let png = try await KotoReaderSVG.bitmap(Data(xml.utf8), maxPixel: 120)
    let source = try #require(CGImageSourceCreateWithData(png as CFData, nil))
    let bitmap = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    #expect(bitmap.width == 120)
    #expect(bitmap.height == 60)
}
