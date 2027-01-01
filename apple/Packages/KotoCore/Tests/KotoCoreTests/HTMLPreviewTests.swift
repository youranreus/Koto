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
