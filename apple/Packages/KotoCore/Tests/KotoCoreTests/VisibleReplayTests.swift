import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@MainActor @Suite("Visible replay")
struct VisibleReplayTests {
    @Test func missingTextReplaysWhileAuthoritativeStateIsCurrent() async throws {
        let store = KotoStore()
        let id = "remote-session"
        let session = TestFixtures.makeSession(sessionId: id, machineId: "remote")
        store.sessionsById[id] = session
        try await store.openSession(id)
        let turn = KotoSessionTurn(turnId: "turn", sessionId: id, status: .running, prompt: "go",
                                   runtimeMode: .approvalRequired, interactionMode: .default, createdAt: session.createdAt)
        func snapshot(_ text: String, _ index: Int) -> KotoSessionSnapshot {
            .init(epochId: "machine", sessionSeq: 0, session: session, activeTurn: turn, queuedTurns: [],
                  pendingRuntimeRequests: [], recentEvents: [], draftSnapshot: .init(
                    sessionId: id, turnId: "turn", text: text, thinking: "", toolCalls: [],
                    chunkIndex: index, updatedAt: session.updatedAt), generatedAt: session.createdAt)
        }
        store.applySessionSnapshot(snapshot("看", 1))
        let answer = "看" + String(repeating: "中文👩🏽‍💻", count: 30)
        store.applySessionSnapshot(snapshot(answer, 9))
        #expect(store.sessionDetailsById[id]?.activeDraft?.text == answer)
        #expect(store.displaySessionDetail(id)?.activeDraft?.text == "看")
        let payload = KotoSessionAssistantMessagePayload(sessionId: id, turnId: "turn", text: answer)
        store.applySessionEvent(.init(channel: "session:\(id)", event: "session.assistant_message", seq: 1,
                                      epochId: "machine", timestamp: session.updatedAt, payload: try KotoJSONCodec.encodeToObject(payload)))
        #expect(await waitUntilMain {
            guard case .assistantMessage(let shown) = store.displaySessionDetail(id)?.transcript.last?.kind else { return false }
            return answer.hasPrefix(shown) && shown.count > 1 && shown.count < answer.count
        })
        #expect(await waitUntilMain { !store.isReplayingSession(id) })
        #expect(store.displaySessionDetail(id)?.transcript.map(\.kind) == [.assistantMessage(text: answer)])
    }
}

extension VisibleReplayTests {
    @Test func resumeCompletesSplitEmojiBeforePlayingNewCharacters() {
        let old = ActiveTurnDraft(sessionId: "s", turnId: "t", text: "👩")
        var replay = VisibleReplay(afterSeq: 1, draft: old)
        var detail = SessionDetailState(sessionId: "s")
        detail.activeDraft = ActiveTurnDraft(sessionId: "s", turnId: "t", text: "👩🏽‍💻甲乙👍🏼丙")
        for (budget, text) in ["👩🏽‍💻", "👩🏽‍💻甲", "👩🏽‍💻甲乙", "👩🏽‍💻甲乙👍🏼", "👩🏽‍💻甲乙👍🏼丙"].enumerated() {
            replay.budget = budget
            let result = replay.project(detail)
            #expect(result.visible.activeDraft?.text == text)
            #expect(result.remaining == 4 - budget)
        }
    }

    @Test func sharedVisibleSuffix() throws {
        struct Vector: Decodable {
            let name: String
            let visible: String
            let authoritative: String
            let graphemes: [String]
        }
        struct Fixtures: Decodable { let cases: [Vector] }
        var root = URL(fileURLWithPath: #filePath)
        while root.path != "/" && root.lastPathComponent != "apple" { root.deleteLastPathComponent() }
        let url = root.deletingLastPathComponent().appendingPathComponent("packages/protocol/fixtures/visible-replay.json")
        let vectors = try JSONDecoder().decode(Fixtures.self, from: Data(contentsOf: url))
        for vector in vectors.cases {
            let suffix = VisibleReplay.suffix(visible: vector.visible, authoritative: vector.authoritative)
            #expect(suffix.map(String.init) == vector.graphemes, Comment(rawValue: vector.name))
        }
    }
}

extension VisibleReplayTests {
    @Test func recentSessionSubscriptionsAreBoundedAndReleased() async throws {
        let store = KotoStore()
        for id in ["one", "two", "three"] {
            store.sessionsById[id] = TestFixtures.makeSession(sessionId: id, machineId: "remote")
            try await store.openSession(id)
            store.retainRecentSession(id)
        }
        #expect(await waitUntilMain { !store.activeSubscribedSessionIds.contains("one") })
        try await store.openSession("two")
        store.releaseRecentSessions()
        #expect(await waitUntilMain { store.activeSubscribedSessionIds == ["two"] })
    }
}
