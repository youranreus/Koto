import Foundation
import KotoProtocol

public struct ConnectedMachineInfo: Sendable, Equatable {
    public let machineId: String
    public let ownerId: String
    public let epochId: String
    public let protocolVersion: Int
    public let peerRole: KotoProtocolRole
    public let negotiatedCapabilities: [String]
    public let heartbeatIntervalMs: Int?

    public init(
        machineId: String,
        ownerId: String,
        epochId: String,
        protocolVersion: Int,
        peerRole: KotoProtocolRole,
        negotiatedCapabilities: [String],
        heartbeatIntervalMs: Int? = nil
    ) {
        self.machineId = machineId
        self.ownerId = ownerId
        self.epochId = epochId
        self.protocolVersion = protocolVersion
        self.peerRole = peerRole
        self.negotiatedCapabilities = negotiatedCapabilities
        self.heartbeatIntervalMs = heartbeatIntervalMs
    }
}

public enum ConnectionRouterState: Sendable, Equatable {
    case disconnected
    case connecting(attempt: Int)
    case connected(ConnectedMachineInfo)
    case reconnecting(attempt: Int, nextRetryIn: Duration, lastError: String?)
    case incompatible(KotoError)

    public var isConnected: Bool {
        if case .connected = self {
            return true
        }
        return false
    }

    public var connectedInfo: ConnectedMachineInfo? {
        if case .connected(let info) = self {
            return info
        }
        return nil
    }
}

public enum RouterIncomingEvent: Sendable, Equatable {
    case stateChanged(ConnectionRouterState)
    case event(KotoEventFrame)
    case ephemeral(KotoEphemeralFrame)
    case binary(Data)
}

public enum PtyStreamEvent: Sendable, Equatable {
    case data(Data)
    case exited(KotoPtyExitedPayload)
    case closed(KotoError?)
}

public enum SubscribeEventsOutcome: Sendable, Equatable {
    case subscribed(KotoMachineSubscribeAckResult)
    case resyncRequired(KotoResyncRequiredPayload)
}

public enum SubscribeSessionOutcome: Sendable, Equatable {
    case subscribed(KotoSessionSubscribeAckResult)
    case resyncRequired(KotoSessionResyncRequiredPayload)
}

public struct ConnectionRouterConfiguration: Sendable, Equatable {
    public let protocolVersion: Int
    public let capabilities: [String]
    public let deviceId: String?
    public let handshakeTimeout: Duration
    public let defaultRPCTimeout: Duration
    public let worktreeRPCTimeout: Duration
    public let backoffPolicy: ReconnectBackoffPolicy

    public init(
        protocolVersion: Int = KotoProtocolMetadata.protocolVersion,
        capabilities: [String] = [
            "stream-mux",
            "local-loopback",
            "projects",
            "worktrees",
            "sessions",
            "acp",
            "codex",
            "claude",
            "harness-catalog",
            "handoff",
            "runtime-requests",
            "git-diff",
            "git-commit-push",
            "quick-scripts",
            "metrics",
            "pty",
            "attachments",
        ],
        deviceId: String? = nil,
        handshakeTimeout: Duration = .seconds(10),
        defaultRPCTimeout: Duration = .seconds(15),
        worktreeRPCTimeout: Duration = .seconds(60),
        backoffPolicy: ReconnectBackoffPolicy = ReconnectBackoffPolicy()
    ) {
        self.protocolVersion = protocolVersion
        self.capabilities = capabilities
        self.deviceId = deviceId
        self.handshakeTimeout = handshakeTimeout
        self.defaultRPCTimeout = defaultRPCTimeout
        self.worktreeRPCTimeout = worktreeRPCTimeout
        self.backoffPolicy = backoffPolicy
    }
}

/// Local loopback `ConnectionRouter` for connecting macOS Client to local `koto-machine`.
///
/// Architectural invariants enforced:
/// - Reads `~/.koto/userdata/daemon.json` on every connect/reconnect attempt to pick up rotated ports & tokens.
/// - Connects strictly to `ws://127.0.0.1:<port>/...` with `Authorization: Bearer <loopbackToken>`.
/// - NEVER falls back to Hub when local loopback is disconnected.
/// - Stops reconnecting permanently on `protocol_incompatible` and surfaces the error.
public actor ConnectionRouter {
    public private(set) var state: ConnectionRouterState = .disconnected

    internal nonisolated let discoveryReader: any DaemonDiscoveryReader
    private let dialer: any LoopbackWebSocketDialer
    private let configuration: ConnectionRouterConfiguration
    private let randomUnit: @Sendable () -> Double

    private var activeConnection: (any LoopbackWebSocketConnection)?
    private var lastKnownEpochId: String?
    private var isStopped: Bool = true
    private var loopTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var nextFrameId: UInt64 = 0

    private static let maxPendingPtyEventsPerStream = 256
    private static let maxPendingPtyBytesPerStream = 256 * 1024
    private static let maxPendingPtyStreams = 64

    private var pendingResponses: [String: CheckedContinuation<KotoResFrame, Error>] = [:]
    private var eventSubscribers: [UUID: AsyncStream<RouterIncomingEvent>.Continuation] = [:]
    private var ptySubscribers: [String: [UUID: AsyncStream<PtyStreamEvent>.Continuation]] = [:]
    private var pendingPtyEvents: [String: [PtyStreamEvent]] = [:]
    private var pendingPtyBufferedBytes: [String: Int] = [:]
    private var ptyUncreditedBytes: [String: UInt32] = [:]

    public init(
        discoveryReader: any DaemonDiscoveryReader = FileDaemonDiscoveryReader(),
        dialer: any LoopbackWebSocketDialer = URLSessionLoopbackDialer(),
        configuration: ConnectionRouterConfiguration = ConnectionRouterConfiguration(),
        randomUnit: @escaping @Sendable () -> Double = { Double.random(in: 0.0...1.0) }
    ) {
        self.discoveryReader = discoveryReader
        self.dialer = dialer
        self.configuration = configuration
        self.randomUnit = randomUnit
    }

    public func events() -> AsyncStream<RouterIncomingEvent> {
        let id = UUID()
        return AsyncStream { continuation in
            self.eventSubscribers[id] = continuation
            continuation.yield(.stateChanged(self.state))
            continuation.onTermination = { [weak self] _ in
                Task { await self?.removeEventSubscriber(id) }
            }
        }
    }

    public func start(initialEpochId: String? = nil) {
        if let initialEpochId {
            self.lastKnownEpochId = initialEpochId
        }
        guard isStopped else { return }
        isStopped = false
        loopTask = Task { [weak self] in
            await self?.runConnectionLoop()
        }
    }

    public func stop() async {
        isStopped = true
        loopTask?.cancel()
        loopTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil

        if let connection = activeConnection {
            activeConnection = nil
            await connection.close(code: 1000, reason: "client_stopped")
        }
        failAllPendingResponses(with: KotoCoreError.transportClosed("ConnectionRouter stopped"))
        closeAllPtyStreams(
            with: KotoError(
                code: .machineDisconnected,
                message: "ConnectionRouter stopped",
                retryable: true
            )
        )
        if case .incompatible = state {
            // Preserve terminal incompatibility error until explicitly restarted
        } else {
            transitionState(.disconnected)
        }
    }

    // MARK: - StreamMux Subscriptions

    public func subscribeEvents(
        afterSeq: Int? = nil,
        epochId: String? = nil,
        excludeMachineIds: [String]? = nil,
        timeout: Duration? = nil
    ) async throws -> SubscribeEventsOutcome {
        let id = makeFrameId(prefix: "sub")
        let subFrame = KotoSubFrame(
            id: id,
            channel: "events",
            afterSeq: afterSeq,
            epochId: epochId,
            excludeMachineIds: excludeMachineIds
        )
        let response = try await sendFrameAndAwaitResponse(
            id: id,
            wireFrame: .sub(subFrame),
            timeout: timeout ?? configuration.defaultRPCTimeout
        )
        if response.ok {
            guard let result = response.result else {
                throw KotoCoreError.decodingFailed("Missing result in events subscribe ack")
            }
            let ack = try KotoJSONCodec.decode(KotoMachineSubscribeAckResult.self, from: result)
            return .subscribed(ack)
        }
        guard let error = response.error else {
            throw KotoCoreError.decodingFailed("Missing error in failed events subscribe response")
        }
        if error.code == .resyncRequired, let details = error.details {
            let payload = try KotoJSONCodec.decode(KotoResyncRequiredPayload.self, from: details)
            return .resyncRequired(payload)
        }
        throw KotoCoreError.wire(error)
    }

    public func subscribeSession(
        sessionId: String,
        afterSeq: Int? = nil,
        epochId: String? = nil,
        timeout: Duration? = nil
    ) async throws -> SubscribeSessionOutcome {
        let id = makeFrameId(prefix: "sub")
        let subFrame = KotoSubFrame(
            id: id,
            channel: "session:\(sessionId)",
            afterSeq: afterSeq,
            epochId: epochId
        )
        let response = try await sendFrameAndAwaitResponse(
            id: id,
            wireFrame: .sub(subFrame),
            timeout: timeout ?? configuration.defaultRPCTimeout
        )
        if response.ok {
            guard let result = response.result else {
                throw KotoCoreError.decodingFailed("Missing result in session subscribe ack")
            }
            let ack = try KotoJSONCodec.decode(KotoSessionSubscribeAckResult.self, from: result)
            return .subscribed(ack)
        }
        guard let error = response.error else {
            throw KotoCoreError.decodingFailed("Missing error in failed session subscribe response")
        }
        if error.code == .resyncRequired, let details = error.details {
            let payload = try KotoJSONCodec.decode(KotoSessionResyncRequiredPayload.self, from: details)
            return .resyncRequired(payload)
        }
        throw KotoCoreError.wire(error)
    }

    public func unsubscribe(channel: String) async throws {
        guard let connection = activeConnection else {
            throw KotoCoreError.readOnlyDisconnected
        }
        let unsub = KotoUnsubFrame(id: makeFrameId(prefix: "unsub"), channel: channel)
        try await sendWireFrame(.unsub(unsub), over: connection)
    }

    // MARK: - StreamMux Control RPCs

    public func sendRawRequest<Result: Decodable & Sendable>(
        method: String,
        params: [String: KotoJSONValue]? = nil,
        clientActionId: String? = nil,
        channel: String = "control",
        timeout: Duration? = nil
    ) async throws -> Result {
        let id = makeFrameId(prefix: "req")
        let reqFrame = KotoReqFrame(
            id: id,
            method: method,
            params: params,
            clientActionId: clientActionId,
            channel: channel
        )
        let response = try await sendFrameAndAwaitResponse(
            id: id,
            wireFrame: .req(reqFrame),
            timeout: timeout ?? configuration.defaultRPCTimeout
        )
        if response.ok {
            guard let result = response.result else {
                throw KotoCoreError.decodingFailed("Missing result for RPC \(method)")
            }
            return try KotoJSONCodec.decode(Result.self, from: result)
        }
        if let error = response.error {
            throw KotoCoreError.wire(error)
        }
        throw KotoCoreError.decodingFailed("Missing error for failed RPC \(method)")
    }

    public func sendRequest<Result: Decodable & Sendable>(
        method: String,
        clientActionId: String? = nil,
        channel: String = "control",
        timeout: Duration? = nil
    ) async throws -> Result {
        try await sendRawRequest(
            method: method,
            params: nil,
            clientActionId: clientActionId,
            channel: channel,
            timeout: timeout
        )
    }

    public func sendRequest<Params: Encodable, Result: Decodable & Sendable>(
        method: String,
        params: Params,
        clientActionId: String? = nil,
        channel: String = "control",
        timeout: Duration? = nil
    ) async throws -> Result {
        let encodedParams = try KotoJSONCodec.encodeToObject(params)
        return try await sendRawRequest(
            method: method,
            params: encodedParams,
            clientActionId: clientActionId,
            channel: channel,
            timeout: timeout
        )
    }

    // MARK: - Typed Machine & Session RPC Convenience Methods

    public func fetchMachineStatus() async throws -> KotoMachineStatusResult {
        try await sendRequest(method: "machine.status")
    }

    public func enrollLocalMachine(
        _ params: KotoMachineEnrollParams
    ) async throws -> KotoMachineEnrollResult {
        try await sendRequest(method: "machine.enroll", params: params)
    }

    public func requestLocalMachineShutdown(
        _ params: KotoMachineShutdownParams = KotoMachineShutdownParams()
    ) async throws -> KotoMachineShutdownResult {
        try await sendRequest(method: "machine.shutdown", params: params)
    }

    public func fetchMachineConfig() async throws -> KotoMachineConfigGetResult {
        try await sendRequest(method: "machine.config.get")
    }

    public func updateMachineConfig(
        _ params: KotoMachineConfigUpdateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMachineConfigUpdateResult {
        try await sendRequest(method: "machine.config.update", params: params, clientActionId: clientActionId)
    }

    public func fetchDirectorySnapshot() async throws -> KotoMachineDirectorySnapshot {
        try await sendRequest(method: "machine.directory.snapshot")
    }

    public func fetchHarnessCatalog(
        _ params: KotoHarnessCatalogGetParams = KotoHarnessCatalogGetParams()
    ) async throws -> KotoHarnessCatalogGetResult {
        try await sendRequest(method: "harness.catalog.get", params: params)
    }

    public func refreshHarnessCatalog(
        _ params: KotoHarnessCatalogRefreshParams = KotoHarnessCatalogRefreshParams()
    ) async throws -> KotoHarnessCatalogRefreshResult {
        try await sendRequest(
            method: "harness.catalog.refresh",
            params: params,
            timeout: .seconds(30)
        )
    }

    public func listProjects() async throws -> KotoProjectListResult {
        try await sendRequest(method: "project.list")
    }

    public func registerProject(
        _ params: KotoProjectRegisterParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectRegisterResult {
        try await sendRequest(method: "project.register", params: params, clientActionId: clientActionId)
    }

    public func updateProject(
        _ params: KotoProjectUpdateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectUpdateResult {
        try await sendRequest(method: "project.update", params: params, clientActionId: clientActionId)
    }

    public func removeProject(
        _ params: KotoProjectRemoveParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectRemoveResult {
        try await sendRequest(method: "project.remove", params: params, clientActionId: clientActionId)
    }

    public func listProjectBranches(
        _ params: KotoProjectBranchesListParams
    ) async throws -> KotoProjectBranchesListResult {
        try await sendRequest(method: "project.branches.list", params: params)
    }

    public func listWorktrees(
        _ params: KotoWorktreeListParams = KotoWorktreeListParams()
    ) async throws -> KotoWorktreeListResult {
        try await sendRequest(method: "worktree.list", params: params)
    }

    public func createWorktree(
        _ params: KotoWorktreeCreateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoWorktreeCreateResult {
        try await sendRequest(
            method: "worktree.create",
            params: params,
            clientActionId: clientActionId,
            timeout: configuration.worktreeRPCTimeout
        )
    }

    public func removeWorktree(
        _ params: KotoWorktreeRemoveParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoWorktreeRemoveResult {
        try await sendRequest(method: "worktree.remove", params: params, clientActionId: clientActionId)
    }

    public func createSession(
        _ params: KotoSessionCreateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionCreateResult {
        let timeout: Duration? = params.createWorktree != nil ? configuration.worktreeRPCTimeout : nil
        return try await sendRequest(
            method: "session.create",
            params: params,
            clientActionId: clientActionId,
            timeout: timeout
        )
    }

    public func handoffSession(
        _ params: KotoSessionHandoffParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionHandoffResult {
        let timeout: Duration? = params.createWorktree != nil ? configuration.worktreeRPCTimeout : nil
        return try await sendRequest(
            method: "session.handoff",
            params: params,
            clientActionId: clientActionId,
            timeout: timeout
        )
    }

    public func listSessions(_ params: KotoSessionListParams = KotoSessionListParams()) async throws -> KotoSessionListResult {
        try await sendRequest(method: "session.list", params: params)
    }

    public func getSession(_ params: KotoSessionGetParams) async throws -> KotoSessionGetResult {
        try await sendRequest(method: "session.get", params: params)
    }

    public func promptSession(
        _ params: KotoSessionPromptParams,
        clientActionId: String
    ) async throws -> KotoSessionPromptResult {
        try await sendRequest(method: "session.prompt", params: params, clientActionId: clientActionId)
    }

    public func cancelSession(
        _ params: KotoSessionCancelParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionCancelResult {
        try await sendRequest(method: "session.cancel", params: params, clientActionId: clientActionId)
    }

    public func fetchSessionSnapshot(sessionId: String) async throws -> KotoSessionSnapshot {
        try await sendRequest(method: "session.snapshot", params: KotoSessionSnapshotParams(sessionId: sessionId))
    }

    public func updateSessionStrategy(
        _ params: KotoSessionStrategyUpdateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionStrategyUpdateResult {
        try await sendRequest(method: "session.strategy.update", params: params, clientActionId: clientActionId)
    }

    public func settleSession(
        _ params: KotoSessionSettleParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionSettleResult {
        try await sendRequest(method: "session.settle", params: params, clientActionId: clientActionId)
    }

    public func reopenSession(
        _ params: KotoSessionReopenParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionReopenResult {
        try await sendRequest(method: "session.reopen", params: params, clientActionId: clientActionId)
    }

    public func renameSession(
        _ params: KotoSessionRenameParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionRenameResult {
        try await sendRequest(method: "session.rename", params: params, clientActionId: clientActionId)
    }

    public func deleteSession(
        _ params: KotoSessionDeleteParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionDeleteResult {
        let timeout: Duration? = params.removeWorktree == true ? configuration.worktreeRPCTimeout : nil
        return try await sendRequest(
            method: "session.delete",
            params: params,
            clientActionId: clientActionId,
            timeout: timeout
        )
    }

    public func listRuntimeRequests(
        _ params: KotoSessionRuntimeRequestListParams = KotoSessionRuntimeRequestListParams()
    ) async throws -> KotoSessionRuntimeRequestListResult {
        try await sendRequest(method: "session.runtime_request.list", params: params)
    }

    public func respondToRuntimeRequest(
        _ params: KotoSessionRuntimeRequestRespondParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionRuntimeRequestRespondResult {
        try await sendRequest(
            method: "session.runtime_request.respond",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func fetchSessionDiffSummary(
        _ params: KotoSessionDiffSummaryParams
    ) async throws -> KotoSessionDiffSummaryResult {
        try await sendRequest(method: "session.diff.summary", params: params)
    }

    public func fetchSessionDiffPatch(
        _ params: KotoSessionDiffPatchParams
    ) async throws -> KotoSessionDiffPatchResult {
        try await sendRequest(method: "session.diff.patch", params: params)
    }

    public func performGitFileAction(
        _ params: KotoSessionGitFileActionParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitFileActionResult {
        try await sendRequest(
            method: "session.git.file_action",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func commitAndPushSession(
        _ params: KotoSessionGitCommitPushParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitCommitPushResult {
        try await sendRequest(
            method: "session.git.commit_push",
            params: params,
            clientActionId: clientActionId,
            timeout: configuration.worktreeRPCTimeout
        )
    }

    public func checkoutSessionBranch(
        _ params: KotoSessionGitCheckoutParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitCheckoutResult {
        try await sendRequest(
            method: "session.git.checkout",
            params: params,
            clientActionId: clientActionId
        )
    }

    // MARK: - Project Custom Quick Scripts RPCs

    public func updateProjectScripts(
        _ params: KotoProjectScriptsUpdateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectScriptsUpdateResult {
        try await sendRequest(
            method: "project.scripts.update",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func runProjectScript(
        _ params: KotoProjectScriptRunParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectScriptRunResult {
        try await sendRequest(
            method: "project.scripts.run",
            params: params,
            clientActionId: clientActionId,
            timeout: .seconds(130)
        )
    }

    // MARK: - On-Demand Machine Performance Metrics RPCs

    public func subscribeMachineMetrics(
        intervalMs: Int? = nil
    ) async throws -> KotoMachineMetricsSubscribeResult {
        try await sendRequest(
            method: "machine.metrics.subscribe",
            params: KotoMachineMetricsSubscribeParams(intervalMs: intervalMs)
        )
    }

    public func unsubscribeMachineMetrics() async throws -> KotoMachineMetricsUnsubscribeResult {
        try await sendRequest(method: "machine.metrics.unsubscribe")
    }

    // MARK: - Local Machine Policy Tightening (ADR-0001 / ADR-0005)

    public func updateMachinePolicy(
        _ params: KotoMachinePolicyUpdateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMachinePolicyUpdateResult {
        try await sendRequest(
            method: "machine.policy.update",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func updateProjectPolicy(
        _ params: KotoProjectPolicyUpdateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectPolicyUpdateResult {
        try await sendRequest(
            method: "project.policy.update",
            params: params,
            clientActionId: clientActionId
        )
    }

    // MARK: - Local Machine Emergency Kill Switch (Panic Stop)

    public func triggerPanicStop(
        _ params: KotoPanicTriggerParams = KotoPanicTriggerParams(),
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoPanicTriggerResult {
        try await sendRequest(
            method: "panic.trigger",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func fetchPanicStatus(
        _ params: KotoPanicStatusParams = KotoPanicStatusParams()
    ) async throws -> KotoPanicStatusResult {
        try await sendRequest(
            method: "panic.status",
            params: params
        )
    }

    public func clearPanicStop(
        _ params: KotoPanicClearParams = KotoPanicClearParams(),
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoPanicClearResult {
        try await sendRequest(
            method: "panic.clear",
            params: params,
            clientActionId: clientActionId
        )
    }

    // MARK: - Local Loopback PTY RPCs & Binary Stream Routing

    public func spawnPty(_ params: KotoPtySpawnParams) async throws -> KotoPtySpawnResult {
        try await sendRequest(method: "pty.spawn", params: params)
    }

    public func resizePty(_ params: KotoPtyResizeParams) async throws -> KotoPtyResizeResult {
        try await sendRequest(method: "pty.resize", params: params)
    }

    public func closePty(_ params: KotoPtyCloseParams) async throws -> KotoPtyCloseResult {
        clearPendingPtyEvents(for: params.ptyId)
        return try await sendRequest(method: "pty.close", params: params)
    }

    public func subscribePty(ptyId: String) -> AsyncStream<PtyStreamEvent> {
        let id = UUID()
        return AsyncStream { continuation in
            let buffered = self.pendingPtyEvents.removeValue(forKey: ptyId) ?? []
            self.pendingPtyBufferedBytes.removeValue(forKey: ptyId)

            var alreadyClosed = false
            for event in buffered {
                continuation.yield(event)
                if case .closed = event {
                    alreadyClosed = true
                }
            }

            if alreadyClosed {
                continuation.finish()
                return
            }

            var map = self.ptySubscribers[ptyId] ?? [:]
            map[id] = continuation
            self.ptySubscribers[ptyId] = map
            continuation.onTermination = { [weak self] _ in
                Task { await self?.removePtySubscriber(ptyId: ptyId, subscriberId: id) }
            }
        }
    }

    public func sendPtyInput(ptyId: String, data: Data) async throws {
        guard let connection = activeConnection else {
            throw KotoCoreError.readOnlyDisconnected
        }
        guard !data.isEmpty else { return }

        let maxChunk = PtyBinaryFrameCodec.defaultMaxChunkBytes
        var offset = data.startIndex
        while offset < data.endIndex {
            let end = data.index(offset, offsetBy: maxChunk, limitedBy: data.endIndex) ?? data.endIndex
            let chunk = Data(data[offset..<end])
            let encoded = try PtyBinaryFrameCodec.encodeData(ptyId: ptyId, payload: chunk)
            try await connection.send(.binary(encoded))
            offset = end
        }
    }

    public func closePtyStream(ptyId: String, error: KotoError? = nil) async {
        if let connection = activeConnection,
           let encoded = try? PtyBinaryFrameCodec.encodeClose(ptyId: ptyId, error: error) {
            try? await connection.send(.binary(encoded))
        }
        finishPtySubscribers(ptyId: ptyId, error: error)
    }

    // MARK: - Internal Connection Loop

    private func runConnectionLoop() async {
        var attempt = 0

        while !isStopped && !Task.isCancelled {
            attempt += 1
            transitionState(.connecting(attempt: attempt))

            var lastErrorDescription: String?

            do {
                let endpoint = try discoveryReader.readEndpoint()
                let headers = [
                    "Authorization": "Bearer \(endpoint.discovery.loopbackToken)",
                ]
                let connection = try await dialer.dial(url: endpoint.wsURL, headers: headers)

                do {
                    try await Self.driveConnection(
                        connection: connection,
                        endpoint: endpoint,
                        configuration: configuration,
                        lastKnownEpochId: lastKnownEpochId,
                        onConnected: { [weak self] info in
                            await self?.handleConnectionEstablished(info: info, connection: connection)
                        },
                        onMessage: { [weak self] message in
                            await self?.handleIncomingMessage(message)
                        }
                    )
                } catch let error as KotoCoreError {
                    heartbeatTask?.cancel()
                    heartbeatTask = nil
                    activeConnection = nil
                    failAllPendingResponses(with: error)
                    closeAllPtyStreams(
                        with: KotoError(
                            code: .machineDisconnected,
                            message: error.errorDescription ?? "Local machine disconnected",
                            retryable: true
                        )
                    )

                    if case .protocolIncompatible(let kotoErr) = error {
                        await connection.close(code: 1008, reason: "protocol_incompatible")
                        isStopped = true
                        transitionState(.incompatible(kotoErr))
                        return
                    }

                    await connection.close(code: 1001, reason: "reconnecting")
                    lastErrorDescription = error.errorDescription
                } catch {
                    heartbeatTask?.cancel()
                    heartbeatTask = nil
                    activeConnection = nil
                    let closedError = KotoCoreError.transportClosed(error.localizedDescription)
                    failAllPendingResponses(with: closedError)
                    closeAllPtyStreams(
                        with: KotoError(
                            code: .machineDisconnected,
                            message: error.localizedDescription,
                            retryable: true
                        )
                    )
                    await connection.close(code: 1001, reason: "reconnecting")
                    lastErrorDescription = error.localizedDescription
                }
                // Reset attempt counter if we were previously connected
                if state.isConnected {
                    attempt = 0
                }
            } catch let error as KotoCoreError {
                if case .protocolIncompatible(let kotoErr) = error {
                    isStopped = true
                    transitionState(.incompatible(kotoErr))
                    return
                }
                lastErrorDescription = error.errorDescription
            } catch {
                lastErrorDescription = error.localizedDescription
            }

            if isStopped || Task.isCancelled {
                break
            }

            let delay = configuration.backoffPolicy.delay(
                forAttempt: max(1, attempt),
                randomUnit: randomUnit
            )
            transitionState(.reconnecting(attempt: max(1, attempt), nextRetryIn: delay, lastError: lastErrorDescription))

            do {
                try await Task.sleep(for: delay)
            } catch {
                break
            }
        }

        if case .incompatible = state {
            return
        }
        transitionState(.disconnected)
    }

    private func handleConnectionEstablished(
        info: ConnectedMachineInfo,
        connection: any LoopbackWebSocketConnection
    ) {
        activeConnection = connection
        lastKnownEpochId = info.epochId
        transitionState(.connected(info))
        startHeartbeatIfNeeded(intervalMs: info.heartbeatIntervalMs, connection: connection)
    }

    private func handleIncomingMessage(_ message: LoopbackTransportMessage) {
        switch message {
        case .text(let jsonString):
            guard let data = jsonString.data(using: .utf8) else { return }
            guard let frame = try? JSONDecoder().decode(KotoWireFrame.self, from: data) else {
                return
            }
            handleIncomingWireFrame(frame)
        case .binary(let data):
            handleIncomingBinaryFrame(data)
            broadcast(.binary(data))
        }
    }

    private nonisolated static func driveConnection(
        connection: any LoopbackWebSocketConnection,
        endpoint: ValidatedLoopbackEndpoint,
        configuration: ConnectionRouterConfiguration,
        lastKnownEpochId: String?,
        onConnected: @Sendable (ConnectedMachineInfo) async -> Void,
        onMessage: @Sendable (LoopbackTransportMessage) async -> Void
    ) async throws {
        let dedupedLocalCapabilities = dedupeCapabilities(configuration.capabilities)
        let helloFrame = KotoHelloFrame(
            protocolVersion: configuration.protocolVersion,
            role: .client,
            capabilities: dedupedLocalCapabilities,
            deviceId: configuration.deviceId,
            epochId: lastKnownEpochId
        )

        try await sendWireFrameStatic(.hello(helloFrame), over: connection)

        let handshakeTimeoutTask = Task {
            try await Task.sleep(for: configuration.handshakeTimeout)
            await connection.close(code: 4000, reason: "handshake_timeout")
        }
        defer { handshakeTimeoutTask.cancel() }

        var handshakeComplete = false

        for try await message in connection.incomingMessages {
            if !handshakeComplete {
                handshakeTimeoutTask.cancel()
                let info = try parseHelloAck(
                    message: message,
                    endpoint: endpoint,
                    expectedProtocolVersion: configuration.protocolVersion,
                    dedupedLocalCapabilities: dedupedLocalCapabilities
                )
                handshakeComplete = true
                await onConnected(info)
            } else {
                await onMessage(message)
            }
        }

        if !handshakeComplete {
            throw KotoCoreError.transportClosed("Connection closed before hello_ack")
        }
        throw KotoCoreError.transportClosed("Remote peer closed connection")
    }

    private nonisolated static func parseHelloAck(
        message: LoopbackTransportMessage,
        endpoint: ValidatedLoopbackEndpoint,
        expectedProtocolVersion: Int,
        dedupedLocalCapabilities: [String]
    ) throws -> ConnectedMachineInfo {
        guard case .text(let jsonString) = message, let data = jsonString.data(using: .utf8) else {
            throw KotoCoreError.wire(
                KotoError(code: .protocolError, message: "Expected JSON text hello_ack frame", retryable: false)
            )
        }

        let wireFrame: KotoWireFrame
        do {
            wireFrame = try JSONDecoder().decode(KotoWireFrame.self, from: data)
        } catch {
            throw KotoCoreError.wire(
                KotoError(code: .protocolError, message: "Malformed hello_ack frame: \(error)", retryable: false)
            )
        }

        guard case .helloAck(let ack) = wireFrame else {
            throw KotoCoreError.wire(
                KotoError(code: .protocolError, message: "First frame from peer was not hello_ack", retryable: false)
            )
        }

        if let ackError = ack.error {
            if ackError.code == .protocolIncompatible {
                throw KotoCoreError.protocolIncompatible(ackError)
            }
            throw KotoCoreError.wire(ackError)
        }

        if ack.protocolVersion != expectedProtocolVersion {
            let mismatch = KotoError(
                code: .protocolIncompatible,
                message: "Protocol major version mismatch: local=\(expectedProtocolVersion), peer=\(ack.protocolVersion)",
                retryable: false,
                details: [
                    "localProtocolVersion": .int(expectedProtocolVersion),
                    "peerProtocolVersion": .int(ack.protocolVersion),
                ]
            )
            throw KotoCoreError.protocolIncompatible(mismatch)
        }

        let negotiated = negotiateCapabilities(
            preferredOrder: dedupedLocalCapabilities,
            peerSupported: ack.capabilities
        )

        return ConnectedMachineInfo(
            machineId: endpoint.discovery.machineId,
            ownerId: endpoint.discovery.ownerId,
            epochId: ack.epochId,
            protocolVersion: ack.protocolVersion,
            peerRole: ack.role,
            negotiatedCapabilities: negotiated,
            heartbeatIntervalMs: ack.heartbeatIntervalMs
        )
    }

    private nonisolated static func sendWireFrameStatic(
        _ frame: KotoWireFrame,
        over connection: any LoopbackWebSocketConnection
    ) async throws {
        let data: Data
        do {
            data = try JSONEncoder().encode(frame)
        } catch {
            throw KotoCoreError.encodingFailed("Failed to encode wire frame: \(error)")
        }
        guard let text = String(data: data, encoding: .utf8) else {
            throw KotoCoreError.encodingFailed("Wire frame UTF-8 encoding failed")
        }
        try await connection.send(.text(text))
    }

    private func handleIncomingWireFrame(_ frame: KotoWireFrame) {
        switch frame {
        case .res(let resFrame):
            if let continuation = pendingResponses.removeValue(forKey: resFrame.id) {
                continuation.resume(returning: resFrame)
            }
        case .event(let eventFrame):
            broadcast(.event(eventFrame))
        case .ephemeral(let ephemeralFrame):
            if let ptyId = PtyBinaryFrameCodec.parsePtyId(from: ephemeralFrame.channel),
               ephemeralFrame.event == "pty.exited",
               let payload = try? KotoJSONCodec.decode(
                   KotoPtyExitedPayload.self,
                   from: .object(ephemeralFrame.payload)
               ) {
                yieldPtyEvent(.exited(payload), for: ptyId)
            }
            broadcast(.ephemeral(ephemeralFrame))
        case .req(let reqFrame):
            if reqFrame.method == "$koto.ping", let connection = activeConnection {
                let pong = KotoWireFrame.res(
                    KotoResFrame(
                        id: reqFrame.id,
                        ok: true,
                        result: .object([
                            "pong": .bool(true),
                            "ts": .double(Date().timeIntervalSince1970 * 1000)
                        ])
                    )
                )
                Task { [weak self] in
                    try? await self?.sendWireFrame(pong, over: connection)
                }
            }
        case .hello, .helloAck, .sub, .unsub:
            break
        }
    }

    private func startHeartbeatIfNeeded(
        intervalMs: Int?,
        connection: any LoopbackWebSocketConnection
    ) {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        guard let intervalMs, intervalMs > 0 else { return }

        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .milliseconds(intervalMs))
                    try await connection.sendPing()
                } catch {
                    await self?.handleHeartbeatFailure(connection: connection)
                    return
                }
            }
        }
    }

    private func handleHeartbeatFailure(connection: any LoopbackWebSocketConnection) async {
        await connection.close(code: 1001, reason: "heartbeat_timeout")
    }

    // MARK: - Helpers

    private func sendFrameAndAwaitResponse(
        id: String,
        wireFrame: KotoWireFrame,
        timeout: Duration
    ) async throws -> KotoResFrame {
        guard let connection = activeConnection else {
            throw KotoCoreError.readOnlyDisconnected
        }

        return try await withCheckedThrowingContinuation { continuation in
            pendingResponses[id] = continuation

            Task { [weak self] in
                do {
                    try await self?.sendWireFrame(wireFrame, over: connection)
                } catch {
                    await self?.failPendingResponse(id: id, error: error)
                }
            }

            Task { [weak self] in
                do {
                    try await Task.sleep(for: timeout)
                    await self?.failPendingResponse(
                        id: id,
                        error: KotoCoreError.timeout("Request \(id) timed out after \(timeout)")
                    )
                } catch {
                    // Sleep cancelled
                }
            }
        }
    }

    private func failPendingResponse(id: String, error: Error) {
        if let continuation = pendingResponses.removeValue(forKey: id) {
            continuation.resume(throwing: error)
        }
    }

    private func failAllPendingResponses(with error: Error) {
        let pending = pendingResponses
        pendingResponses.removeAll()
        for (_, continuation) in pending {
            continuation.resume(throwing: error)
        }
    }

    private func sendWireFrame(
        _ frame: KotoWireFrame,
        over connection: any LoopbackWebSocketConnection
    ) async throws {
        try await Self.sendWireFrameStatic(frame, over: connection)
    }

    private func makeFrameId(prefix: String) -> String {
        nextFrameId += 1
        return "\(prefix)-\(nextFrameId)-\(UUID().uuidString.prefix(8))"
    }

    private func transitionState(_ newState: ConnectionRouterState) {
        guard state != newState else { return }
        state = newState
        broadcast(.stateChanged(newState))
    }

    private func broadcast(_ event: RouterIncomingEvent) {
        for (_, continuation) in eventSubscribers {
            continuation.yield(event)
        }
    }

    private func removeEventSubscriber(_ id: UUID) {
        eventSubscribers.removeValue(forKey: id)
    }

    private func handleIncomingBinaryFrame(_ data: Data) {
        guard let decoded = try? PtyBinaryFrameCodec.decode(data) else {
            return
        }
        switch decoded {
        case .data(let ptyId, let payload):
            yieldPtyEvent(.data(payload), for: ptyId)
            replenishPtyCreditIfNeeded(ptyId: ptyId, consumedBytes: UInt32(payload.count))
        case .credit:
            // Client-side keyboard input is low-volume; credit frames from machine are accepted cleanly.
            break
        case .close(let ptyId, let error):
            handleIncomingPtyClose(ptyId: ptyId, error: error)
        }
    }

    private func replenishPtyCreditIfNeeded(ptyId: String, consumedBytes: UInt32) {
        guard consumedBytes > 0, let connection = activeConnection else { return }
        let accumulated = (ptyUncreditedBytes[ptyId] ?? 0) &+ consumedBytes
        if accumulated >= PtyBinaryFrameCodec.defaultCreditReplenishThreshold {
            ptyUncreditedBytes[ptyId] = 0
            if let creditFrame = try? PtyBinaryFrameCodec.encodeCredit(ptyId: ptyId, creditBytes: accumulated) {
                Task {
                    try? await connection.send(.binary(creditFrame))
                }
            }
        } else {
            ptyUncreditedBytes[ptyId] = accumulated
        }
    }

    private func yieldPtyEvent(_ event: PtyStreamEvent, for ptyId: String) {
        guard let subscribers = ptySubscribers[ptyId], !subscribers.isEmpty else {
            bufferPendingPtyEvent(event, for: ptyId)
            return
        }
        for (_, continuation) in subscribers {
            continuation.yield(event)
        }
    }

    private func handleIncomingPtyClose(ptyId: String, error: KotoError?) {
        ptyUncreditedBytes.removeValue(forKey: ptyId)
        if let subscribers = ptySubscribers.removeValue(forKey: ptyId), !subscribers.isEmpty {
            clearPendingPtyEvents(for: ptyId)
            for (_, continuation) in subscribers {
                continuation.yield(.closed(error))
                continuation.finish()
            }
        } else {
            bufferPendingPtyEvent(.closed(error), for: ptyId)
        }
    }

    private func bufferPendingPtyEvent(_ event: PtyStreamEvent, for ptyId: String) {
        if pendingPtyEvents[ptyId] == nil && pendingPtyEvents.count >= Self.maxPendingPtyStreams {
            return
        }
        var events = pendingPtyEvents[ptyId] ?? []
        var bufferedBytes = pendingPtyBufferedBytes[ptyId] ?? 0

        switch event {
        case .data(let payload):
            events.append(event)
            bufferedBytes += payload.count
            while events.count > Self.maxPendingPtyEventsPerStream || bufferedBytes > Self.maxPendingPtyBytesPerStream {
                if let dropIdx = events.firstIndex(where: {
                    if case .data = $0 { return true }
                    return false
                }) {
                    if case .data(let dropped) = events.remove(at: dropIdx) {
                        bufferedBytes = max(0, bufferedBytes - dropped.count)
                    }
                } else {
                    break
                }
            }
        case .exited, .closed:
            if events.count >= Self.maxPendingPtyEventsPerStream,
               let dropIdx = events.firstIndex(where: {
                   if case .data = $0 { return true }
                   return false
               }) {
                if case .data(let dropped) = events.remove(at: dropIdx) {
                    bufferedBytes = max(0, bufferedBytes - dropped.count)
                }
            }
            events.append(event)
        }

        pendingPtyEvents[ptyId] = events
        pendingPtyBufferedBytes[ptyId] = bufferedBytes
    }

    private func clearPendingPtyEvents(for ptyId: String) {
        pendingPtyEvents.removeValue(forKey: ptyId)
        pendingPtyBufferedBytes.removeValue(forKey: ptyId)
    }

    private func finishPtySubscribers(ptyId: String, error: KotoError?) {
        ptyUncreditedBytes.removeValue(forKey: ptyId)
        clearPendingPtyEvents(for: ptyId)
        guard let subscribers = ptySubscribers.removeValue(forKey: ptyId) else { return }
        for (_, continuation) in subscribers {
            continuation.yield(.closed(error))
            continuation.finish()
        }
    }

    private func closeAllPtyStreams(with error: KotoError) {
        let allIds = Array(ptySubscribers.keys)
        for ptyId in allIds {
            finishPtySubscribers(ptyId: ptyId, error: error)
        }
        pendingPtyEvents.removeAll()
        pendingPtyBufferedBytes.removeAll()
        ptyUncreditedBytes.removeAll()
    }

    private func removePtySubscriber(ptyId: String, subscriberId: UUID) {
        guard var subscribers = ptySubscribers[ptyId] else { return }
        subscribers.removeValue(forKey: subscriberId)
        if subscribers.isEmpty {
            ptySubscribers.removeValue(forKey: ptyId)
            ptyUncreditedBytes.removeValue(forKey: ptyId)
        } else {
            ptySubscribers[ptyId] = subscribers
        }
    }

    private static func dedupeCapabilities(_ capabilities: [String]) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for cap in capabilities where seen.insert(cap).inserted {
            result.append(cap)
        }
        return result
    }

    private static func negotiateCapabilities(
        preferredOrder: [String],
        peerSupported: [String]
    ) -> [String] {
        let peerSet = Set(peerSupported)
        var seen = Set<String>()
        var result: [String] = []
        for cap in preferredOrder where peerSet.contains(cap) && seen.insert(cap).inserted {
            result.append(cap)
        }
        return result
    }
}
