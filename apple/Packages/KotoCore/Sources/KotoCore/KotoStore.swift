import Foundation
import KotoProtocol
import Observation

/// Normalized, layered-seq client state store for Koto macOS / iOS Clients.
///
/// Design invariants:
/// - Single source of truth is authoritative Machine snapshots & ordered `seq` events.
/// - No optimistic writes, EXCEPT local user message pending bubble keyed by `clientActionId`,
///   which promotes in-place when authoritative `session.user_message` arrives or shows `.failed` on RPC error.
/// - RuntimeRequest approvals wait for Machine CAS; `already_resolved` silently converges and removes pending cards.
/// - Cold-start hydrates immediately from GRDB read-only cache; disconnected mode is strictly read-only
///   while preserving Composer drafts.
@MainActor
@Observable
public final class KotoStore {
    public private(set) var connectionState: ConnectionRouterState = .disconnected
    public private(set) var epochId: String?
    public private(set) var lastMachineSeq: Int = 0
    public private(set) var machine: KotoMachineState?
    public private(set) var machineConfig: KotoMachineConfigView?
    public private(set) var harnessCatalog: KotoHarnessCatalogSnapshot?
    public private(set) var isRefreshingHarnessCatalog: Bool = false
    public private(set) var projectsById: [String: KotoProject] = [:]
    public private(set) var sessionsById: [String: KotoCodingSession] = [:]
    public private(set) var worktreesById: [String: KotoManagedWorktree] = [:]
    public private(set) var sessionDetailsById: [String: SessionDetailState] = [:]
    public private(set) var diffSummariesBySessionId: [String: KotoSessionDiffSummaryResult] = [:]
    public private(set) var pendingRuntimeRequestsById: [String: KotoRuntimeRequest] = [:]
    public private(set) var composerDrafts: [String: String] = [:]
    public private(set) var lastNotice: TransientNotice?
    public private(set) var machineMetrics: KotoMachineMetricsSnapshot?
    public private(set) var isMachineMetricsSubscribed: Bool = false
    public private(set) var wantsMachineMetricsSubscribed: Bool = false
    public private(set) var incompatibleError: KotoError?

    public var isReadOnly: Bool {
        !connectionState.isConnected
    }

    public var projects: [KotoProject] {
        projectsById.values.sorted { lhs, rhs in
            if lhs.name != rhs.name {
                return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
            }
            return lhs.projectId < rhs.projectId
        }
    }

    public var sessions: [KotoCodingSession] {
        sessionsById.values.sorted { lhs, rhs in
            if lhs.lastActivityAt != rhs.lastActivityAt {
                return lhs.lastActivityAt > rhs.lastActivityAt
            }
            return lhs.sessionId < rhs.sessionId
        }
    }

    public var worktrees: [KotoManagedWorktree] {
        worktreesById.values.sorted { lhs, rhs in
            if lhs.createdAt != rhs.createdAt {
                return lhs.createdAt < rhs.createdAt
            }
            return lhs.worktreeId < rhs.worktreeId
        }
    }

    public func worktrees(forProjectId projectId: String) -> [KotoManagedWorktree] {
        worktrees.filter { $0.projectId == projectId && $0.status == .active }
    }

    public var harnesses: [KotoHarnessCatalogEntry] {
        harnessCatalog?.harnesses ?? []
    }

    public func harnessEntry(for harnessId: KotoHarnessId) -> KotoHarnessCatalogEntry? {
        harnesses.first { $0.harnessId == harnessId }
    }

    public func availableThinkingLevels(for sessionId: String) -> [KotoHarnessThinkingOption] {
        guard let session = sessionsById[sessionId] else {
            return []
        }
        if let explicit = session.availableThinkingLevels {
            return explicit
        }
        guard let entry = harnessEntry(for: session.harnessId) else {
            return []
        }
        let targetModelId = session.model ?? entry.defaultModel ?? entry.detectedDefaultModel
        if let targetModelId,
           let model = entry.models.first(where: { $0.id == targetModelId }) {
            return model.supportedThinkingLevels
        }
        return []
    }

    public func handoffSourceSession(for session: KotoCodingSession) -> KotoCodingSession? {
        guard let sourceId = session.handoffFromSessionId else { return nil }
        return sessionsById[sourceId]
    }

    public func handoffDerivedSessions(for sessionId: String) -> [KotoCodingSession] {
        sessions.filter { $0.handoffFromSessionId == sessionId }
    }

    /// Returns the active managed Git Worktree exclusively bound to `sessionId`,
    /// or `nil` if the session is not in a managed worktree or shares it with another session.
    public func exclusiveWorktree(forSessionId sessionId: String) -> KotoManagedWorktree? {
        guard let session = sessionsById[sessionId],
              let worktreeId = session.worktreeId,
              let worktree = worktreesById[worktreeId],
              worktree.status == .active else {
            return nil
        }
        let sharedWithAnother = sessionsById.values.contains {
            $0.sessionId != sessionId && $0.worktreeId == worktreeId
        }
        return sharedWithAnother ? nil : worktree
    }

    public var pendingRuntimeRequests: [KotoRuntimeRequest] {
        pendingRuntimeRequestsById.values.sorted { lhs, rhs in
            if lhs.createdAt != rhs.createdAt {
                return lhs.createdAt < rhs.createdAt
            }
            return lhs.requestId < rhs.requestId
        }
    }

    @ObservationIgnored private let router: ConnectionRouter?
    @ObservationIgnored private let cache: KotoCacheDatabase?
    @ObservationIgnored private let attachmentClient: KotoAttachmentClient
    @ObservationIgnored private var lastKnownLocalMachineId: String?
    @ObservationIgnored private var ephemeralBatcher: EphemeralStreamBatcher?
    @ObservationIgnored private var routerEventsTask: Task<Void, Never>?
    @ObservationIgnored private var machineConfigTask: Task<Void, Never>?
    @ObservationIgnored private var activeSubscribedSessionIds: Set<String> = []
    @ObservationIgnored private var resyncInFlight: Bool = false
    @ObservationIgnored private var sessionResyncInFlight: Set<String> = []
    @ObservationIgnored private var localRuntimeRequestActionIds: Set<String> = []
    @ObservationIgnored private var diffPatchCache = DiffPatchCache()

    public init(
        router: ConnectionRouter? = nil,
        cache: KotoCacheDatabase? = nil,
        attachmentClient: KotoAttachmentClient? = nil,
        ephemeralFlushInterval: Duration = .milliseconds(16)
    ) {
        self.router = router
        self.cache = cache

        // Hydrate immediately from GRDB cache for zero-latency cold start
        let hydrated = try? cache?.loadHydrationState()
        let hydratedLocalMachineId = hydrated?.machine?.machineId
        self.lastKnownLocalMachineId = hydratedLocalMachineId
        self.attachmentClient = attachmentClient ?? KotoAttachmentClient(localMachineId: hydratedLocalMachineId)

        if let hydrated {
            self.epochId = hydrated.epochId
            self.lastMachineSeq = hydrated.lastMachineSeq
            self.machine = hydrated.machine
            for project in hydrated.projects {
                self.projectsById[project.projectId] = project
            }
            for session in hydrated.sessions {
                self.sessionsById[session.sessionId] = session
            }
            for worktree in hydrated.worktrees {
                self.worktreesById[worktree.worktreeId] = worktree
            }
            self.harnessCatalog = hydrated.harnessCatalog
            self.sessionDetailsById = hydrated.sessionDetails
            self.composerDrafts = hydrated.composerDrafts
            rebuildPendingRuntimeRequestsIndex()
        }

        if attachmentClient != nil, let hydratedLocalMachineId {
            observeLocalMachineId(hydratedLocalMachineId)
        }

        self.ephemeralBatcher = EphemeralStreamBatcher(flushInterval: ephemeralFlushInterval) { [weak self] batch in
            self?.applyEphemeralBatch(batch)
        }
    }

    // MARK: - Lifecycle

    public func start() {
        guard let router, routerEventsTask == nil else { return }
        let initialEpoch = self.epochId

        routerEventsTask = Task { @MainActor [weak self] in
            let stream = await router.events()
            await router.start(initialEpochId: initialEpoch)
            for await incoming in stream {
                guard let self, !Task.isCancelled else { break }
                await self.handleRouterIncoming(incoming)
            }
        }
    }

    public func stop() async {
        routerEventsTask?.cancel()
        routerEventsTask = nil
        machineConfigTask?.cancel()
        machineConfigTask = nil
        ephemeralBatcher?.cancel()
        if let router {
            await router.stop()
        }
        markAllSubscriptionsInactive()
    }

    public func refreshDirectory(includingSessionId: String? = nil) {
        if isReadOnly {
            start()
            return
        }
        triggerDirectoryResyncIfConnected(includingSessionId: includingSessionId)
    }

    public func flushPendingEphemerals() {
        ephemeralBatcher?.flushNow()
    }

    public func clearNotice() {
        lastNotice = nil
    }

    // MARK: - Composer Drafts (Allowed in Read-Only / Offline Mode)

    public func composerDraft(for sessionId: String) -> String {
        composerDrafts[sessionId] ?? ""
    }

    public func setComposerDraft(_ text: String, for sessionId: String) {
        if text.isEmpty {
            composerDrafts.removeValue(forKey: sessionId)
        } else {
            composerDrafts[sessionId] = text
        }
        try? cache?.saveComposerDraft(sessionId: sessionId, text: text)
    }

    // MARK: - Session Subscription Lifecycle

    public func openSession(_ sessionId: String) async throws {
        activeSubscribedSessionIds.insert(sessionId)
        if sessionDetailsById[sessionId] == nil {
            sessionDetailsById[sessionId] = SessionDetailState(sessionId: sessionId)
        }
        guard !isReadOnly, let router else {
            // Offline read-only browsing: caller can still read cached SessionDetailState
            return
        }
        try await syncAndSubscribeSession(sessionId, via: router)
    }

    public func closeSession(_ sessionId: String) async {
        activeSubscribedSessionIds.remove(sessionId)
        if var detail = sessionDetailsById[sessionId] {
            detail.isSubscribed = false
            sessionDetailsById[sessionId] = detail
        }
        if !isReadOnly, let router {
            try? await router.unsubscribe(channel: "session:\(sessionId)")
        }
    }

    // MARK: - Write Actions (Strict No-Optimistic-Write Policy, Guarded When Disconnected)

    public func registerProject(
        rootPath: String,
        name: String? = nil,
        maxRuntimeMode: KotoRuntimeMode? = nil,
        worktreeSetupCommand: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProject {
        let router = try requireWritableRouter()
        let result = try await router.registerProject(
            KotoProjectRegisterParams(
                rootPath: rootPath,
                name: name,
                maxRuntimeMode: maxRuntimeMode,
                worktreeSetupCommand: worktreeSetupCommand
            ),
            clientActionId: clientActionId
        )
        // Machine confirmed; update entity (idempotent with authoritative event)
        projectsById[result.project.projectId] = result.project
        try? cache?.upsertProject(result.project)
        return result.project
    }

    public func updateProject(
        projectId: String,
        name: String? = nil,
        maxRuntimeMode: KotoRuntimeMode? = nil,
        worktreeSetupCommand: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProject {
        let router = try requireWritableRouter()
        let result = try await router.updateProject(
            KotoProjectUpdateParams(
                projectId: projectId,
                name: name,
                maxRuntimeMode: maxRuntimeMode,
                worktreeSetupCommand: worktreeSetupCommand
            ),
            clientActionId: clientActionId
        )
        projectsById[result.project.projectId] = result.project
        try? cache?.upsertProject(result.project)
        return result.project
    }

    public func removeProject(
        projectId: String,
        clientActionId: String = UUID().uuidString
    ) async throws {
        let router = try requireWritableRouter()
        _ = try await router.removeProject(
            KotoProjectRemoveParams(projectId: projectId),
            clientActionId: clientActionId
        )
        projectsById.removeValue(forKey: projectId)
        try? cache?.deleteProject(projectId: projectId)
    }

    public var diffPatchCacheHitCount: Int {
        diffPatchCache.hitCount
    }

    public var diffPatchCacheMissCount: Int {
        diffPatchCache.missCount
    }

    public func cachedDiffPatch(
        sessionId: String,
        diffHash: String,
        path: String? = nil,
        scope: KotoGitFileScope = .all
    ) -> KotoSessionDiffPatchResult? {
        diffPatchCache.peek(
            DiffPatchCacheKey(sessionId: sessionId, diffHash: diffHash, path: path, scope: scope)
        )
    }

    @discardableResult
    public func refreshSessionDiffSummary(sessionId: String) async throws -> KotoSessionDiffSummaryResult {
        let router = try requireWritableRouter()
        let summary = try await router.fetchSessionDiffSummary(
            KotoSessionDiffSummaryParams(sessionId: sessionId)
        )
        diffSummariesBySessionId[sessionId] = summary
        return summary
    }

    public func fetchSessionDiffPatch(
        sessionId: String,
        diffHash: String? = nil,
        path: String? = nil,
        scope: KotoGitFileScope = .all
    ) async throws -> KotoSessionDiffPatchResult {
        if let diffHash {
            let key = DiffPatchCacheKey(
                sessionId: sessionId,
                diffHash: diffHash,
                path: path,
                scope: scope
            )
            if let cached = diffPatchCache.get(key) {
                return cached
            }
        }

        let router = try requireWritableRouter()
        let result = try await router.fetchSessionDiffPatch(
            KotoSessionDiffPatchParams(
                sessionId: sessionId,
                diffHash: diffHash,
                path: path,
                scope: scope
            )
        )

        let canonicalKey = DiffPatchCacheKey(
            sessionId: sessionId,
            diffHash: result.diffHash,
            path: result.path ?? path,
            scope: result.scope
        )
        diffPatchCache.set(result, for: canonicalKey)
        if let diffHash, diffHash != result.diffHash {
            let requestedKey = DiffPatchCacheKey(
                sessionId: sessionId,
                diffHash: diffHash,
                path: path,
                scope: scope
            )
            diffPatchCache.set(result, for: requestedKey)
        }
        return result
    }

    @discardableResult
    public func performGitFileAction(
        sessionId: String,
        path: String,
        action: KotoGitFileAction,
        confirmDiscard: Bool = false,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitFileActionResult {
        let router = try requireWritableRouter()
        let result = try await router.performGitFileAction(
            KotoSessionGitFileActionParams(
                sessionId: sessionId,
                path: path,
                action: action,
                confirmDiscard: action == .discard ? confirmDiscard : nil
            ),
            clientActionId: clientActionId
        )
        diffSummariesBySessionId[sessionId] = result.summary
        return result
    }

    public func listProjectBranches(projectId: String) async throws -> KotoProjectBranchesListResult {
        let router = try requireWritableRouter()
        return try await router.listProjectBranches(KotoProjectBranchesListParams(projectId: projectId))
    }

    @discardableResult
    public func refreshWorktrees(
        projectId: String? = nil,
        includeDirtyStatus: Bool = true
    ) async throws -> [KotoManagedWorktree] {
        let router = try requireWritableRouter()
        let result = try await router.listWorktrees(
            KotoWorktreeListParams(projectId: projectId, includeDirtyStatus: includeDirtyStatus)
        )
        let incomingIds = Set(result.worktrees.map(\.worktreeId))
        for existing in worktreesById.values where (projectId == nil || existing.projectId == projectId) && !incomingIds.contains(existing.worktreeId) {
            worktreesById.removeValue(forKey: existing.worktreeId)
            try? cache?.deleteWorktree(worktreeId: existing.worktreeId)
        }
        for worktree in result.worktrees {
            worktreesById[worktree.worktreeId] = worktree
            try? cache?.upsertWorktree(worktree)
        }
        return result.worktrees
    }

    public func createWorktree(
        projectId: String,
        branch: String,
        createBranch: Bool? = nil,
        baseBranch: String? = nil,
        slug: String? = nil,
        runSetupCommand: Bool? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoManagedWorktree {
        let router = try requireWritableRouter()
        let result = try await router.createWorktree(
            KotoWorktreeCreateParams(
                projectId: projectId,
                branch: branch,
                createBranch: createBranch,
                baseBranch: baseBranch,
                slug: slug,
                runSetupCommand: runSetupCommand
            ),
            clientActionId: clientActionId
        )
        worktreesById[result.worktree.worktreeId] = result.worktree
        try? cache?.upsertWorktree(result.worktree)
        return result.worktree
    }

    @discardableResult
    public func removeWorktree(
        worktreeId: String,
        force: Bool = false,
        deleteBranch: Bool = false,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoWorktreeRemoveResult {
        let router = try requireWritableRouter()
        let result = try await router.removeWorktree(
            KotoWorktreeRemoveParams(
                worktreeId: worktreeId,
                force: force,
                deleteBranch: deleteBranch
            ),
            clientActionId: clientActionId
        )
        worktreesById.removeValue(forKey: worktreeId)
        try? cache?.deleteWorktree(worktreeId: worktreeId)
        return result
    }

    public func createSession(
        projectId: String,
        harnessId: KotoHarnessId? = nil,
        title: String? = nil,
        runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil,
        worktreeId: String? = nil,
        createWorktree: KotoSessionCreateWorktreeSpec? = nil,
        prompt: String? = nil,
        attachments: [KotoAttachmentMetadata] = [],
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        let router = try requireWritableRouter()
        let attachmentIds = attachments.isEmpty ? nil : attachments.map(\.attachmentId)
        let result = try await router.createSession(
            KotoSessionCreateParams(
                projectId: projectId,
                harnessId: harnessId,
                title: title,
                runtimeMode: runtimeMode,
                interactionMode: interactionMode,
                model: model,
                thinkingLevel: thinkingLevel,
                worktreeId: worktreeId,
                createWorktree: createWorktree,
                prompt: prompt,
                attachmentIds: attachmentIds
            ),
            clientActionId: clientActionId
        )
        sessionsById[result.session.sessionId] = result.session
        try? cache?.upsertSession(result.session)
        return result.session
    }

    @discardableResult
    public func handoffSession(
        sourceSessionId: String,
        targetHarnessId: KotoHarnessId,
        targetProjectId: String? = nil,
        title: String? = nil,
        runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil,
        origin: KotoSessionOrigin? = nil,
        worktreeId: String? = nil,
        createWorktree: KotoSessionCreateWorktreeSpec? = nil,
        useMainWorkspace: Bool? = nil,
        note: String? = nil,
        autoStartTurn: Bool? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionHandoffResult {
        let router = try requireWritableRouter()
        let result = try await router.handoffSession(
            KotoSessionHandoffParams(
                sourceSessionId: sourceSessionId,
                targetHarnessId: targetHarnessId,
                targetProjectId: targetProjectId,
                title: title,
                runtimeMode: runtimeMode,
                interactionMode: interactionMode,
                model: model,
                thinkingLevel: thinkingLevel,
                origin: origin,
                worktreeId: worktreeId,
                createWorktree: createWorktree,
                useMainWorkspace: useMainWorkspace,
                note: note,
                autoStartTurn: autoStartTurn
            ),
            clientActionId: clientActionId
        )
        sessionsById[result.session.sessionId] = result.session
        try? cache?.upsertSession(result.session)
        return result
    }

    public func configureHubAttachmentEndpoint(_ endpoint: KotoHubAttachmentEndpoint?) async {
        await attachmentClient.setHubEndpoint(endpoint)
    }

    public func attachmentTarget(forSessionId sessionId: String) -> KotoAttachmentTarget {
        if let machineId = sessionsById[sessionId]?.machineId {
            return .codingSession(machineId: machineId)
        }
        return .localMachine
    }

    @discardableResult
    public func uploadAttachment(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource? = nil,
        target: KotoAttachmentTarget = .localMachine,
        attachmentId: String? = nil
    ) async throws -> KotoAttachmentMetadata {
        let effectiveLocalId = machine?.machineId ?? lastKnownLocalMachineId
        if let effectiveLocalId {
            lastKnownLocalMachineId = effectiveLocalId
            await attachmentClient.setLocalMachineId(effectiveLocalId)
        }
        let route = try await attachmentClient.resolveRoute(
            for: target,
            localMachineId: effectiveLocalId
        )
        if route == .localLoopback {
            _ = try requireWritableRouter()
        }
        return try await attachmentClient.upload(
            data: data,
            filename: filename,
            mimeType: mimeType,
            source: source,
            target: target,
            attachmentId: attachmentId
        )
    }

    public func fetchAttachmentData(
        for attachment: KotoAttachmentMetadata,
        target: KotoAttachmentTarget = .localMachine
    ) async throws -> AttachmentDownloadResult {
        if attachment.status == .expired {
            return .expired(metadata: attachment)
        }
        if let cached = await attachmentClient.cachedData(for: attachment.attachmentId) {
            return .available(data: cached, contentType: attachment.mimeType)
        }
        let effectiveLocalId = machine?.machineId ?? lastKnownLocalMachineId
        if let effectiveLocalId {
            lastKnownLocalMachineId = effectiveLocalId
            await attachmentClient.setLocalMachineId(effectiveLocalId)
        }
        let route = try await attachmentClient.resolveRoute(
            for: target,
            localMachineId: effectiveLocalId
        )
        if route == .localLoopback, isReadOnly {
            throw KotoCoreError.readOnlyDisconnected
        }
        let result = try await attachmentClient.download(
            attachmentId: attachment.attachmentId,
            target: target
        )
        if case .expired(let updatedMetadata) = result {
            markAttachmentExpiredInMemory(
                attachmentId: attachment.attachmentId,
                updatedMetadata: updatedMetadata
            )
        }
        return result
    }

    public func cachedAttachmentData(for attachmentId: String) async -> Data? {
        await attachmentClient.cachedData(for: attachmentId)
    }

    private func observeLocalMachineId(_ machineId: String?) {
        guard let trimmed = machineId?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return
        }
        lastKnownLocalMachineId = trimmed
        let client = attachmentClient
        Task {
            await client.setLocalMachineId(trimmed)
        }
    }

    private func markAttachmentExpiredInMemory(
        attachmentId: String,
        updatedMetadata: KotoAttachmentMetadata?
    ) {
        let nowIso = ISO8601DateFormatter().string(from: Date())
        for (sessionId, var detail) in sessionDetailsById {
            var changed = false
            for idx in detail.transcript.indices {
                if case .userMessage(let text, var atts, let actionId, let deliveryState) = detail.transcript[idx].kind {
                    var attChanged = false
                    for attIdx in atts.indices where atts[attIdx].attachmentId == attachmentId {
                        if let updatedMetadata {
                            atts[attIdx] = updatedMetadata
                        } else {
                            let old = atts[attIdx]
                            atts[attIdx] = KotoAttachmentMetadata(
                                attachmentId: old.attachmentId,
                                filename: old.filename,
                                mimeType: old.mimeType,
                                kind: old.kind,
                                source: old.source,
                                sizeBytes: old.sizeBytes,
                                sha256: old.sha256,
                                status: .expired,
                                textPreview: old.textPreview,
                                createdAt: old.createdAt,
                                expiresAt: old.expiresAt,
                                expiredAt: old.expiredAt ?? nowIso,
                                lastAccessedAt: old.lastAccessedAt
                            )
                        }
                        attChanged = true
                    }
                    if attChanged {
                        detail.transcript[idx].kind = .userMessage(
                            text: text,
                            attachments: atts,
                            clientActionId: actionId,
                            deliveryState: deliveryState
                        )
                        changed = true
                    }
                }
            }
            if changed {
                sessionDetailsById[sessionId] = detail
            }
        }
    }

    /// Sends a user prompt to a Coding Session.
    ///
    /// This is the ONLY operation that inserts a local pending UI placeholder (keyed by `clientActionId`).
    /// When the authoritative `session.user_message` event arrives with the same `clientActionId`,
    /// the bubble promotes in-place to `.confirmed(seq:)`. If the RPC fails, it transitions to `.failed(error)`.
    @discardableResult
    public func sendPrompt(
        sessionId: String,
        prompt: String,
        attachments: [KotoAttachmentMetadata] = [],
        runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil,
        clientActionId: String = UUID().uuidString,
        clearDraft: Bool = true
    ) async throws -> KotoSessionPromptResult {
        let router = try requireWritableRouter()

        let now = ISO8601DateFormatter().string(from: Date())
        let pendingId = Self.actionEntryId(clientActionId)
        var detail = sessionDetailsById[sessionId] ?? SessionDetailState(sessionId: sessionId)
        if !detail.transcript.contains(where: { $0.id == pendingId }) {
            detail.transcript.append(
                TranscriptEntry(
                    id: pendingId,
                    seq: nil,
                    turnId: nil,
                    timestamp: now,
                    kind: .userMessage(
                        text: prompt,
                        attachments: attachments,
                        clientActionId: clientActionId,
                        deliveryState: .pending
                    )
                )
            )
            sessionDetailsById[sessionId] = detail
        }

        if clearDraft {
            setComposerDraft("", for: sessionId)
        }

        let attachmentIds = attachments.isEmpty ? nil : attachments.map(\.attachmentId)

        do {
            let result = try await router.promptSession(
                KotoSessionPromptParams(
                    sessionId: sessionId,
                    prompt: prompt,
                    attachmentIds: attachmentIds,
                    runtimeMode: runtimeMode,
                    interactionMode: interactionMode,
                    model: model,
                    thinkingLevel: thinkingLevel
                ),
                clientActionId: clientActionId
            )
            var updatedDetail = sessionDetailsById[sessionId] ?? SessionDetailState(sessionId: sessionId)
            if result.steered == true {
                // Native mid-turn steer continues the existing active turn in place without queueing.
                if updatedDetail.activeTurn == nil {
                    updatedDetail.activeTurn = result.turn
                }
            } else if result.queued {
                if !updatedDetail.queuedTurns.contains(where: { $0.turnId == result.turn.turnId }) {
                    updatedDetail.queuedTurns.append(result.turn)
                }
            } else if updatedDetail.activeTurn?.turnId != result.turn.turnId {
                updatedDetail.activeTurn = result.turn
            }
            sessionDetailsById[sessionId] = updatedDetail
            return result
        } catch {
            let kotoError: KotoError
            if let coreErr = error as? KotoCoreError, let wireErr = coreErr.kotoError {
                kotoError = wireErr
            } else {
                kotoError = KotoError(
                    code: .internalError,
                    message: error.localizedDescription,
                    retryable: true
                )
            }
            markPendingUserMessageFailed(sessionId: sessionId, clientActionId: clientActionId, error: kotoError)
            throw error
        }
    }

    /// Retries a previously `.failed` local user message entry with a fresh `clientActionId`
    /// without clearing any unrelated draft currently typed in the Composer.
    @discardableResult
    public func retryFailedUserMessage(
        sessionId: String,
        entryId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionPromptResult {
        _ = try requireWritableRouter()

        guard var detail = sessionDetailsById[sessionId],
              let index = detail.transcript.firstIndex(where: { $0.id == entryId }),
              case .userMessage(let text, let attachments, _, .failed) = detail.transcript[index].kind else {
            throw KotoCoreError.wire(
                KotoError(code: .notFound, message: "未找到可重试的失败消息", retryable: false)
            )
        }

        detail.transcript.remove(at: index)
        sessionDetailsById[sessionId] = detail

        return try await sendPrompt(
            sessionId: sessionId,
            prompt: text,
            attachments: attachments,
            clientActionId: clientActionId,
            clearDraft: false
        )
    }

    public func cancelTurn(
        sessionId: String,
        turnId: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionCancelResult {
        let router = try requireWritableRouter()
        return try await router.cancelSession(
            KotoSessionCancelParams(sessionId: sessionId, turnId: turnId),
            clientActionId: clientActionId
        )
    }

    // MARK: - Local Loopback Interactive PTY

    public func spawnPty(_ params: KotoPtySpawnParams) async throws -> KotoPtySpawnResult {
        let router = try requireWritableRouter()
        return try await router.spawnPty(params)
    }

    public func resizePty(_ params: KotoPtyResizeParams) async throws -> KotoPtyResizeResult {
        let router = try requireWritableRouter()
        return try await router.resizePty(params)
    }

    public func closePty(_ params: KotoPtyCloseParams) async throws -> KotoPtyCloseResult {
        let router = try requireWritableRouter()
        return try await router.closePty(params)
    }

    public func subscribePty(ptyId: String) async throws -> AsyncStream<PtyStreamEvent> {
        let router = try requireWritableRouter()
        return await router.subscribePty(ptyId: ptyId)
    }

    public func sendPtyInput(ptyId: String, data: Data) async throws {
        let router = try requireWritableRouter()
        try await router.sendPtyInput(ptyId: ptyId, data: data)
    }

    public func closePtyStream(ptyId: String) async {
        guard let router else { return }
        await router.closePtyStream(ptyId: ptyId)
    }

    public func commitAndPushSession(
        sessionId: String,
        message: String,
        stageAll: Bool = true,
        push: Bool = true,
        remote: String? = nil,
        branch: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitCommitPushResult {
        let router = try requireWritableRouter()
        let result = try await router.commitAndPushSession(
            KotoSessionGitCommitPushParams(
                sessionId: sessionId,
                message: message,
                stageAll: stageAll,
                push: push,
                remote: remote,
                branch: branch
            ),
            clientActionId: clientActionId
        )
        diffSummariesBySessionId[sessionId] = result.summary
        return result
    }

    public func checkoutSessionBranch(
        sessionId: String,
        branch: String,
        createBranch: Bool = false,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitCheckoutResult {
        let router = try requireWritableRouter()
        let result = try await router.checkoutSessionBranch(
            KotoSessionGitCheckoutParams(
                sessionId: sessionId,
                branch: branch,
                createBranch: createBranch
            ),
            clientActionId: clientActionId
        )
        diffSummariesBySessionId[sessionId] = result.summary
        return result
    }

    public func updateProjectScripts(
        projectId: String,
        scripts: [KotoProjectQuickScript],
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProject {
        let router = try requireWritableRouter()
        let result = try await router.updateProjectScripts(
            KotoProjectScriptsUpdateParams(projectId: projectId, scripts: scripts),
            clientActionId: clientActionId
        )
        projectsById[result.project.projectId] = result.project
        try? cache?.upsertProject(result.project)
        return result.project
    }

    public func runProjectScript(
        projectId: String,
        scriptId: String,
        sessionId: String? = nil,
        timeoutMs: Int? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectScriptRunResult {
        let router = try requireWritableRouter()
        return try await router.runProjectScript(
            KotoProjectScriptRunParams(
                projectId: projectId,
                scriptId: scriptId,
                sessionId: sessionId,
                timeoutMs: timeoutMs
            ),
            clientActionId: clientActionId
        )
    }

    public func setMachineMetricsEnabled(
        _ enabled: Bool,
        intervalMs: Int? = nil
    ) async throws {
        let previous = wantsMachineMetricsSubscribed
        wantsMachineMetricsSubscribed = enabled
        guard let router, connectionState.isConnected else {
            if !enabled {
                isMachineMetricsSubscribed = false
            }
            return
        }
        do {
            if enabled {
                let result = try await router.subscribeMachineMetrics(intervalMs: intervalMs)
                isMachineMetricsSubscribed = result.subscribed
                if let initial = result.initialSnapshot {
                    machineMetrics = initial
                }
            } else {
                let result = try await router.unsubscribeMachineMetrics()
                isMachineMetricsSubscribed = result.subscribed
            }
        } catch {
            wantsMachineMetricsSubscribed = previous
            throw error
        }
    }

    @discardableResult
    public func fetchHarnessCatalog(
        harnessIds: [KotoHarnessId]? = nil
    ) async throws -> KotoHarnessCatalogSnapshot {
        let router = try requireWritableRouter()
        let result = try await router.fetchHarnessCatalog(
            KotoHarnessCatalogGetParams(harnessIds: harnessIds)
        )
        applyHarnessCatalog(result.catalog, isPartial: harnessIds != nil && !(harnessIds?.isEmpty ?? true))
        return harnessCatalog ?? result.catalog
    }

    @discardableResult
    public func refreshHarnessCatalog(
        harnessIds: [KotoHarnessId]? = nil
    ) async throws -> KotoHarnessCatalogSnapshot {
        let router = try requireWritableRouter()
        isRefreshingHarnessCatalog = true
        defer { isRefreshingHarnessCatalog = false }
        let result = try await router.refreshHarnessCatalog(
            KotoHarnessCatalogRefreshParams(harnessIds: harnessIds)
        )
        applyHarnessCatalog(result.catalog, isPartial: harnessIds != nil && !(harnessIds?.isEmpty ?? true))
        return harnessCatalog ?? result.catalog
    }

    @discardableResult
    public func updateMachineConfig(
        name: String? = nil,
        harnesses: [KotoHarnessConfigPatch]? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMachineConfigView {
        let router = try requireWritableRouter()
        let result = try await router.updateMachineConfig(
            KotoMachineConfigUpdateParams(name: name, harnesses: harnesses),
            clientActionId: clientActionId
        )
        machineConfig = result.config
        return result.config
    }

    public func updateSessionStrategy(
        sessionId: String,
        runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        let router = try requireWritableRouter()
        let result = try await router.updateSessionStrategy(
            KotoSessionStrategyUpdateParams(
                sessionId: sessionId,
                runtimeMode: runtimeMode,
                interactionMode: interactionMode,
                model: model,
                thinkingLevel: thinkingLevel
            ),
            clientActionId: clientActionId
        )
        sessionsById[result.session.sessionId] = result.session
        try? cache?.upsertSession(result.session)
        return result.session
    }

    @discardableResult
    public func settleSession(
        sessionId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        let router = try requireWritableRouter()
        let result = try await router.settleSession(
            KotoSessionSettleParams(sessionId: sessionId),
            clientActionId: clientActionId
        )
        sessionsById[result.session.sessionId] = result.session
        try? cache?.upsertSession(result.session)
        return result.session
    }

    @discardableResult
    public func reopenSession(
        sessionId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        let router = try requireWritableRouter()
        let result = try await router.reopenSession(
            KotoSessionReopenParams(sessionId: sessionId),
            clientActionId: clientActionId
        )
        sessionsById[result.session.sessionId] = result.session
        try? cache?.upsertSession(result.session)
        return result.session
    }

    @discardableResult
    public func renameSession(
        sessionId: String,
        title: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        let router = try requireWritableRouter()
        let result = try await router.renameSession(
            KotoSessionRenameParams(sessionId: sessionId, title: title),
            clientActionId: clientActionId
        )
        sessionsById[result.session.sessionId] = result.session
        try? cache?.upsertSession(result.session)
        return result.session
    }

    @discardableResult
    public func deleteSession(
        sessionId: String,
        removeWorktree: Bool = false,
        forceRemoveWorktree: Bool = false,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionDeleteResult {
        let router = try requireWritableRouter()
        let result = try await router.deleteSession(
            KotoSessionDeleteParams(
                sessionId: sessionId,
                removeWorktree: removeWorktree,
                forceRemoveWorktree: forceRemoveWorktree
            ),
            clientActionId: clientActionId
        )
        removeSessionLocally(sessionId: sessionId)
        if result.worktreeRemoved, let removedWorktreeId = result.removedWorktreeId {
            worktreesById.removeValue(forKey: removedWorktreeId)
            try? cache?.deleteWorktree(worktreeId: removedWorktreeId)
        }
        return result
    }

    /// Responds to a pending RuntimeRequest via Machine atomic CAS (First-Response-Wins).
    ///
    /// - Does NOT optimistically remove the card before the Machine responds.
    /// - On `already_resolved`, silently removes the pending card and records a light notice
    ///   without throwing, preventing ghost approval popups.
    public func respondToRuntimeRequest(
        sessionId: String,
        requestId: String,
        decision: KotoRuntimeRequestDecision,
        selectedOptionId: String? = nil,
        responsePayload: [String: KotoJSONValue]? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws {
        let router = try requireWritableRouter()
        localRuntimeRequestActionIds.insert(clientActionId)
        do {
            let result = try await router.respondToRuntimeRequest(
                KotoSessionRuntimeRequestRespondParams(
                    sessionId: sessionId,
                    requestId: requestId,
                    decision: decision,
                    selectedOptionId: selectedOptionId,
                    responsePayload: responsePayload
                ),
                clientActionId: clientActionId
            )
            resolveRuntimeRequestLocally(result.request)
        } catch let error as KotoCoreError {
            localRuntimeRequestActionIds.remove(clientActionId)
            if case .wire(let kotoErr) = error, kotoErr.code == .alreadyResolved {
                removePendingRuntimeRequest(sessionId: sessionId, requestId: requestId)
                lastNotice = .alreadyResolvedOnAnotherDevice(requestId: requestId)
                return
            }
            throw error
        } catch {
            localRuntimeRequestActionIds.remove(clientActionId)
            throw error
        }
    }

    // MARK: - Deterministic Reducers (Public for Testing & Direct Sync)

    public func applyDirectorySnapshot(
        _ snapshot: KotoMachineDirectorySnapshot,
        markSessionDetailsStale: Bool
    ) {
        epochId = snapshot.epochId
        lastMachineSeq = snapshot.machineSeq
        machine = snapshot.machine
        observeLocalMachineId(snapshot.machine.machineId)

        var nextProjects: [String: KotoProject] = [:]
        for project in snapshot.projects {
            nextProjects[project.projectId] = project
        }
        projectsById = nextProjects

        var nextSessions: [String: KotoCodingSession] = [:]
        for session in snapshot.sessions ?? [] {
            nextSessions[session.sessionId] = session
        }
        sessionsById = nextSessions

        var nextWorktrees: [String: KotoManagedWorktree] = [:]
        for worktree in snapshot.worktrees ?? [] {
            nextWorktrees[worktree.worktreeId] = worktree
        }
        worktreesById = nextWorktrees

        if let incomingCatalog = snapshot.harnessCatalog {
            harnessCatalog = incomingCatalog
        }

        if markSessionDetailsStale {
            let validSessionIds = Set(nextSessions.keys)
            for sessionId in Array(sessionDetailsById.keys) where !validSessionIds.contains(sessionId) {
                sessionDetailsById.removeValue(forKey: sessionId)
            }
            try? cache?.pruneSessionDetails(keeping: validSessionIds)
            markAllSessionDetailsStaleLocally()
        }

        try? cache?.saveDirectoryState(
            epochId: snapshot.epochId,
            lastMachineSeq: snapshot.machineSeq,
            machine: snapshot.machine,
            projects: snapshot.projects,
            sessions: snapshot.sessions ?? [],
            worktrees: snapshot.worktrees ?? [],
            harnessCatalog: harnessCatalog,
            replaceAll: true
        )
    }

    public func applyMachineEvent(_ frame: KotoEventFrame) {
        let eventType = decodeEnum(KotoMachineEventType.self, rawValue: frame.event)

        if eventType == .syncResyncRequired {
            if let payload = try? KotoJSONCodec.decode(KotoResyncRequiredPayload.self, from: frame.payload) {
                applyDirectorySnapshot(payload.snapshot, markSessionDetailsStale: true)
                lastNotice = .resyncedDirectory(reason: payload.reason)
            }
            return
        }

        // Detect epoch change on live machine event
        if let currentEpoch = epochId, currentEpoch != frame.epochId {
            markAllSessionDetailsStaleLocally()
            triggerDirectoryResyncIfConnected()
            return
        }

        // Ignore already-applied or duplicate seqs within the same epoch
        if epochId == frame.epochId && frame.seq <= lastMachineSeq {
            return
        }

        epochId = frame.epochId
        lastMachineSeq = frame.seq

        switch eventType {
        case .projectRegistered:
            if let payload = try? KotoJSONCodec.decode(KotoProjectRegisteredPayload.self, from: frame.payload) {
                projectsById[payload.project.projectId] = payload.project
                try? cache?.upsertProject(payload.project)
            }
        case .projectUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoProjectUpdatedPayload.self, from: frame.payload) {
                projectsById[payload.project.projectId] = payload.project
                try? cache?.upsertProject(payload.project)
            }
        case .projectRemoved:
            if let payload = try? KotoJSONCodec.decode(KotoProjectRemovedPayload.self, from: frame.payload) {
                projectsById.removeValue(forKey: payload.projectId)
                try? cache?.deleteProject(projectId: payload.projectId)
            }
        case .worktreeCreated:
            if let payload = try? KotoJSONCodec.decode(KotoWorktreeCreatedPayload.self, from: frame.payload) {
                worktreesById[payload.worktree.worktreeId] = payload.worktree
                try? cache?.upsertWorktree(payload.worktree)
            }
        case .worktreeRemoved:
            if let payload = try? KotoJSONCodec.decode(KotoWorktreeRemovedPayload.self, from: frame.payload) {
                worktreesById.removeValue(forKey: payload.worktreeId)
                try? cache?.deleteWorktree(worktreeId: payload.worktreeId)
            }
        case .machineStatusChanged:
            if let payload = try? KotoJSONCodec.decode(KotoMachineStatusChangedPayload.self, from: frame.payload) {
                machine = payload.machine
                observeLocalMachineId(payload.machine.machineId)
            }
        case .harnessCatalogUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoHarnessCatalogUpdatedPayload.self, from: frame.payload) {
                applyHarnessCatalog(payload.catalog, isPartial: false)
            }
        case .sessionCreated:
            if let payload = try? KotoJSONCodec.decode(KotoSessionCreatedPayload.self, from: frame.payload) {
                sessionsById[payload.session.sessionId] = payload.session
                try? cache?.upsertSession(payload.session)
            }
        case .sessionUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoSessionUpdatedPayload.self, from: frame.payload) {
                sessionsById[payload.session.sessionId] = payload.session
                try? cache?.upsertSession(payload.session)
            }
        case .sessionDeleted:
            if let payload = try? KotoJSONCodec.decode(KotoSessionDeletedPayload.self, from: frame.payload) {
                removeSessionLocally(sessionId: payload.sessionId)
                if payload.removedWorktree == true, let worktreeId = payload.worktreeId {
                    worktreesById.removeValue(forKey: worktreeId)
                    try? cache?.deleteWorktree(worktreeId: worktreeId)
                }
            }
        case .syncResyncRequired, .unknown:
            break
        }

        try? cache?.updateSyncMetadata(epochId: epochId, lastMachineSeq: lastMachineSeq, machine: machine)
    }

    public func applySessionSnapshot(_ snapshot: KotoSessionSnapshot) {
        let sessionId = snapshot.session.sessionId
        sessionsById[sessionId] = snapshot.session
        try? cache?.upsertSession(snapshot.session)

        // Preserve any local unconfirmed pending/failed bubbles whose clientActionId is not yet in snapshot events
        let existingPendingOrFailed: [TranscriptEntry] = (sessionDetailsById[sessionId]?.transcript ?? []).filter { entry in
            if case .userMessage(_, _, _, let state) = entry.kind {
                if case .confirmed = state { return false }
                return true
            }
            return false
        }

        var detail = SessionDetailState(
            sessionId: sessionId,
            epochId: snapshot.epochId,
            lastSessionSeq: 0,
            isStale: false,
            isSubscribed: activeSubscribedSessionIds.contains(sessionId),
            activeTurn: snapshot.activeTurn,
            queuedTurns: snapshot.queuedTurns,
            pendingRuntimeRequests: snapshot.pendingRuntimeRequests,
            events: [],
            transcript: [],
            activeDraft: snapshot.draftSnapshot.map { ActiveTurnDraft(from: $0) }
        )

        // Replay recentEvents in seq order to construct normalized transcript
        let sortedEvents = snapshot.recentEvents.sorted { $0.seq < $1.seq }
        for eventFrame in sortedEvents {
            reduceSessionEvent(eventFrame, into: &detail, emitNotices: false)
        }

        // Ensure authoritative snapshot fields win after replay
        detail.epochId = snapshot.epochId
        detail.lastSessionSeq = max(detail.lastSessionSeq, snapshot.sessionSeq)
        detail.activeTurn = snapshot.activeTurn
        detail.queuedTurns = snapshot.queuedTurns
        detail.pendingRuntimeRequests = snapshot.pendingRuntimeRequests
        detail.activeDraft = snapshot.draftSnapshot.map { ActiveTurnDraft(from: $0) }
        detail.isStale = false

        // Re-attach any pending/failed bubbles that haven't been confirmed in snapshot
        for pending in existingPendingOrFailed {
            if !detail.transcript.contains(where: { $0.id == pending.id }) {
                detail.transcript.append(pending)
            }
        }

        sessionDetailsById[sessionId] = detail
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.saveSessionDetail(detail)
    }

    public func applySessionEvent(_ frame: KotoEventFrame) {
        // Flush any buffered ephemeral deltas before applying authoritative event
        ephemeralBatcher?.flushNow()

        guard let sessionId = Self.sessionId(fromChannel: frame.channel) else {
            return
        }

        var detail = sessionDetailsById[sessionId] ?? SessionDetailState(sessionId: sessionId)

        // If epoch changed on session stream, mark stale and trigger resync
        let detailEpochMismatch = detail.epochId != nil && detail.epochId != frame.epochId
        let storeEpochMismatch = epochId != nil && epochId != frame.epochId
        if detailEpochMismatch || storeEpochMismatch {
            detail.isStale = true
            detail.pendingRuntimeRequests = []
            sessionDetailsById[sessionId] = detail
            rebuildPendingRuntimeRequestsIndex()
            try? cache?.saveSessionDetail(detail)
            if storeEpochMismatch {
                markAllSessionDetailsStaleLocally()
                triggerDirectoryResyncIfConnected(includingSessionId: sessionId)
            } else {
                triggerSessionResyncIfConnected(sessionId: sessionId)
            }
            return
        }

        // Deduplicate by seq
        if detail.epochId == frame.epochId && frame.seq <= detail.lastSessionSeq {
            return
        }

        reduceSessionEvent(frame, into: &detail, emitNotices: true)
        sessionDetailsById[sessionId] = detail
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.saveSessionDetail(detail)
    }

    public func enqueueEphemeral(_ frame: KotoEphemeralFrame) {
        ephemeralBatcher?.enqueue(frame)
    }

    public func applyEphemeralBatch(_ frames: [KotoEphemeralFrame]) {
        var modifiedSessions: [String: SessionDetailState] = [:]

        for frame in frames {
            if frame.channel == "events" {
                let machineEphemeral = decodeEnum(KotoMachineEphemeralEventType.self, rawValue: frame.event)
                if machineEphemeral == .machineMetricsUpdated,
                   let payload = try? KotoJSONCodec.decode(KotoMachineMetricsSnapshot.self, from: frame.payload) {
                    machineMetrics = payload
                }
                continue
            }

            guard let sessionId = Self.sessionId(fromChannel: frame.channel) else {
                continue
            }
            var detail = modifiedSessions[sessionId]
                ?? sessionDetailsById[sessionId]
                ?? SessionDetailState(sessionId: sessionId)

            let eventType = decodeEnum(KotoSessionEphemeralEventType.self, rawValue: frame.event)
            switch eventType {
            case .turnDraftSnapshot:
                if let payload = try? KotoJSONCodec.decode(KotoTurnDraftSnapshotPayload.self, from: frame.payload) {
                    detail.activeDraft = ActiveTurnDraft(from: payload)
                }

            case .turnTextDelta:
                if let payload = try? KotoJSONCodec.decode(KotoTurnStreamDeltaPayload.self, from: frame.payload) {
                    updateActiveDraft(
                        in: &detail,
                        sessionId: sessionId,
                        turnId: payload.turnId,
                        chunkIndex: payload.chunkIndex,
                        timestamp: frame.timestamp
                    ) { draft in
                        draft.text += payload.delta
                    }
                }

            case .turnThinkingDelta:
                if let payload = try? KotoJSONCodec.decode(KotoTurnStreamDeltaPayload.self, from: frame.payload) {
                    updateActiveDraft(
                        in: &detail,
                        sessionId: sessionId,
                        turnId: payload.turnId,
                        chunkIndex: payload.chunkIndex,
                        timestamp: frame.timestamp
                    ) { draft in
                        draft.thinking += payload.delta
                    }
                }

            case .turnToolCallDelta:
                if let payload = try? KotoJSONCodec.decode(KotoTurnToolCallDeltaPayload.self, from: frame.payload) {
                    updateActiveDraft(
                        in: &detail,
                        sessionId: sessionId,
                        turnId: payload.turnId,
                        chunkIndex: payload.chunkIndex,
                        timestamp: frame.timestamp
                    ) { draft in
                        if let existingIndex = draft.toolCalls.firstIndex(where: { $0.toolCallId == payload.toolCall.toolCallId }) {
                            draft.toolCalls[existingIndex] = payload.toolCall
                        } else {
                            draft.toolCalls.append(payload.toolCall)
                        }
                    }
                }

            case .unknown:
                break
            }

            modifiedSessions[sessionId] = detail
        }

        // Single batched write back to @Observable dictionary
        for (sessionId, detail) in modifiedSessions {
            sessionDetailsById[sessionId] = detail
        }
    }

    /// Directly mark a pending user message bubble as failed (useful for deterministic reducer tests).
    public func markPendingUserMessageFailed(
        sessionId: String,
        clientActionId: String,
        error: KotoError
    ) {
        guard var detail = sessionDetailsById[sessionId] else { return }
        let targetId = Self.actionEntryId(clientActionId)
        guard let index = detail.transcript.firstIndex(where: { $0.id == targetId }) else { return }
        if case .userMessage(let text, let attachments, let actionId, let state) = detail.transcript[index].kind,
           case .pending = state {
            detail.transcript[index].kind = .userMessage(
                text: text,
                attachments: attachments,
                clientActionId: actionId,
                deliveryState: .failed(error)
            )
            sessionDetailsById[sessionId] = detail
        }
    }

    // MARK: - Internal Router Event Handling

    private func handleRouterIncoming(_ incoming: RouterIncomingEvent) async {
        switch incoming {
        case .stateChanged(let newState):
            connectionState = newState
            switch newState {
            case .connected(let info):
                incompatibleError = nil
                await handleConnected(info)
            case .incompatible(let err):
                incompatibleError = err
                lastNotice = .protocolIncompatible(err)
                markAllSubscriptionsInactive()
            case .disconnected, .reconnecting:
                isMachineMetricsSubscribed = false
                markAllSubscriptionsInactive()
            case .connecting:
                break
            }

        case .event(let eventFrame):
            if eventFrame.channel == "events" {
                applyMachineEvent(eventFrame)
            } else if eventFrame.channel.hasPrefix("session:") {
                applySessionEvent(eventFrame)
            }

        case .ephemeral(let ephemeralFrame):
            enqueueEphemeral(ephemeralFrame)

        case .binary:
            break
        }
    }

    private func handleConnected(_ info: ConnectedMachineInfo) async {
        guard let router else { return }

        let trimmedMachineId = info.machineId.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedMachineId.isEmpty {
            lastKnownLocalMachineId = trimmedMachineId
            await attachmentClient.setLocalMachineId(trimmedMachineId)
        }

        if let existingEpoch = epochId, existingEpoch != info.epochId {
            markAllSessionDetailsStaleLocally()
        }

        do {
            let outcome = try await router.subscribeEvents(
                afterSeq: lastMachineSeq,
                epochId: epochId
            )

            switch outcome {
            case .subscribed(let ack):
                let epochChanged = epochId != nil && epochId != ack.epochId
                epochId = ack.epochId
                if epochChanged {
                    lastMachineSeq = ack.machineSeq
                    markAllSessionDetailsStaleLocally()
                }
                if machine == nil || epochChanged {
                    // Cold start with empty cache or new epoch -> fetch full directory snapshot
                    let snapshot = try await router.fetchDirectorySnapshot()
                    applyDirectorySnapshot(snapshot, markSessionDetailsStale: epochChanged)
                } else {
                    // Only advance cursor directly when Machine reports up_to_date.
                    // In .incremental mode, replayed event frames follow this ack and advance lastMachineSeq as they reduce.
                    if ack.mode == .upToDate {
                        lastMachineSeq = max(lastMachineSeq, ack.machineSeq)
                    }
                    try? cache?.updateSyncMetadata(
                        epochId: epochId,
                        lastMachineSeq: lastMachineSeq,
                        machine: machine
                    )
                }

            case .resyncRequired(let payload):
                applyDirectorySnapshot(payload.snapshot, markSessionDetailsStale: true)
                lastNotice = .resyncedDirectory(reason: payload.reason)
            }

            // Re-subscribe all open sessions seamlessly
            for sessionId in activeSubscribedSessionIds {
                try? await syncAndSubscribeSession(sessionId, via: router)
            }

            // Restore on-demand machine metrics subscription if toggled on by user
            if wantsMachineMetricsSubscribed {
                if let metricsAck = try? await router.subscribeMachineMetrics() {
                    isMachineMetricsSubscribed = metricsAck.subscribed
                    if let initial = metricsAck.initialSnapshot {
                        machineMetrics = initial
                    }
                }
            }

            // Populate machineConfig asynchronously so non-essential RPC never blocks sync
            refreshMachineConfig(via: router)
        } catch {
            // Connection dropped mid-sync; router reconnect loop will retry
        }
    }

    private func syncAndSubscribeSession(_ sessionId: String, via router: ConnectionRouter) async throws {
        let existing = sessionDetailsById[sessionId]
        let needsFullResync = existing == nil || existing?.isStale == true || existing?.epochId != epochId
        let afterSeq = needsFullResync ? 0 : (existing?.lastSessionSeq ?? 0)
        let cursorEpoch = needsFullResync ? nil : existing?.epochId

        let outcome = try await router.subscribeSession(
            sessionId: sessionId,
            afterSeq: afterSeq,
            epochId: cursorEpoch
        )

        switch outcome {
        case .subscribed(let ack):
            if needsFullResync {
                let snapshot = try await router.fetchSessionSnapshot(sessionId: sessionId)
                applySessionSnapshot(snapshot)
            } else {
                var detail = sessionDetailsById[sessionId] ?? SessionDetailState(sessionId: sessionId)
                detail.epochId = ack.epochId
                // Only advance cursor directly when up_to_date; in .incremental mode, replayed events advance lastSessionSeq.
                if ack.mode == .upToDate {
                    detail.lastSessionSeq = max(detail.lastSessionSeq, ack.sessionSeq)
                }
                detail.isStale = false
                detail.isSubscribed = true
                sessionDetailsById[sessionId] = detail
                try? cache?.saveSessionDetail(detail)
            }

        case .resyncRequired(let payload):
            applySessionSnapshot(payload.snapshot)
        }
    }

    private func refreshMachineConfig(via router: ConnectionRouter) {
        machineConfigTask?.cancel()
        machineConfigTask = Task { @MainActor [weak self] in
            guard let result = try? await router.fetchMachineConfig() else { return }
            guard let self, !Task.isCancelled else { return }
            self.machineConfig = result.config
        }
    }

    private func triggerDirectoryResyncIfConnected(includingSessionId: String? = nil) {
        guard !resyncInFlight, !isReadOnly, let router else { return }
        resyncInFlight = true
        Task { @MainActor [weak self] in
            defer { self?.resyncInFlight = false }
            if let snapshot = try? await router.fetchDirectorySnapshot() {
                self?.applyDirectorySnapshot(snapshot, markSessionDetailsStale: true)
            }
            guard let self else { return }
            var sessionsToResync = self.activeSubscribedSessionIds
            if let includingSessionId {
                sessionsToResync.insert(includingSessionId)
            }
            for sessionId in sessionsToResync {
                try? await self.syncAndSubscribeSession(sessionId, via: router)
            }
        }
    }

    private func triggerSessionResyncIfConnected(sessionId: String) {
        guard !sessionResyncInFlight.contains(sessionId), !isReadOnly, let router else { return }
        sessionResyncInFlight.insert(sessionId)
        Task { @MainActor [weak self] in
            defer { self?.sessionResyncInFlight.remove(sessionId) }
            guard let self else { return }
            try? await self.syncAndSubscribeSession(sessionId, via: router)
        }
    }

    // MARK: - Session Event Reduction

    private func reduceSessionEvent(
        _ frame: KotoEventFrame,
        into detail: inout SessionDetailState,
        emitNotices: Bool = false
    ) {
        detail.epochId = frame.epochId
        detail.lastSessionSeq = max(detail.lastSessionSeq, frame.seq)
        detail.events.append(frame)

        let eventType = decodeEnum(KotoSessionEventType.self, rawValue: frame.event)

        switch eventType {
        case .sessionUserMessage:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionUserMessagePayload.self, from: frame.payload) else {
                return
            }
            let attachments = payload.attachments ?? []
            let actionId = payload.clientActionId ?? frame.clientActionId
            if let actionId {
                let targetId = Self.actionEntryId(actionId)
                if let existingIndex = detail.transcript.firstIndex(where: { $0.id == targetId }) {
                    // Promote pending user message bubble IN-PLACE!
                    detail.transcript[existingIndex].seq = frame.seq
                    detail.transcript[existingIndex].turnId = payload.turnId
                    detail.transcript[existingIndex].timestamp = frame.timestamp
                    detail.transcript[existingIndex].kind = .userMessage(
                        text: payload.text,
                        attachments: attachments,
                        clientActionId: actionId,
                        deliveryState: .confirmed(seq: frame.seq)
                    )
                    return
                }
            }
            let entryId = actionId.map(Self.actionEntryId) ?? "seq:\(frame.seq)"
            detail.transcript.append(
                TranscriptEntry(
                    id: entryId,
                    seq: frame.seq,
                    turnId: payload.turnId,
                    timestamp: frame.timestamp,
                    kind: .userMessage(
                        text: payload.text,
                        attachments: attachments,
                        clientActionId: actionId,
                        deliveryState: .confirmed(seq: frame.seq)
                    )
                )
            )

        case .sessionAssistantMessage:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionAssistantMessagePayload.self, from: frame.payload) else {
                return
            }
            detail.transcript.append(
                TranscriptEntry(
                    id: "seq:\(frame.seq)",
                    seq: frame.seq,
                    turnId: payload.turnId,
                    timestamp: frame.timestamp,
                    kind: .assistantMessage(text: payload.text)
                )
            )
            if detail.activeDraft?.turnId == payload.turnId {
                detail.activeDraft?.text = ""
            }

        case .sessionThinking:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionThinkingPayload.self, from: frame.payload) else {
                return
            }
            detail.transcript.append(
                TranscriptEntry(
                    id: "seq:\(frame.seq)",
                    seq: frame.seq,
                    turnId: payload.turnId,
                    timestamp: frame.timestamp,
                    kind: .thinking(text: payload.text)
                )
            )
            if detail.activeDraft?.turnId == payload.turnId {
                detail.activeDraft?.thinking = ""
            }

        case .sessionToolCall, .sessionToolCallUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionToolCallPayload.self, from: frame.payload) else {
                return
            }
            let entry = TranscriptEntry(
                id: "tool:\(payload.toolCall.toolCallId)",
                seq: frame.seq,
                turnId: payload.turnId,
                timestamp: frame.timestamp,
                kind: .toolCall(payload.toolCall)
            )
            upsertTranscriptEntry(entry, into: &detail)

        case .sessionPlanUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionPlanUpdatedPayload.self, from: frame.payload) else {
                return
            }
            detail.latestPlan = payload

        case .sessionDiffUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionDiffUpdatedPayload.self, from: frame.payload) else {
                return
            }
            detail.latestDiff = payload

        case .sessionTelemetryUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTelemetryUpdatedPayload.self, from: frame.payload) else {
                return
            }
            let existing = detail.latestTelemetry
            detail.latestTelemetry = KotoSessionTelemetryUpdatedPayload(
                sessionId: payload.sessionId,
                turnId: payload.turnId ?? existing?.turnId,
                tokenUsage: payload.tokenUsage ?? existing?.tokenUsage,
                quota: payload.quota ?? existing?.quota,
                updatedAt: payload.updatedAt
            )

        case .sessionRuntimeRequestCreated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionRuntimeRequestCreatedPayload.self, from: frame.payload) else {
                return
            }
            let request = payload.request
            if request.status == .pending {
                if let idx = detail.pendingRuntimeRequests.firstIndex(where: { $0.requestId == request.requestId }) {
                    detail.pendingRuntimeRequests[idx] = request
                } else {
                    detail.pendingRuntimeRequests.append(request)
                }
            }
            let entry = TranscriptEntry(
                id: "req:\(request.requestId)",
                seq: frame.seq,
                turnId: payload.turnId,
                timestamp: frame.timestamp,
                kind: .runtimeRequest(request)
            )
            upsertTranscriptEntry(entry, into: &detail)

        case .sessionRuntimeRequestResolved:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionRuntimeRequestResolvedPayload.self, from: frame.payload) else {
                return
            }
            let request = payload.request
            let wasPending = detail.pendingRuntimeRequests.contains { $0.requestId == request.requestId }
            detail.pendingRuntimeRequests.removeAll { $0.requestId == request.requestId }
            let resolvedActionId = request.resolvedByClientActionId ?? frame.clientActionId
            if let resolvedActionId, localRuntimeRequestActionIds.contains(resolvedActionId) {
                localRuntimeRequestActionIds.remove(resolvedActionId)
            } else if emitNotices && wasPending && request.status == .resolved {
                lastNotice = .alreadyResolvedOnAnotherDevice(requestId: request.requestId)
            }
            let entry = TranscriptEntry(
                id: "req:\(request.requestId)",
                seq: frame.seq,
                turnId: payload.turnId,
                timestamp: frame.timestamp,
                kind: .runtimeRequest(request)
            )
            upsertTranscriptEntry(entry, into: &detail)

        case .sessionTurnQueued:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTurnQueuedPayload.self, from: frame.payload) else {
                return
            }
            if !detail.queuedTurns.contains(where: { $0.turnId == payload.turn.turnId }) {
                detail.queuedTurns.append(payload.turn)
            }

        case .sessionHandoffReceived:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionHandoffReceivedPayload.self, from: frame.payload) else {
                return
            }
            detail.handoffBrief = payload.brief
            let entry = TranscriptEntry(
                id: "handoff:\(payload.sessionId)",
                seq: frame.seq,
                turnId: nil,
                timestamp: frame.timestamp,
                kind: .handoffReceived(payload.brief)
            )
            upsertTranscriptEntry(entry, into: &detail)

        case .sessionTurnStarted:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTurnStartedPayload.self, from: frame.payload) else {
                return
            }
            if let queuedIndex = detail.queuedTurns.firstIndex(where: { $0.turnId == payload.turnId }) {
                let queued = detail.queuedTurns.remove(at: queuedIndex)
                detail.activeTurn = KotoSessionTurn(
                    turnId: queued.turnId,
                    sessionId: queued.sessionId,
                    status: .running,
                    prompt: queued.prompt,
                    runtimeMode: queued.runtimeMode,
                    interactionMode: queued.interactionMode,
                    clientActionId: queued.clientActionId,
                    stopReason: nil,
                    errorMessage: nil,
                    createdAt: queued.createdAt,
                    startedAt: payload.startedAt,
                    completedAt: nil
                )
            } else if detail.activeTurn?.turnId != payload.turnId {
                let existingSession = sessionsById[detail.sessionId]
                detail.activeTurn = KotoSessionTurn(
                    turnId: payload.turnId,
                    sessionId: detail.sessionId,
                    status: .running,
                    prompt: "",
                    runtimeMode: existingSession?.runtimeMode ?? .approvalRequired,
                    interactionMode: existingSession?.interactionMode ?? .default,
                    clientActionId: frame.clientActionId,
                    stopReason: nil,
                    errorMessage: nil,
                    createdAt: payload.startedAt,
                    startedAt: payload.startedAt,
                    completedAt: nil
                )
            }

        case .sessionTurnCompleted, .sessionTurnCancelled, .sessionTurnInterrupted, .sessionTurnFailed:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTurnEndedPayload.self, from: frame.payload) else {
                return
            }
            if detail.activeTurn?.turnId == payload.turnId {
                detail.activeTurn = nil
            }
            detail.queuedTurns.removeAll { $0.turnId == payload.turnId }
            if detail.activeDraft?.turnId == payload.turnId {
                detail.activeDraft = nil
            }
            if eventType != .sessionTurnCompleted {
                detail.transcript.append(
                    TranscriptEntry(
                        id: "seq:\(frame.seq)",
                        seq: frame.seq,
                        turnId: payload.turnId,
                        timestamp: frame.timestamp,
                        kind: .turnStatus(
                            status: payload.status,
                            stopReason: payload.stopReason,
                            errorMessage: payload.errorMessage
                        )
                    )
                )
            }

        case .sessionStrategyUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionStrategyUpdatedPayload.self, from: frame.payload) else {
                return
            }
            if let existing = sessionsById[detail.sessionId] {
                let updatedThinkingLevels = payload.availableThinkingLevels ?? existing.availableThinkingLevels
                let updatedThinkingLevel: String?
                if let levels = payload.availableThinkingLevels, levels.isEmpty {
                    updatedThinkingLevel = nil
                } else {
                    updatedThinkingLevel = payload.thinkingLevel ?? existing.thinkingLevel
                }
                let updatedSession = KotoCodingSession(
                    sessionId: existing.sessionId,
                    projectId: existing.projectId,
                    machineId: existing.machineId,
                    harnessId: existing.harnessId,
                    harnessSessionId: existing.harnessSessionId,
                    title: existing.title,
                    cwd: existing.cwd,
                    worktreeId: existing.worktreeId,
                    worktreePath: existing.worktreePath,
                    branch: existing.branch,
                    status: existing.status,
                    runtimeMode: payload.runtimeMode,
                    interactionMode: payload.interactionMode,
                    model: payload.model ?? existing.model,
                    thinkingLevel: updatedThinkingLevel,
                    availableThinkingLevels: updatedThinkingLevels,
                    origin: existing.origin,
                    handoffFromSessionId: existing.handoffFromSessionId,
                    handoffSource: existing.handoffSource,
                    capabilities: existing.capabilities,
                    sessionSeq: max(existing.sessionSeq, frame.seq),
                    activeTurnId: existing.activeTurnId,
                    queuedTurnCount: existing.queuedTurnCount,
                    pendingRuntimeRequestCount: existing.pendingRuntimeRequestCount,
                    harnessLoaded: existing.harnessLoaded,
                    createdAt: existing.createdAt,
                    updatedAt: frame.timestamp,
                    lastActivityAt: existing.lastActivityAt
                )
                sessionsById[detail.sessionId] = updatedSession
                try? cache?.upsertSession(updatedSession)
            }
            detail.transcript.append(
                TranscriptEntry(
                    id: "seq:\(frame.seq)",
                    seq: frame.seq,
                    turnId: nil,
                    timestamp: frame.timestamp,
                    kind: .strategyUpdated(
                        runtimeMode: payload.runtimeMode,
                        interactionMode: payload.interactionMode,
                        model: payload.model,
                        thinkingLevel: payload.thinkingLevel
                    )
                )
            )

        case .sessionHarnessUnloaded, .sessionHarnessResumed:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionHarnessLifecyclePayload.self, from: frame.payload) else {
                return
            }
            detail.transcript.append(
                TranscriptEntry(
                    id: "seq:\(frame.seq)",
                    seq: frame.seq,
                    turnId: nil,
                    timestamp: frame.timestamp,
                    kind: .harnessLifecycle(
                        event: eventType,
                        harnessId: payload.harnessId,
                        reason: payload.reason
                    )
                )
            )

        case .unknown:
            break
        }
    }

    // MARK: - Helpers

    private func applyHarnessCatalog(_ incoming: KotoHarnessCatalogSnapshot, isPartial: Bool) {
        if isPartial, let existing = harnessCatalog {
            var merged = existing.harnesses
            for entry in incoming.harnesses {
                if let idx = merged.firstIndex(where: { $0.harnessId == entry.harnessId }) {
                    merged[idx] = entry
                } else {
                    merged.append(entry)
                }
            }
            let next = KotoHarnessCatalogSnapshot(
                harnesses: merged,
                updatedAt: incoming.updatedAt,
                fromCache: incoming.fromCache
            )
            harnessCatalog = next
            try? cache?.saveHarnessCatalog(next)
        } else {
            harnessCatalog = incoming
            try? cache?.saveHarnessCatalog(incoming)
        }
    }

    private func requireWritableRouter() throws -> ConnectionRouter {
        guard !isReadOnly, let router else {
            throw KotoCoreError.readOnlyDisconnected
        }
        return router
    }

    private func resolveRuntimeRequestLocally(_ request: KotoRuntimeRequest) {
        removePendingRuntimeRequest(sessionId: request.sessionId, requestId: request.requestId)
        if var detail = sessionDetailsById[request.sessionId] {
            let entryId = "req:\(request.requestId)"
            if let idx = detail.transcript.firstIndex(where: { $0.id == entryId }) {
                detail.transcript[idx].kind = .runtimeRequest(request)
                sessionDetailsById[request.sessionId] = detail
                try? cache?.saveSessionDetail(detail)
            }
        }
    }

    private func removePendingRuntimeRequest(sessionId: String, requestId: String) {
        pendingRuntimeRequestsById.removeValue(forKey: requestId)
        if var detail = sessionDetailsById[sessionId] {
            detail.pendingRuntimeRequests.removeAll { $0.requestId == requestId }
            sessionDetailsById[sessionId] = detail
            try? cache?.saveSessionDetail(detail)
        }
    }

    private func removeSessionLocally(sessionId: String) {
        activeSubscribedSessionIds.remove(sessionId)
        sessionResyncInFlight.remove(sessionId)
        sessionsById.removeValue(forKey: sessionId)
        sessionDetailsById.removeValue(forKey: sessionId)
        diffSummariesBySessionId.removeValue(forKey: sessionId)
        composerDrafts.removeValue(forKey: sessionId)
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.deleteSession(sessionId: sessionId)
    }

    private func rebuildPendingRuntimeRequestsIndex() {
        var next: [String: KotoRuntimeRequest] = [:]
        for detail in sessionDetailsById.values {
            for request in detail.pendingRuntimeRequests where request.status == .pending {
                next[request.requestId] = request
            }
        }
        pendingRuntimeRequestsById = next
    }

    private func markAllSessionDetailsStaleLocally() {
        for (sessionId, var detail) in sessionDetailsById {
            detail.isStale = true
            detail.pendingRuntimeRequests = []
            sessionDetailsById[sessionId] = detail
            try? cache?.saveSessionDetail(detail)
        }
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.markAllSessionDetailsStale()
    }

    private func upsertTranscriptEntry(_ entry: TranscriptEntry, into detail: inout SessionDetailState) {
        if let existingIndex = detail.transcript.firstIndex(where: { $0.id == entry.id }) {
            detail.transcript[existingIndex] = entry
        } else {
            detail.transcript.append(entry)
        }
    }

    private func updateActiveDraft(
        in detail: inout SessionDetailState,
        sessionId: String,
        turnId: String,
        chunkIndex: Int,
        timestamp: String?,
        mutate: (inout ActiveTurnDraft) -> Void
    ) {
        var draft = detail.activeDraft?.turnId == turnId
            ? detail.activeDraft!
            : ActiveTurnDraft(sessionId: sessionId, turnId: turnId)
        guard chunkIndex > draft.lastChunkIndex else { return }
        mutate(&draft)
        draft.lastChunkIndex = chunkIndex
        draft.updatedAt = timestamp
        detail.activeDraft = draft
    }

    private func markAllSubscriptionsInactive() {
        for (sessionId, var detail) in sessionDetailsById {
            detail.isSubscribed = false
            sessionDetailsById[sessionId] = detail
        }
    }

    private func decodeEnum<T: Decodable>(_ type: T.Type, rawValue: String) -> T {
        let quoted = (try? JSONEncoder().encode(rawValue)) ?? Data()
        return (try? JSONDecoder().decode(T.self, from: quoted))
            ?? (try! JSONDecoder().decode(T.self, from: Data("\"__unknown__\"".utf8)))
    }

    private static func actionEntryId(_ clientActionId: String) -> String {
        "action:\(clientActionId)"
    }

    private static func sessionId(fromChannel channel: String) -> String? {
        let prefix = "session:"
        guard channel.hasPrefix(prefix) else { return nil }
        let id = String(channel.dropFirst(prefix.count))
        return id.isEmpty ? nil : id
    }
}
