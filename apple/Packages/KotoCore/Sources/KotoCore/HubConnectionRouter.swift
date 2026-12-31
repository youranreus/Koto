import Foundation
import KotoProtocol

public struct HubConnectedInfo: Sendable, Equatable {
    public let hubId: String
    public let deviceId: String
    public let epochId: String
    public let protocolVersion: Int
    public let peerRole: KotoProtocolRole
    public let negotiatedCapabilities: [String]
    public let heartbeatIntervalMs: Int?
    public let hubUrl: String
    public let wsUrl: String

    public init(
        hubId: String,
        deviceId: String,
        epochId: String,
        protocolVersion: Int,
        peerRole: KotoProtocolRole,
        negotiatedCapabilities: [String],
        heartbeatIntervalMs: Int? = nil,
        hubUrl: String,
        wsUrl: String
    ) {
        self.hubId = hubId
        self.deviceId = deviceId
        self.epochId = epochId
        self.protocolVersion = protocolVersion
        self.peerRole = peerRole
        self.negotiatedCapabilities = negotiatedCapabilities
        self.heartbeatIntervalMs = heartbeatIntervalMs
        self.hubUrl = hubUrl
        self.wsUrl = wsUrl
    }
}

public enum HubConnectionState: Sendable, Equatable {
    case unconfigured
    case disconnected
    case connecting(attempt: Int)
    case connected(HubConnectedInfo)
    case reconnecting(attempt: Int, nextRetryIn: Duration, lastError: String?)
    case incompatible(KotoError)
    case unauthorized(KotoError)

    public var isConnected: Bool {
        if case .connected = self {
            return true
        }
        return false
    }

    public var connectedInfo: HubConnectedInfo? {
        if case .connected(let info) = self {
            return info
        }
        return nil
    }

    public var incompatibleError: KotoError? {
        if case .incompatible(let err) = self {
            return err
        }
        return nil
    }
}

public enum HubRouterIncomingEvent: Sendable, Equatable {
    case stateChanged(HubConnectionState)
    case event(KotoEventFrame)
    case ephemeral(KotoEphemeralFrame)
}

public enum HubSubscribeEventsOutcome: Sendable, Equatable {
    case subscribed(KotoHubSubscribeAckResult)
    case resyncRequired(KotoHubResyncRequiredPayload)
}

public struct HubConnectionRouterConfiguration: Sendable, Equatable {
    public static let defaultHeartbeatIntervalMs = 15_000

    public let protocolVersion: Int
    public let capabilities: [String]
    public let handshakeTimeout: Duration
    public let defaultRPCTimeout: Duration
    public let worktreeRPCTimeout: Duration
    public let backoffPolicy: ReconnectBackoffPolicy
    public let defaultHeartbeatIntervalMs: Int

    public init(
        protocolVersion: Int = KotoProtocolMetadata.protocolVersion,
        capabilities: [String] = [
            "stream-mux",
            "hub-events",
            "sessionResumeV2",
            "readProgressV1",
            "hub-enroll",
            "exclude-machine-ids",
            "fts5-search",
            "cross-machine-proxy",
            "cross-machine-handoff",
            "attachments",
            "mind-sessions",
            "mind-binding",
            "kanban-board",
            "dispatch-proposals",
            "dispatch-policy",
            "panic-stop",
        ],
        handshakeTimeout: Duration = .seconds(10),
        defaultRPCTimeout: Duration = .seconds(15),
        worktreeRPCTimeout: Duration = .seconds(60),
        backoffPolicy: ReconnectBackoffPolicy = ReconnectBackoffPolicy(maxDelay: .milliseconds(1600)),
        defaultHeartbeatIntervalMs: Int = HubConnectionRouterConfiguration.defaultHeartbeatIntervalMs
    ) {
        self.protocolVersion = protocolVersion
        self.capabilities = capabilities
        self.handshakeTimeout = handshakeTimeout
        self.defaultRPCTimeout = defaultRPCTimeout
        self.worktreeRPCTimeout = worktreeRPCTimeout
        self.backoffPolicy = backoffPolicy
        self.defaultHeartbeatIntervalMs = defaultHeartbeatIntervalMs
    }
}

/// Outbound WSS `HubConnectionRouter` for connecting macOS / iOS Clients to self-hosted `koto-hub`.
///
/// Architectural invariants enforced:
/// - Reads per-device `HubCredential` from `HubCredentialStore` (Keychain, non-iCloud-synced) on each connect attempt.
/// - Authenticates via `Authorization: Bearer <credential>` and sends `hello(role: .client, deviceId:)`.
/// - Enforces protocol major-version check: on mismatch or `protocol_incompatible`, stops reconnecting permanently.
/// - Stops reconnecting cleanly if unpaired (`.unconfigured`) or device credential is revoked (`.unauthorized`).
public actor HubConnectionRouter {
    public private(set) var state: HubConnectionState = .unconfigured

    private let credentialStore: any HubCredentialStore
    private let dialer: any LoopbackWebSocketDialer
    private let configuration: HubConnectionRouterConfiguration
    private let randomUnit: @Sendable () -> Double

    private struct PendingResponseEntry {
        let continuation: CheckedContinuation<KotoResFrame, Error>
        let timeoutTask: Task<Void, Never>
        let sendTask: Task<Void, Never>
    }

    private let ptyStreams = PtyStreams()
    var ptyGeneration: UUID { ptyStreams.generation }
    private var activeConnection: (any LoopbackWebSocketConnection)?
    private var lastKnownEpochId: String?
    private var isStopped: Bool = true
    private var runGeneration: UInt64 = 0
    private var loopTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var nextFrameId: UInt64 = 0

    private struct CodingResume {
        let sessionId: String
        let epochId: String
        let afterSeq: Int
        var accepted: KotoResFrame?
        var throughSeq: Int?
    }
    private var codingResumes: [String: CodingResume] = [:]
    private var pendingResponses: [String: PendingResponseEntry] = [:]
    private var lastInbound = ContinuousClock.now
    private var history = LinkHistory()
    public func requestTiming(for machineId: String) -> RemoteRequestTiming? { history.requests[machineId] }
    public func diagnostics() -> LinkDiagnostics { history.read() }
    func networkChanged() { if !history.key.isEmpty { history.record(.network) } }

    private func pong(_ elapsed: Duration) {
        guard !backgrounded, !Task.isCancelled else { return }
        lastInbound = .now
        let ms = Double(elapsed.components.seconds) * 1000 + Double(elapsed.components.attoseconds) / 1e15
        let now = LinkHistory.now
        history.prune(now)
        let sample = LinkDiagnostics.Sample(at: now, ms: ms)
        history.snapshot.latest = sample
        history.snapshot.lastCommunicationAt = now
        history.snapshot.samples.append(sample)
    }

    private var backgrounded = false
    private var eventSubscribers: [UUID: AsyncStream<HubRouterIncomingEvent>.Continuation] = [:]

    public init(
        credentialStore: any HubCredentialStore = KotoKeychainStore(),
        dialer: any LoopbackWebSocketDialer = URLSessionHubWebSocketDialer(),
        configuration: HubConnectionRouterConfiguration = HubConnectionRouterConfiguration(),
        randomUnit: @escaping @Sendable () -> Double = { Double.random(in: 0.0...1.0) }
    ) {
        self.credentialStore = credentialStore
        self.dialer = dialer
        self.configuration = configuration
        self.randomUnit = randomUnit
    }

    public func events() -> AsyncStream<HubRouterIncomingEvent> {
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
        runGeneration &+= 1
        let generation = runGeneration
        loopTask = Task { [weak self] in
            await self?.runConnectionLoop(generation: generation)
        }
    }

    public func stop(preserveTerminalError: Bool = true) async {
        _ = await stopInternal(preserveTerminalError: preserveTerminalError)
    }

    @discardableResult
    private func stopInternal(preserveTerminalError: Bool) async -> UInt64 {
        isStopped = true
        runGeneration &+= 1
        let stopGeneration = runGeneration
        let previousLoop = loopTask
        loopTask = nil
        previousLoop?.cancel()

        heartbeatTask?.cancel()
        heartbeatTask = nil

        if let connection = activeConnection {
            history.record(.closed, reason: .manual)
            activeConnection = nil
            await connection.close(code: 1000, reason: "client_stopped")
        }
        failAllPendingResponses(with: KotoCoreError.transportClosed("HubConnectionRouter stopped"))

        if let previousLoop {
            await previousLoop.value
        }

        // Guard in case start() or another stop()/restart() ran concurrently while awaiting previousLoop
        guard isStopped, runGeneration == stopGeneration else { return stopGeneration }

        if preserveTerminalError {
            if case .incompatible = state {
                return stopGeneration
            }
            if case .unauthorized = state {
                return stopGeneration
            }
        }

        let hasCredential = (try? credentialStore.loadCredential()) != nil
        transitionState(hasCredential ? .disconnected : .unconfigured)
        return stopGeneration
    }

    /// Number of currently in-flight Hub RPC / subscribe requests awaiting a server response.
    public var inFlightRequestCount: Int {
        pendingResponses.count
    }

    /// Leave an established socket alone, but do not start another dial while
    /// suspended. The mobile controller explicitly restarts on foreground loss.
    func setBackgrounded(_ value: Bool) {
        if value && !backgrounded && !history.key.isEmpty { history.record(.suspended) }
        if !value && backgrounded { lastInbound = .now }
        backgrounded = value
    }

    /// Re-reads credentials (e.g. after fresh `enroll`) and restarts the Hub connection loop.
    public func restart(initialEpochId: String? = nil) async {
        let stopGeneration = await stopInternal(preserveTerminalError: false)
        // Do not restart if a newer stop/start superseded this restart while awaiting stopInternal.
        guard isStopped, runGeneration == stopGeneration else { return }
        start(initialEpochId: initialEpochId)
    }

    // MARK: - StreamMux Subscriptions

    public func subscribeEvents(
        afterSeq: Int? = nil,
        epochId: String? = nil,
        excludeMachineIds: [String]? = nil,
        timeout: Duration? = nil
    ) async throws -> HubSubscribeEventsOutcome {
        let id = makeFrameId(prefix: "hsub")
        let normalizedExcludes = Self.normalizeMachineIdList(excludeMachineIds)
        let subFrame = KotoSubFrame(
            id: id,
            channel: "events",
            afterSeq: afterSeq,
            epochId: epochId,
            excludeMachineIds: normalizedExcludes
        )
        let response = try await sendFrameAndAwaitResponse(
            id: id,
            wireFrame: .sub(subFrame),
            timeout: timeout ?? configuration.defaultRPCTimeout
        )
        if response.ok {
            guard let result = response.result else {
                throw KotoCoreError.decodingFailed("Missing result in Hub events subscribe ack")
            }
            let ack = try KotoJSONCodec.decode(KotoHubSubscribeAckResult.self, from: result)
            return .subscribed(ack)
        }
        guard let error = response.error else {
            throw KotoCoreError.decodingFailed("Missing error in failed Hub events subscribe response")
        }
        if error.code == .resyncRequired, let details = error.details {
            let payload = try KotoJSONCodec.decode(KotoHubResyncRequiredPayload.self, from: details)
            return .resyncRequired(payload)
        }
        throw KotoCoreError.wire(error)
    }

    /// Subscribes to live ephemeral stream frames for a Mind Session (`session:<sessionId>`).
    public func subscribeMindSession(
        sessionId: String,
        timeout: Duration? = nil
    ) async throws {
        let id = makeFrameId(prefix: "hsub")
        let subFrame = KotoSubFrame(
            id: id,
            channel: "session:\(sessionId)"
        )
        let response = try await sendFrameAndAwaitResponse(
            id: id,
            wireFrame: .sub(subFrame),
            timeout: timeout ?? configuration.defaultRPCTimeout
        )
        if response.ok {
            return
        }
        if let error = response.error {
            throw KotoCoreError.wire(error)
        }
        throw KotoCoreError.decodingFailed("Missing error in failed Mind session subscribe response")
    }

    // Old Hubs may never acknowledge a Coding Session subscription. In v2
    // keep the original timeout active until the ordered replay boundary.
    func resumeCodingSession(sessionId: String, afterSeq: Int, epochId: String,
                             subscriptionId: String? = nil) async throws {
        guard let connection = activeConnection else { throw KotoCoreError.readOnlyDisconnected }
        let id = subscriptionId ?? makeFrameId(prefix: "hsub")
        let frame = KotoSubFrame(id: id, channel: "session:\(sessionId)", afterSeq: afterSeq, epochId: epochId)
        guard state.connectedInfo?.negotiatedCapabilities.contains("sessionResumeV2") == true else {
            try await sendWireFrame(.sub(frame), over: connection)
            return
        }
        cancelCodingResume(channel: frame.channel)
        codingResumes[id] = CodingResume(sessionId: sessionId, epochId: epochId, afterSeq: afterSeq)
        defer { codingResumes[id] = nil }
        let response = try await sendFrameAndAwaitResponse(id: id, wireFrame: .sub(frame),
                                                           timeout: configuration.defaultRPCTimeout)
        if let error = response.error { throw KotoCoreError.wire(error) }
    }

    private func cancelCodingResume(channel: String) {
        for (id, resume) in codingResumes where channel == "session:\(resume.sessionId)" {
            cancelPendingResponse(id: id)
        }
    }

    private func acceptCodingResume(_ response: KotoResFrame, for resume: CodingResume) {
        guard let result = response.result,
              let ack = try? KotoJSONCodec.decode(KotoSessionSubscribeAckResult.self, from: result),
              ack.status == "subscribed", ack.sessionId == resume.sessionId, ack.epochId == resume.epochId,
              ack.sessionSeq >= resume.afterSeq else {
            failPendingResponse(id: response.id, error: KotoCoreError.decodingFailed("会话同步进度不匹配"))
            return
        }
        codingResumes[response.id]?.accepted = response
        codingResumes[response.id]?.throughSeq = ack.sessionSeq
    }

    private func finishCodingResume(_ frame: KotoEphemeralFrame) {
        guard case .string(let id) = frame.payload["subscriptionId"], frame.subscriptionId == id,
              pendingResponses[id] != nil, let resume = codingResumes[id],
              let response = resume.accepted, let throughSeq = resume.throughSeq,
              frame.channel == "session:\(resume.sessionId)",
              frame.payload["sessionId"] == .string(resume.sessionId),
              frame.payload["epochId"] == .string(resume.epochId),
              frame.payload["throughSeq"] == .int(throughSeq) else { return }
        broadcast(.ephemeral(frame))
        completePendingResponse(id: id, returning: response)
    }

    public func unsubscribe(channel: String) async throws {
        cancelCodingResume(channel: channel)
        guard let connection = activeConnection else {
            throw KotoCoreError.readOnlyDisconnected
        }
        let unsub = KotoUnsubFrame(id: makeFrameId(prefix: "hunsub"), channel: channel)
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
        let id = makeFrameId(prefix: "hreq")
        let reqFrame = KotoReqFrame(
            id: id,
            method: method,
            params: params,
            clientActionId: clientActionId,
            channel: channel
        )
        let start = ContinuousClock.now
        let owner = history.key
        let response = try await sendFrameAndAwaitResponse(
            id: id,
            wireFrame: .req(reqFrame),
            timeout: timeout ?? configuration.defaultRPCTimeout
        )
        let explicit: String? = if case .string(let id) = params?["machineId"] { id } else { nil }
        if owner == history.key, let target = explicit ?? response.targetMachineId {
            history.requests[target] = RemoteRequestTiming(at: LinkHistory.now,
                totalMs: start.duration(to: .now).asSeconds * 1000, hubMs: response.hubMs, machineMs: response.machineMs)
        }
        if response.ok {
            guard let result = response.result else {
                throw KotoCoreError.decodingFailed("Missing result for Hub RPC \(method)")
            }
            return try KotoJSONCodec.decode(Result.self, from: result)
        }
        if let error = response.error {
            throw KotoCoreError.wire(error)
        }
        throw KotoCoreError.decodingFailed("Missing error for failed Hub RPC \(method)")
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

    // MARK: - Hub Directory, Index & Enrollment RPCs

    public func fetchHubStatus() async throws -> KotoHubStatusResult {
        try await sendRequest(method: "hub.status")
    }

    public func fetchHubDirectorySnapshot(
        excludeMachineIds: [String]? = nil
    ) async throws -> KotoHubDirectorySnapshot {
        let params = KotoHubEventsSubscribeParams(
            excludeMachineIds: Self.normalizeMachineIdList(excludeMachineIds)
        )
        return try await sendRequest(method: "hub.directory.snapshot", params: params)
    }

    public func issueMachineEnrollCode(
        _ params: KotoHubEnrollIssueMachineParams = KotoHubEnrollIssueMachineParams(role: .machine),
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoHubEnrollIssueMachineResult {
        try await sendRequest(
            method: "hub.enroll.issue_machine",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func listMachines(
        _ params: KotoHubMachinesListParams = KotoHubMachinesListParams()
    ) async throws -> KotoHubMachinesListResult {
        try await sendRequest(method: "hub.machines.list", params: params)
    }

    public func listProjects(
        _ params: KotoHubProjectsListParams = KotoHubProjectsListParams()
    ) async throws -> KotoHubProjectsListResult {
        try await sendRequest(method: "hub.projects.list", params: params)
    }

    public func listSessions(
        _ params: KotoHubSessionsListParams = KotoHubSessionsListParams()
    ) async throws -> KotoHubSessionsListResult {
        try await sendRequest(method: "hub.sessions.list", params: params)
    }

    public func searchContext(_ params: KotoHubSearchParams) async throws -> KotoHubSearchResult {
        try await sendRequest(method: "hub.search", params: params)
    }

    public func fetchSessionTranscript(
        _ params: KotoHubSessionTranscriptParams
    ) async throws -> KotoHubSessionTranscriptResult {
        try await sendRequest(method: "hub.session.transcript", params: params)
    }

    public func fetchSessionDiffSummary(
        _ params: KotoHubSessionDiffSummaryParams
    ) async throws -> KotoHubSessionDiffSummaryResult {
        try await sendRequest(method: "hub.session.diff_summary", params: params)
    }

    public func previewCrossMachineHandoff(
        _ params: KotoHubSessionHandoffPreviewParams
    ) async throws -> KotoHubSessionHandoffPreviewResult {
        try await sendRequest(method: "hub.session.handoff.preview", params: params)
    }

    public func executeCrossMachineHandoff(
        _ params: KotoHubSessionHandoffParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoHubSessionHandoffResult {
        let timeout: Duration = params.createWorktree != nil
            ? configuration.worktreeRPCTimeout
            : max(configuration.defaultRPCTimeout, .seconds(30))
        return try await sendRequest(
            method: "hub.session.handoff",
            params: params,
            clientActionId: clientActionId,
            timeout: timeout
        )
    }

    // MARK: - Cross-Machine Proxy RPC

    public func proxyMachineRequest<Params: Encodable, Result: Decodable & Sendable>(
        machineId: String,
        method: String,
        params: Params,
        clientActionId: String? = nil,
        timeout: Duration? = nil
    ) async throws -> Result {
        let encodedParams = try KotoJSONCodec.encodeToObject(params)
        return try await proxyMachineRawRequest(
            machineId: machineId,
            method: method,
            params: encodedParams,
            clientActionId: clientActionId,
            timeout: timeout
        )
    }

    public func proxyMachineRawRequest<Result: Decodable & Sendable>(
        machineId: String,
        method: String,
        params: [String: KotoJSONValue]? = nil,
        clientActionId: String? = nil,
        timeout: Duration? = nil
    ) async throws -> Result {
        let effectiveTimeout = timeout ?? Self.defaultProxyTimeout(
            method: method,
            params: params,
            configuration: configuration
        )
        let proxyParams = KotoHubMachineProxyParams(
            machineId: machineId,
            method: method,
            params: params
        )
        return try await sendRequest(
            method: "hub.machine.proxy",
            params: proxyParams,
            clientActionId: clientActionId,
            timeout: effectiveTimeout
        )
    }

    // MARK: - Mind sessions

    public func listMindSessions(
        _ params: KotoMindSessionListParams = KotoMindSessionListParams()
    ) async throws -> KotoMindSessionListResult {
        try await sendRequest(method: "mind.session.list", params: params)
    }

    public func getMindSession(
        _ params: KotoMindSessionGetParams
    ) async throws -> KotoMindSessionGetResult {
        try await sendRequest(method: "mind.session.get", params: params)
    }

    public func createMindSession(
        _ params: KotoMindSessionCreateParams = KotoMindSessionCreateParams(),
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionCreateResult {
        try await sendRequest(
            method: "mind.session.create",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func sendMindMessage(
        _ params: KotoMindSessionSendParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionSendResult {
        try await sendRequest(
            method: "mind.session.send",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func interruptMindSession(
        _ params: KotoMindSessionInterruptParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionInterruptResult {
        try await sendRequest(
            method: "mind.session.interrupt",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func deleteMindSession(
        _ params: KotoMindSessionDeleteParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionDeleteResult {
        try await sendRequest(
            method: "mind.session.delete",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func renameMindSession(
        _ params: KotoMindSessionRenameParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionRenameResult {
        try await sendRequest(
            method: "mind.session.rename",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func listMindSessionPins(
        _ params: KotoMindSessionPinListParams
    ) async throws -> KotoMindSessionPinListResult {
        try await sendRequest(method: "mind.session.pin.list", params: params)
    }

    public func addMindSessionPin(
        _ params: KotoMindSessionPinAddParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionPinAddResult {
        try await sendRequest(
            method: "mind.session.pin.add",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func removeMindSessionPin(
        _ params: KotoMindSessionPinRemoveParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionPinRemoveResult {
        try await sendRequest(
            method: "mind.session.pin.remove",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func setMindSessionPins(
        _ params: KotoMindSessionPinSetParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionPinSetResult {
        try await sendRequest(
            method: "mind.session.pin.set",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func resolveUnknownMindPrompt(
        _ params: KotoMindPromptResolveUnknownParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindPromptResolveUnknownResult {
        try await sendRequest(
            method: "mind.prompt.resolve_unknown",
            params: params,
            clientActionId: clientActionId
        )
    }

    // MARK: - Task Kanban Board RPCs

    public func fetchKanbanBoard(
        _ params: KotoKanbanBoardGetParams = KotoKanbanBoardGetParams()
    ) async throws -> KotoKanbanBoardGetResult {
        try await sendRequest(method: "kanban.board.get", params: params)
    }

    public func getKanbanTask(
        _ params: KotoKanbanTaskGetParams
    ) async throws -> KotoKanbanTaskGetResult {
        try await sendRequest(method: "kanban.task.get", params: params)
    }

    public func createKanbanTask(
        _ params: KotoKanbanTaskCreateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskCreateResult {
        try await sendRequest(
            method: "kanban.task.create",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func updateKanbanTask(
        _ params: KotoKanbanTaskUpdateParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskUpdateResult {
        try await sendRequest(
            method: "kanban.task.update",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func transitionKanbanTask(
        _ params: KotoKanbanTaskTransitionParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskTransitionResult {
        try await sendRequest(
            method: "kanban.task.transition",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func scheduleKanbanTask(
        _ params: KotoKanbanTaskScheduleParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskScheduleResult {
        try await sendRequest(
            method: "kanban.task.schedule",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func addKanbanTaskComment(
        _ params: KotoKanbanTaskCommentAddParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskCommentAddResult {
        try await sendRequest(
            method: "kanban.task.comment.add",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func deleteKanbanTask(
        _ params: KotoKanbanTaskDeleteParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskDeleteResult {
        try await sendRequest(
            method: "kanban.task.delete",
            params: params,
            clientActionId: clientActionId
        )
    }

    public func openMindSessionForTask(
        _ params: KotoKanbanTaskOpenMindSessionParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskOpenMindSessionResult {
        try await sendRequest(
            method: "kanban.task.open_mind_session",
            params: params,
            clientActionId: clientActionId
        )
    }

    // MARK: - Dispatch Proposals & Policy Tightening RPCs

    public func listDispatchProposals(
        _ params: KotoDispatchProposalListParams = KotoDispatchProposalListParams()
    ) async throws -> KotoDispatchProposalListResult {
        try await sendRequest(
            method: "dispatch.proposal.list",
            params: params
        )
    }

    public func getDispatchProposal(
        _ params: KotoDispatchProposalGetParams
    ) async throws -> KotoDispatchProposalGetResult {
        try await sendRequest(
            method: "dispatch.proposal.get",
            params: params
        )
    }

    public func respondToDispatchProposal(
        _ params: KotoDispatchProposalRespondParams,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoDispatchProposalRespondResult {
        let timeout: Duration = params.decision == .approve
            ? configuration.worktreeRPCTimeout
            : configuration.defaultRPCTimeout
        return try await sendRequest(
            method: "dispatch.proposal.respond",
            params: params,
            clientActionId: clientActionId,
            timeout: timeout
        )
    }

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

    // MARK: - Emergency Kill Switch (Global & Machine Panic Stop)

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

    // MARK: - Internal Connection Loop

    private func isCurrentGeneration(_ generation: UInt64) -> Bool {
        !isStopped && runGeneration == generation && !Task.isCancelled
    }

    private func runConnectionLoop(generation: UInt64) async {
        var attempt = 0

        while isCurrentGeneration(generation) {
            if backgrounded {
                isStopped = true
                transitionState(.disconnected)
                return
            }
            let credential: HubCredential
            do {
                guard let loaded = try credentialStore.loadCredential() else {
                    if runGeneration == generation {
                        isStopped = true
                        transitionState(.unconfigured)
                    }
                    return
                }
                credential = loaded
                history.load(loaded)
            } catch {
                guard isCurrentGeneration(generation) else { return }
                attempt += 1
                let delay = configuration.backoffPolicy.delay(forAttempt: attempt, randomUnit: randomUnit)
                transitionState(.reconnecting(attempt: attempt, nextRetryIn: delay, lastError: error.localizedDescription))
                do {
                    try await Task.sleep(for: delay)
                } catch {
                    break
                }
                continue
            }

            guard let wsURL = credential.wsEndpointURL else {
                if runGeneration == generation {
                    isStopped = true
                    transitionState(.disconnected)
                }
                return
            }

            attempt += 1
            transitionState(.connecting(attempt: attempt))

            var lastErrorDescription: String?

            do {
                let headers = [
                    "Authorization": "Bearer \(credential.credential)",
                ]
                let connection = try await dialer.dial(url: wsURL, headers: headers)

                guard isCurrentGeneration(generation) else {
                    await connection.close(code: 1000, reason: "stale_generation")
                    return
                }

                do {
                    try await Self.driveConnection(
                        connection: connection,
                        credential: credential,
                        configuration: configuration,
                        lastKnownEpochId: lastKnownEpochId,
                        onConnected: { [weak self] info in
                            await self?.handleConnectionEstablished(
                                info: info,
                                connection: connection,
                                generation: generation
                            )
                        },
                        onMessage: { [weak self] message in
                            await self?.handleIncomingMessage(message, generation: generation)
                        }
                    )
                } catch let error as KotoCoreError {
                    guard runGeneration == generation else {
                        await connection.close(code: 1000, reason: "stale_generation")
                        return
                    }
                    heartbeatTask?.cancel()
                    heartbeatTask = nil
                    if activeConnection != nil {
                        history.record(backgrounded ? .closed : .disconnected, reason: history.timeout ? .heartbeat_timeout : .unknown)
                    }
                    activeConnection = nil
                    failAllPendingResponses(with: error)

                    switch error {
                    case .protocolIncompatible(let kotoErr):
                        await connection.close(code: 1008, reason: "protocol_incompatible")
                        isStopped = true
                        transitionState(.incompatible(kotoErr))
                        return
                    case .hubUnauthorized(let kotoErr):
                        await connection.close(code: 4001, reason: "unauthorized")
                        isStopped = true
                        transitionState(.unauthorized(kotoErr))
                        return
                    case .invalidHubEndpoint:
                        await connection.close(code: 1008, reason: "invalid_hub_endpoint")
                        isStopped = true
                        transitionState(.disconnected)
                        return
                    default:
                        await connection.close(code: 1001, reason: "reconnecting")
                        lastErrorDescription = error.errorDescription
                    }
                } catch {
                    guard runGeneration == generation else {
                        await connection.close(code: 1000, reason: "stale_generation")
                        return
                    }
                    heartbeatTask?.cancel()
                    heartbeatTask = nil
                    if activeConnection != nil {
                        history.record(backgrounded ? .closed : .disconnected, reason: history.timeout ? .heartbeat_timeout : .unknown)
                    }
                    activeConnection = nil
                    let closedError = KotoCoreError.transportClosed(error.localizedDescription)
                    failAllPendingResponses(with: closedError)
                    await connection.close(code: 1001, reason: "reconnecting")
                    lastErrorDescription = error.localizedDescription
                }

                guard isCurrentGeneration(generation) else {
                    return
                }
                if state.isConnected {
                    attempt = 0
                }
            } catch let error as KotoCoreError {
                guard runGeneration == generation else { return }
                switch error {
                case .protocolIncompatible(let kotoErr):
                    isStopped = true
                    transitionState(.incompatible(kotoErr))
                    return
                case .hubUnauthorized(let kotoErr):
                    isStopped = true
                    transitionState(.unauthorized(kotoErr))
                    return
                case .invalidHubEndpoint:
                    isStopped = true
                    transitionState(.disconnected)
                    return
                default:
                    lastErrorDescription = error.errorDescription
                }
            } catch {
                guard runGeneration == generation else { return }
                lastErrorDescription = error.localizedDescription
            }

            guard isCurrentGeneration(generation) else {
                break
            }

            let delay = configuration.backoffPolicy.delay(
                forAttempt: max(1, attempt),
                randomUnit: randomUnit
            )
            history.record(.retry)
            transitionState(.reconnecting(attempt: max(1, attempt), nextRetryIn: delay, lastError: lastErrorDescription))

            do {
                try await Task.sleep(for: delay)
            } catch {
                break
            }
        }

        guard runGeneration == generation else {
            return
        }
        if case .incompatible = state {
            return
        }
        if case .unauthorized = state {
            return
        }
        if case .unconfigured = state {
            return
        }
        transitionState(.disconnected)
    }

    private func handleConnectionEstablished(
        info: HubConnectedInfo,
        connection: any LoopbackWebSocketConnection,
        generation: UInt64
    ) async {
        guard isCurrentGeneration(generation) else {
            await connection.close(code: 1000, reason: "stale_generation")
            return
        }
        lastInbound = .now
        history.record(.connected)
        activeConnection = connection
        lastKnownEpochId = info.epochId
        transitionState(.connected(info))
        startHeartbeatIfNeeded(
            intervalMs: info.heartbeatIntervalMs,
            connection: connection,
            generation: generation
        )
    }

    public func subscribePty(ptyId: String) -> AsyncStream<PtyStreamEvent> {
        ptyStreams.subscribePty(ptyId: ptyId) { [weak self] id in
            Task { await self?.removePtySubscriber(ptyId: ptyId, subscriberId: id) }
        }
    }

    private func removePtySubscriber(ptyId: String, subscriberId: UUID) {
        ptyStreams.removePtySubscriber(ptyId: ptyId, subscriberId: subscriberId)
    }

    public func sendPtyInput(ptyId: String, data: Data) async throws {
        try await PtyStreams.sendPtyInput(ptyId: ptyId, data: data, connection: activeConnection)
    }

    public func closePtyStream(ptyId: String, error: KotoError? = nil) async {
        if let connection = activeConnection,
           let encoded = try? PtyBinaryFrameCodec.encodeClose(ptyId: ptyId, error: error) {
            try? await connection.send(.binary(encoded))
        }
        ptyStreams.finishPtySubscribers(ptyId: ptyId, error: error)
    }

    private func handleIncomingMessage(_ message: LoopbackTransportMessage, generation: UInt64) {
        guard isCurrentGeneration(generation) else { return }
        lastInbound = .now
        history.snapshot.lastCommunicationAt = LinkHistory.now
        switch message {
        case .text(let jsonString):
            guard let data = jsonString.data(using: .utf8) else { return }
            guard let frame = try? JSONDecoder().decode(KotoWireFrame.self, from: data) else {
                return
            }
            handleIncomingWireFrame(frame)
        case .binary(let data):
            ptyStreams.handleIncomingBinaryFrame(data, connection: activeConnection)
        }
    }

    private nonisolated static func driveConnection(
        connection: any LoopbackWebSocketConnection,
        credential: HubCredential,
        configuration: HubConnectionRouterConfiguration,
        lastKnownEpochId: String?,
        onConnected: @Sendable (HubConnectedInfo) async -> Void,
        onMessage: @Sendable (LoopbackTransportMessage) async -> Void
    ) async throws {
        let dedupedCapabilities = dedupeCapabilities(configuration.capabilities)
        let helloFrame = KotoHelloFrame(
            protocolVersion: configuration.protocolVersion,
            role: .client,
            capabilities: dedupedCapabilities,
            deviceId: credential.deviceId,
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
                    credential: credential,
                    expectedProtocolVersion: configuration.protocolVersion,
                    dedupedLocalCapabilities: dedupedCapabilities
                )
                handshakeComplete = true
                await onConnected(info)
            } else {
                await onMessage(message)
            }
        }

        if !handshakeComplete {
            throw KotoCoreError.transportClosed("Hub connection closed before hello_ack")
        }
        throw KotoCoreError.transportClosed("Hub closed connection")
    }

    private nonisolated static func parseHelloAck(
        message: LoopbackTransportMessage,
        credential: HubCredential,
        expectedProtocolVersion: Int,
        dedupedLocalCapabilities: [String]
    ) throws -> HubConnectedInfo {
        guard case .text(let jsonString) = message, let data = jsonString.data(using: .utf8) else {
            throw KotoCoreError.wire(
                KotoError(code: .protocolError, message: "Expected JSON text hello_ack frame from Hub", retryable: false)
            )
        }

        let wireFrame: KotoWireFrame
        do {
            wireFrame = try JSONDecoder().decode(KotoWireFrame.self, from: data)
        } catch {
            throw KotoCoreError.wire(
                KotoError(code: .protocolError, message: "Malformed Hub hello_ack frame: \(error)", retryable: false)
            )
        }

        guard case .helloAck(let ack) = wireFrame else {
            throw KotoCoreError.wire(
                KotoError(code: .protocolError, message: "First frame from Hub was not hello_ack", retryable: false)
            )
        }

        if let ackError = ack.error {
            if ackError.code == .protocolIncompatible {
                throw KotoCoreError.protocolIncompatible(ackError)
            }
            if ackError.code == .unauthorized || ackError.code == .forbidden {
                throw KotoCoreError.hubUnauthorized(ackError)
            }
            throw KotoCoreError.wire(ackError)
        }

        if ack.protocolVersion != expectedProtocolVersion {
            let mismatch = KotoError(
                code: .protocolIncompatible,
                message: "Hub protocol major version mismatch: local=\(expectedProtocolVersion), hub=\(ack.protocolVersion)",
                retryable: false,
                details: [
                    "localProtocolVersion": .int(expectedProtocolVersion),
                    "peerProtocolVersion": .int(ack.protocolVersion),
                ]
            )
            throw KotoCoreError.protocolIncompatible(mismatch)
        }

        guard ack.role == .hub else {
            throw KotoCoreError.wire(
                KotoError(
                    code: .protocolError,
                    message: "Expected peer role hub in hello_ack, got \(ack.role)",
                    retryable: false
                )
            )
        }

        let negotiated = negotiateCapabilities(
            preferredOrder: dedupedLocalCapabilities,
            peerSupported: ack.capabilities
        )

        return HubConnectedInfo(
            hubId: credential.hubId,
            deviceId: credential.deviceId,
            epochId: ack.epochId,
            protocolVersion: ack.protocolVersion,
            peerRole: ack.role,
            negotiatedCapabilities: negotiated,
            heartbeatIntervalMs: ack.heartbeatIntervalMs,
            hubUrl: credential.hubUrl,
            wsUrl: credential.wsUrl
        )
    }

    private func handleIncomingWireFrame(_ frame: KotoWireFrame) {
        switch frame {
        case .res(let resFrame):
            if resFrame.ok, let resume = codingResumes[resFrame.id] {
                acceptCodingResume(resFrame, for: resume)
            } else {
                completePendingResponse(id: resFrame.id, returning: resFrame)
            }
        case .event(let eventFrame):
            broadcast(.event(eventFrame))
        case .ephemeral(let ephemeralFrame):
            if ephemeralFrame.event == "session.caught_up" {
                finishCodingResume(ephemeralFrame)
                return
            }
            ptyStreams.receive(ephemeralFrame)
            broadcast(.ephemeral(ephemeralFrame))
        case .req(let reqFrame):
            if reqFrame.method == "$koto.ping", let connection = activeConnection {
                let pong = KotoWireFrame.res(
                    KotoResFrame(
                        id: reqFrame.id,
                        ok: true,
                        result: .object([
                            "pong": .bool(true),
                            "ts": .double(Date().timeIntervalSince1970 * 1000),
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
        connection: any LoopbackWebSocketConnection,
        generation: UInt64
    ) {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        let effectiveIntervalMs = intervalMs ?? configuration.defaultHeartbeatIntervalMs
        guard effectiveIntervalMs > 0 else { return }
        let interval = Duration.milliseconds(effectiveIntervalMs)

        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let wait = await self.nextHeartbeatWait(interval: interval)
                if wait > .zero {
                    do { try await Task.sleep(for: wait) } catch { return }
                    guard !Task.isCancelled else { return }
                    continue
                }
                await self.probe(connection, interval: interval, generation: generation)
            }
        }
    }

    private func nextHeartbeatWait(interval: Duration) -> Duration {
        if backgrounded {
            return interval
        }
        let elapsed = lastInbound.duration(to: .now)
        return elapsed >= interval ? .zero : interval - elapsed
    }

    // A WebSocket ping can wait forever for a callback. Keep a separate deadline
    // and explicitly cancel it on lifecycle changes, even when the callback stalls.
    private func probe(_ connection: any LoopbackWebSocketConnection, interval: Duration, generation: UInt64) async {
        guard !backgrounded, !Task.isCancelled else { return }
        let start = ContinuousClock.now
        let watchdog = Task {
            let period = min(interval, .seconds(5))
            let maxMisses = 3
            var misses = 0
            while !Task.isCancelled {
                do { try await Task.sleep(for: period) } catch { return }
                guard !Task.isCancelled, isCurrentGeneration(generation), activeConnection != nil else { return }
                if backgrounded { misses = 0; continue }
                if lastInbound.duration(to: .now) < period {
                    misses = 0
                    continue
                }
                history.missed.append(LinkHistory.now)
                misses += 1
                if misses >= maxMisses {
                    history.timeout = true
                    await connection.close(code: 1001, reason: "heartbeat_timeout")
                    return
                }
            }
        }
        defer { watchdog.cancel() }
        await withTaskCancellationHandler {
            do {
                try await connection.sendPing()
                pong(start.duration(to: .now))
            } catch {
                guard !Task.isCancelled else { return }
                watchdog.cancel()
                await connection.close(code: 1001, reason: "ping_failed")
            }
        } onCancel: { watchdog.cancel() }
    }

    // MARK: - Helpers

    private func sendFrameAndAwaitResponse(
        id: String,
        wireFrame: KotoWireFrame,
        timeout: Duration
    ) async throws -> KotoResFrame {
        try Task.checkCancellation()
        guard let connection = activeConnection else {
            throw KotoCoreError.readOnlyDisconnected
        }

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                if Task.isCancelled {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                guard activeConnection != nil else {
                    continuation.resume(throwing: KotoCoreError.readOnlyDisconnected)
                    return
                }

                let sendTask = Task { [weak self] in
                    do {
                        try await self?.sendWireFrame(wireFrame, over: connection)
                    } catch {
                        await self?.failPendingResponse(id: id, error: error)
                    }
                }

                let timeoutTask = Task { [weak self] in
                    do {
                        try await Task.sleep(for: timeout)
                        guard !Task.isCancelled else { return }
                        await self?.failPendingResponse(
                            id: id,
                            error: KotoCoreError.timeout("Hub request \(id) timed out after \(timeout)")
                        )
                    } catch {
                        // Sleep cancelled
                    }
                }

                pendingResponses[id] = PendingResponseEntry(
                    continuation: continuation,
                    timeoutTask: timeoutTask,
                    sendTask: sendTask
                )
            }
        } onCancel: {
            Task { [weak self] in
                await self?.cancelPendingResponse(id: id)
            }
        }
    }

    private func completePendingResponse(id: String, returning response: KotoResFrame) {
        guard let entry = pendingResponses.removeValue(forKey: id) else { return }
        entry.timeoutTask.cancel()
        entry.continuation.resume(returning: response)
    }

    private func cancelPendingResponse(id: String) {
        guard let entry = pendingResponses.removeValue(forKey: id) else { return }
        entry.timeoutTask.cancel()
        entry.sendTask.cancel()
        entry.continuation.resume(throwing: CancellationError())
    }

    private func failPendingResponse(id: String, error: Error) {
        guard let entry = pendingResponses.removeValue(forKey: id) else { return }
        entry.timeoutTask.cancel()
        entry.sendTask.cancel()
        entry.continuation.resume(throwing: error)
    }

    private func failAllPendingResponses(with error: Error) {
        ptyStreams.closeAllPtyStreams(with: KotoError(code: .machineDisconnected, message: "Hub 已断开", retryable: true))
        let pending = pendingResponses
        pendingResponses.removeAll()
        for (_, entry) in pending {
            entry.timeoutTask.cancel()
            entry.sendTask.cancel()
            entry.continuation.resume(throwing: error)
        }
    }

    private func sendWireFrame(
        _ frame: KotoWireFrame,
        over connection: any LoopbackWebSocketConnection
    ) async throws {
        try await Self.sendWireFrameStatic(frame, over: connection)
    }

    private nonisolated static func sendWireFrameStatic(
        _ frame: KotoWireFrame,
        over connection: any LoopbackWebSocketConnection
    ) async throws {
        let data: Data
        do {
            data = try JSONEncoder().encode(frame)
        } catch {
            throw KotoCoreError.encodingFailed("Failed to encode Hub wire frame: \(error)")
        }
        guard let text = String(data: data, encoding: .utf8) else {
            throw KotoCoreError.encodingFailed("Hub wire frame UTF-8 encoding failed")
        }
        try await connection.send(.text(text))
    }

    private func makeFrameId(prefix: String) -> String {
        nextFrameId += 1
        return "\(prefix)-\(nextFrameId)-\(UUID().uuidString.prefix(8))"
    }

    private func transitionState(_ newState: HubConnectionState) {
        guard state != newState else { return }
        state = newState
        broadcast(.stateChanged(newState))
    }

    private func broadcast(_ event: HubRouterIncomingEvent) {
        for (_, continuation) in eventSubscribers {
            continuation.yield(event)
        }
    }

    private func removeEventSubscriber(_ id: UUID) {
        eventSubscribers.removeValue(forKey: id)
    }

    private static func defaultProxyTimeout(
        method: String,
        params: [String: KotoJSONValue]?,
        configuration: HubConnectionRouterConfiguration
    ) -> Duration {
        if method == "worktree.create" {
            return configuration.worktreeRPCTimeout
        }
        if method == "session.create" || method == "session.handoff" {
            if let createWt = params?["createWorktree"], createWt != .null {
                return configuration.worktreeRPCTimeout
            }
        }
        if method == "session.delete" {
            if case .bool(true) = params?["removeWorktree"] {
                return configuration.worktreeRPCTimeout
            }
        }
        if method == "session.git.commit_push" {
            return configuration.worktreeRPCTimeout
        }
        if method == "project.scripts.run" {
            return .seconds(130)
        }
        if method == "harness.catalog.refresh" {
            return .seconds(30)
        }
        return configuration.defaultRPCTimeout
    }

    private static func normalizeMachineIdList(_ ids: [String]?) -> [String]? {
        guard let ids else { return nil }
        var seen = Set<String>()
        var result: [String] = []
        for raw in ids {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && seen.insert(trimmed).inserted {
                result.append(trimmed)
            }
        }
        return result.isEmpty ? nil : result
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
