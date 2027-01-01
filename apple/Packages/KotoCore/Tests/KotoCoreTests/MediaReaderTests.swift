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
