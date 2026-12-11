import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Multi-Machine, Mind & Kanban GRDB Cache")
struct MultiMachineCacheTests {
    @Test func persistsAndHydratesMultiMachineMindAndKanbanIndependentlyAndUnpairPreservesLocal() throws {
        let db = try KotoCacheDatabase(inMemory: true)

        let localMachine = TestFixtures.makeMachineState(machineId: "m-local", name: "My Mac", epochId: "local-ep-1", machineSeq: 7)
        let localProject = TestFixtures.makeProject(projectId: "p-local", machineId: "m-local", name: "Koto")
        let localSession = TestFixtures.makeSession(sessionId: "s-local", projectId: "p-local", machineId: "m-local")

        try db.saveDirectoryState(
            epochId: "local-ep-1",
            lastMachineSeq: 7,
            machine: localMachine,
            projects: [localProject],
            sessions: [localSession],
            replaceAll: true
        )
        try db.saveSessionDetail(
            SessionDetailState(sessionId: "s-local", epochId: "local-ep-1", lastSessionSeq: 5),
            machineId: "m-local"
        )

        let hubState = KotoHubState(
            hubId: "hub-1",
            status: .ok,
            epochId: "hub-ep-1",
            hubSeq: 42,
            protocolVersion: KotoProtocolMetadata.protocolVersion,
            connectedMachineCount: 2,
            connectedClientCount: 1,
            startedAt: "2026-12-11T08:00:00Z"
        )
        let remoteMachine = TestFixtures.makeMachineState(machineId: "m-remote", name: "Linux Box", epochId: "rem-ep-1", machineSeq: 12)
        let remoteProject = TestFixtures.makeProject(projectId: "p-remote", machineId: "m-remote", name: "Koto-Linux")
        let remoteSession = TestFixtures.makeSession(sessionId: "s-remote", projectId: "p-remote", machineId: "m-remote")

        try db.saveHubDirectoryState(
            hubEpochId: "hub-ep-1",
            lastHubSeq: 42,
            hubState: hubState,
            machines: [localMachine, remoteMachine],
            projects: [localProject, remoteProject],
            sessions: [localSession, remoteSession],
            excludingLocalMachineId: "m-local",
            replaceRemote: true
        )
        try db.saveSessionDetail(
            SessionDetailState(sessionId: "s-remote", epochId: "rem-ep-1", lastSessionSeq: 3),
            machineId: "m-remote"
        )

        let mindSession = KotoMindSession(
            sessionId: "mind-1",
            title: "Architecture Review",
            status: .idle,
            messageCount: 2,
            linkedTaskIds: ["task-1"],
            pinnedFocus: [
                KotoMindPinnedFocusItem(
                    uri: "koto://machine/m-remote/project/p-remote",
                    kind: .project,
                    label: "Koto-Linux",
                    machineId: "m-remote",
                    projectId: "p-remote",
                    pinnedAt: "2026-12-11T10:00:00Z"
                ),
            ],
            createdAt: "2026-12-11T09:00:00Z",
            updatedAt: "2026-12-11T10:05:00Z"
        )
        try db.saveMindSessions([mindSession], replaceAll: true)
        try db.saveMindSessionDetail(
            MindSessionDetailState(
                sessionId: "mind-1",
                messages: [
                    KotoMindMessage(
                        messageId: "msg-1",
                        sessionId: "mind-1",
                        role: .assistant,
                        text: "Ready to review.",
                        createdAt: "2026-12-11T10:01:00Z"
                    ),
                ],
                transcript: [
                    MindTranscriptEntry(
                        id: "msg:msg-1",
                        messageId: "msg-1",
                        timestamp: "2026-12-11T10:01:00Z",
                        kind: .assistantMessage(text: "Ready to review.")
                    ),
                ],
                pinnedFocus: mindSession.pinnedFocus ?? []
            )
        )

        let board = KotoKanbanBoardSnapshot(
            boardId: "primary",
            columns: [
                KotoKanbanBoardColumn(status: .todo, title: "Todo", taskCount: 1),
            ],
            tasks: [
                KotoKanbanTask(
                    taskId: "task-1",
                    uri: "koto://kanban/task-1",
                    title: "Verify dual-route sync",
                    description: "Run full integration tests",
                    status: .todo,
                    priority: .high,
                    labels: ["m3"],
                    parentIds: [],
                    comments: [],
                    linkedMindSessionIds: ["mind-1"],
                    createdAt: "2026-12-11T09:00:00Z",
                    updatedAt: "2026-12-11T10:00:00Z"
                ),
            ],
            latestKanbanEventId: 10,
            unreadCount: 1,
            epochId: "hub-ep-1",
            hubSeq: 42,
            updatedAt: "2026-12-11T10:00:00Z"
        )
        try db.saveKanbanBoard(board)

        // Hydrate and verify BOTH local and Hub/remote/Mind/Kanban coexist
        let hydrated = try db.loadHydrationState()
        #expect(hydrated.epochId == "local-ep-1")
        #expect(hydrated.lastMachineSeq == 7)
        #expect(hydrated.hubEpochId == "hub-ep-1")
        #expect(hydrated.lastHubSeq == 42)
        #expect(hydrated.machines.map(\.machineId).sorted() == ["m-local", "m-remote"])
        #expect(hydrated.projects.map(\.projectId).sorted() == ["p-local", "p-remote"])
        #expect(hydrated.sessions.map(\.sessionId).sorted() == ["s-local", "s-remote"])
        #expect(hydrated.mindSessions.map(\.sessionId) == ["mind-1"])
        #expect(hydrated.mindSessionDetails["mind-1"]?.transcript.count == 1)
        #expect(hydrated.kanbanBoard?.tasks.map(\.taskId) == ["task-1"])

        // Marking ONLY remote session details stale MUST NOT touch local session detail
        try db.markRemoteSessionDetailsStale(excludingLocalMachineId: "m-local")
        let afterRemoteStale = try db.loadHydrationState()
        #expect(afterRemoteStale.sessionDetails["s-local"]?.isStale == false)
        #expect(afterRemoteStale.sessionDetails["s-remote"]?.isStale == true)

        // Clearing Hub cache on unpair MUST preserve local Machine data 100%
        try db.clearHubCachedState(preservingLocalMachineId: "m-local")
        let afterUnpair = try db.loadHydrationState()
        #expect(afterUnpair.epochId == "local-ep-1")
        #expect(afterUnpair.machine?.machineId == "m-local")
        #expect(afterUnpair.machines.map(\.machineId) == ["m-local"])
        #expect(afterUnpair.projects.map(\.projectId) == ["p-local"])
        #expect(afterUnpair.sessions.map(\.sessionId) == ["s-local"])
        #expect(afterUnpair.sessionDetails["s-local"] != nil)
        #expect(afterUnpair.sessionDetails["s-remote"] == nil)
        #expect(afterUnpair.hubEpochId == nil)
        #expect(afterUnpair.lastHubSeq == 0)
        #expect(afterUnpair.hubState == nil)
        #expect(afterUnpair.mindSessions.isEmpty)
        #expect(afterUnpair.mindSessionDetails.isEmpty)
        #expect(afterUnpair.kanbanBoard == nil)
    }

    @Test func handlesLegacyNullMachineIdRowsConsistentlyAcrossStalePruneAndClearHubCache() throws {
        let db = try KotoCacheDatabase(inMemory: true)

        let localMachine = TestFixtures.makeMachineState(machineId: "m-local", name: "My Mac")
        let localProject = TestFixtures.makeProject(projectId: "p-local", machineId: "m-local")
        let localSession = TestFixtures.makeSession(sessionId: "s-local", projectId: "p-local", machineId: "m-local")

        let remoteMachine = TestFixtures.makeMachineState(machineId: "m-remote", name: "Linux Box")
        let remoteProject = TestFixtures.makeProject(projectId: "p-remote", machineId: "m-remote")
        let remoteSession = TestFixtures.makeSession(sessionId: "s-remote", projectId: "p-remote", machineId: "m-remote")

        try db.saveDirectoryState(
            epochId: "local-ep-1",
            lastMachineSeq: 2,
            machine: localMachine,
            projects: [localProject],
            sessions: [localSession],
            replaceAll: true
        )
        try db.saveHubDirectoryState(
            hubEpochId: "hub-ep-1",
            lastHubSeq: 5,
            hubState: nil,
            machines: [remoteMachine],
            projects: [remoteProject],
            sessions: [remoteSession],
            excludingLocalMachineId: "m-local",
            replaceRemote: true
        )

        // Simulate legacy migrated rows where cached_session_details.machineId IS NULL
        try db.saveSessionDetail(
            SessionDetailState(
                sessionId: "s-local",
                epochId: "local-ep-1",
                lastSessionSeq: 3,
                pendingRuntimeRequests: [TestFixtures.makeRuntimeRequest(requestId: "rr-local", sessionId: "s-local")]
            ),
            machineId: nil
        )
        try db.saveSessionDetail(
            SessionDetailState(
                sessionId: "s-remote",
                epochId: "rem-ep-1",
                lastSessionSeq: 4,
                pendingRuntimeRequests: [TestFixtures.makeRuntimeRequest(requestId: "rr-remote", sessionId: "s-remote")]
            ),
            machineId: nil
        )
        try db.saveSessionDetail(
            SessionDetailState(sessionId: "s-orphan", epochId: "rem-ep-0", lastSessionSeq: 1),
            machineId: nil
        )

        // 1. markRemoteSessionDetailsStale MUST mark remote + orphan NULL rows stale while leaving local untouched
        try db.markRemoteSessionDetailsStale(excludingLocalMachineId: "m-local")
        let afterStale = try db.loadHydrationState()
        #expect(afterStale.sessionDetails["s-local"]?.isStale == false)
        #expect(afterStale.sessionDetails["s-local"]?.pendingRuntimeRequests.count == 1)
        #expect(afterStale.sessionDetails["s-remote"]?.isStale == true)
        #expect(afterStale.sessionDetails["s-remote"]?.pendingRuntimeRequests.isEmpty == true)
        #expect(afterStale.sessionDetails["s-orphan"]?.isStale == true)

        // 2. pruneRemoteSessionDetails MUST prune s-orphan (NULL machineId) while preserving s-local & kept s-remote
        try db.pruneRemoteSessionDetails(keeping: ["s-remote"], excludingLocalMachineId: "m-local")
        let afterPrune = try db.loadHydrationState()
        #expect(afterPrune.sessionDetails["s-local"] != nil)
        #expect(afterPrune.sessionDetails["s-remote"] != nil)
        #expect(afterPrune.sessionDetails["s-orphan"] == nil)

        // 3. clearHubCachedState MUST delete legacy NULL-machineId s-remote while preserving legacy NULL-machineId s-local
        try db.clearHubCachedState(preservingLocalMachineId: "m-local")
        let afterClear = try db.loadHydrationState()
        #expect(afterClear.sessionDetails["s-local"] != nil)
        #expect(afterClear.sessionDetails["s-remote"] == nil)
    }
}
