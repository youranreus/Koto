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

extension SessionRecoveryTests {
    @Test func recoveredMessagesKeepTheirPositionBeforeAnUpdatedTool() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession(sessionId: "s", machineId: "remote")
        func event(_ seq: Int, _ name: String, _ json: String) throws -> KotoEventFrame {
            .init(channel: "session:s", event: name, seq: seq, epochId: "machine",
                  timestamp: session.updatedAt, payload: try JSONDecoder().decode([String: KotoJSONValue].self, from: Data(json.utf8)))
        }
        let events = try [
            event(1, "session.tool_call", #"{"sessionId":"s","turnId":"t","toolCall":{"toolCallId":"B","title":"B","status":"in_progress"}}"#),
            event(2, "session.tool_call.updated", #"{"sessionId":"s","turnId":"t","toolCall":{"toolCallId":"B","title":"B","status":"completed"}}"#),
            event(3, "session.assistant_message", #"{"sessionId":"s","turnId":"t","itemId":"A","afterSeq":0,"firstChunk":1,"text":"适配器"}"#),
            event(4, "session.plan.updated", #"{"turnId":"t","sessionId":"s","itemId":"p","afterSeq":4,"steps":[],"explanation":"初稿","updatedAt":"2026-01-01T00:00:00Z"}"#),
            event(5, "session.assistant_message", #"{"sessionId":"s","turnId":"t","itemId":"C","afterSeq":4,"firstChunk":4,"text":"总结"}"#),
            event(6, "session.plan.updated", #"{"turnId":"t","sessionId":"s","itemId":"p","afterSeq":4,"steps":[],"explanation":"修订","updatedAt":"2026-01-01T00:00:01Z"}"#)
        ]
        store.applySessionSnapshot(.init(epochId: "machine", sessionSeq: 6, session: session, queuedTurns: [],
            pendingRuntimeRequests: [], recentEvents: events, generatedAt: session.createdAt))
        let entries = try #require(store.sessionDetailsById["s"]?.orderedTranscript)
        #expect(entries.count == 4)
        if case .planUpdate(let plan) = entries.dropFirst(2).first?.kind {
            #expect(plan.explanation == "修订")
            #expect(plan.steps.isEmpty)
        } else {
            Issue.record("Expected planUpdate entry for session.plan.updated")
        }
        #expect(entries.first?.kind == .assistantMessage(text: "适配器"))
        #expect(entries.last?.kind == .assistantMessage(text: "总结"))
    }

    @Test func checklistPlanUpdatesAndLegacyCachedPlansDecodeAsPlanUpdateEntries() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession(sessionId: "s-plan", machineId: "remote")
        func event(_ seq: Int, _ json: String) throws -> KotoEventFrame {
            .init(
                channel: "session:s-plan",
                event: "session.plan.updated",
                seq: seq,
                epochId: "machine",
                timestamp: session.updatedAt,
                payload: try JSONDecoder().decode([String: KotoJSONValue].self, from: Data(json.utf8))
            )
        }
        let events = try [
            event(1, #"{"turnId":"t","sessionId":"s-plan","itemId":"legacy","afterSeq":1,"steps":[{"step":"构建真机包","status":"in_progress"}],"updatedAt":"2026-01-01T00:00:00Z"}"#),
            event(2, #"{"turnId":"t","sessionId":"s-plan","itemId":"legacy","afterSeq":2,"steps":[{"step":"构建真机包","status":"completed"},{"step":"安装应用","status":"pending"}],"updatedAt":"2026-01-01T00:00:01Z"}"#),
        ]
        store.applySessionSnapshot(.init(
            epochId: "machine",
            sessionSeq: 2,
            session: session,
            queuedTurns: [],
            pendingRuntimeRequests: [],
            recentEvents: events,
            generatedAt: session.createdAt
        ))
        let entries = try #require(store.sessionDetailsById["s-plan"]?.orderedTranscript)
        #expect(entries.count == 2)
        if case .planUpdate(let first) = entries[0].kind,
           case .planUpdate(let second) = entries[1].kind {
            #expect(first.steps.count == 1)
            #expect(second.steps.count == 2)
        } else {
            Issue.record("Expected two planUpdate entries for checklist snapshots")
        }

        // Legacy cached assistantMessage entries with ":plan:" id migrate cleanly to .planUpdate
        let legacyDetail = SessionDetailState(
            sessionId: "s-legacy",
            transcript: [
                TranscriptEntry(
                    id: "t:plan:p1",
                    seq: 4,
                    turnId: "t",
                    timestamp: session.updatedAt,
                    kind: .assistantMessage(text: "计划\n已完成 · 构建真机包\n进行中 · 等待上线")
                )
            ]
        )
        let migrated = KotoStore.migrateLegacyPlanEntries(legacyDetail)
        if case .planUpdate(let payload) = migrated.transcript.first?.kind {
            #expect(payload.steps.count == 2)
            #expect(payload.steps[0].status == .completed)
            #expect(payload.steps[1].status == .inProgress)
        } else {
            Issue.record("Expected legacy cached plan assistantMessage to migrate to .planUpdate")
        }
    }
}

extension SessionRecoveryTests {
    @Test func repeatedUnicodeChunksAndRevisionsPreserveTheLiveMessage() throws {
        let store = KotoStore()
        func delta(_ text: String, _ index: Int, _ offset: Int, replace: Bool = false) throws -> KotoEphemeralFrame {
            let payload = KotoTurnStreamDeltaPayload(sessionId: "s", turnId: "t", itemId: "A",
                afterSeq: 0, firstChunk: 1, offsetUTF16: offset, replace: replace, delta: text, chunkIndex: index)
            return .init(channel: "session:s", event: "turn.text_delta",
                         payload: try KotoJSONCodec.encodeToObject(payload), chunkIndex: index)
        }
        store.applyEphemeralBatch(try [delta("中😀", 1, 0), delta("中😀", 1, 0), delta("文", 2, 3)])
        #expect(store.sessionDetailsById["s"]?.orderedTranscript.map(\.kind) == [.assistantMessage(text: "中😀文")])
        store.applyEphemeralBatch(try [delta("修订", 3, 4, replace: true), delta("错位", 4, 1)])
        #expect(store.sessionDetailsById["s"]?.orderedTranscript.map(\.kind) == [.assistantMessage(text: "修订")])
        let snapshot = KotoTurnDraftSnapshotPayload(messages: [
            .init(itemId: "A", kind: "text", afterSeq: 0, firstChunk: 1, text: "已恢复")
        ], sessionId: "s", turnId: "t", text: "已恢复", thinking: "", toolCalls: [], chunkIndex: 4, updatedAt: "2026-12-21T00:00:00Z")
        store.applyEphemeralBatch([.init(channel: "session:s", event: "turn_draft_snapshot",
            payload: try KotoJSONCodec.encodeToObject(snapshot), chunkIndex: 4)])
        #expect(store.sessionDetailsById["s"]?.orderedTranscript.map(\.kind) == [.assistantMessage(text: "已恢复")])
    }

    @Test func mindSegmentsKeepTheirOwnOffsetsAcrossToolProgress() throws {
        let store = KotoStore()
        func delta(_ text: String, _ segment: Int, _ offset: Int) throws -> KotoEphemeralFrame {
            let payload = KotoMindMessageDeltaPayload(sessionId: "s", turnId: "t", delta: text, segment: segment, offset: offset)
            return .init(channel: "mind:s", event: "mind.message.delta", payload: try KotoJSONCodec.encodeToObject(payload))
        }
        let tool = KotoMindToolProgressPayload(sessionId: "s", turnId: "t", toolCallId: "B", toolName: "B", status: "started")
        store.applyEphemeralBatch(try [delta("适配", 0, 0), .init(channel: "mind:s", event: "mind.tool.progress",
            payload: KotoJSONCodec.encodeToObject(tool)), delta("总结", 1, 0), delta("器", 0, 2), delta("器", 0, 2)])
        #expect(store.mindSessionDetailsById["s"]?.activeDraft?.text == "适配器总结")
    }
    @Test func mindGapUsesAuthoritativeRows() throws {
        let store = KotoStore()
        let rows = [
            KotoMindMessage(messageId: "A", sessionId: "s", role: .assistant, text: "适配器", turnId: "t", createdAt: ""),
            KotoMindMessage(messageId: "B", sessionId: "s", role: .tool, text: "B", turnId: "t", createdAt: ""),
            KotoMindMessage(messageId: "C", sessionId: "s", role: .assistant, text: "总结", turnId: "t", createdAt: "")
        ]
        let payload = KotoMindMessageDeltaPayload(timeline: rows, sessionId: "s", turnId: "t", delta: "结", segment: 1, offset: 1)
        store.applyEphemeralBatch([.init(channel: "mind:s", event: "mind.message.delta",
            payload: try KotoJSONCodec.encodeToObject(payload))])
        #expect(store.mindSessionDetailsById["s"]?.activeDraft?.text == "适配器总结")
    }
}
