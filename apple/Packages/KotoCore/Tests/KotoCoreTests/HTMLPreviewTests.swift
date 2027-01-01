import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

struct HTMLPreviewTests {
    let id = String(repeating: "a", count: 64)

    @Test func onlyCompleteAssistantMessagesWithMatchingIdentityArePublished() throws {
        func message(_ role: String, _ messageID: String) throws -> MindTranscriptEntry {
            let payload = """
            {"messageId":"\(messageID)","sessionId":"pa","role":"\(role)","status":"complete",
            "createdAt":"2027-01-01T00:00:00Z","text":"页面",
            "htmlSnapshot":{"snapshotId":"\(id)","title":"页面","height":330}}
            """
            return MindTranscriptEntry(from: try JSONDecoder().decode(KotoMindMessage.self, from: Data(payload.utf8)))
        }
        #expect(try message("assistant", "html:" + id).htmlSnapshot?.height == 330)
        #expect(try message("assistant", "other").htmlSnapshot == nil)
        #expect(try message("user", "html:" + id).htmlSnapshot == nil)
    }
}

extension HTMLPreviewTests {
    @Test func snapshotChunksAreScopedToTheirSessionAndAssembledBeforeDecoding() async throws {
        let bytes = Data("""
        {"title":"页面","html":"\(String(repeating: "图", count: 100000))",
        "entry":"demo/main.html","resources":[{"path":"demo/app.js","mimeType":"text/javascript","base64":"NDI="}]}
        """.utf8)
        let address = HTMLSnapshotAddress(sessionId: "s", snapshotId: id)
        let page = try await address.load { offset in
            HTMLSnapshotChunk(sessionId: "s", snapshotId: id, offset: offset, size: bytes.count,
                              data: bytes.dropFirst(offset).prefix(262144).base64EncodedString())
        }
        #expect(page.html.count == 100000)
        #expect(page.resources["demo/app.js"] == Data("42".utf8))
        await #expect(throws: KotoSessionFileFailure.damaged) {
            try await address.load { offset in
                HTMLSnapshotChunk(sessionId: "wrong", snapshotId: id, offset: offset, size: bytes.count,
                                  data: bytes.dropFirst(offset).prefix(262144).base64EncodedString())
            }
        }
    }
}

extension HTMLPreviewTests {
    @Test func filePreviewReadsOnlyExplicitProjectResourcesAndResolvesNestedReferences() async throws {
        let page = try await KotoHTMLPage.workspace(entry: "reports/today.html") { path, _ in
            switch path {
            case "reports/today.html": Data("""
                <!-- <img src="unused.png"> -->
                <script>const example = '<img src="example.png">'</script>
                <textarea><img src="text.png"></textarea>
                <div title='> <img src="hint.png">'></div>
                <link href="../theme/base.css" rel="stylesheet">
                <script src="./app.js"></script><img src="a%20b.png?rev=1">
                <img src="https://example.com/x.png">
                """.utf8)
            case "theme/base.css": Data("@font-face{src:url(../font.woff2)}".utf8)
            case "reports/app.js": Data("import './graph.js'".utf8)
            case "reports/graph.js", "font.woff2", "reports/a b.png": Data([1])
            default: throw KotoSessionFileFailure.forbidden
            }
        }
        #expect(Set(page.resources.keys) == ["theme/base.css", "reports/app.js", "reports/graph.js", "font.woff2", "reports/a b.png"])
        #expect(throws: KotoSessionFileFailure.forbidden) {
            try KotoHTMLPage(html: "ok", resources: ["../x.js": Data()])
        }
    }
}

extension HTMLPreviewTests {
    @Test func childOnlyAcceptsStructuredToolReferencesAndLineLinksKeepSourceMode() throws {
        func child(_ kind: String) throws -> KotoSubagentItem {
            let payload = """
            {"id":"one","text":"页面","kind":"\(kind)","append":false,
            "htmlSnapshot":{"snapshotId":"\(id)","title":"页面"}}
            """
            return try JSONDecoder().decode(KotoSubagentItem.self, from: Data(payload.utf8))
        }
        #expect(try child("tool").publishedPage?.snapshotId == id)
        #expect(try child("text").publishedPage == nil)
        #expect(KotoSessionFileLocation(path: "index.HTML")?.previewHTML == true)
        #expect(KotoSessionFileLocation(path: "index.html", lines: 1...2)?.previewHTML == false)
    }
}
