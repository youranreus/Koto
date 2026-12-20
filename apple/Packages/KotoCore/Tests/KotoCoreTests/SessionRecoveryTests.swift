import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@MainActor @Suite("Session recovery")
struct SessionRecoveryTests {
    @Test func recoveredDraftAndFinalReplyAreImmediatelyComplete() async throws {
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
        let answer = "看" + String(repeating: "中文👩🏽‍💻", count: 3000)
        store.applySessionSnapshot(snapshot(answer, 9))
        #expect(store.sessionDetailsById[id]?.activeDraft?.text == answer)
        let payload = KotoSessionAssistantMessagePayload(sessionId: id, turnId: "turn", text: answer)
        store.applySessionEvent(.init(channel: "session:\(id)", event: "session.assistant_message", seq: 1,
                                      epochId: "machine", timestamp: session.updatedAt, payload: try KotoJSONCodec.encodeToObject(payload)))
        #expect(store.sessionDetailsById[id]?.transcript.map(\.kind) == [.assistantMessage(text: answer)])
    }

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
