import Foundation
import Network
import Observation

/// Platform-agnostic mobile scene phase mirror (maps SwiftUI `ScenePhase` without requiring SwiftUI in `KotoCore`).
public enum MobileScenePhase: String, Sendable, Equatable {
    case active
    case inactive
    case background
}

/// Reason a mobile Hub reconnect was initiated immediately.
public enum MobileReconnectReason: String, Sendable, Equatable {
    case initialStart
    case foregroundActivated
    case networkRestored
    case networkInterfaceChanged
    case manual
}

/// Observable high-level connection lifecycle state for iOS Client UI diagnostics.
public enum MobileConnectionLifecyclePhase: Sendable, Equatable {
    case idle
    case unpaired
    case foregroundConnecting
    case foregroundConnected
    case foregroundOffline
    case drainingForBackground(inFlightCount: Int)
    case suspendedInBackground
}

/// Normalized network interface classification derived from `NWPath`.
public enum NetworkInterfaceKind: String, Sendable, Equatable, Hashable {
    case wifi
    case cellular
    case wiredEthernet
    case loopback
    case other
    case none
}

/// Immutable snapshot of the device's current network path state.
public struct NetworkPathSnapshot: Sendable, Equatable {
    public let isSatisfied: Bool
    public let primaryInterface: NetworkInterfaceKind
    public let availableInterfaces: Set<NetworkInterfaceKind>
    public let isExpensive: Bool
    public let isConstrained: Bool

    public init(
        isSatisfied: Bool,
        primaryInterface: NetworkInterfaceKind,
        availableInterfaces: Set<NetworkInterfaceKind>? = nil,
        isExpensive: Bool = false,
        isConstrained: Bool = false
    ) {
        self.isSatisfied = isSatisfied
        self.primaryInterface = primaryInterface
        if let availableInterfaces {
            self.availableInterfaces = availableInterfaces
        } else if primaryInterface == .none || !isSatisfied {
            self.availableInterfaces = []
        } else {
            self.availableInterfaces = [primaryInterface]
        }
        self.isExpensive = isExpensive
        self.isConstrained = isConstrained
    }

    public var interfaceDisplayLabel: String {
        guard isSatisfied else { return "无网络" }
        switch primaryInterface {
        case .wifi: return "Wi-Fi"
        case .cellular: return "蜂窝网络"
        case .wiredEthernet: return "有线网络"
        case .loopback: return "本机回环"
        case .other: return "其他网络"
        case .none: return "在线"
        }
    }

    public static func from(_ path: NWPath) -> NetworkPathSnapshot {
        let isSatisfied = (path.status == .satisfied)
        var interfaces = Set<NetworkInterfaceKind>()
        if path.usesInterfaceType(.wifi) { interfaces.insert(.wifi) }
        if path.usesInterfaceType(.cellular) { interfaces.insert(.cellular) }
        if path.usesInterfaceType(.wiredEthernet) { interfaces.insert(.wiredEthernet) }
        if path.usesInterfaceType(.loopback) { interfaces.insert(.loopback) }
        if path.usesInterfaceType(.other) { interfaces.insert(.other) }

        let primary: NetworkInterfaceKind
        if !isSatisfied {
            primary = .none
        } else if interfaces.contains(.wiredEthernet) {
            primary = .wiredEthernet
        } else if interfaces.contains(.wifi) {
            primary = .wifi
        } else if interfaces.contains(.cellular) {
            primary = .cellular
        } else if interfaces.contains(.loopback) {
            primary = .loopback
        } else if interfaces.contains(.other) {
            primary = .other
        } else {
            primary = .none
        }

        return NetworkPathSnapshot(
            isSatisfied: isSatisfied,
            primaryInterface: primary,
            availableInterfaces: interfaces,
            isExpensive: path.isExpensive,
            isConstrained: path.isConstrained
        )
    }
}

/// Testable abstraction over Apple's `NWPathMonitor`.
public protocol NetworkPathMonitoring: Sendable {
    func start() -> AsyncStream<NetworkPathSnapshot>
    func stop()
}

/// Production `NWPathMonitor` adapter that streams `NetworkPathSnapshot` updates off the main thread.
public final class NWPathMonitorAdapter: NetworkPathMonitoring, @unchecked Sendable {
    private let lock = NSLock()
    private let queue: DispatchQueue
    private var monitor: NWPathMonitor?
    private var continuation: AsyncStream<NetworkPathSnapshot>.Continuation?

    public init(queueLabel: String = "dev.koto.ios.network-path-monitor") {
        self.queue = DispatchQueue(label: queueLabel, qos: .utility)
    }

    deinit {
        stop()
    }

    public func start() -> AsyncStream<NetworkPathSnapshot> {
        stop()

        let monitor = NWPathMonitor()
        var streamContinuation: AsyncStream<NetworkPathSnapshot>.Continuation?
        let stream = AsyncStream<NetworkPathSnapshot>(bufferingPolicy: .bufferingNewest(8)) { continuation in
            streamContinuation = continuation
        }

        lock.withLock {
            self.monitor = monitor
            self.continuation = streamContinuation
        }

        monitor.pathUpdateHandler = { [weak self] path in
            let snapshot = NetworkPathSnapshot.from(path)
            let target = self?.lock.withLock { self?.continuation }
            target?.yield(snapshot)
        }

        streamContinuation?.onTermination = { [weak self] _ in
            self?.stop()
        }

        monitor.start(queue: queue)
        return stream
    }

    public func stop() {
        let (activeMonitor, activeContinuation) = lock.withLock { () -> (NWPathMonitor?, AsyncStream<NetworkPathSnapshot>.Continuation?) in
            let m = self.monitor
            let c = self.continuation
            self.monitor = nil
            self.continuation = nil
            return (m, c)
        }
        activeMonitor?.pathUpdateHandler = nil
        activeMonitor?.cancel()
        activeContinuation?.finish()
    }
}

/// Injectable clock for deterministic testing of the 10-second background drain timer.
public protocol MobileLifecycleClock: Sendable {
    func sleep(for duration: Duration) async throws
}

public struct ContinuousMobileLifecycleClock: MobileLifecycleClock, Sendable {
    public init() {}

    public func sleep(for duration: Duration) async throws {
        try await Task.sleep(for: duration)
    }
}

/// Optional platform bridge for iOS `UIApplication.beginBackgroundTask` / `endBackgroundTask`
/// so the OS grants up to 10 seconds to drain in-flight requests cleanly upon entering background.
public protocol MobileBackgroundTaskAsserting: Sendable {
    @MainActor func beginBackgroundTask(
        name: String,
        expirationHandler: @escaping @MainActor @Sendable () async -> Void
    ) -> UUID?

    @MainActor func endBackgroundTask(_ token: UUID)
}

/// Mobile connection lifecycle controller for `KotoIOS` (ADR-0008 / Issue #56).
///
/// Architectural invariants:
/// 1. Entering `.background` drains any in-flight Hub RPCs for up to `drainGraceInterval` (10s max):
///    - If `inFlightCount == 0`, disconnects gracefully right away without needlessly holding the socket for 10s.
///    - If `inFlightCount > 0`, waits until EITHER all in-flight RPCs drain OR `drainGraceInterval` elapses,
///      then disconnects gracefully while preserving credentials, `hubEpochId`, `lastHubSeq`, GRDB cache, and drafts.
/// 2. Returning to `.active` BEFORE the drain disconnects cancels the pending disconnect without
///    tearing down the active WebSocket.
/// 3. Returning to `.active` DURING or AFTER background disconnect serializes behind any in-flight
///    `disconnectHubForBackground()` (never racing `hubRouter.stop()` against `hubRouter.restart()`),
///    then immediately reconnects Hub and catches up incrementally via `lastHubSeq` (or `resync_required`).
/// 4. While in `.active`, `NWPathMonitor` network restoration (offline → online) or interface
///    switches (e.g. Wi-Fi ↔ Cellular) immediately trigger Hub reconnect + `lastHubSeq` catchup;
///    network changes while in `.background` never wake/reconnect the socket prematurely.
@MainActor
@Observable
public final class MobileConnectionLifecycleController {
    public static let defaultDrainGraceInterval: Duration = .seconds(10)

    public let store: KotoStore
    public let drainGraceInterval: Duration

    public private(set) var scenePhase: MobileScenePhase = .active
    public private(set) var phase: MobileConnectionLifecyclePhase = .idle
    public private(set) var networkPath: NetworkPathSnapshot?
    public private(set) var isBackgroundDrainScheduled: Bool = false
    public private(set) var lastReconnectReason: MobileReconnectReason?
    public private(set) var backgroundDisconnectCount: Int = 0
    public private(set) var reconnectTriggerCount: Int = 0

    @ObservationIgnored private let networkMonitor: any NetworkPathMonitoring
    @ObservationIgnored private let clock: any MobileLifecycleClock
    @ObservationIgnored private let backgroundTaskAsserter: (any MobileBackgroundTaskAsserting)?

    @ObservationIgnored private var isStarted: Bool = false
    @ObservationIgnored private var networkMonitorTask: Task<Void, Never>?
    @ObservationIgnored private var backgroundDrainTask: Task<Void, Never>?
    @ObservationIgnored private var activeTransitionTask: Task<Void, Never>?
    @ObservationIgnored private var activeBackgroundTaskToken: UUID?
    @ObservationIgnored private var transitionEpoch: UInt64 = 0
    @ObservationIgnored private var pendingDisconnectCount: Int = 0

    private var isDisconnectInFlight: Bool {
        pendingDisconnectCount > 0
    }

    public init(
        store: KotoStore,
        networkMonitor: any NetworkPathMonitoring = NWPathMonitorAdapter(),
        clock: any MobileLifecycleClock = ContinuousMobileLifecycleClock(),
        drainGraceInterval: Duration = MobileConnectionLifecycleController.defaultDrainGraceInterval,
        backgroundTaskAsserter: (any MobileBackgroundTaskAsserting)? = nil
    ) {
        self.store = store
        self.networkMonitor = networkMonitor
        self.clock = clock
        self.drainGraceInterval = drainGraceInterval
        self.backgroundTaskAsserter = backgroundTaskAsserter
        self.phase = store.isHubConfigured ? .idle : .unpaired
    }

    public func start() {
        guard !isStarted else { return }
        isStarted = true

        let stream = networkMonitor.start()
        networkMonitorTask = Task { @MainActor [weak self] in
            for await snapshot in stream {
                guard let self, !Task.isCancelled else { break }
                self.handleNetworkPathChange(snapshot)
            }
        }

        if store.isHubConfigured {
            if scenePhase == .active {
                phase = store.isHubConnected ? .foregroundConnected : .foregroundConnecting
                lastReconnectReason = .initialStart
                store.start()
            }
        } else {
            phase = .unpaired
        }
        startObservingStoreConnectionState()
    }

    public func stop() async {
        isStarted = false
        transitionEpoch &+= 1
        networkMonitorTask?.cancel()
        networkMonitorTask = nil
        networkMonitor.stop()

        cancelBackgroundDrain()
        if let pending = activeTransitionTask {
            await pending.value
        }
        activeTransitionTask = nil

        await store.stop()
        phase = store.isHubConfigured ? .idle : .unpaired
    }

    /// Notifies the controller when the user completes Hub pairing or unpairing at runtime.
    public func handlePairingStateChanged() {
        if !store.isHubConfigured {
            transitionEpoch &+= 1
            cancelBackgroundDrain()
            phase = .unpaired
            return
        }

        if scenePhase == .active {
            if networkPath?.isSatisfied == false {
                phase = .foregroundOffline
            } else {
                phase = store.isHubConnected ? .foregroundConnected : .foregroundConnecting
            }
        }
    }

    /// Handles iOS `ScenePhase` transitions (`.active`, `.inactive`, `.background`).
    public func handleScenePhaseChange(_ newPhase: MobileScenePhase) {
        let previousPhase = scenePhase
        scenePhase = newPhase

        switch newPhase {
        case .active:
            let wasDraining = isBackgroundDrainScheduled
            let disconnectWasInFlight = isDisconnectInFlight
            cancelBackgroundDrain()

            guard store.isHubConfigured else {
                phase = .unpaired
                return
            }

            if networkPath?.isSatisfied == false {
                phase = .foregroundOffline
                return
            }

            if store.isHubConnected && !disconnectWasInFlight {
                // Returned before disconnect began — keep existing healthy WebSocket alive!
                phase = .foregroundConnected
                return
            }

            if disconnectWasInFlight || !wasDraining || !store.isHubConnected {
                triggerImmediateReconnect(reason: .foregroundActivated)
            }

        case .inactive:
            // Transient system overlays (Control Center, Face ID, App Switcher preview)
            // MUST NOT tear down the connection.
            break

        case .background:
            guard previousPhase != .background || (!isBackgroundDrainScheduled && !isDisconnectInFlight && phase != .suspendedInBackground) else {
                return
            }
            scheduleBackgroundDrain()
        }
    }

    /// Directly handles a `NetworkPathSnapshot` update (also invoked by the `NWPathMonitor` stream).
    public func handleNetworkPathChange(_ newPath: NetworkPathSnapshot) {
        let previousPath = networkPath
        networkPath = newPath

        guard store.isHubConfigured else {
            phase = .unpaired
            return
        }

        // Never wake or dial Hub while suspended/draining in background.
        guard scenePhase == .active else {
            return
        }

        guard newPath.isSatisfied else {
            phase = .foregroundOffline
            return
        }

        if let previousPath {
            if !previousPath.isSatisfied {
                // Offline -> Online transition: reconnect immediately without backoff delay.
                triggerImmediateReconnect(reason: .networkRestored)
                return
            }

            let interfaceSwitched = previousPath.primaryInterface != newPath.primaryInterface
                || previousPath.availableInterfaces != newPath.availableInterfaces
            if interfaceSwitched {
                // Wi-Fi <-> Cellular interface switch: proactively replace half-open TCP socket.
                triggerImmediateReconnect(reason: .networkInterfaceChanged)
                return
            }
        }

        // First network observation after start(): if we already kicked off initial connect
        // (`phase == .foregroundConnecting`), avoid double-restarting the in-flight handshake.
        if previousPath == nil && phase == .foregroundConnecting {
            return
        }

        // Network is satisfied with no interface change: reconnect if currently disconnected/backing off.
        if !store.isHubConnected || isDisconnectInFlight {
            switch store.hubConnectionState {
            case .disconnected, .reconnecting:
                triggerImmediateReconnect(reason: .networkRestored)
            case .connecting:
                phase = .foregroundConnecting
            case .connected:
                if isDisconnectInFlight {
                    triggerImmediateReconnect(reason: .networkRestored)
                } else {
                    phase = .foregroundConnected
                }
            case .unconfigured, .incompatible, .unauthorized:
                break
            }
        } else {
            phase = .foregroundConnected
        }
    }

    /// Manually triggers an immediate Hub reconnect (e.g. user tapped "重新连接" in Settings).
    public func triggerManualReconnect() {
        guard store.isHubConfigured else {
            phase = .unpaired
            return
        }
        guard scenePhase == .active else { return }
        triggerImmediateReconnect(reason: .manual)
    }

    /// Invoked if the OS background task assertion expires before the 10-second drain completes.
    /// Awaits the graceful disconnect before returning so the OS background task assertion is ended
    /// ONLY after `disconnectHubForBackground()` finishes.
    public func handleBackgroundTaskExpired() async {
        guard scenePhase == .background else {
            endBackgroundTaskAssertionIfNeeded()
            return
        }

        if isDisconnectInFlight {
            await activeTransitionTask?.value
            endBackgroundTaskAssertionIfNeeded()
            return
        }

        transitionEpoch &+= 1
        let epoch = transitionEpoch
        backgroundDrainTask?.cancel()
        backgroundDrainTask = nil
        isBackgroundDrainScheduled = false

        await performBackgroundDisconnect(expectedEpoch: epoch)
    }

    // MARK: - Internal Drain & Reconnect Mechanics

    private func scheduleBackgroundDrain() {
        guard store.isHubConfigured else {
            phase = .unpaired
            return
        }

        transitionEpoch &+= 1
        let epoch = transitionEpoch

        backgroundDrainTask?.cancel()
        backgroundDrainTask = nil
        isBackgroundDrainScheduled = true

        endBackgroundTaskAssertionIfNeeded()
        activeBackgroundTaskToken = backgroundTaskAsserter?.beginBackgroundTask(
            name: "dev.koto.ios.hub-background-drain"
        ) { [weak self] in
            await self?.handleBackgroundTaskExpired()
        }

        backgroundDrainTask = Task { @MainActor [weak self] in
            guard let self else { return }
            let inFlightCount = await self.store.hubInFlightRequestCount()
            guard !Task.isCancelled, self.transitionEpoch == epoch, self.scenePhase == .background else {
                return
            }
            self.phase = .drainingForBackground(inFlightCount: inFlightCount)

            if inFlightCount > 0 {
                // Bound waiting for in-flight RPCs by the 10s max grace interval:
                // disconnect immediately as soon as either all RPCs drain OR the 10s deadline fires.
                let store = self.store
                let clock = self.clock
                let graceInterval = self.drainGraceInterval
                await withTaskGroup(of: Void.self) { group in
                    group.addTask {
                        await store.waitForHubInFlightRequestsToDrain()
                    }
                    group.addTask {
                        try? await clock.sleep(for: graceInterval)
                    }
                    _ = await group.next()
                    group.cancelAll()
                }
            }

            guard !Task.isCancelled, self.transitionEpoch == epoch, self.scenePhase == .background else {
                return
            }

            await self.performBackgroundDisconnect(expectedEpoch: epoch)
        }
    }

    private func performBackgroundDisconnect(expectedEpoch: UInt64) async {
        isBackgroundDrainScheduled = false
        backgroundDrainTask = nil

        pendingDisconnectCount += 1
        let transition = enqueueHubTransition(expectedEpoch: expectedEpoch, onExit: { [weak self] in
            guard let self else { return }
            self.pendingDisconnectCount = max(0, self.pendingDisconnectCount - 1)
        }) { [weak self] in
            guard let self else { return }
            await self.store.disconnectHubForBackground()
            if self.transitionEpoch == expectedEpoch && self.scenePhase == .background {
                self.backgroundDisconnectCount += 1
                self.phase = .suspendedInBackground
            }
            self.endBackgroundTaskAssertionIfNeeded()
        }

        await transition.value
    }

    private func cancelBackgroundDrain() {
        transitionEpoch &+= 1
        backgroundDrainTask?.cancel()
        backgroundDrainTask = nil
        isBackgroundDrainScheduled = false
        endBackgroundTaskAssertionIfNeeded()
    }

    private func endBackgroundTaskAssertionIfNeeded() {
        if let token = activeBackgroundTaskToken {
            activeBackgroundTaskToken = nil
            backgroundTaskAsserter?.endBackgroundTask(token)
        }
    }

    private func triggerImmediateReconnect(reason: MobileReconnectReason) {
        guard store.isHubConfigured, scenePhase == .active else { return }
        if case .incompatible = store.hubConnectionState { return }
        if case .unauthorized = store.hubConnectionState { return }

        transitionEpoch &+= 1
        let epoch = transitionEpoch

        lastReconnectReason = reason
        reconnectTriggerCount += 1
        phase = .foregroundConnecting

        _ = enqueueHubTransition(expectedEpoch: epoch) { [weak self] in
            guard let self else { return }
            await self.store.reconnectHubImmediately()
            guard self.transitionEpoch == epoch, self.scenePhase == .active else { return }
            if self.store.isHubConnected {
                self.phase = .foregroundConnected
            }
        }
    }

    /// Serializes Hub disconnect (`stop`) and reconnect (`restart`) transitions on `@MainActor`
    /// so returning to `.active` mid-disconnect NEVER races `hubRouter.stop()` against `hubRouter.restart()`.
    private func enqueueHubTransition(
        expectedEpoch: UInt64,
        onExit: (@MainActor () -> Void)? = nil,
        operation: @escaping @MainActor () async -> Void
    ) -> Task<Void, Never> {
        let previous = activeTransitionTask
        let next = Task { @MainActor [weak self] in
            defer { onExit?() }
            if let previous {
                await previous.value
            }
            guard let self, self.transitionEpoch == expectedEpoch else {
                return
            }
            await operation()
        }
        activeTransitionTask = next
        return next
    }

    private func startObservingStoreConnectionState() {
        guard isStarted else { return }
        withObservationTracking {
            _ = store.hubConnectionState
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.isStarted else { return }
                self.syncPhaseWithStoreConnectionState()
                self.startObservingStoreConnectionState()
            }
        }
    }

    private func syncPhaseWithStoreConnectionState() {
        guard store.isHubConfigured else {
            phase = .unpaired
            return
        }
        guard scenePhase == .active, !isDisconnectInFlight else { return }
        if networkPath?.isSatisfied == false {
            phase = .foregroundOffline
            return
        }
        if store.isHubConnected {
            phase = .foregroundConnected
        } else if case .connecting = store.hubConnectionState {
            phase = .foregroundConnecting
        }
    }
}
