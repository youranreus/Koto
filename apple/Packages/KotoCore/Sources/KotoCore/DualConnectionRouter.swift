import Foundation
import KotoProtocol

public enum MachineRoute: Sendable, Equatable {
    case localLoopback
    case hubProxy(machineId: String)
}

public enum DualRouterIncomingEvent: Sendable, Equatable {
    case local(RouterIncomingEvent)
    case hub(HubRouterIncomingEvent)
    case localMachineIdResolved(String)
}

/// Dual-route mutually exclusive connection coordinator bridging:
/// - Local Machine loopback (`ConnectionRouter`, macOS zero-RTT fast path)
/// - Self-hosted Hub WSS (`HubConnectionRouter`, macOS + iOS Mind / Task / remote Machines)
///
/// Architectural invariants strictly enforced (ADR-0001 / ADR-0008):
/// 1. Whenever `localMachineId` is known, subscribing to Hub global `events` (and requesting
///    Hub directory snapshots) ALWAYS passes `excludeMachineIds: [localMachineId]` to eliminate
///    dual-route duplicate events.
/// 2. Any operation targeting `localMachineId` (or implicit local Machine) ALWAYS routes to
///    local loopback ONLY. When local loopback disconnects, it fails with `.readOnlyDisconnected`
///    and NEVER silently falls back to Hub.
/// 3. Both local loopback and Hub independently enforce protocol major-version compatibility
///    and stop reconnecting permanently upon `protocol_incompatible`.
public actor DualConnectionRouter {
    public let localRouter: ConnectionRouter?
    public let hubRouter: HubConnectionRouter?

    internal nonisolated let localDiscoveryReader: (any DaemonDiscoveryReader)?
    internal nonisolated let initialResolvedLocalMachineId: String?
    public private(set) var localMachineId: String?

    private var eventSubscribers: [UUID: AsyncStream<DualRouterIncomingEvent>.Continuation] = [:]
    private var localForwardTask: Task<Void, Never>?
    private var hubForwardTask: Task<Void, Never>?

    public init(
        localRouter: ConnectionRouter? = nil,
        hubRouter: HubConnectionRouter? = nil,
        localDiscoveryReader: (any DaemonDiscoveryReader)? = nil,
        initialLocalMachineId: String? = nil
    ) {
        self.localRouter = localRouter
        self.hubRouter = hubRouter
        let resolvedDiscoveryReader = localDiscoveryReader ?? localRouter?.discoveryReader
        self.localDiscoveryReader = resolvedDiscoveryReader
        let resolvedInitialLocalMachineId: String?
        if let normalized = Self.normalizeMachineId(initialLocalMachineId) {
            resolvedInitialLocalMachineId = normalized
        } else if let discovered = try? resolvedDiscoveryReader?.readEndpoint().discovery.machineId,
                  let normalized = Self.normalizeMachineId(discovered) {
            resolvedInitialLocalMachineId = normalized
        } else {
            resolvedInitialLocalMachineId = nil
        }
        self.initialResolvedLocalMachineId = resolvedInitialLocalMachineId
        self.localMachineId = resolvedInitialLocalMachineId
    }

    public func localState() async -> ConnectionRouterState {
        guard let localRouter else { return .disconnected }
        return await localRouter.state
    }

    public func hubState() async -> HubConnectionState {
        guard let hubRouter else { return .unconfigured }
        return await hubRouter.state
    }

    public func setKnownLocalMachineId(_ machineId: String?) {
        guard let normalized = Self.normalizeMachineId(machineId) else { return }
        if localMachineId != normalized {
            localMachineId = normalized
            broadcast(.localMachineIdResolved(normalized))
        }
    }

    public func effectiveLocalMachineId() -> String? {
        if let localMachineId {
            return localMachineId
        }
        if let discovered = try? localDiscoveryReader?.readEndpoint().discovery.machineId,
           let normalized = Self.normalizeMachineId(discovered) {
            self.localMachineId = normalized
            broadcast(.localMachineIdResolved(normalized))
            return normalized
        }
        return nil
    }

    /// Always returns an exclusion list containing `localMachineId` whenever known,
    /// enforcing ADR-0001 dual-route mutual exclusion on Hub subscriptions.
    public func effectiveHubExcludeMachineIds(extra: [String] = []) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        if let localId = effectiveLocalMachineId(), seen.insert(localId).inserted {
            result.append(localId)
        }
        for raw in extra {
            if let normalized = Self.normalizeMachineId(raw), seen.insert(normalized).inserted {
                result.append(normalized)
            }
        }
        return result
    }

    public func resolveRoute(forMachineId targetMachineId: String?) throws -> MachineRoute {
        let normalizedTarget = Self.normalizeMachineId(targetMachineId)
        guard let normalizedTarget else {
            guard localRouter != nil else {
                throw KotoCoreError.wire(
                    KotoError(
                        code: .invalidRequest,
                        message: "Target machineId is required when no local loopback Machine is configured",
                        retryable: false
                    )
                )
            }
            return .localLoopback
        }

        if let localId = effectiveLocalMachineId(), localId == normalizedTarget {
            // ADR-0001: Local Machine ALWAYS routes via local loopback, NEVER Hub.
            return .localLoopback
        }
        return .hubProxy(machineId: normalizedTarget)
    }

    public func events() -> AsyncStream<DualRouterIncomingEvent> {
        let id = UUID()
        return AsyncStream { continuation in
            self.eventSubscribers[id] = continuation
            self.ensureForwardingTasksStarted()
            continuation.onTermination = { [weak self] _ in
                Task { await self?.removeEventSubscriber(id) }
            }
        }
    }

    public func start(
        initialLocalEpochId: String? = nil,
        initialHubEpochId: String? = nil
    ) async {
        ensureForwardingTasksStarted()
        if let localRouter {
            await localRouter.start(initialEpochId: initialLocalEpochId)
        }
        if let hubRouter {
            await hubRouter.start(initialEpochId: initialHubEpochId)
        }
    }

    public func startLocal(initialEpochId: String? = nil) async {
        ensureForwardingTasksStarted()
        if let localRouter {
            await localRouter.start(initialEpochId: initialEpochId)
        }
    }

    public func startHub(initialEpochId: String? = nil) async {
        ensureForwardingTasksStarted()
        if let hubRouter {
            await hubRouter.start(initialEpochId: initialEpochId)
        }
    }

    public func restartHub(initialEpochId: String? = nil) async {
        ensureForwardingTasksStarted()
        if let hubRouter {
            await hubRouter.restart(initialEpochId: initialEpochId)
        }
    }

    public func stopHub(preserveTerminalError: Bool = false) async {
        if let hubRouter {
            await hubRouter.stop(preserveTerminalError: preserveTerminalError)
        }
    }

    public func stop() async {
        localForwardTask?.cancel()
        localForwardTask = nil
        hubForwardTask?.cancel()
        hubForwardTask = nil
        if let localRouter {
            await localRouter.stop()
        }
        if let hubRouter {
            await hubRouter.stop()
        }
    }

    // MARK: - Hub Subscriptions (Strictly Enforcing excludeMachineIds)

    public func subscribeHubEvents(
        afterSeq: Int? = nil,
        epochId: String? = nil,
        extraExcludeMachineIds: [String] = [],
        timeout: Duration? = nil
    ) async throws -> HubSubscribeEventsOutcome {
        guard let hubRouter else {
            throw KotoCoreError.hubNotConfigured("HubConnectionRouter is not configured")
        }
        let excludes = effectiveHubExcludeMachineIds(extra: extraExcludeMachineIds)
        return try await hubRouter.subscribeEvents(
            afterSeq: afterSeq,
            epochId: epochId,
            excludeMachineIds: excludes.isEmpty ? nil : excludes,
            timeout: timeout
        )
    }

    public func fetchHubDirectorySnapshot(
        extraExcludeMachineIds: [String] = []
    ) async throws -> KotoHubDirectorySnapshot {
        guard let hubRouter else {
            throw KotoCoreError.hubNotConfigured("HubConnectionRouter is not configured")
        }
        let excludes = effectiveHubExcludeMachineIds(extra: extraExcludeMachineIds)
        return try await hubRouter.fetchHubDirectorySnapshot(
            excludeMachineIds: excludes.isEmpty ? nil : excludes
        )
    }

    // MARK: - Mutually Exclusive Machine RPC Routing

    public func sendMachineRequest<Result: Decodable & Sendable>(
        targetMachineId: String?,
        method: String,
        clientActionId: String? = nil,
        timeout: Duration? = nil
    ) async throws -> Result {
        let route = try resolveRoute(forMachineId: targetMachineId)
        switch route {
        case .localLoopback:
            guard let localRouter, await localRouter.state.isConnected else {
                // ADR-0001: Local loopback disconnected -> NEVER fall back to Hub!
                throw KotoCoreError.readOnlyDisconnected
            }
            return try await localRouter.sendRequest(
                method: method,
                clientActionId: clientActionId,
                timeout: timeout
            )
        case .hubProxy(let remoteMachineId):
            guard let hubRouter, await hubRouter.state.isConnected else {
                throw KotoCoreError.readOnlyDisconnected
            }
            return try await hubRouter.proxyMachineRawRequest(
                machineId: remoteMachineId,
                method: method,
                params: nil,
                clientActionId: clientActionId,
                timeout: timeout
            )
        }
    }

    public func sendMachineRequest<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        targetMachineId: String?,
        method: String,
        params: Params,
        clientActionId: String? = nil,
        timeout: Duration? = nil
    ) async throws -> Result {
        let encodedParams = try KotoJSONCodec.encodeToObject(params)
        let route = try resolveRoute(forMachineId: targetMachineId)
        switch route {
        case .localLoopback:
            guard let localRouter, await localRouter.state.isConnected else {
                // ADR-0001: Local loopback disconnected -> NEVER fall back to Hub!
                throw KotoCoreError.readOnlyDisconnected
            }
            return try await localRouter.sendRawRequest(
                method: method,
                params: encodedParams,
                clientActionId: clientActionId,
                timeout: timeout
            )
        case .hubProxy(let remoteMachineId):
            guard let hubRouter, await hubRouter.state.isConnected else {
                throw KotoCoreError.readOnlyDisconnected
            }
            return try await hubRouter.proxyMachineRawRequest(
                machineId: remoteMachineId,
                method: method,
                params: encodedParams,
                clientActionId: clientActionId,
                timeout: timeout
            )
        }
    }

    // MARK: - Internal Event Forwarding

    private func ensureForwardingTasksStarted() {
        if let localRouter, localForwardTask == nil {
            localForwardTask = Task { [weak self] in
                let stream = await localRouter.events()
                for await incoming in stream {
                    guard let self, !Task.isCancelled else { break }
                    await self.handleLocalIncoming(incoming)
                }
            }
        }
        if let hubRouter, hubForwardTask == nil {
            hubForwardTask = Task { [weak self] in
                let stream = await hubRouter.events()
                for await incoming in stream {
                    guard let self, !Task.isCancelled else { break }
                    await self.handleHubIncoming(incoming)
                }
            }
        }
    }

    private func handleLocalIncoming(_ event: RouterIncomingEvent) {
        if case .stateChanged(.connected(let info)) = event {
            setKnownLocalMachineId(info.machineId)
        }
        broadcast(.local(event))
    }

    private func handleHubIncoming(_ event: HubRouterIncomingEvent) {
        broadcast(.hub(event))
    }

    private func broadcast(_ event: DualRouterIncomingEvent) {
        for (_, continuation) in eventSubscribers {
            continuation.yield(event)
        }
    }

    private func removeEventSubscriber(_ id: UUID) {
        eventSubscribers.removeValue(forKey: id)
    }

    private static func normalizeMachineId(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }
}
