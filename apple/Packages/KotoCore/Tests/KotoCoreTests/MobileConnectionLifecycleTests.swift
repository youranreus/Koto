import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

private final class ControlledNetworkPathMonitor: NetworkPathMonitoring, @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: AsyncStream<NetworkPathSnapshot>.Continuation?
    private var _startedCount: Int = 0
    private var _stoppedCount: Int = 0

    var startedCount: Int { lock.withLock { _startedCount } }
    var stoppedCount: Int { lock.withLock { _stoppedCount } }

    func start() -> AsyncStream<NetworkPathSnapshot> {
        var captured: AsyncStream<NetworkPathSnapshot>.Continuation?
        let stream = AsyncStream<NetworkPathSnapshot> { cont in
            captured = cont
        }
        lock.withLock {
            _startedCount += 1
            continuation = captured
        }
        return stream
    }

    func stop() {
        let cont = lock.withLock { () -> AsyncStream<NetworkPathSnapshot>.Continuation? in
            _stoppedCount += 1
            let c = continuation
            continuation = nil
            return c
        }
        cont?.finish()
    }

    func emit(_ snapshot: NetworkPathSnapshot) {
        let cont = lock.withLock { continuation }
        cont?.yield(snapshot)
    }
}

/// Thread-safe recorder for Hub protocol interactions across reconnect attempts.
private final class HubSyncServerStub: @unchecked Sendable {
    private let lock = NSLock()
    private weak var connection: MockLoopbackConnection?
    var currentTurn: KotoSessionTurn?
    private var sends = 0
    var mindReceiptStatus: KotoMindTurnStatus?
    var supportsReceipt = true
    var historyAction: String?
    var deliveries: Int { lock.withLock { sends } }
    var skipFirstStatus = false
    private var _checks = 0
    var checks: Int { lock.withLock { _checks } }
    func disconnect() { lock.withLock { connection }?.simulateDisconnect() }

    var currentEpochId: String
    var currentHubSeq: Int
    var serverKanbanTasks: [KotoKanbanTask] = []
    var subscribeRequests: [(afterSeq: Int?, epochId: String?)] = []
    private var _dispatchProposalListCount: Int = 0
    var dispatchProposalListCount: Int { lock.withLock { _dispatchProposalListCount } }
    var holdMindRenameRequestIds: [String] = []
    var heldRenameConnection: MockLoopbackConnection?
    var shouldHoldNextMindRename: Bool = false
    var nextSubscribeMode: SubscribeBehavior = .incremental(events: [])

    enum SubscribeBehavior {
        case incremental(events: [KotoEventFrame])
        case resyncRequired(reason: KotoResyncReason, snapshot: KotoHubDirectorySnapshot)
    }

    init(epochId: String = "hub-epoch-1", hubSeq: Int = 10) {
        self.currentEpochId = epochId
        self.currentHubSeq = hubSeq
    }

    func setSubscribeBehavior(_ behavior: SubscribeBehavior) {
        lock.withLock { nextSubscribeMode = behavior }
    }

    var hasHeldRename: Bool { lock.withLock { !holdMindRenameRequestIds.isEmpty } }

    func setHoldNextMindRename(_ hold: Bool) {
        lock.withLock { shouldHoldNextMindRename = hold }
    }

    func completeHeldMindRename(session: KotoMindSession) {
        let (ids, conn) = lock.withLock { () -> ([String], MockLoopbackConnection?) in
            let ids = holdMindRenameRequestIds
            holdMindRenameRequestIds.removeAll()
            let conn = heldRenameConnection
            heldRenameConnection = nil
            shouldHoldNextMindRename = false
            return (ids, conn)
        }
        guard let conn else { return }
        for id in ids {
            let result = KotoMindSessionRenameResult(session: session)
            if let encoded = try? KotoJSONCodec.encodeToValue(result) {
                conn.pushServerFrame(.res(KotoResFrame(id: id, ok: true, result: encoded)))
            }
        }
    }

    func makeHubState(epochId: String? = nil, hubSeq: Int? = nil) -> KotoHubState {
        let ep = epochId ?? lock.withLock { currentEpochId }
        let seq = hubSeq ?? lock.withLock { currentHubSeq }
        return KotoHubState(
            hubId: "hub-ios-1",
            status: .ok,
            epochId: ep,
            hubSeq: seq,
            protocolVersion: KotoProtocolMetadata.protocolVersion,
            connectedMachineCount: 1,
            connectedClientCount: 1,
            startedAt: "2026-12-12T00:00:00Z",
            version: "0.1.0"
        )
    }

    func makeDirectorySnapshot(
        epochId: String? = nil,
        hubSeq: Int? = nil,
        machines: [KotoMachineState] = [],
        projects: [KotoProject] = [],
        sessions: [KotoCodingSession] = []
    ) -> KotoHubDirectorySnapshot {
        let ep = epochId ?? lock.withLock { currentEpochId }
        let seq = hubSeq ?? lock.withLock { currentHubSeq }
        return KotoHubDirectorySnapshot(
            epochId: ep,
            hubSeq: seq,
            hub: makeHubState(epochId: ep, hubSeq: seq),
            machines: machines,
            projects: projects,
            sessions: sessions,
            generatedAt: "2026-12-12T00:00:00Z"
        )
    }

    func handleFrame(_ frame: KotoWireFrame, on conn: MockLoopbackConnection) {
        switch frame {
        case .hello:
            let epoch = lock.withLock { connection = conn; return currentEpochId }
            let ack = KotoHelloAckFrame(
                protocolVersion: KotoProtocolMetadata.protocolVersion,
                role: .hub,
                capabilities: ["stream-mux", "hub-events", "mind-sessions", "kanban-board", "dispatch-proposals"],
                epochId: epoch,
                heartbeatIntervalMs: 30_000
            )
            conn.pushServerFrame(.helloAck(ack))

        case .sub(let sub):
            guard sub.channel == "events" else {
                conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(["subscribed": .bool(true)]))))
                return
            }
            let (behavior, epoch, seq) = lock.withLock { () -> (SubscribeBehavior, String, Int) in
                subscribeRequests.append((afterSeq: sub.afterSeq, epochId: sub.epochId))
                return (nextSubscribeMode, currentEpochId, currentHubSeq)
            }
            switch behavior {
            case .incremental(let replayEvents):
                let ack = KotoHubSubscribeAckResult(
                    mode: replayEvents.isEmpty ? .upToDate : .incremental,
                    epochId: epoch,
                    hubSeq: seq,
                    replayCount: replayEvents.count
                )
                if let encoded = try? KotoJSONCodec.encodeToValue(ack) {
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: encoded)))
                }
                for event in replayEvents {
                    conn.pushServerFrame(.event(event))
                }
            case .resyncRequired(let reason, let snapshot):
                let payload = KotoHubResyncRequiredPayload(
                    reason: reason,
                    expectedEpochId: snapshot.epochId,
                    requestedEpochId: sub.epochId,
                    latestHubSeq: snapshot.hubSeq,
                    snapshot: snapshot
                )
                let details = (try? KotoJSONCodec.encodeToObject(payload)) ?? [:]
                let err = KotoError(
                    code: .resyncRequired,
                    message: "Hub resync required",
                    retryable: true,
                    details: details
                )
                conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: false, error: err)))
            }

        case .req(let req):
            switch req.method {
            case "hub.machine.proxy":
                let value: KotoJSONValue?
                switch req.params?["method"] {
                case .string("session.snapshot"):
                    let events = historyAction.map { action in
                        [KotoEventFrame(channel: "session:s", event: "session.user_message", seq: 1,
                            epochId: "remote", timestamp: "2026-12-10T10:00:01Z",
                            payload: ["sessionId": .string("s"), "turnId": .string("turn"),
                                      "text": .string("已发"), "clientActionId": .string(action)])]
                    } ?? []
                    let snapshot = KotoSessionSnapshot(epochId: "remote", sessionSeq: events.count,
                        session: TestFixtures.makeSession(sessionId: "s", machineId: "remote", turn: currentTurn?.turnId),
                        activeTurn: currentTurn,
                        queuedTurns: [], pendingRuntimeRequests: [], recentEvents: events, generatedAt: "now")
                    value = try? KotoJSONCodec.encodeToValue(snapshot)
                case .string("session.steer"):
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: false,
                        error: KotoError(code: .conflict, message: "turn ended", retryable: false))))
                    return
                case .string("session.prompt"):
                    lock.withLock { sends += 1 }
                    value = nil // lost result
                case .string("session.prompt.get"):
                    value = supportsReceipt ? .object(["status": .string("accepted")]) : nil
                default: value = nil
                }
                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: value)))
            case "hub.status":
                lock.withLock { _checks += 1 }
                if skipFirstStatus && checks == 1 { return }
                let status = KotoHubStatusResult(hub: makeHubState())
                if let encoded = try? KotoJSONCodec.encodeToValue(status) {
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                }
            case "hub.directory.snapshot":
                let snapshot = makeDirectorySnapshot()
                if let encoded = try? KotoJSONCodec.encodeToValue(snapshot) {
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                }
            case "mind.session.list":
                let (ep, seq) = lock.withLock { (currentEpochId, currentHubSeq) }
                let res = KotoMindSessionListResult(sessions: [], epochId: ep, hubSeq: seq)
                if let encoded = try? KotoJSONCodec.encodeToValue(res) {
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                }
            case "kanban.board.get":
                let (ep, seq, tasks) = lock.withLock { (currentEpochId, currentHubSeq, serverKanbanTasks) }
                let board = KotoKanbanBoardSnapshot(
                    boardId: "primary",
                    columns: [KotoKanbanBoardColumn(status: .todo, title: "Todo", taskCount: tasks.count)],
                    tasks: tasks,
                    latestKanbanEventId: tasks.count,
                    unreadCount: tasks.filter { $0.status == .review }.count,
                    epochId: ep,
                    hubSeq: seq,
                    updatedAt: "2026-12-12T00:00:00Z"
                )
                let res = KotoKanbanBoardGetResult(board: board)
                if let encoded = try? KotoJSONCodec.encodeToValue(res) {
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                }
            case "mind.session.receipt":
                let receipt = KotoMindSessionReceiptResult(sessionId: "s", clientActionId: "lost",
                    confirmed: mindReceiptStatus == .streaming, status: mindReceiptStatus, turnId: "turn")
                let result = try? KotoJSONCodec.encodeToValue(receipt)
                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: result)))
            case "mind.session.send":
                lock.withLock { sends += 1 }
                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: nil)))
            case "mind.binding.get":
                let res = mindReceiptStatus == nil
                    ? KotoMindBindingStatus(status: "unpaired", displayName: "助理")
                    : KotoMindBindingStatus(status: "online", displayName: "助理", bindingId: "b", sessionId: "s", adapter: "basic")
                if let encoded = try? KotoJSONCodec.encodeToValue(res) {
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                }
            case "dispatch.proposal.list":
                let (ep, seq) = lock.withLock { () -> (String, Int) in
                    _dispatchProposalListCount += 1
                    return (currentEpochId, currentHubSeq)
                }
                let res = KotoDispatchProposalListResult(
                    proposals: [],
                    pendingCount: 0,
                    totalCount: 0,
                    epochId: ep,
                    hubSeq: seq
                )
                if let encoded = try? KotoJSONCodec.encodeToValue(res) {
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                }
            case "mind.session.rename":
                let hold = lock.withLock { () -> Bool in
                    if shouldHoldNextMindRename {
                        holdMindRenameRequestIds.append(req.id)
                        heldRenameConnection = conn
                        return true
                    }
                    return false
                }
                if !hold {
                    let session = KotoMindSession(
                        sessionId: "mind-1",
                        title: "Renamed",
                        status: .idle,
                        messageCount: 1,
                        linkedTaskIds: [],
                        createdAt: "2026-12-12T00:00:00Z",
                        updatedAt: "2026-12-12T00:01:00Z"
                    )
                    if let encoded = try? KotoJSONCodec.encodeToValue(KotoMindSessionRenameResult(session: session)) {
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                    }
                }
            default:
                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
            }

        default:
            break
        }
    }
}

@Suite("MobileConnectionLifecycleController (iOS connection reuse and recovery)")
struct MobileConnectionLifecycleTests {
    private func makeCredential() -> HubCredential {
        HubCredential(
            hubId: "hub-ios-1",
            deviceId: "client-ios-1",
            role: .client,
            credential: "ios-secret-token",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T00:00:00Z"
        )
    }

    @MainActor
    private func makeMobileHarness(
        server: HubSyncServerStub,
        credential: HubCredential? = nil,
        cache: KotoCacheDatabase? = nil
    ) -> (KotoStore, MobileConnectionLifecycleController, MockLoopbackDialer, ControlledNetworkPathMonitor) {
        let credStore = InMemoryHubCredentialStore(initialCredential: credential)
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection(
                onClientFrame: { frame, conn in
                    server.handleFrame(frame, on: conn)
                }
            )
        }
        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: dialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(
                    initialDelay: .seconds(60),
                    maxDelay: .seconds(60),
                    jitterRatio: 0
                )
            )
        )
        let store = KotoStore(
            hubRouter: hubRouter,
            credentialStore: credStore,
            cache: cache
        )
        let monitor = ControlledNetworkPathMonitor()
        let controller = MobileConnectionLifecycleController(store: store, networkMonitor: monitor)
        return (store, controller, dialer, monitor)
    }

    @MainActor
    private func waitForInitialHubSyncIdle(
        store: KotoStore,
        server: HubSyncServerStub,
        expectedHubSeq: Int? = nil
    ) async -> Bool {
        let synced = await waitUntilMain {
            store.isHubConnected
                && (expectedHubSeq == nil || store.lastHubSeq == expectedHubSeq)
                && server.dispatchProposalListCount >= 1
        }
        guard synced else { return false }
        return await waitUntil { await store.hubInFlightRequestCount() == 0 }
    }

    @Test @MainActor func shortBackgroundReusesHealthySocket() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1")
        let (store, controller, dialer, _) = makeMobileHarness(server: server, credential: makeCredential())
        defer { Task { await controller.stop() } }
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        #expect(ready)
        controller.handleScenePhaseChange(.inactive)
        controller.handleScenePhaseChange(.background)
        #expect(controller.isRecovering)
        #expect(store.isHubConnected)
        controller.handleScenePhaseChange(.inactive)
        controller.handleScenePhaseChange(.active)
        let resumed = await waitUntilMain { server.checks == 1 && !controller.isRecovering }
        #expect(resumed)
        #expect(store.isHubConnected)
        #expect(dialer.attempts.count == 1)
        #expect(server.subscribeRequests.count == 1)
    }

    @Test @MainActor func progressingDirectoryCanTakeLongerThanOneSecond() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 10)
        let (store, controller, dialer, _) = makeMobileHarness(server: server, credential: makeCredential())
        defer { Task { await controller.stop() } }
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        try #require(ready)
        controller.handleScenePhaseChange(.background)
        server.currentHubSeq = 12
        controller.handleScenePhaseChange(.active)
        let checked = await waitUntilMain { server.checks == 1 }
        try #require(checked)
        for seq in [11, 12] {
            try await Task.sleep(for: .milliseconds(600))
            #expect(controller.isRecovering)
            store.applyHubEvent(try directoryFrame(seq))
        }
        let recovered = await waitUntilMain { !controller.isRecovering }
        #expect(recovered)
        #expect(store.sessionsById["s"]?.title == "Title 12")
        #expect(server.subscribeRequests.count == 1)
        #expect(dialer.attempts.count == 1)
    }

    private func directoryFrame(_ seq: Int) throws -> KotoEventFrame {
        let session = TestFixtures.makeSession(sessionId: "s", projectId: "p", machineId: "m", title: "Title \(seq)")
        let payload = try KotoJSONCodec.encodeToObject(KotoSessionUpdatedPayload(session: session))
        return KotoEventFrame(channel: "events", event: "session.updated", seq: seq,
                              epochId: "hub-epoch-1", timestamp: "2026-12-28T00:00:00Z", payload: payload)
    }

    @Test @MainActor func stalledDirectoryResubscribesWithoutRedialing() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 10)
        let (store, controller, dialer, _) = makeMobileHarness(server: server, credential: makeCredential())
        defer { Task { await controller.stop() } }
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        try #require(ready)
        controller.handleScenePhaseChange(.background)
        server.currentHubSeq = 11
        server.setSubscribeBehavior(.incremental(events: [try directoryFrame(11)]))
        controller.handleScenePhaseChange(.active)
        let recovered = await waitUntilMain { !controller.isRecovering && store.lastHubSeq == 11 }
        #expect(recovered)
        #expect(store.sessionsById["s"]?.title == "Title 11")
        #expect(server.subscribeRequests.count == 2)
        #expect(server.subscribeRequests.last?.afterSeq == 10)
        #expect(dialer.attempts.count == 1)
    }

    @Test @MainActor func backgroundRPCCompletionKeepsSocketOpen() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 12)
        let (store, controller, dialer, monitor) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))

        let ready = await waitForInitialHubSyncIdle(store: store, server: server, expectedHubSeq: 12)
        #expect(ready)
        #expect(dialer.attempts.count == 1)

        // Start an in-flight RPC before backgrounding
        server.setHoldNextMindRename(true)
        let renameTask = Task {
            try await store.renameMindSession(sessionId: "mind-1", title: "Background Drained Title")
        }

        let rpcInFlight = await waitUntil { server.hasHeldRename }
        #expect(rpcInFlight)

        controller.handleScenePhaseChange(.background)
        #expect(store.isHubConnected)
        let updatedSession = KotoMindSession(
            sessionId: "mind-1",
            title: "Background Drained Title",
            status: .idle,
            messageCount: 1,
            linkedTaskIds: [],
            createdAt: "2026-12-12T00:00:00Z",
            updatedAt: "2026-12-12T00:02:00Z"
        )
        server.completeHeldMindRename(session: updatedSession)
        let renamed = try await renameTask.value
        #expect(renamed.title == "Background Drained Title")

        #expect(store.isHubConnected)
        #expect(dialer.attempts.count == 1)
    }

    @Test @MainActor func returningToForegroundAfterBackgroundDisconnectImmediatelyReconnectsAndCatchesUpByLastHubSeq() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 10)
        let (store, controller, dialer, monitor) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))

        let initialConnected = await waitUntilMain { store.isHubConnected && store.lastHubSeq == 10 }
        #expect(initialConnected)

        controller.handleScenePhaseChange(.background)
        server.disconnect()
        let disconnected = await waitUntilMain { !store.isHubConnected && controller.phase == .suspendedInBackground }
        #expect(disconnected)

        // Hub advances to seq 11 while iOS was suspended; prepare incremental catchup event
        let newTask = KotoKanbanTask(
            taskId: "task-catchup-1",
            uri: "koto://kanban/task-catchup-1",
            title: "Review PR from mobile",
            description: "Incremental catchup verification",
            status: .review,
            priority: .high,
            labels: ["ios"],
            parentIds: [],
            comments: [],
            linkedMindSessionIds: [],
            createdAt: "2026-12-12T00:05:00Z",
            updatedAt: "2026-12-12T00:05:00Z"
        )
        let taskEventPayload = try KotoJSONCodec.encodeToObject(KotoKanbanTaskEventPayload(task: newTask, kanbanEventId: 1, unreadCount: 1))
        let replayFrame = KotoEventFrame(
            channel: "events",
            event: "kanban.task.created",
            seq: 11,
            epochId: "hub-epoch-1",
            timestamp: "2026-12-12T00:05:00Z",
            payload: taskEventPayload
        )
        server.currentHubSeq = 11
        server.serverKanbanTasks = [newTask]
        server.setSubscribeBehavior(.incremental(events: [replayFrame]))

        // Return to foreground -> immediate reconnect + incremental catchup from lastHubSeq == 10
        controller.handleScenePhaseChange(.active)

        let caughtUp = await waitUntilMain {
            store.isHubConnected
                && store.lastHubSeq == 11
                && store.kanbanTasksById["task-catchup-1"]?.title == "Review PR from mobile"
        }
        #expect(caughtUp)
        #expect(dialer.attempts.count == 2)
        #expect(controller.lastReconnectReason == .foregroundActivated)
        #expect(server.subscribeRequests.last?.afterSeq == 10)
        #expect(server.subscribeRequests.last?.epochId == "hub-epoch-1")
    }

    @Test @MainActor func epochRotationOnForegroundReconnectTriggersResyncRequiredSnapshotReset() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 20)
        let (store, controller, _, monitor) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))
        _ = await waitUntilMain { store.isHubConnected && store.lastHubSeq == 20 }

        controller.handleScenePhaseChange(.background)
        #expect(store.isHubConnected)

        // Hub restored from backup -> rotated epochId triggers resync_required with fresh snapshot
        let rotatedMachine = TestFixtures.makeMachineState(
            machineId: "machine-remote-2",
            name: "Mac Studio",
            status: .online,
            epochId: "m-epoch-2",
            machineSeq: 3
        )
        let rotatedSnapshot = server.makeDirectorySnapshot(
            epochId: "hub-epoch-2",
            hubSeq: 2,
            machines: [rotatedMachine]
        )
        server.currentEpochId = "hub-epoch-2"
        server.currentHubSeq = 2
        server.setSubscribeBehavior(.resyncRequired(reason: .epochMismatch, snapshot: rotatedSnapshot))

        controller.handleScenePhaseChange(.active)

        let resynced = await waitUntilMain {
            store.isHubConnected
                && store.hubEpochId == "hub-epoch-2"
                && store.lastHubSeq == 2
                && store.machinesById["machine-remote-2"]?.name == "Mac Studio"
        }
        #expect(resynced)
        #expect(server.checks == 1)
        #expect(controller.lastReconnectReason == .foregroundActivated)
        #expect(store.lastNotice == .resyncedHubDirectory(reason: .epochMismatch))
    }

    @Test @MainActor func networkInterfaceSwitchAndOfflineRecoveryTriggerImmediateReconnectInForegroundOnly() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 15)
        let (store, controller, dialer, monitor) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))
        let initiallySynced = await waitUntilMain {
            store.isHubConnected && dialer.attempts.count == 1 && store.lastHubSeq == 15
        }
        #expect(initiallySynced)

        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .cellular, isExpensive: true))
        let verified = await waitUntilMain { server.checks == 1 && !controller.isRecovering }
        #expect(verified)
        #expect(dialer.attempts.count == 1)

        // 2. Network drops offline -> phase moves to foregroundOffline, then recovers -> immediate reconnect
        monitor.emit(NetworkPathSnapshot(isSatisfied: false, primaryInterface: .none))
        let markedOffline = await waitUntilMain { controller.phase == .foregroundOffline }
        #expect(markedOffline)

        server.disconnect()
        _ = await waitUntilMain { !store.isHubConnected }
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))
        let reconnectedAfterRestore = await waitUntilMain {
            dialer.attempts.count == 2 && store.isHubConnected && controller.lastReconnectReason == .networkRestored
        }
        #expect(reconnectedAfterRestore)

        // 3. Network changes while suspended in background MUST NOT reconnect prematurely
        controller.handleScenePhaseChange(.background)
        server.disconnect()
        _ = await waitUntilMain { !store.isHubConnected && controller.phase == .suspendedInBackground }

        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .cellular))
        try await Task.sleep(for: .milliseconds(60))
        #expect(dialer.attempts.count == 2)
        #expect(!store.isHubConnected)
    }

    @Test @MainActor func offlineColdStartHydratesGRDBCacheReadOnlyPreservesDraftsAndBlocksWrites() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("koto-ios-offline-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let dbPath = tempDir.appendingPathComponent("cache.sqlite").path

        // Seed persistent GRDB cache as if a previous online session ran
        do {
            let seedCache = try KotoCacheDatabase(path: dbPath)
            let remoteMachine = TestFixtures.makeMachineState(machineId: "machine-mac", name: "Home Mac", status: .online)
            let remoteProject = TestFixtures.makeProject(projectId: "proj-koto", machineId: "machine-mac", name: "Koto")
            let remoteSession = TestFixtures.makeSession(sessionId: "sess-1", projectId: "proj-koto", machineId: "machine-mac", title: "Fix sync")
            try seedCache.saveHubDirectoryState(
                hubEpochId: "hub-epoch-7",
                lastHubSeq: 42,
                hubState: KotoHubState(
                    hubId: "hub-ios-1",
                    status: .ok,
                    epochId: "hub-epoch-7",
                    hubSeq: 42,
                    protocolVersion: KotoProtocolMetadata.protocolVersion,
                    connectedMachineCount: 1,
                    connectedClientCount: 1,
                    startedAt: "2026-12-12T00:00:00Z",
                    version: "0.1.0"
                ),
                machines: [remoteMachine],
                projects: [remoteProject],
                sessions: [remoteSession],
                excludingLocalMachineId: nil,
                replaceRemote: true
            )

            let mindSession = KotoMindSession(
                sessionId: "mind-cached-1",
                title: "Cached Mind Thread",
                status: .idle,
                messageCount: 2,
                linkedTaskIds: [],
                createdAt: "2026-12-12T00:00:00Z",
                updatedAt: "2026-12-12T00:10:00Z"
            )
            try seedCache.saveMindSessions([mindSession], replaceAll: true)
            let task = KotoKanbanTask(
                taskId: "task-cached-1",
                uri: "koto://kanban/task-cached-1",
                title: "Offline readable task",
                description: "Must be visible while offline",
                status: .review,
                priority: .high,
                labels: ["review"],
                parentIds: [],
                comments: [],
                linkedMindSessionIds: [],
                createdAt: "2026-12-12T00:00:00Z",
                updatedAt: "2026-12-12T00:10:00Z"
            )
            try seedCache.saveKanbanBoard(
                KotoKanbanBoardSnapshot(
                    boardId: "primary",
                    columns: [KotoKanbanBoardColumn(status: .review, title: "Review", taskCount: 1)],
                    tasks: [task],
                    latestKanbanEventId: 1,
                    unreadCount: 1,
                    epochId: "hub-epoch-7",
                    hubSeq: 42,
                    updatedAt: "2026-12-12T00:10:00Z"
                )
            )
            try seedCache.saveComposerDraft(sessionId: "mind:mind-cached-1", text: "Draft preserved offline")
        }

        // Cold-start new KotoStore with NO active Hub connection (offline)
        let coldCache = try KotoCacheDatabase(path: dbPath)
        let credStore = InMemoryHubCredentialStore(initialCredential: makeCredential())
        let offlineStore = KotoStore(
            hubRouter: nil,
            credentialStore: credStore,
            cache: coldCache
        )

        #expect(offlineStore.isHubConfigured == true)
        #expect(offlineStore.isHubConnected == false)
        #expect(offlineStore.isReadOnly == true)
        #expect(offlineStore.hubEpochId == "hub-epoch-7")
        #expect(offlineStore.lastHubSeq == 42)
        #expect(offlineStore.mindSessionsById["mind-cached-1"]?.title == "Cached Mind Thread")
        #expect(offlineStore.kanbanTasksById["task-cached-1"]?.title == "Offline readable task")
        #expect(offlineStore.sessionsById["sess-1"]?.title == "Fix sync")
        #expect(offlineStore.composerDraft(for: "mind:mind-cached-1") == "Draft preserved offline")

        // Editing draft offline persists to GRDB while writes remain strictly rejected
        offlineStore.setComposerDraft("Updated offline draft", for: "mind:mind-cached-1")
        #expect(offlineStore.composerDraft(for: "mind:mind-cached-1") == "Updated offline draft")

        await #expect(throws: KotoCoreError.self) {
            _ = try await offlineStore.sendMindMessage(sessionId: "mind-cached-1", text: "Should fail offline")
        }
        await #expect(throws: KotoCoreError.self) {
            _ = try await offlineStore.transitionKanbanTask(taskId: "task-cached-1", status: .done)
        }
        await #expect(throws: KotoCoreError.self) {
            _ = try await offlineStore.triggerPanicStop(scope: .global, reason: "offline_test")
        }

        // Draft remains preserved after rejected write attempt
        #expect(offlineStore.composerDraft(for: "mind:mind-cached-1") == "Updated offline draft")
    }

    @Test @MainActor func filteredReplayPublishesOnceAfterLastIncludedFrame() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1")
        let (store, controller, _, _) = makeMobileHarness(server: server, credential: makeCredential())
        var published: [String] = []
        controller.onRecoveryChange = { recovering in
            if !recovering, let title = store.sessionsById["s"]?.title { published.append(title) }
        }
        store.isSyncingDirectory = true
        store.directoryReplay = (through: 15, remaining: 2)
        for seq in [11, 13] {
            await store.handleHubRouterIncoming(.event(try directoryFrame(seq)))
            if seq == 11 { #expect(published.isEmpty) }
        }
        #expect(published == ["Title 13"])
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func coldStartDoesNotExposeAnotherClientsDraftOrDirectory() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub(epochId: "hub-epoch-1")
        let (first, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        first.setComposerDraft("private", for: "shared-id")
        try cache.upsertMachine(TestFixtures.makeMachineState(machineId: "remote"), isLocal: false)
        let (same, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        #expect(same.composerDraft(for: "shared-id") == "private")
        let other = HubCredential(
            hubId: "hub-ios-1", deviceId: "another", role: .client, credential: "test",
            hubUrl: "https://hub.example.com", wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1", enrolledAt: "2026-12-12T00:00:00Z")
        let (next, _, _, _) = makeMobileHarness(server: server, credential: other, cache: cache)
        #expect(next.composerDraft(for: "shared-id").isEmpty)
        #expect(next.machines.isEmpty)
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func offlineMessageKeepsOriginalDeadlineAndCanBeCancelledAfterRestart() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub(epochId: "hub-epoch-1")
        try cache.upsertSession(TestFixtures.makeSession(sessionId: "s", machineId: "remote"))
        let (first, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        let start = Date(timeIntervalSince1970: 1000)
        try first.enqueueText("等网络恢复", sessionId: "s", mind: false, now: start)
        let (next, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        let message = try #require(next.outbox.first)
        #expect(message.text == "等网络恢复")
        #expect(!message.requiresConfirmation(at: start.addingTimeInterval(599)))
        #expect(message.requiresConfirmation(at: start.addingTimeInterval(601)))
        try next.cancelText(message.id)
        let (again, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        #expect(again.outbox.isEmpty)
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func recoveryChecksLostReceiptWithoutDeliveringTwice() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let session = TestFixtures.makeSession(sessionId: "s", machineId: "remote")
        try cache.upsertSession(session)
        server.setSubscribeBehavior(.resyncRequired(reason: .epochMismatch, snapshot: server.makeDirectorySnapshot(
            machines: [TestFixtures.makeMachineState(machineId: "remote", status: .online)], sessions: [session])))
        let (store, controller, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        defer { Task { await controller.stop() } }
        try store.enqueueText("一次", sessionId: "s", mind: false)
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        #expect(ready)
        await store.resumeOutbox()
        #expect(store.outbox.first?.checking == true)
        await store.resumeOutbox()
        #expect(store.outbox.isEmpty)
        #expect(server.deliveries == 1)
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func clearingHistoryPreservesDraftAndUnsubmittedMessages() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let session = TestFixtures.makeSession(sessionId: "s", machineId: "remote")
        try cache.upsertSession(session)
        try cache.saveSessionDetail(SessionDetailState(sessionId: "s"), machineId: "remote")
        let (store, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        try store.enqueueText("待发", sessionId: "s", mind: false)
        store.setComposerDraft("草稿", for: "s")
        #expect(try store.cachedHistoryBytes() > 0)
        try store.clearHistoryCache()
        #expect(try store.cachedHistoryBytes() == 0)
        let (next, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        #expect(next.sessionDetailsById["s"] == nil)
        #expect(next.composerDraft(for: "s") == "草稿")
        #expect(next.outbox.first?.text == "待发")
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func removedMachineDoesNotLeaveReadableHistoryOrPendingWrites() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let session = TestFixtures.makeSession(sessionId: "s", machineId: "remote")
        try cache.upsertMachine(TestFixtures.makeMachineState(machineId: "remote"), isLocal: false)
        try cache.upsertSession(session)
        try cache.saveSessionDetail(SessionDetailState(sessionId: "s"), machineId: "remote")
        let (store, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let creation = NewCodingDraft(directory: directory)
        store.registerNewDraft(creation)
        store.projectsById["p"] = TestFixtures.makeProject(projectId: "p", machineId: "remote")
        creation.target = .init(machine: "remote", project: "p", harness: .codex)
        creation.text = "私有"
        #expect(await creation.send(using: store) == .pending)
        try store.enqueueText("待发", sessionId: "s", mind: false)
        store.setComposerDraft("私有", for: "s")
        store.applyHubDirectorySnapshot(server.makeDirectorySnapshot(), markRemoteSessionDetailsStale: false)
        #expect(store.sessionDetailsById["s"] == nil)
        #expect(!creation.hasContent)
        #expect(NewCodingDraft(directory: directory).pendingID == nil)
        #expect(store.outbox.isEmpty)
        let (next, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        #expect(next.sessionDetailsById["s"] == nil)
        #expect(next.composerDraft(for: "s").isEmpty)
        #expect(next.outbox.isEmpty)
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func rejectedSteerStaysEditableAndNeverStartsAnotherTurn() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let session = TestFixtures.makeSession(sessionId: "s", machineId: "remote", turn: "original")
        server.currentTurn = KotoSessionTurn(turnId: "original", sessionId: "s", status: .running, prompt: "test",
            runtimeMode: .approvalRequired, interactionMode: .default, createdAt: "now")
        try cache.upsertSession(session)
        server.setSubscribeBehavior(.resyncRequired(reason: .epochMismatch, snapshot: server.makeDirectorySnapshot(
            machines: [TestFixtures.makeMachineState(machineId: "remote", status: .online)], sessions: [session])))
        let (store, controller, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        defer { Task { await controller.stop() } }
        try store.enqueueText("仅本轮", sessionId: "s", mind: false)
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        #expect(ready)
        await store.resumeOutbox()
        await store.resumeOutbox()
        #expect(store.outbox.first?.retainForEditing == true)
        #expect(server.deliveries == 0)
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func oneSlowForegroundProbeDoesNotReplaceResponsiveConnection() async throws {
        let server = HubSyncServerStub()
        server.skipFirstStatus = true
        let (store, controller, dialer, _) = makeMobileHarness(server: server, credential: makeCredential())
        defer { Task { await controller.stop() } }
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        #expect(ready)
        controller.handleScenePhaseChange(.background)
        controller.handleScenePhaseChange(.active)
        let restored = await waitUntilMain { server.checks >= 1 && !controller.isRecovering }
        #expect(restored)
        #expect(store.isHubConnected)
        #expect(dialer.attempts.count == 1)
    }
}

extension MobileConnectionLifecycleTests {
    @Test(arguments: ["receipt", "same", "other"]) @MainActor func onlineSendLostResultPersistsOnlyForReceiptLookup(evidence: String) async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let session = TestFixtures.makeSession(sessionId: "s", machineId: "remote")
        server.setSubscribeBehavior(.resyncRequired(reason: .epochMismatch, snapshot: server.makeDirectorySnapshot(
            machines: [TestFixtures.makeMachineState(machineId: "remote", status: .online)], sessions: [session])))
        let (first, controller, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: first, server: server)
        #expect(ready)
        server.supportsReceipt = evidence == "receipt"
        _ = try? await first.sendPrompt(sessionId: "s", prompt: "已发", clientActionId: "same")
        await controller.stop()
        let (next, second, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        #expect(next.outbox.first?.checking == true)
        #expect(next.outbox.first?.id == "same")
        let row = try #require(next.timelineDetail(for: "s")?.transcript.first { $0.id == KotoStore.actionEntryId("same") })
        if case .userMessage(let text, _, _, let delivery, _) = row.kind {
            #expect(text == "已发")
            #expect(delivery.awaitingReceipt)
        } else {
            Issue.record("Lost the unconfirmed message during restart")
        }
        server.historyAction = evidence
        second.start()
        let connected = await waitUntilMain { next.isHubConnected && !second.isRecovering }
        #expect(connected)
        await next.resumeOutbox(checkingOnly: "same")
        if evidence == "receipt" {
            let displayed = try #require(next.timelineDetail(for: "s")?.transcript.first { $0.id == KotoStore.actionEntryId("same") })
            if case .userMessage(let text, _, _, .confirmed, _) = displayed.kind {
                #expect(text == "已发")
            } else { Issue.record("The accepted message should stay visible until its event arrives") }
        }
        if evidence == "other" {
            #expect(next.outbox.first?.checking == true)
            try next.returnToDraft("same", key: "s", confirmUnknown: true)
            #expect(next.composerDraft(for: "s") == "已发")
        }
        #expect(next.outbox.isEmpty)
        #expect(server.deliveries == 1)
        await second.stop()
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func queuedFileSurvivesRestartAndHistoryCleanup() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        try cache.upsertSession(TestFixtures.makeSession(sessionId: "s", machineId: "remote"))
        let (store, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        let original = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("abc".utf8).write(to: original)
        let file = WaitingFile(filename: "notes.txt", mime: "text/plain", source: .upload)
        try store.enqueueText("", sessionId: "s", mind: false, files: [(file, original)])
        try FileManager.default.removeItem(at: original)
        try await store.clearCachedContent()
        let (next, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        let item = try #require(next.outbox.first)
        #expect(item.files == [file])
        let copy = try next.waitingFileURL(file)
        #expect(try Data(contentsOf: copy) == Data("abc".utf8))
        try next.cancelText(item.id)
        #expect(next.outbox.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: copy.path))
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func offlineCreationKeepsDeadlineAndCancelsToDraft() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        try cache.upsertMachine(TestFixtures.makeMachineState(machineId: "remote", status: .offline), isLocal: false)
        try cache.upsertProject(TestFixtures.makeProject(projectId: "p", machineId: "remote", name: "P"))
        let (store, _, _, _) = makeMobileHarness(server: HubSyncServerStub(), credential: makeCredential(), cache: cache)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "remote", project: "p", harness: .codex)
        draft.text = "创建一次"
        let result = await draft.send(using: store, clientActionId: "once")
        #expect(result == .pending)
        let restored = NewCodingDraft(directory: directory)
        #expect(restored.pendingID == "once")
        #expect(restored.waitingForConnection)
        #expect(restored.requiresConfirmation(at: Date().addingTimeInterval(601)))
        restored.returnPendingToDraft()
        #expect(restored.pendingID == nil)
        #expect(restored.text == "创建一次")
    }
}

extension MobileConnectionLifecycleTests {
    @Test @MainActor func explicitMindReferenceRemainsAddressedAfterRestart() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let (store, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        store.mindBinding = .init(status: "offline", displayName: "助理", bindingId: "b", sessionId: "s", adapter: "basic")
        let ref = KotoMindContextReferenceInput(uri: "koto://kanban/t", label: "任务")
        try store.enqueueText("继续", sessionId: "s", mind: true, references: [ref], linkedTaskId: "t")
        let (next, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        try await next.clearCachedContent()
        let item = try #require(next.outbox.first)
        #expect(item.references == [ref])
        #expect(item.linkedTaskId == "t")
        try next.cancelText(item.id)
        #expect(next.outbox.isEmpty)
    }
}

extension MobileConnectionLifecycleTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["KOTO_MEASURE_FEEDBACK"] == "1"))
    @MainActor func measureOfflineFeedback() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let cache = try KotoCacheDatabase(path: directory.appendingPathComponent("cache.sqlite").path)
        let ids = ["first", "second"]
        for id in ids {
            try cache.upsertSession(TestFixtures.makeSession(sessionId: id, machineId: "remote"))
            let transcript = (1...100).map { (seq: Int) in
                TranscriptEntry(id: "\(id)-\(seq)", seq: seq, turnId: nil, timestamp: "2026-12-15T00:00:00Z",
                                kind: .assistantMessage(text: "\(id) message \(seq)"))
            }
            try cache.saveSessionDetail(
                SessionDetailState(sessionId: id, lastSessionSeq: 100, transcript: transcript),
                machineId: "remote"
            )
        }
        let (store, _, _, _) = makeMobileHarness(server: HubSyncServerStub(), credential: makeCredential(), cache: cache)
        for sample in 0..<100 {
            let id = ids[sample % ids.count]
            let openStart = ContinuousClock.now
            try await store.openSession(id)
            let content = store.sessionDetailsById[id]?.transcript.last?.kind
            let openDuration = openStart.duration(to: .now)
            try #require(content == .assistantMessage(text: "\(id) message 100"))

            let text = "send \(sample)"
            let sendStart = ContinuousClock.now
            try store.enqueueText(text, sessionId: id, mind: false)
            let pending = store.outbox.first
            let sendDuration = sendStart.duration(to: .now)
            let message = try #require(pending)
            try #require(message.text == text)
            print("feedback \(openDuration) \(sendDuration)")
            try store.cancelText(message.id)
            await store.closeSession(id)
        }
    }
}

extension MobileConnectionLifecycleTests {
    @MainActor private func restartedMindDelivery(_ status: KotoMindTurnStatus, staged: Bool = false) async throws
        -> (KotoStore, MobileConnectionLifecycleController, HubSyncServerStub) {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let (first, controller, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: first, server: server)
        #expect(ready)
        first.mindBinding = .init(status: "online", displayName: "助理", bindingId: "b", sessionId: "s", adapter: "basic")
        let file = KotoAttachmentMetadata(attachmentId: "file", filename: "note.txt",
            mimeType: "text/plain", kind: .text, source: .pasteText, sizeBytes: 11,
            sha256: String(repeating: "a", count: 64), status: .available,
            createdAt: "2026-12-10T10:00:00.000Z", expiresAt: "2027-01-01T10:00:00.000Z")
        _ = try? await first.sendMindMessage(sessionId: "s", text: "查看", attachments: [file], clientActionId: "lost")
        await controller.stop()
        if staged {
            // Simulate an interrupted queued upload in the same durable manifest.
            var interrupted = try #require(first.outbox.first)
            let original = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: original) }
            try Data("contents".utf8).write(to: original)
            let local = WaitingFile(filename: "local.txt", mime: "text/plain", source: .upload)
            interrupted.files = [local]
            try cache.stageWaitingFiles([(local, original)])
            try cache.saveOutbox([interrupted])
        }
        let syncCount = server.dispatchProposalListCount
        server.mindReceiptStatus = status
        let (next, reconnect, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        reconnect.start()
        let connected = await waitUntilMain {
            server.dispatchProposalListCount > syncCount && next.isHubConnected && !next.isSyncingDirectory
        }
        #expect(connected)
        next.mindBinding = .init(status: "online", displayName: "助理", bindingId: "b", sessionId: "s", adapter: "basic")
        await next.resumeOutbox()
        return (next, reconnect, server)
    }

    @Test @MainActor func rejectedMindDeliveryRetryKeepsLocalAndUploadedFiles() async throws {
        let (next, reconnect, server) = try await restartedMindDelivery(.error, staged: true)
        let rejected = try #require(next.outbox.first)
        try next.prepareRejectedMindRetry(rejected, actionId: "retry")
        let retry = try #require(next.outbox.first)
        #expect(retry.id == "retry")
        #expect(retry.attachments?.first?.filename == "note.txt")
        let local = try #require(retry.files?.first)
        let copy = try next.waitingFileURL(local)
        #expect(try Data(contentsOf: copy) == Data("contents".utf8))
        #expect(next.mindTimelineEntries(sessionId: "s", transcript: []).map(\.id) == ["action:retry"])
        #expect(server.deliveries == 1)
        try next.cancelText(retry.id)
        await reconnect.stop()
    }

    @Test @MainActor func rejectedMindDeliveryRetainsAttachmentAndDraftAfterRestart() async throws {
        let (next, reconnect, server) = try await restartedMindDelivery(.error)
        await reconnect.stop()
        let rows = next.mindTimelineEntries(sessionId: "s", transcript: next.mindSessionDetailsById["s"]?.transcript ?? [])
        #expect(rows.count == 1)
        guard case .userMessage(_, _, _, _, .failed(let failure)) = rows.first?.kind else {
            Issue.record("Missing failed bubble")
            return
        }
        #expect(!failure.isUnknownSendOutcome)
        let item = try #require(next.outbox.first)
        #expect(item.attachments?.first?.filename == "note.txt")
        next.setComposerDraft("新草稿", for: "mind:s")
        try next.returnToDraft(item.id, key: "mind:s")
        #expect(next.composerDraft(for: "mind:s") == "新草稿\n查看")
        #expect(server.deliveries == 1)
    }

    @Test @MainActor func acceptedMindDeliverySurvivesMissingHistoryAfterRestart() async throws {
        let (next, reconnect, server) = try await restartedMindDelivery(.streaming)
        func rows() -> [MindTranscriptEntry] {
            next.mindTimelineEntries(sessionId: "s", transcript: next.mindSessionDetailsById["s"]?.transcript ?? [])
        }
        #expect(rows().map(\.id) == ["action:lost"])
        if case .userMessage(_, _, _, _, .confirmed) = rows().first?.kind {} else {
            Issue.record("Accepted message must no longer offer receipt actions")
        }
        let session = KotoMindSession(sessionId: "s", title: "Test", status: .running, messageCount: 2,
            linkedTaskIds: [], createdAt: "2026-12-12T00:00:00Z", updatedAt: "2026-12-12T00:10:00Z")
        let old = KotoMindMessage(messageId: "old", sessionId: "s", role: .user, text: "查看",
            turnId: "other", createdAt: session.createdAt)
        next.applyMindSessionDetail(.init(session: session, messages: [old]))
        #expect(rows().map(\.id) == ["msg:old", "action:lost"])
        let current = KotoMindMessage(messageId: "new", sessionId: "s", role: .user, text: "查看附件",
            turnId: "turn", createdAt: session.updatedAt)
        let ambiguous = KotoMindMessage(messageId: "other", sessionId: "s", role: .user, text: "查看",
            turnId: "turn", createdAt: session.updatedAt)
        next.applyMindSessionDetail(.init(session: session, messages: [old, current, ambiguous]))
        #expect(rows().contains { $0.id == "action:lost" })
        next.applyMindSessionDetail(.init(session: session, messages: [old, current]))
        #expect(rows().compactMap(\.messageId) == ["old", "new"])
        #expect(rows().count == 2)
        #expect(server.deliveries == 1)
        await reconnect.stop()
    }

    @Test @MainActor func unknownMindDeliveryKeepsAttachmentForEditingAfterRestart() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let server = HubSyncServerStub()
        let (first, controller, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        controller.start()
        let ready = await waitForInitialHubSyncIdle(store: first, server: server)
        #expect(ready)
        first.mindBinding = .init(status: "online", displayName: "助理", bindingId: "b", sessionId: "s", adapter: "basic")
        let file = KotoAttachmentMetadata(attachmentId: "file", filename: "note.txt",
            mimeType: "text/plain", kind: .text, source: .pasteText, sizeBytes: 11,
            sha256: String(repeating: "a", count: 64), status: .available,
            createdAt: "2026-12-10T10:00:00.000Z", expiresAt: "2027-01-01T10:00:00.000Z")
        _ = try? await first.sendMindMessage(sessionId: "s", text: "查看", attachments: [file], clientActionId: "lost")
        await controller.stop()
        let (next, _, _, _) = makeMobileHarness(server: server, credential: makeCredential(), cache: cache)
        let item = try #require(next.outbox.first)
        #expect(item.checking)
        #expect(item.attachments == [file])
        let restored = next.mindTimelineEntries(sessionId: "s", transcript: [])
        #expect(restored.map(\.id) == ["action:lost"])
        if case .userMessage(_, _, _, _, let state) = first.mindSessionDetailsById["s"]?.transcript.first?.kind {
            #expect(state.awaitingReceipt)
        }
        try next.returnToDraft(item.id, key: "mind:s", confirmUnknown: true)
        #expect(next.composerDraft(for: "mind:s") == "查看")
        #expect(server.deliveries == 1)
    }
}
