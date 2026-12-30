import Foundation
import KotoProtocol
import Network
import Observation
import OSLog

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

/// Keep the socket while iOS allows execution. A foreground status request
/// verifies both transport liveness and the directory cursor after suspension.
@MainActor
@Observable
public final class MobileConnectionLifecycleController {
    private static let log = Logger(subsystem: "dev.koto.ios", category: "HubRecovery")
    public let store: KotoStore
    @ObservationIgnored public var onRecoveryChange: ((Bool) -> Void)?
    public private(set) var isRecovering = false

    public private(set) var scenePhase: MobileScenePhase = .active
    public private(set) var phase: MobileConnectionLifecyclePhase = .idle
    public private(set) var networkPath: NetworkPathSnapshot?
    public private(set) var lastReconnectReason: MobileReconnectReason?
    public private(set) var reconnectTriggerCount: Int = 0

    @ObservationIgnored private let networkMonitor: any NetworkPathMonitoring
    @ObservationIgnored private var isStarted: Bool = false
    @ObservationIgnored private var networkMonitorTask: Task<Void, Never>?
    @ObservationIgnored private var activeTransitionTask: Task<Void, Never>?
    @ObservationIgnored private var probe: Task<Void, Never>?
    @ObservationIgnored private var awaitingForeground = false

    public init(
        store: KotoStore,
        networkMonitor: any NetworkPathMonitoring = NWPathMonitorAdapter()
    ) {
        self.store = store
        self.networkMonitor = networkMonitor
        self.phase = store.isHubConfigured ? .idle : .unpaired
        store.onDirectorySyncChange = { [weak self] in self?.updateRecovery() }
    }

    private func updateRecovery() {
        let recovering = store.isHubConfigured && (awaitingForeground || probe != nil || activeTransitionTask != nil || store.isSyncingDirectory)
        guard recovering != isRecovering else { return }
        isRecovering = recovering
        onRecoveryChange?(recovering)
    }

    private func cancelProbe() {
        probe?.cancel()
        probe = nil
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
        networkMonitorTask?.cancel()
        networkMonitorTask = nil
        networkMonitor.stop()

        cancelProbe()
        awaitingForeground = false
        updateRecovery()
        if let pending = activeTransitionTask {
            await pending.value
        }
        activeTransitionTask = nil

        await store.stop()
        await store.hubRouter?.setBackgrounded(false)
        phase = store.isHubConfigured ? .idle : .unpaired
    }

    /// Notifies the controller when the user completes Hub pairing or unpairing at runtime.
    public func handlePairingStateChanged() {
        if !store.isHubConfigured {
            cancelProbe()
            awaitingForeground = false
            updateRecovery()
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
        scenePhase = newPhase
        if newPhase != .inactive, let router = store.hubRouter {
            Task { await router.setBackgrounded(newPhase == .background) }
        }
        switch newPhase {
        case .background:
            cancelProbe()
            awaitingForeground = true
            phase = store.isHubConfigured ? .suspendedInBackground : .unpaired
            updateRecovery()
        case .inactive:
            break
        case .active:
            let returning = awaitingForeground
            awaitingForeground = false
            defer { updateRecovery() }
            guard store.isHubConfigured else { phase = .unpaired; return }
            guard networkPath?.isSatisfied != false else { phase = .foregroundOffline; return }
            if !store.isHubConnected {
                triggerImmediateReconnect(reason: .foregroundActivated)
            } else if returning {
                verifyConnection(reason: .foregroundActivated)
            } else {
                phase = .foregroundConnected
            }
        }
    }

    /// Directly handles a `NetworkPathSnapshot` update (also invoked by the `NWPathMonitor` stream).
    public func handleNetworkPathChange(_ newPath: NetworkPathSnapshot) {
        let previousPath = networkPath
        networkPath = newPath
        if let previousPath, previousPath != newPath, let router = store.hubRouter {
            Task { await router.networkChanged() }
        }

        guard store.isHubConfigured else {
            phase = .unpaired
            return
        }

        // A path change while inactive is checked on the next activation.
        guard scenePhase == .active else {
            if previousPath != newPath { awaitingForeground = true }
            return
        }

        guard newPath.isSatisfied else {
            cancelProbe()
            updateRecovery()
            phase = .foregroundOffline
            return
        }

        if let previousPath {
            if !previousPath.isSatisfied {
                // Offline -> Online transition: reconnect immediately without backoff delay.
                verifyConnection(reason: .networkRestored)
                return
            }

            let interfaceSwitched = previousPath.primaryInterface != newPath.primaryInterface
                || previousPath.availableInterfaces != newPath.availableInterfaces
            if interfaceSwitched {
                // Wi-Fi <-> Cellular interface switch: verify the existing socket before replacing it.
                verifyConnection(reason: .networkInterfaceChanged)
                return
            }
        }

        // First network observation after start(): if we already kicked off initial connect
        // (`phase == .foregroundConnecting`), avoid double-restarting the in-flight handshake.
        if previousPath == nil && phase == .foregroundConnecting {
            return
        }

        // Network is satisfied with no interface change: reconnect if currently disconnected/backing off.
        if !store.isHubConnected {
            switch store.hubConnectionState {
            case .disconnected, .reconnecting:
                verifyConnection(reason: .networkRestored)
            case .connecting:
                phase = .foregroundConnecting
            case .connected:
                phase = .foregroundConnected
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

    private func verifyConnection(reason: MobileReconnectReason) {
        guard store.isHubConnected, let router = store.hubRouter else {
            triggerImmediateReconnect(reason: reason)
            return
        }
        cancelProbe()
        probe = Task { @MainActor [weak self] in
            var result: KotoHubStatusResult?
            for _ in 0..<2 {
                result = try? await router.sendRequest(method: "hub.status", timeout: .milliseconds(850))
                if result != nil || Task.isCancelled || self?.store.isHubConnected != true { break }
            }
            guard let self, !Task.isCancelled else { return }
            // A response can overtake the main-actor consumer of queued events.
            // iOS subscribes to the entire directory, without Machine exclusions.
            if let hub = result?.hub, hub.epochId == self.store.hubEpochId {
                // Measure inactivity, not total replay time. Repair a stalled
                // directory subscription on the live socket before redialing.
                var cursor = self.store.lastHubSeq
                var repaired = false
                var deadline = ContinuousClock.now + .seconds(1)
                while cursor < hub.hubSeq && self.store.isHubConnected && self.store.hubEpochId == hub.epochId {
                    do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
                    guard !Task.isCancelled else { return }
                    if self.store.lastHubSeq > cursor {
                        cursor = self.store.lastHubSeq
                        deadline = .now + .seconds(repaired ? 5 : 1)
                    } else if ContinuousClock.now >= deadline {
                        guard !repaired else { break }
                        Self.log.notice("Directory stalled, resubscribing on existing socket")
                        self.store.triggerHubResubscribeWithUpdatedExclusions()
                        repaired = true
                        deadline = .now + .seconds(5)
                    }
                }
                if self.store.isHubConnected && self.store.hubEpochId == hub.epochId && self.store.lastHubSeq >= hub.hubSeq {
                    Self.log.info("Reused healthy Hub connection")
                    self.probe = nil
                    self.phase = .foregroundConnected
                    self.updateRecovery()
                    return
                }
            }
            guard !Task.isCancelled else { return }
            let failure = result == nil ? "status failed" :
                (result?.hub.epochId != self.store.hubEpochId ? "epoch changed" : "directory unavailable")
            Self.log.notice("Hub verification failed: \(failure, privacy: .public)")
            self.probe = nil
            if self.scenePhase == .inactive {
                self.awaitingForeground = true
            } else {
                self.triggerImmediateReconnect(reason: reason)
            }
            self.updateRecovery()
        }
        updateRecovery()
    }

    private func triggerImmediateReconnect(reason: MobileReconnectReason) {
        guard store.isHubConfigured, scenePhase == .active else { return }
        if case .incompatible = store.hubConnectionState { return }
        if case .unauthorized = store.hubConnectionState { return }
        cancelProbe()
        guard activeTransitionTask == nil else { return }
        Self.log.notice("Reconnecting Hub: \(String(describing: reason), privacy: .public)")
        lastReconnectReason = reason
        reconnectTriggerCount += 1
        phase = .foregroundConnecting
        activeTransitionTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.activeTransitionTask = nil; self.updateRecovery() }
            guard self.scenePhase == .active else { return }
            await self.store.hubRouter?.setBackgrounded(false)
            guard self.scenePhase == .active else { return }
            await self.store.reconnectHubImmediately()
        }
        updateRecovery()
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
        guard scenePhase == .active else { return }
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
