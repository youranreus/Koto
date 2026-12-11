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

    @Test("recommendedHandoffTargetProjects prioritizes same-repoIdentity online cross-machine projects and terminal gating blocks remote sessions")
    @MainActor
    func crossMachineRecommendationsAndTerminalGating() throws {
        let store = KotoStore(router: nil, cache: nil)
        store.connectionState = .connected(
            ConnectedMachineInfo(
                machineId: "machine-local",
                ownerId: "owner-1",
                epochId: "local-epoch-1",
                protocolVersion: 1,
                peerRole: .machine,
                negotiatedCapabilities: []
            )
        )
        store.hubConnectionState = .connected(
            HubConnectedInfo(
                hubId: "hub-1",
                deviceId: "client-1",
                epochId: "hub-epoch-1",
                protocolVersion: 1,
                peerRole: .hub,
                negotiatedCapabilities: [],
                hubUrl: "https://hub.example.com",
                wsUrl: "wss://hub.example.com/ws"
            )
        )

        let localMachine = KotoMachineState(
            machineId: "machine-local",
            name: "MacBook Pro",
            platform: "darwin",
            arch: "arm64",
            status: .online,
            epochId: "local-epoch-1",
            machineSeq: 1,
            localCeiling: .readOnly,
            maxRuntimeMode: .approvalRequired,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            startedAt: "2026-12-10T09:00:00.000Z"
        )
        let vpsOnline = KotoMachineState(
            machineId: "machine-vps",
            name: "Cloud VPS",
            platform: "linux",
            arch: "amd64",
            status: .online,
            epochId: "vps-epoch-1",
            machineSeq: 1,
            localCeiling: .readOnly,
            maxRuntimeMode: .approvalRequired,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            startedAt: "2026-12-10T09:00:00.000Z"
        )
        let officeOffline = KotoMachineState(
            machineId: "machine-office",
            name: "Office Mac",
            platform: "darwin",
            arch: "arm64",
            status: .offline,
            epochId: "office-epoch-1",
            machineSeq: 1,
            localCeiling: .readOnly,
            maxRuntimeMode: .approvalRequired,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            startedAt: "2026-12-10T09:00:00.000Z"
        )

        let localProj = KotoProject(
            projectId: "proj-local",
            machineId: "machine-local",
            rootPath: "/Users/dev/Koto",
            name: "Koto Local",
            repoIdentity: "github.com/youranreus/Koto",
            createdAt: "2026-12-10T09:00:00.000Z",
            updatedAt: "2026-12-10T09:00:00.000Z"
        )
        let vpsSameRepo = KotoProject(
            projectId: "proj-vps-koto",
            machineId: "machine-vps",
            rootPath: "/srv/koto",
            name: "ZZZ Koto VPS",
            repoIdentity: "github.com/youranreus/Koto",
            createdAt: "2026-12-10T09:00:00.000Z",
            updatedAt: "2026-12-10T09:00:00.000Z"
        )
        let vpsOther = KotoProject(
            projectId: "proj-vps-other",
            machineId: "machine-vps",
            rootPath: "/srv/notes",
            name: "AAA Notes",
            repoIdentity: "github.com/youranreus/Notes",
            createdAt: "2026-12-10T09:00:00.000Z",
            updatedAt: "2026-12-10T09:00:00.000Z"
        )
        let officeSameRepoOffline = KotoProject(
            projectId: "proj-office-koto",
            machineId: "machine-office",
            rootPath: "/Users/work/Koto",
            name: "AAA Koto Office",
            repoIdentity: "github.com/youranreus/Koto",
            createdAt: "2026-12-10T09:00:00.000Z",
            updatedAt: "2026-12-10T09:00:00.000Z"
        )

        let localSession = KotoCodingSession(
            sessionId: "sess-local",
            projectId: "proj-local",
            machineId: "machine-local",
            harnessId: .antigravity,
            title: "Build Hub UI",
            cwd: "/Users/dev/Koto",
            branch: "main",
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .`default`,
            origin: .user,
            capabilities: makeCapabilities(),
            sessionSeq: 1,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-10T10:00:00.000Z",
            updatedAt: "2026-12-10T10:00:00.000Z",
            lastActivityAt: "2026-12-10T10:00:00.000Z"
        )
        let remoteDerived = KotoCodingSession(
            sessionId: "sess-vps",
            projectId: "proj-vps-koto",
            machineId: "machine-vps",
            harnessId: .codex,
            title: "Build Hub UI → codex",
            cwd: "/srv/koto",
            branch: "main",
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .`default`,
            origin: .handoff,
            handoffFromSessionId: "sess-local",
            handoffSource: KotoHandoffSourceSummary(
                sessionId: "sess-local",
                machineId: "machine-local",
                machineName: "MacBook Pro",
                harnessId: .antigravity,
                title: "Build Hub UI",
                projectId: "proj-local",
                branch: "main"
            ),
            capabilities: makeCapabilities(),
            sessionSeq: 1,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-10T10:05:00.000Z",
            updatedAt: "2026-12-10T10:05:00.000Z",
            lastActivityAt: "2026-12-10T10:05:00.000Z"
        )

        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "local-epoch-1",
                machineSeq: 1,
                machine: localMachine,
                projects: [localProj],
                sessions: [localSession],
                worktrees: [],
                generatedAt: "2026-12-10T10:00:00.000Z"
            ),
            markSessionDetailsStale: false
        )
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 5,
                hub: KotoHubState(
                    hubId: "hub-1",
                    status: .ok,
                    epochId: "hub-epoch-1",
                    hubSeq: 5,
                    protocolVersion: 1,
                    connectedMachineCount: 1,
                    connectedClientCount: 1,
                    startedAt: "2026-12-10T09:00:00.000Z"
                ),
                machines: [vpsOnline, officeOffline],
                projects: [vpsSameRepo, vpsOther, officeSameRepoOffline],
                sessions: [remoteDerived],
                generatedAt: "2026-12-10T10:05:00.000Z"
            ),
            markRemoteSessionDetailsStale: false
        )

        let recs = store.recommendedHandoffTargetProjects(for: localSession)
        #expect(recs.map(\.project.projectId) == [
            "proj-vps-koto",     // Rank 0: online cross-machine same repoIdentity
            "proj-local",        // Rank 1: online same-machine same repoIdentity
            "proj-vps-other",    // Rank 2: online cross-machine different repo
            "proj-office-koto",  // Rank 4: offline
        ])
        #expect(recs[0].isSameRepoIdentity == true)
        #expect(recs[0].isCrossMachine == true)
        #expect(recs[0].isTargetOnline == true)

        // Bidirectional cross-machine lineage
        #expect(store.isCrossMachineHandoff(for: remoteDerived) == true)
        #expect(store.handoffSourceMachineName(for: remoteDerived) == "MacBook Pro")
        #expect(store.handoffSourceSession(for: remoteDerived)?.sessionId == "sess-local")
        #expect(store.handoffDerivedSessions(for: "sess-local").map(\.sessionId) == ["sess-vps"])

        // ADR-0004 / Invariant 9 terminal gating
        #expect(store.canUseInteractiveTerminal(forSessionId: "sess-local") == true)
        #expect(store.canUseInteractiveTerminal(forSessionId: "sess-vps") == false)
    }
}
