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
