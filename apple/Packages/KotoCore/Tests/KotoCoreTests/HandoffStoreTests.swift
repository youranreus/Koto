import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Handoff Lineage & Brief Store Reduction")
struct HandoffStoreTests {
    private func makeCapabilities() -> KotoHarnessCapabilities {
        KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: true,
            listSessions: true,
            cancelTurn: true,
            steerTurn: true,
            requestPermission: true,
            thinkingStream: true,
            planStream: true,
            diffStream: true,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false
        )
    }

    @Test("KotoStore tracks bidirectional Handoff lineage and reduces session.handoff.received with GRDB hydration")
    @MainActor
    func handoffLineageAndTranscriptReduction() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(router: nil, cache: cache)

        let sourceSession = KotoCodingSession(
            sessionId: "sess-src-1",
            projectId: "proj-1",
            machineId: "machine-1",
            harnessId: .antigravity,
            title: "Auth Backoff Design",
            cwd: "/tmp/repo",
            branch: "main",
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .`default`,
            origin: .user,
            capabilities: makeCapabilities(),
            sessionSeq: 4,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-10T10:00:00.000Z",
            updatedAt: "2026-12-10T10:05:00.000Z",
            lastActivityAt: "2026-12-10T10:05:00.000Z"
        )

        let derivedCodex = KotoCodingSession(
            sessionId: "sess-codex-1",
            projectId: "proj-1",
            machineId: "machine-1",
            harnessId: .codex,
            title: "Auth Backoff Design → codex",
            cwd: "/tmp/repo",
            branch: "main",
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .`default`,
            origin: .handoff,
            handoffFromSessionId: sourceSession.sessionId,
            handoffSource: KotoHandoffSourceSummary(
                sessionId: sourceSession.sessionId,
                harnessId: .antigravity,
                title: sourceSession.title,
                projectId: sourceSession.projectId,
                branch: "main"
            ),
            capabilities: makeCapabilities(),
            sessionSeq: 1,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-10T10:06:00.000Z",
            updatedAt: "2026-12-10T10:06:00.000Z",
            lastActivityAt: "2026-12-10T10:06:00.000Z"
        )

        let snapshot = KotoMachineDirectorySnapshot(
            epochId: "epoch-1",
            machineSeq: 5,
            machine: KotoMachineState(
                machineId: "machine-1",
                name: "Dev Mac",
                platform: "darwin",
                arch: "arm64",
                status: .online,
                epochId: "epoch-1",
                machineSeq: 5,
                localCeiling: .readOnly,
                maxRuntimeMode: .approvalRequired,
                mindMaxRuntimeMode: .approvalRequired,
                allowRemoteTerminal: false,
                startedAt: "2026-12-10T09:00:00.000Z"
            ),
            projects: [],
            sessions: [sourceSession, derivedCodex],
            worktrees: [],
            generatedAt: "2026-12-10T10:06:00.000Z"
        )

        store.applyDirectorySnapshot(snapshot, markSessionDetailsStale: false)

        // Bidirectional lineage queries
        #expect(store.handoffSourceSession(for: derivedCodex)?.sessionId == sourceSession.sessionId)
        #expect(store.handoffSourceSession(for: sourceSession) == nil)
        let children = store.handoffDerivedSessions(for: sourceSession.sessionId)
        #expect(children.map(\.sessionId) == [derivedCodex.sessionId])

        // Reduce session.handoff.received into target session detail
        let brief = KotoHandoffBrief(
            sourceSessionId: sourceSession.sessionId,
            sourceHarnessId: .antigravity,
            sourceTitle: sourceSession.title,
            sourceProjectId: sourceSession.projectId,
            sourceCwd: "/tmp/repo",
            sourceBranch: "main",
            workspace: KotoHandoffWorkspaceSummary(
                cwd: "/tmp/repo",
                branch: "main",
                isGitRepository: true,
                isDirty: true,
                changedFilesCount: 1,
                dirtySummary: " M backoff.ts"
            ),
            recentTranscript: [
                KotoHandoffTranscriptEntry(role: .user, text: "Design backoff")
            ],
            note: "Finish unit tests",
            renderedPrompt: "# Structured Handoff Brief",
            generatedAt: "2026-12-10T10:06:00.000Z"
        )

        let receivedPayload = try KotoJSONCodec.encodeToObject(
            KotoSessionHandoffReceivedPayload(sessionId: derivedCodex.sessionId, brief: brief)
        )
        let receivedEvent = KotoEventFrame(
            channel: "session:\(derivedCodex.sessionId)",
            event: "session.handoff.received",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:06:00.000Z",
            payload: receivedPayload
        )
        let sessionSnapshot = KotoSessionSnapshot(
            epochId: "epoch-1",
            sessionSeq: 1,
            session: derivedCodex,
            activeTurn: nil,
            queuedTurns: [],
            pendingRuntimeRequests: [],
            recentEvents: [receivedEvent],
            draftSnapshot: nil,
            generatedAt: "2026-12-10T10:06:00.000Z"
        )
        store.applySessionSnapshot(sessionSnapshot)

        let detail = store.sessionDetailsById[derivedCodex.sessionId]
        #expect(detail?.handoffBrief?.sourceSessionId == sourceSession.sessionId)
        #expect(detail?.handoffBrief?.note == "Finish unit tests")
        #expect(detail?.transcript.count == 1)
        if case .handoffReceived(let entryBrief) = detail?.transcript.first?.kind {
            #expect(entryBrief.sourceHarnessId == .antigravity)
        } else {
            Issue.record("Expected .handoffReceived transcript entry")
        }

        // Cold-start hydrate into a new KotoStore from GRDB cache
        let hydrated = KotoStore(router: nil, cache: cache)
        #expect(hydrated.handoffDerivedSessions(for: sourceSession.sessionId).map(\.sessionId) == [derivedCodex.sessionId])
        #expect(hydrated.sessionDetailsById[derivedCodex.sessionId]?.handoffBrief?.sourceTitle == sourceSession.title)
    }
}
