import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Session files")
@MainActor
struct SessionFilesTests {
    @Test func readerResolvesDocumentRelativeAndOutsideSingleFiles() throws {
        func resolve(_ href:String) -> KotoSessionFileLocation? {
            KotoSessionFileLocation(readerLink:href,cwd:"/work",document:"reports/day/test.md")
        }
        #expect(resolve("../src/foo.ts#L3-L7")?.path == "reports/src/foo.ts")
        #expect(resolve("../src/foo.ts#L3-L7")?.lines == 3...7)
        #expect(resolve("~/pics/a.png")?.path == "~/pics/a.png")
        let outside = try #require(resolve("file:///tmp/a%20b.jpg"))
        #expect(outside.path == "/tmp/a b.jpg")
        #expect(KotoSessionFileLocation(readerLink: try #require(outside.previewURL).absoluteString,cwd:"/work") == outside)
        #expect(resolve("//machine/path") == nil)
        #expect(resolve("javascript:alert") == nil)
    }

    @Test func locationAcceptsWorkspaceLinksAndLineRanges() throws {
        let root = "/worktrees/feature"
        let relativeURL = try #require(URL(string: "Sources/File.swift#L12-L14"))
        let relative = try #require(KotoSessionFileLocation(url: relativeURL, cwd: root))
        #expect(relative.path == "Sources/File.swift")
        #expect(relative.lines == 12...14)
        let absoluteURL = try #require(URL(string: "file:///worktrees/feature/Sources/File.swift:12"))
        let absolute = try #require(KotoSessionFileLocation(url: absoluteURL, cwd: root))
        #expect(absolute.path == relative.path)
        #expect(absolute.lines == 12...12)
        #expect(KotoSessionFileLocation(url: try #require(URL(string: "https://example.com/File.swift#L12")), cwd: root) == nil)
        #expect(KotoSessionFileLocation(url: try #require(URL(string: "/worktrees/feature-other/File.swift")), cwd: root) == nil)
    }

    @Test func workspaceLinksCannotEscapeThroughEncodedParents() throws {
        for link in ["../private.txt", "koto-session-file:/src/%2E%2E/%2E%2E/private.txt",
                     "file:///worktrees/feature/../private.txt"] {
            let url = try #require(URL(string: link))
            #expect(KotoSessionFileLocation(url: url, cwd: "/worktrees/feature") == nil)
        }
    }

    @Test func agentPreviewRequiresAnExplicitRequestAndWorkspaceLink() {
        func preview(_ prompt: String, _ reply: String) -> String? {
            KotoSessionFileLocation.requestedPreview(prompt: prompt, reply: reply, cwd: "/work")?.path
        }
        #expect(preview("请预览报告", "[报告](reports/today.md)") == "reports/today.md")
        #expect(preview("预览功能怎么用", "[功能怎么用](help.md)") == nil)
        #expect(preview("请预览 B", "[A](a.md) [B](b.md)") == "b.md")
        #expect(preview("请预览 B", "[A](a.md)") == nil)
        #expect(preview("请预览 B", "[B](one.md) [B](two.md)") == nil)
        #expect(preview("请预览 main.swift", "[一](src/main.swift) [二](lib/main.swift)") == nil)
        #expect(preview("请预览 src/main.swift", "[一](src/main.swift) [二](lib/main.swift)") == "src/main.swift")
        #expect(preview("请预览", "[A](a.md)") == nil)
        #expect(preview("总结一下", "[报告](reports/today.md)") == nil)
        #expect(preview("请不要预览报告", "[报告](reports/today.md)") == nil)
        #expect(preview("请预览报告", "[报告](../private.md)") == nil)
        #expect(preview("请预览报告", "[报告](https://example.org)") == nil)
    }
}

@Test func publicReaderRejectsLocalAndSpecialAddresses() throws {
    for address in ["::1", "::ffff:127.0.0.1", "10.0.0.1", "127.1", "169.254.169.254", "fc00::1", "192.168.1.2", "127.0.0.1"] {
        #expect(!KotoReaderNetwork.isPublic(address))
    }
    #expect(KotoReaderNetwork.isPublic("8.8.8.8"))
    #expect(KotoReaderNetwork.isPublic("2606:4700:4700::1111"))
}

@Test func publicReaderRejectsRedirectsToPrivateOriginsAndTruncatedBodies() async throws {
    let raw = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1/admin\r\n\r\n"
    let base = try #require(URL(string: "https://example.org/image"))
    let response = try KotoReaderNetwork.response(Data(raw.utf8), base: base)
    let redirect = try #require(response.redirect)
    await #expect(throws: URLError.self) { try await KotoReaderNetwork.download(redirect) }
    let chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n"
    #expect(try KotoReaderNetwork.response(Data(chunked.utf8), base: base).body == Data("abc".utf8))
    #expect(throws: URLError.self) {
        try KotoReaderNetwork.response(Data(chunked.dropLast(7).utf8), base: base)
    }
}

@Test func publicReaderKeepsExtensionlessBinaryResponsesIntact() throws {
    let url = try #require(URL(string: "https://example.org/asset"))
    let bytes = Data([0, 255, 137, 80, 78, 71])
    let raw = Data("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\n".utf8) + bytes
    let response = try KotoReaderNetwork.response(raw, base: url)
    #expect(response.mimeType == "image/png")
    #expect(response.body == bytes)
}
