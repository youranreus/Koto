import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

/// Controllable deterministic clock for testing the 10-second mobile background drain timer
/// without any real-time sleep flakiness.
private final class ControlledMobileClock: MobileLifecycleClock, @unchecked Sendable {
    private struct PendingSleep {
        let id: UUID
        let duration: Duration
        let continuation: CheckedContinuation<Void, Error>
    }

    private let lock = NSLock()
    private var pending: [PendingSleep] = []
    private var _requestedDurations: [Duration] = []
    private var _cancelledCount: Int = 0

    var requestedDurations: [Duration] {
        lock.withLock { _requestedDurations }
    }

    var pendingSleepCount: Int {
        lock.withLock { pending.count }
    }

    var cancelledCount: Int {
        lock.withLock { _cancelledCount }
    }

    func sleep(for duration: Duration) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                let alreadyCancelled = Task.isCancelled
                if alreadyCancelled {
                    lock.withLock {
                        _requestedDurations.append(duration)
                        _cancelledCount += 1
                    }
                    continuation.resume(throwing: CancellationError())
                    return
                }
                lock.withLock {
                    _requestedDurations.append(duration)
                    pending.append(PendingSleep(id: id, duration: duration, continuation: continuation))
                }
            }
        } onCancel: {
            let removed: PendingSleep? = lock.withLock {
                guard let idx = pending.firstIndex(where: { $0.id == id }) else { return nil }
                _cancelledCount += 1
                return pending.remove(at: idx)
            }
            removed?.continuation.resume(throwing: CancellationError())
        }
    }

    func fireNextSleep() {
        let next: PendingSleep? = lock.withLock {
            guard !pending.isEmpty else { return nil }
            return pending.removeFirst()
        }
        next?.continuation.resume()
    }
}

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

private final class SpyBackgroundTaskAsserter: MobileBackgroundTaskAsserting, @unchecked Sendable {
    private let lock = NSLock()
    private var _begunTokens: [UUID] = []
    private var _endedTokens: [UUID] = []
    private var _expirationHandler: (@MainActor @Sendable () async -> Void)?

    var begunCount: Int { lock.withLock { _begunTokens.count } }
    var endedCount: Int { lock.withLock { _endedTokens.count } }

    @MainActor
    func beginBackgroundTask(
        name: String,
        expirationHandler: @escaping @MainActor @Sendable () async -> Void
    ) -> UUID? {
        let token = UUID()
        lock.withLock {
            _begunTokens.append(token)
            _expirationHandler = expirationHandler
        }
        return token
    }

    @MainActor
    func endBackgroundTask(_ token: UUID) {
        lock.withLock {
            _endedTokens.append(token)
            _expirationHandler = nil
        }
    }

    @MainActor
    func simulateExpiration() async {
        let handler = lock.withLock { _expirationHandler }
        await handler?()
    }
}

/// Deterministic close-gate wrapper around `MockLoopbackConnection` so tests can pause
/// `disconnectHubForBackground()` mid-`await` inside `connection.close(...)`.
private final class CloseGate: @unchecked Sendable {
    private let lock = NSLock()
    private var armed: Bool = false
    private var entered: Bool = false
    private var released: Bool = false
    private var continuation: CheckedContinuation<Void, Never>?

    var hasEnteredClose: Bool {
        lock.withLock { entered }
    }

    func arm() {
        lock.withLock {
            armed = true
            entered = false
            released = false
        }
    }

    func awaitReleaseIfArmed() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let resumeImmediately = lock.withLock { () -> Bool in
                guard armed else { return true }
                armed = false
                entered = true
                if released {
                    return true
                }
                continuation = cont
                return false
            }
            if resumeImmediately {
                cont.resume()
            }
        }
    }

    func release() {
        let cont = lock.withLock { () -> CheckedContinuation<Void, Never>? in
            released = true
            let c = continuation
            continuation = nil
            return c
        }
        cont?.resume()
    }
}

/// Thread-safe recorder for Hub protocol interactions across reconnect attempts.
private final class HubSyncServerStub: @unchecked Sendable {
    private let lock = NSLock()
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
            let epoch = lock.withLock { currentEpochId }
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
            case "mind.settings.get":
                let settings = KotoMindSettings(
                    model: "claude-sonnet-4",
                    provider: "anthropic",
                    apiKeyConfigured: true,
                    apiKeySource: .user,
                    providerKeys: [],
                    soulMarkdown: "",
                    managedProfile: "default",
                    managedLockedKeys: [],
                    updatedAt: "2026-12-12T00:00:00Z"
                )
                let sidecar = KotoMindSidecarHealth(status: .ready, restartCount: 0)
                let res = KotoMindSettingsGetResult(settings: settings, sidecar: sidecar)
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

@Suite("MobileConnectionLifecycleController (iOS 10s Drain & NWPathMonitor Reconnect)")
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
        cache: KotoCacheDatabase? = nil,
        closeGate: CloseGate? = nil
    ) -> (
        store: KotoStore,
        controller: MobileConnectionLifecycleController,
        dialer: MockLoopbackDialer,
        clock: ControlledMobileClock,
        monitor: ControlledNetworkPathMonitor,
        bgAsserter: SpyBackgroundTaskAsserter
    ) {
        let credStore = InMemoryHubCredentialStore(initialCredential: credential)
        let beforeClose: (@Sendable () async -> Void)? = closeGate.map { gate in
            { @Sendable in await gate.awaitReleaseIfArmed() }
        }
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection(
                onClientFrame: { frame, conn in
                    server.handleFrame(frame, on: conn)
                },
                onBeforeClose: beforeClose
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
        let clock = ControlledMobileClock()
        let monitor = ControlledNetworkPathMonitor()
        let bgAsserter = SpyBackgroundTaskAsserter()
        let controller = MobileConnectionLifecycleController(
            store: store,
            networkMonitor: monitor,
            clock: clock,
            drainGraceInterval: .seconds(10),
            backgroundTaskAsserter: bgAsserter
        )
        return (store, controller, dialer, clock, monitor, bgAsserter)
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

    @Test @MainActor func backgroundWithZeroInFlightRequestsDisconnectsEarlyWithoutHoldingSocket10Seconds() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 12)
        let (store, controller, dialer, clock, monitor, bgAsserter) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))

        let ready = await waitForInitialHubSyncIdle(store: store, server: server, expectedHubSeq: 12)
        #expect(ready)
        #expect(dialer.attempts.count == 1)

        // Transition to background with 0 in-flight requests -> disconnects right away without sleeping 10s
        controller.handleScenePhaseChange(.background)

        let suspended = await waitUntilMain {
            controller.phase == .suspendedInBackground && !store.isHubConnected
        }
        #expect(suspended)
        #expect(clock.requestedDurations.isEmpty)
        #expect(controller.backgroundDisconnectCount == 1)
        #expect(bgAsserter.begunCount == 1)
        #expect(bgAsserter.endedCount == 1)
        #expect(store.isReadOnly == true)
        #expect(store.lastHubSeq == 12)
        #expect(store.hubEpochId == "hub-epoch-1")
    }

    @Test @MainActor func backgroundDrainDisconnectsEarlyWhenInFlightRPCFinishesBefore10Seconds() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 12)
        let (store, controller, dialer, clock, monitor, bgAsserter) = makeMobileHarness(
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

        let rpcInFlight = await waitUntil { await store.hubInFlightRequestCount() == 1 }
        #expect(rpcInFlight)

        // Transition to background -> schedules bounded 10s drain window without immediately closing WS
        controller.handleScenePhaseChange(.background)

        let drainScheduled = await waitUntilMain {
            controller.isBackgroundDrainScheduled && clock.pendingSleepCount == 1
        }
        #expect(drainScheduled)
        #expect(clock.requestedDurations == [.seconds(10)])
        #expect(controller.phase == .drainingForBackground(inFlightCount: 1))
        #expect(bgAsserter.begunCount == 1)
        #expect(store.isHubConnected == true)

        // In-flight RPC completes BEFORE 10s elapses -> cancels 10s timer and disconnects immediately!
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

        // Never fire clock.fireNextSleep() — early drain must cut the wait and disconnect right away!
        let suspended = await waitUntilMain {
            controller.phase == .suspendedInBackground && !store.isHubConnected
        }
        #expect(suspended)
        #expect(clock.cancelledCount == 1)
        #expect(controller.backgroundDisconnectCount == 1)
        #expect(bgAsserter.endedCount == 1)
        #expect(store.isReadOnly == true)
        #expect(store.lastHubSeq == 12)
        #expect(store.hubEpochId == "hub-epoch-1")
    }

    @Test @MainActor func hungInFlightRPCIsCutAt10SecondDeadline() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 9)
        let (store, controller, _, clock, monitor, bgAsserter) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        #expect(ready)

        // Start a hung RPC that never receives a server response
        server.setHoldNextMindRename(true)
        let hungTask = Task { () -> Bool in
            do {
                _ = try await store.renameMindSession(sessionId: "mind-1", title: "Hung RPC")
                return false
            } catch {
                return true
            }
        }
        _ = await waitUntil { await store.hubInFlightRequestCount() == 1 }

        controller.handleScenePhaseChange(.background)
        let draining = await waitUntilMain {
            controller.isBackgroundDrainScheduled
                && controller.phase == .drainingForBackground(inFlightCount: 1)
                && clock.pendingSleepCount == 1
        }
        #expect(draining)
        #expect(store.isHubConnected == true)

        // Fire the 10-second timeout -> disconnects gracefully and aborts the hung RPC
        clock.fireNextSleep()

        let suspended = await waitUntilMain {
            !store.isHubConnected && controller.phase == .suspendedInBackground
        }
        #expect(suspended)
        #expect(controller.backgroundDisconnectCount == 1)
        #expect(bgAsserter.endedCount == 1)
        let didAbortHungRPC = await hungTask.value
        #expect(didAbortHungRPC == true)
    }

    @Test @MainActor func returningToForegroundBefore10SecondsCancelsPendingBackgroundDisconnect() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 5)
        let (store, controller, dialer, clock, monitor, bgAsserter) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))

        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        #expect(ready)
        #expect(dialer.attempts.count == 1)

        // Keep one RPC in-flight so entering background enters the 10s drain window
        server.setHoldNextMindRename(true)
        let renameTask = Task {
            try await store.renameMindSession(sessionId: "mind-1", title: "Kept Alive")
        }
        _ = await waitUntil { await store.hubInFlightRequestCount() == 1 }

        // Enter background -> 10s drain scheduled
        controller.handleScenePhaseChange(.background)
        let scheduled = await waitUntilMain {
            controller.isBackgroundDrainScheduled && clock.pendingSleepCount == 1
        }
        #expect(scheduled)

        // Return to foreground BEFORE 10s timer fires -> cancels disconnect, zero redial
        controller.handleScenePhaseChange(.active)

        let cancelled = await waitUntilMain {
            !controller.isBackgroundDrainScheduled && clock.cancelledCount == 1
        }
        #expect(cancelled)
        #expect(controller.phase == .foregroundConnected)
        #expect(controller.backgroundDisconnectCount == 0)
        #expect(store.isHubConnected == true)
        #expect(dialer.attempts.count == 1)
        #expect(bgAsserter.endedCount == 1)

        // In-flight RPC finishes cleanly on the untouched connection
        server.completeHeldMindRename(session: KotoMindSession(
            sessionId: "mind-1",
            title: "Kept Alive",
            status: .idle,
            messageCount: 1,
            linkedTaskIds: [],
            createdAt: "2026-12-12T00:00:00Z",
            updatedAt: "2026-12-12T00:03:00Z"
        ))
        let renamed = try await renameTask.value
        #expect(renamed.title == "Kept Alive")
    }

    @Test @MainActor func returningToForegroundMidDisconnectSerializesAndReconnectsCleanly() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 18)
        let closeGate = CloseGate()
        let (store, controller, dialer, _, monitor, _) = makeMobileHarness(
            server: server,
            credential: makeCredential(),
            closeGate: closeGate
        )
        defer {
            closeGate.release()
            Task { await controller.stop() }
        }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))

        let ready = await waitForInitialHubSyncIdle(store: store, server: server, expectedHubSeq: 18)
        #expect(ready)
        #expect(dialer.attempts.count == 1)

        // Arm the close gate so disconnectHubForBackground() pauses mid-await inside hubRouter.stop()
        closeGate.arm()
        controller.handleScenePhaseChange(.background)

        let midDisconnect = await waitUntil { closeGate.hasEnteredClose }
        #expect(midDisconnect)

        // Return to foreground WHILE hubRouter.stop() is still mid-await!
        controller.handleScenePhaseChange(.active)
        #expect(controller.phase == .foregroundConnecting)
        #expect(controller.lastReconnectReason == .foregroundActivated)
        // Reconnect MUST wait for stop() to finish rather than racing hubRouter.stop() vs restart()
        try await Task.sleep(for: .milliseconds(40))
        #expect(dialer.attempts.count == 1)

        // Release close gate -> stop() finishes cleanly, then queued reconnect immediately dials!
        closeGate.release()

        let reconnected = await waitUntilMain {
            dialer.attempts.count == 2
                && store.isHubConnected
                && controller.phase == .foregroundConnected
        }
        #expect(reconnected)
        #expect(controller.backgroundDisconnectCount == 0)
        #expect(server.subscribeRequests.last?.afterSeq == 18)
    }

    @Test @MainActor func returningToForegroundAfterBackgroundDisconnectImmediatelyReconnectsAndCatchesUpByLastHubSeq() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 10)
        let (store, controller, dialer, _, monitor, _) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))

        let initialConnected = await waitUntilMain { store.isHubConnected && store.lastHubSeq == 10 }
        #expect(initialConnected)

        // Background with 0 in-flight requests -> disconnects early without needing 10s wait
        controller.handleScenePhaseChange(.background)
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
        let (store, controller, _, _, monitor, _) = makeMobileHarness(
            server: server,
            credential: makeCredential()
        )
        defer { Task { await controller.stop() } }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))
        _ = await waitUntilMain { store.isHubConnected && store.lastHubSeq == 20 }

        controller.handleScenePhaseChange(.background)
        _ = await waitUntilMain { !store.isHubConnected && controller.phase == .suspendedInBackground }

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
        #expect(store.lastNotice == .resyncedHubDirectory(reason: .epochMismatch))
    }

    @Test @MainActor func networkInterfaceSwitchAndOfflineRecoveryTriggerImmediateReconnectInForegroundOnly() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 15)
        let (store, controller, dialer, _, monitor, _) = makeMobileHarness(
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

        // 1. Wi-Fi -> Cellular switch in foreground immediately replaces socket and re-subscribes with lastHubSeq
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .cellular, isExpensive: true))

        let reconnectedAfterSwitch = await waitUntilMain {
            dialer.attempts.count == 2
                && store.isHubConnected
                && controller.lastReconnectReason == .networkInterfaceChanged
                && server.subscribeRequests.count >= 2
        }
        #expect(reconnectedAfterSwitch)
        #expect(server.subscribeRequests.last?.afterSeq == 15)

        // 2. Network drops offline -> phase moves to foregroundOffline, then recovers -> immediate reconnect
        monitor.emit(NetworkPathSnapshot(isSatisfied: false, primaryInterface: .none))
        let markedOffline = await waitUntilMain { controller.phase == .foregroundOffline }
        #expect(markedOffline)

        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))
        let reconnectedAfterRestore = await waitUntilMain {
            dialer.attempts.count == 3 && store.isHubConnected && controller.lastReconnectReason == .networkRestored
        }
        #expect(reconnectedAfterRestore)

        // 3. Network changes while suspended in background MUST NOT reconnect prematurely
        controller.handleScenePhaseChange(.background)
        _ = await waitUntilMain { !store.isHubConnected && controller.phase == .suspendedInBackground }

        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .cellular))
        try await Task.sleep(for: .milliseconds(60))
        #expect(dialer.attempts.count == 3)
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

    @Test @MainActor func earlyBackgroundExpirationDisconnectsBeforeEndingAssertion() async throws {
        let server = HubSyncServerStub(epochId: "hub-epoch-1", hubSeq: 7)
        let closeGate = CloseGate()
        let (store, controller, _, clock, monitor, bgAsserter) = makeMobileHarness(
            server: server,
            credential: makeCredential(),
            closeGate: closeGate
        )
        defer {
            closeGate.release()
            Task { await controller.stop() }
        }

        controller.start()
        monitor.emit(NetworkPathSnapshot(isSatisfied: true, primaryInterface: .wifi))
        let ready = await waitForInitialHubSyncIdle(store: store, server: server)
        #expect(ready)

        // Start a hung RPC that never receives a response
        server.setHoldNextMindRename(true)
        let hungTask = Task { () -> Bool in
            do {
                _ = try await store.renameMindSession(sessionId: "mind-1", title: "Never Completes")
                return false
            } catch {
                return true
            }
        }
        _ = await waitUntil { await store.hubInFlightRequestCount() == 1 }

        // Enter background -> OS background task expiration fires early before 10s
        controller.handleScenePhaseChange(.background)
        _ = await waitUntilMain { controller.isBackgroundDrainScheduled && clock.pendingSleepCount == 1 }

        // Arm close gate to verify endBackgroundTask does NOT fire before async disconnect completes
        closeGate.arm()
        let expirationTask = Task { @MainActor in
            await bgAsserter.simulateExpiration()
        }

        let enteredClose = await waitUntil { closeGate.hasEnteredClose }
        #expect(enteredClose)
        #expect(bgAsserter.endedCount == 0)

        closeGate.release()
        await expirationTask.value

        let suspended = await waitUntilMain {
            !store.isHubConnected && controller.phase == .suspendedInBackground
        }
        #expect(suspended)
        #expect(controller.backgroundDisconnectCount == 1)
        #expect(bgAsserter.endedCount == 1)
        let didAbortHungRPC = await hungTask.value
        #expect(didAbortHungRPC == true)
    }
}
