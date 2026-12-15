import KotoProtocol
import Testing
@testable import KotoCore

@MainActor
struct ProjectSearchTests {
    @Test func groupsMatchesAndQuotesOnlyIntoOriginatingSession() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession(sessionId: "a")
        store.sessionsById["a"] = session
        let response = KotoProjectSearchResult(
            projectId: session.projectId, sessionId: "a", searchId: "request", machineId: session.machineId,
            matches: [
                .init(path: "a b.swift", line: 7, text: "old value"),
                .init(path: "other.swift", line: 1, text: "other"),
                .init(path: "a b.swift", line: 9, lineByteOffset: 135000, text: "another value", partial: true)
            ], truncated: false, cancelled: false
        )
        let groups = KotoProjectSearchGroup.groups(response)
        #expect(groups.count == 2)
        let hit = try #require(groups.first?.hits.first)
        #expect(groups.first?.hits.count == 2)
        #expect(hit.location.lines == 7...7)
        #expect(hit.previewOffset == nil)
        #expect(groups.first?.hits.last?.previewOffset == 135000)
        #expect(!store.quoteSearchHit(hit, sessionID: "b"))
        #expect(store.quoteSearchHit(hit, sessionID: "a"))
        #expect(store.composerDraft(for: "a").contains("old value"))
        #expect(store.composerDraft(for: "a").contains("a%20b.swift#L7"))
        #expect(store.composerDraft(for: "b").isEmpty)
    }
}
