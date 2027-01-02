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
    public internal(set) var connectionState: ConnectionRouterState = .disconnected
    public internal(set) var epochId: String?
    public internal(set) var lastMachineSeq: Int = 0
    public internal(set) var machine: KotoMachineState?
    public internal(set) var machineConfig: KotoMachineConfigView?
    public internal(set) var harnessCatalog: KotoHarnessCatalogSnapshot?
    public internal(set) var isRefreshingHarnessCatalog: Bool = false
    public internal(set) var projectsById: [String: KotoProject] = [:]
    @ObservationIgnored var recentSessionOrder: [String] = []
    @ObservationIgnored var recentSessionTasks: [String: Task<Void, Never>] = [:]
    var readProgress: [String: SessionReadProgress] = [:]
    @ObservationIgnored var readListTask: Task<Void, Never>?
    public var readTrackingSuspended = false
    var pendingSessionEdits: [String: [PendingSessionEdit]] = [:]
    var strategyBatches: [String: [StrategyBatch]] = [:]
    public internal(set) var sessionsById: [String: KotoCodingSession] = [:] {
        didSet { invalidateMovedFilePanes() }
    }
    public internal(set) var worktreesById: [String: KotoManagedWorktree] = [:]
    public internal(set) var sessionDetailsById: [String: SessionDetailState] = [:]
    @ObservationIgnored private var diffSummaryRequests: [String: UUID] = [:]
    @ObservationIgnored internal var indexedDiffRequests: [String: UUID] = [:]
    public internal(set) var diffSummariesBySessionId: [String: KotoSessionDiffSummaryResult] = [:]
    public internal(set) var remoteIndexedDiffSummariesBySessionId: [String: KotoHubSessionDiffSummaryRecord] = [:]
    public internal(set) var pendingRuntimeRequestsById: [String: KotoRuntimeRequest] = [:]
    public internal(set) var sessionFilePanes: [String: KotoSessionFilePane] = [:]
    public internal(set) var outbox: [WaitingText] = []
    @ObservationIgnored weak var newCodingDraft: NewCodingDraft?

    public func registerNewDraft(_ draft: NewCodingDraft) {
        newCodingDraft = draft
        draft.checkPairing(using: self)
    }

    @ObservationIgnored var checkingOutbox = false
    var submittingActions = Set<String>()
    public internal(set) var composerDrafts: [String: String] = [:]
    public internal(set) var lastNotice: TransientNotice?
    public internal(set) var machineMetrics: KotoMachineMetricsSnapshot?
    public internal(set) var isMachineMetricsSubscribed: Bool = false
    public internal(set) var wantsMachineMetricsSubscribed: Bool = false
    public internal(set) var incompatibleError: KotoError?

    // MARK: - Multi-Machine, Hub, Mind & Task Kanban State

    public internal(set) var hubConnectionState: HubConnectionState = .unconfigured
    @ObservationIgnored internal var onDirectorySyncChange: (() -> Void)?
    @ObservationIgnored internal var directoryReplay: (through: Int, remaining: Int?)?
    @ObservationIgnored internal var isSyncingDirectory = false {
        didSet { if oldValue != isSyncingDirectory { onDirectorySyncChange?() } }
    }
    public internal(set) var hubIncompatibleError: KotoError?
    public internal(set) var hubEpochId: String?
    public internal(set) var lastHubSeq: Int = 0
    public internal(set) var hubState: KotoHubState?
    public internal(set) var hubCredential: HubCredential?
    public internal(set) var localMachineId: String?
    public internal(set) var machinesById: [String: KotoMachineState] = [:]
    public internal(set) var harnessCatalogsByMachineId: [String: KotoHarnessCatalogSnapshot] = [:]

    public internal(set) var mindSessionsById: [String: KotoMindSession] = [:]
    public internal(set) var mindSessionDetailsById: [String: MindSessionDetailState] = [:]
    public internal(set) var verifiedMindApprovals = Set<String>()
    public internal(set) var sendingMindApprovals = Set<String>()
    internal var approvalActions: [String: (KotoMindApprovalDecision, String)] = [:]
    internal var approvalRefreshGeneration = 0
    public internal(set) var mindBinding: KotoMindBindingStatus? {
        didSet {
            if mindBinding?.bindingId != oldValue?.bindingId || mindBinding?.status != "online" {
                verifiedMindApprovals.removeAll()
                approvalActions.removeAll()
                approvalRefreshGeneration += 1
            }
            try? cache?.saveBinding(mindBinding)
        }
    }
    public var isMindOnline: Bool { isHubConnected && mindBinding?.status == "online" }
    nonisolated public static let defaultAssistantDisplayName = "助理"

    /// Resolved user-facing display name for Mind (customizable by the user; falls back to `"助理"`).
    public var assistantDisplayName: String {
        let trimmed = mindBinding?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? Self.defaultAssistantDisplayName : trimmed
    }

    public internal(set) var kanbanBoard: KotoKanbanBoardSnapshot?
    public internal(set) var kanbanTasksById: [String: KotoKanbanTask] = [:]
    public internal(set) var kanbanUnreadCount: Int = 0

    public internal(set) var globalPanic: KotoPanicLockState?
    public internal(set) var machinePanicsById: [String: KotoPanicLockState] = [:]
    public internal(set) var dispatchProposalsById: [String: KotoDispatchProposal] = [:]
    /// Phase-1 1-RTT snapshot target Machine online/offline overrides, superseded once live WSS
    /// directory snapshots or machine status events arrive.
    public internal(set) var phase1MachineOnlineByMachineId: [String: Bool] = [:]

    public var isGlobalPanicActive: Bool {
        globalPanic?.active == true || hubState?.panicActive == true
    }

    public func isMachinePanicLocked(_ machineId: String) -> Bool {
        if isGlobalPanicActive {
            return true
        }
        if machinePanicsById[machineId]?.active == true {
            return true
        }
        return machinesById[machineId]?.panicLocked == true
    }

    public var isReadOnly: Bool {
        !connectionState.isConnected && !hubConnectionState.isConnected
    }

    public var isLocalMachineReadOnly: Bool {
        !connectionState.isConnected
    }

    public func isMachineReadOnly(_ machineId: String) -> Bool {
        !isMachineWritable(machineId)
    }

    public var isLocalMachineConnected: Bool {
        connectionState.isConnected
    }

    public var isHubConnected: Bool {
        hubConnectionState.isConnected
    }

    public var isHubConfigured: Bool {
        hubCredential != nil
    }

    public var machines: [KotoMachineState] {
        let localId = effectiveLocalMachineId
        return machinesById.values.sorted { lhs, rhs in
            let lhsLocal = lhs.machineId == localId
            let rhsLocal = rhs.machineId == localId
            if lhsLocal != rhsLocal {
                return lhsLocal
            }
            let lhsOnline = lhs.status == .online
            let rhsOnline = rhs.status == .online
            if lhsOnline != rhsOnline {
                return lhsOnline
            }
            if lhs.name != rhs.name {
                return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
            }
            return lhs.machineId < rhs.machineId
        }
    }

    public var remoteMachines: [KotoMachineState] {
        let localId = effectiveLocalMachineId
        return machines.filter { $0.machineId != localId }
    }

    public func isLocalMachine(_ machineId: String) -> Bool {
        guard let localId = effectiveLocalMachineId else { return false }
        return localId == machineId
    }

    public func isMachineWritable(_ machineId: String) -> Bool {
        if isLocalMachine(machineId) {
            return connectionState.isConnected
        }
        guard hubConnectionState.isConnected else { return false }
        if let state = machinesById[machineId], state.status == .offline {
            return false
        }
        return true
    }

    public func isSessionWritable(_ sessionId: String) -> Bool {
        guard let machineId = sessionsById[sessionId]?.machineId else {
            return connectionState.isConnected
        }
        return isMachineWritable(machineId)
    }

    public func isProjectWritable(_ projectId: String) -> Bool {
        guard let machineId = projectsById[projectId]?.machineId else {
            return connectionState.isConnected
        }
        return isMachineWritable(machineId)
    }

    public func machine(forSessionId sessionId: String) -> KotoMachineState? {
        guard let machineId = sessionsById[sessionId]?.machineId else { return nil }
        return machinesById[machineId]
    }

    public func machine(forProjectId projectId: String) -> KotoMachineState? {
        guard let machineId = projectsById[projectId]?.machineId else { return nil }
        return machinesById[machineId]
    }

    public var projects: [KotoProject] {
        projectsById.values.sorted { lhs, rhs in
            if lhs.name != rhs.name {
                return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
            }
            return lhs.projectId < rhs.projectId
        }
    }

    public func projects(forMachineId machineId: String) -> [KotoProject] {
        projects.filter { $0.machineId == machineId }
    }

    /// Cross-machine soft aggregation of Projects sharing a canonical `repoIdentity` (ADR-0002).
    public var repoProjectGroups: [RepoProjectGroup] {
        var grouped: [String: [KotoProject]] = [:]
        for project in projects {
            guard let identity = project.repoIdentity?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !identity.isEmpty else {
                continue
            }
            grouped[identity, default: []].append(project)
        }
        return grouped.keys.sorted().map { identity in
            let items = grouped[identity] ?? []
            var seen = Set<String>()
            var machineIds: [String] = []
            for item in items where seen.insert(item.machineId).inserted {
                machineIds.append(item.machineId)
            }
            return RepoProjectGroup(
                repoIdentity: identity,
                projects: items,
                machineIds: machineIds
            )
        }
    }

    public var sessions: [KotoCodingSession] {
        sessionsById.keys.compactMap { displaySession($0) }.sorted { lhs, rhs in
            if lhs.lastActivityAt != rhs.lastActivityAt {
                return lhs.lastActivityAt > rhs.lastActivityAt
            }
            return lhs.sessionId < rhs.sessionId
        }
    }

    public func sessions(forMachineId machineId: String) -> [KotoCodingSession] {
        sessions.filter { $0.machineId == machineId }
    }

    public var worktrees: [KotoManagedWorktree] {
        worktreesById.values.sorted { lhs, rhs in
            if lhs.createdAt != rhs.createdAt {
                return lhs.createdAt < rhs.createdAt
            }
            return lhs.worktreeId < rhs.worktreeId
        }
    }

    public func worktrees(forMachineId machineId: String) -> [KotoManagedWorktree] {
        worktrees.filter { $0.machineId == machineId }
    }

    public func worktrees(forProjectId projectId: String) -> [KotoManagedWorktree] {
        worktrees.filter { $0.projectId == projectId && $0.status == .active }
    }

    public var harnesses: [KotoHarnessCatalogEntry] {
        harnessCatalog?.harnesses ?? []
    }

    public func harnessCatalog(forMachineId machineId: String) -> KotoHarnessCatalogSnapshot? {
        if let catalog = harnessCatalogsByMachineId[machineId] {
            return catalog
        }
        if isLocalMachine(machineId) {
            return harnessCatalog
        }
        return nil
    }

    /// Returns Harness catalog entries strictly scoped to `machineId`.
    ///
    /// When `machineId` refers to a remote Machine whose catalog has not been fetched yet,
    /// this method returns `[]` and NEVER falls back to the local Machine's `harnessCatalog`.
    public func harnessCatalogEntries(forMachineId machineId: String?) -> [KotoHarnessCatalogEntry] {
        guard let machineId else {
            return harnesses
        }
        if let catalog = harnessCatalog(forMachineId: machineId) {
            return catalog.harnesses
        }
        if isLocalMachine(machineId) {
            return harnesses
        }
        return []
    }

    public func harnessEntry(for harnessId: KotoHarnessId, machineId: String? = nil) -> KotoHarnessCatalogEntry? {
        harnessCatalogEntries(forMachineId: machineId).first { $0.harnessId == harnessId }
    }

    public func availableThinkingLevels(for sessionId: String) -> [KotoHarnessThinkingOption] {
        guard let session = sessionsById[sessionId] else {
            return []
        }
        if let explicit = session.availableThinkingLevels {
            return explicit
        }
        guard let entry = harnessEntry(for: session.harnessId, machineId: session.machineId) else {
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

    public func handoffSourceMachineName(for session: KotoCodingSession) -> String? {
        if let name = session.handoffSource?.machineName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !name.isEmpty {
            return name
        }
        if let sourceMachineId = session.handoffSource?.machineId,
           let machine = machinesById[sourceMachineId] {
            return machine.name
        }
        if let sourceSession = handoffSourceSession(for: session),
           let machine = machinesById[sourceSession.machineId] {
            return machine.name
        }
        return nil
    }

    public func isCrossMachineHandoff(for session: KotoCodingSession) -> Bool {
        if let sourceMachineId = session.handoffSource?.machineId {
            return sourceMachineId != session.machineId
        }
        if let sourceSession = handoffSourceSession(for: session) {
            return sourceSession.machineId != session.machineId
        }
        return false
    }

    /// Remote terminals require explicit permission from the target Machine.
    public func canUseInteractiveTerminal(forSessionId sessionId: String) -> Bool {
        guard let session = sessionsById[sessionId], session.status != .settled, session.status != .archived else {
            return false
        }
        if isLocalMachine(session.machineId) { return true }
        return machinesById[session.machineId]?.allowRemoteTerminal == true
    }

    public func recommendedHandoffTargetProjects(
        for sourceSession: KotoCodingSession,
        targetMachineId: String? = nil
    ) -> [HandoffTargetProjectRecommendation] {
        let sourceProject = projectsById[sourceSession.projectId]
        let sourceRepoIdentity = sourceProject?.repoIdentity?.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasSourceRepo = sourceRepoIdentity != nil && !(sourceRepoIdentity?.isEmpty ?? true)

        let candidateProjects: [KotoProject]
        if let targetMachineId {
            candidateProjects = projects.filter { $0.machineId == targetMachineId }
        } else {
            candidateProjects = projects
        }

        let items: [HandoffTargetProjectRecommendation] = candidateProjects.map { project in
            let machine = machinesById[project.machineId]
            let isOnline = isMachineWritable(project.machineId)
            let isSameRepo = hasSourceRepo
                && project.repoIdentity?.trimmingCharacters(in: .whitespacesAndNewlines) == sourceRepoIdentity
            let isCrossMachine = project.machineId != sourceSession.machineId
            return HandoffTargetProjectRecommendation(
                project: project,
                machine: machine,
                isSameRepoIdentity: isSameRepo,
                isCrossMachine: isCrossMachine,
                isTargetOnline: isOnline
            )
        }

        return items.sorted { lhs, rhs in
            let lhsRank = lhs.sortRank
            let rhsRank = rhs.sortRank
            if lhsRank != rhsRank {
                return lhsRank < rhsRank
            }
            if lhs.project.name != rhs.project.name {
                return lhs.project.name.localizedCaseInsensitiveCompare(rhs.project.name) == .orderedAscending
            }
            return lhs.project.projectId < rhs.project.projectId
        }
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

    public var dispatchProposals: [KotoDispatchProposal] {
        dispatchProposalsById.values.sorted { lhs, rhs in
            if lhs.createdAt != rhs.createdAt {
                return lhs.createdAt > rhs.createdAt
            }
            return lhs.proposalId < rhs.proposalId
        }
    }

    public var pendingDispatchProposals: [KotoDispatchProposal] {
        dispatchProposalsById.values
            .filter { $0.status == .pending }
            .sorted { lhs, rhs in
                if lhs.expiresAt != rhs.expiresAt {
                    return lhs.expiresAt < rhs.expiresAt
                }
                if lhs.createdAt != rhs.createdAt {
                    return lhs.createdAt < rhs.createdAt
                }
                return lhs.proposalId < rhs.proposalId
            }
    }

    public func dispatchProposals(forMindSessionId sessionId: String) -> [KotoDispatchProposal] {
        dispatchProposalsById.values
            .filter { $0.sourceMindSessionId == sessionId }
            .sorted { lhs, rhs in
                if lhs.createdAt != rhs.createdAt {
                    return lhs.createdAt < rhs.createdAt
                }
                return lhs.proposalId < rhs.proposalId
            }
    }

    public var pendingDispatchProposalCount: Int {
        pendingDispatchProposals.count
    }

    /// Global pending Runtime Request count across both opened session details and directory summaries.
    public var pendingRuntimeRequestCount: Int {
        var total = 0
        var countedSessionIds = Set<String>()
        for session in sessionsById.values {
            countedSessionIds.insert(session.sessionId)
            if let detail = sessionDetailsById[session.sessionId], !detail.isStale {
                total += detail.pendingRuntimeRequests.filter { $0.status == .pending }.count
            } else {
                total += max(0, session.pendingRuntimeRequestCount)
            }
        }
        for request in pendingRuntimeRequestsById.values where request.status == .pending {
            if !countedSessionIds.contains(request.sessionId) {
                total += 1
            }
        }
        return total
    }

    /// Global pending human-decision approval count (Dispatch Proposals + Runtime Requests)
    /// used by KotoMac Mind anchor / badges and KotoIOS approval orb.
    public var totalPendingApprovalCount: Int {
        pendingDispatchProposalCount + pendingRuntimeRequestCount + pendingMindApprovalCount
    }

    public var mindSessions: [KotoMindSession] {
        mindSessionsById.values.sorted { lhs, rhs in
            if lhs.updatedAt != rhs.updatedAt {
                return lhs.updatedAt > rhs.updatedAt
            }
            return lhs.sessionId < rhs.sessionId
        }
    }

    public var kanbanTasks: [KotoKanbanTask] {
        kanbanTasksById.values.sorted { lhs, rhs in
            if lhs.updatedAt != rhs.updatedAt {
                return lhs.updatedAt > rhs.updatedAt
            }
            return lhs.taskId < rhs.taskId
        }
    }

    public func kanbanTasks(forStatus status: KotoKanbanTaskStatus) -> [KotoKanbanTask] {
        kanbanTasks.filter { $0.status == status }
    }

    @ObservationIgnored internal let router: ConnectionRouter?
    @ObservationIgnored internal let hubRouter: HubConnectionRouter?
    @ObservationIgnored internal let dualRouter: DualConnectionRouter?
    @ObservationIgnored internal let localDiscoveryReader: (any DaemonDiscoveryReader)?
    @ObservationIgnored internal let credentialStore: (any HubCredentialStore)?
    @ObservationIgnored internal let enrollmentClient: HubEnrollmentClient?
    @ObservationIgnored internal let cache: KotoCacheDatabase?
    @ObservationIgnored internal let attachmentClient: KotoAttachmentClient
    @ObservationIgnored internal var lastKnownLocalMachineId: String?
    @ObservationIgnored internal var ephemeralBatcher: EphemeralStreamBatcher?
    @ObservationIgnored internal var routerEventsTask: Task<Void, Never>?
    @ObservationIgnored internal var hubEventsTask: Task<Void, Never>?
    @ObservationIgnored internal var machineConfigTask: Task<Void, Never>?
    @ObservationIgnored internal var activeSubscribedSessionIds: Set<String> = []
    @ObservationIgnored internal var activeSubscribedMindSessionIds: Set<String> = []
    @ObservationIgnored internal var resyncInFlight: Bool = false
    @ObservationIgnored internal var hubResyncInFlight: Bool = false
    @ObservationIgnored internal var sessionResyncInFlight: Set<String> = []
    @ObservationIgnored internal var remoteSessionRefreshTasks: [String: Task<Void, Never>] = [:]
    // Keep the last displayed transcript until the ordered V2 boundary.
    internal var resumingDetails: [String: SessionDetailState] = [:]

    public func timelineDetail(for id: String) -> SessionDetailState? {
        var detail = resumingDetails[id] ?? sessionDetailsById[id]
        for item in outbox where item.checking && !item.mind && item.sessionId == id {
            let entryID = Self.actionEntryId(item.id)
            if detail?.transcript.contains(where: { entry in
                if case .userMessage(_, _, let action, _, _) = entry.kind { return action == item.id || entry.id == entryID }
                return false
            }) == true { continue }
            if detail == nil { detail = SessionDetailState(sessionId: id) }
            detail?.transcript.append(TranscriptEntry(
                id: entryID, seq: nil, turnId: nil, timestamp: item.created.ISO8601Format(),
                kind: .userMessage(text: item.text, attachments: (item.attachments ?? []) + (item.files ?? []).compactMap(\.receipt),
                                   clientActionId: item.id, deliveryState: item.awaitingDelivery, steered: item.turnId != nil)
            ))
        }
        return detail
    }

    @ObservationIgnored internal var remoteResumeTasks: [String: (id: String, task: Task<Void, Never>)] = [:]
    @ObservationIgnored internal var remoteSubscriptionIds: [String: String] = [:]
    @ObservationIgnored internal var remoteStreamEpochs: [String: String] = [:]
    @ObservationIgnored internal var remoteDraftChecks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored internal var remoteSessionRefreshInFlight: Set<String> = []
    @ObservationIgnored internal var remoteSessionRefreshNeedsRerun: [String: String] = [:]
    @ObservationIgnored internal var overviewHydrationInFlightSessionIds: Set<String> = []
    @ObservationIgnored internal var hydratedOverviewSeqBySessionId: [String: Int] = [:]
    @ObservationIgnored internal let remoteSessionRefreshDebounce: Duration
    @ObservationIgnored internal var localRuntimeRequestActionIds: Set<String> = []
    @ObservationIgnored internal var localDispatchProposalActionIds: Set<String> = []
    @ObservationIgnored internal var approvalWatermarksByKey: [ApprovalKey: ApprovalResolutionWatermark] = [:]
    @ObservationIgnored public var onApprovalTerminallyResolved: (@MainActor (_ kind: KotoApprovalKind, _ approvalId: String) -> Void)?
    @ObservationIgnored internal var diffPatchCache = DiffPatchCache()
    internal var harnessSkillsCache: [HarnessSkillCacheKey: CachedHarnessSkillsEntry] = [:]
    @ObservationIgnored internal var skillRequests: [HarnessSkillCacheKey: UUID] = [:]
    @ObservationIgnored internal var harnessSkillsCacheTTL: TimeInterval = 30
    internal var projectImageThumbnailCache = ProjectImageThumbnailCache()

    internal var effectiveLocalMachineId: String? {
        localMachineId ?? machine?.machineId ?? lastKnownLocalMachineId
    }

    public init(
        router: ConnectionRouter? = nil,
        hubRouter: HubConnectionRouter? = nil,
        dualRouter: DualConnectionRouter? = nil,
        localDiscoveryReader: (any DaemonDiscoveryReader)? = nil,
        credentialStore: (any HubCredentialStore)? = nil,
        enrollmentClient: HubEnrollmentClient? = nil,
        cache: KotoCacheDatabase? = nil,
        attachmentClient: KotoAttachmentClient? = nil,
        ephemeralFlushInterval: Duration = .milliseconds(16),
        remoteSessionRefreshDebounce: Duration = .milliseconds(80)
    ) {
        let resolvedLocalRouter = dualRouter?.localRouter ?? router
        let resolvedHubRouter = dualRouter?.hubRouter ?? hubRouter
        let resolvedDiscoveryReader = localDiscoveryReader ?? dualRouter?.localDiscoveryReader ?? resolvedLocalRouter?.discoveryReader
        let resolvedCredentialStore = credentialStore ?? enrollmentClient?.credentialStore

        self.router = resolvedLocalRouter
        self.hubRouter = resolvedHubRouter
        self.localDiscoveryReader = resolvedDiscoveryReader
        self.credentialStore = resolvedCredentialStore
        self.enrollmentClient = enrollmentClient ?? resolvedCredentialStore.map { HubEnrollmentClient(credentialStore: $0) }
        self.cache = cache
        self.remoteSessionRefreshDebounce = remoteSessionRefreshDebounce

        // Hydrate immediately from GRDB cache for zero-latency cold start
        let mobile = resolvedLocalRouter == nil && resolvedHubRouter != nil && resolvedCredentialStore != nil
        let credential = try? resolvedCredentialStore?.loadCredential()
        let hydrated: CachedHydrationState?
        if mobile {
            if let credential, let cache, (try? cache.selectPairing(credential)) != nil {
                hydrated = try? cache.loadHydrationState()
                self.mindBinding = try? cache.cachedBinding()
                if let restored = try? cache.cachedOutbox() {
                    self.outbox = restored
                    cache.pruneWaitingFiles(keeping: restored)
                }
            } else {
                hydrated = nil
            }
        } else {
            hydrated = try? cache?.loadHydrationState()
        }
        let hydratedLocalMachineId = hydrated?.machine?.machineId
        let initialLocalMachineId = hydratedLocalMachineId
            ?? dualRouter?.initialResolvedLocalMachineId
            ?? Self.discoverMachineId(from: resolvedDiscoveryReader)
        self.lastKnownLocalMachineId = initialLocalMachineId
        self.localMachineId = initialLocalMachineId

        if let dualRouter {
            self.dualRouter = dualRouter
        } else if resolvedLocalRouter != nil || resolvedHubRouter != nil {
            self.dualRouter = DualConnectionRouter(
                localRouter: resolvedLocalRouter,
                hubRouter: resolvedHubRouter,
                localDiscoveryReader: resolvedDiscoveryReader,
                initialLocalMachineId: initialLocalMachineId
            )
        } else {
            self.dualRouter = nil
        }

        if let attachmentClient {
            self.attachmentClient = attachmentClient
        } else if let resolvedCredentialStore {
            self.attachmentClient = KotoAttachmentClient(
                hubEndpointProvider: HubCredentialAttachmentEndpointProvider(credentialStore: resolvedCredentialStore),
                mobilePairing: mobile ? credential : nil,
                localMachineId: initialLocalMachineId
            )
        } else {
            self.attachmentClient = KotoAttachmentClient(localMachineId: initialLocalMachineId)
        }

        if let loadedCredential = credential {
            self.hubCredential = loadedCredential
            self.hubConnectionState = .disconnected
        }

        if let hydrated {
            self.epochId = hydrated.epochId
            self.lastMachineSeq = hydrated.lastMachineSeq
            self.machine = hydrated.machine
            if let localMachine = hydrated.machine {
                self.machinesById[localMachine.machineId] = localMachine
            }
            for cachedMachine in hydrated.machines {
                self.machinesById[cachedMachine.machineId] = cachedMachine
            }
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
            self.harnessCatalogsByMachineId = hydrated.harnessCatalogsByMachineId
            if let localId = hydratedLocalMachineId,
               let localCatalog = hydrated.harnessCatalog,
               self.harnessCatalogsByMachineId[localId] == nil {
                self.harnessCatalogsByMachineId[localId] = localCatalog
            }
            self.sessionDetailsById = hydrated.sessionDetails.mapValues { Self.restoreReplyImages(Self.migrateLegacyPlanEntries($0)) }
            self.composerDrafts = hydrated.composerDrafts

            self.hubEpochId = hydrated.hubEpochId
            self.lastHubSeq = hydrated.lastHubSeq
            self.hubState = hydrated.hubState
            for mindSession in hydrated.mindSessions {
                self.mindSessionsById[mindSession.sessionId] = mindSession
            }
            self.mindSessionDetailsById = hydrated.mindSessionDetails
            if let board = hydrated.kanbanBoard {
                self.kanbanBoard = board
                self.kanbanUnreadCount = board.unreadCount
                for task in board.tasks {
                    self.kanbanTasksById[task.taskId] = task
                }
            }
            for proposal in hydrated.dispatchProposals {
                self.dispatchProposalsById[proposal.proposalId] = proposal
            }
            rebuildPendingRuntimeRequestsIndex()
        }

        if attachmentClient != nil, let initialLocalMachineId {
            observeLocalMachineId(initialLocalMachineId, triggerResubscribe: false)
        }

        self.ephemeralBatcher = EphemeralStreamBatcher(flushInterval: ephemeralFlushInterval) { [weak self] batch in
            self?.applyEphemeralBatch(batch)
        }
    }

    // MARK: - Lifecycle

    public func start() {
        Task { @MainActor [weak self] in
            _ = await self?.syncLocalMachineIdFromDualRouter()
        }
        if let router, routerEventsTask == nil {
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
        startHubIfConfigured()
    }

    public func stop() async {
        routerEventsTask?.cancel()
        routerEventsTask = nil
        hubEventsTask?.cancel()
        hubEventsTask = nil
        directoryReplay = nil
        isSyncingDirectory = false
        machineConfigTask?.cancel()
        machineConfigTask = nil
        cancelAllRemoteSessionRefreshTasks()
        ephemeralBatcher?.cancel()
        if let dualRouter {
            await dualRouter.stop()
        } else {
            if let router {
                await router.stop()
            }
            if let hubRouter {
                await hubRouter.stop()
            }
        }
        markAllSubscriptionsInactive()
        markAllMindSubscriptionsInactive()
    }

    public func refreshDirectory(includingSessionId: String? = nil) {
        if !connectionState.isConnected {
            if router != nil {
                start()
            }
        } else {
            triggerDirectoryResyncIfConnected(includingSessionId: includingSessionId)
        }
        if isHubConnected {
            triggerHubResyncIfConnected()
        } else if hubRouter != nil {
            startHubIfConfigured()
        }
    }

    /// Asynchronously fetches fresh local Machine and Hub directory snapshots (when connected)
    /// so callers can await newly created or cross-machine Coding Sessions before navigating.
    public func refreshDirectoryNow(includingSessionId: String? = nil) async {
        await syncLocalMachineIdFromDualRouter()

        if connectionState.isConnected, let router {
            if let snapshot = try? await router.fetchDirectorySnapshot() {
                applyDirectorySnapshot(snapshot, markSessionDetailsStale: false)
            }
            if let includingSessionId,
               let session = sessionsById[includingSessionId],
               isLocalMachine(session.machineId) {
                try? await syncAndSubscribeSession(includingSessionId, via: router)
            }
        } else if router != nil {
            start()
        }

        if isHubConnected {
            try? await refreshHubDirectory()
        } else if hubRouter != nil {
            startHubIfConfigured()
        }
    }

    /// Callers resolving a notification must distinguish a missing session from a failed refresh.
    public func refreshHubDirectory() async throws {
        let router = try requireConnectedHubRouter()
        let excludes = await resolvedHubExcludeMachineIds()
        let snapshot = try await router.fetchHubDirectorySnapshot(
            excludeMachineIds: excludes.isEmpty ? nil : excludes
        )
        try Task.checkCancellation()
        applyHubDirectorySnapshot(snapshot, markRemoteSessionDetailsStale: false)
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
        await syncLocalMachineIdFromDualRouter()
        forgetRecentSession(sessionId)
        activeSubscribedSessionIds.insert(sessionId)
        if sessionDetailsById[sessionId] == nil {
            sessionDetailsById[sessionId] = SessionDetailState(sessionId: sessionId)
        }
        if let targetMachineId = sessionsById[sessionId]?.machineId, !isLocalMachine(targetMachineId) {
            try await openRemoteSession(sessionId, machineId: targetMachineId)
            return
        }
        guard connectionState.isConnected, let router else {
            // Offline read-only browsing: caller can still read cached SessionDetailState
            return
        }
        try await syncAndSubscribeSession(sessionId, via: router)
    }

    public func closeSession(_ sessionId: String) async {
        forgetRecentSession(sessionId)
        activeSubscribedSessionIds.remove(sessionId)
        cancelRemoteSessionRefreshTask(for: sessionId)
        if var detail = sessionDetailsById[sessionId] {
            detail.isSubscribed = false
            sessionDetailsById[sessionId] = detail
        }
        if let targetMachineId = sessionsById[sessionId]?.machineId, !isLocalMachine(targetMachineId) {
            try? await hubRouter?.unsubscribe(channel: "session:\(sessionId)")
            return
        }
        if connectionState.isConnected, let router {
            try? await router.unsubscribe(channel: "session:\(sessionId)")
        }
    }

    // MARK: - Write Actions (Strict No-Optimistic-Write Policy, Guarded When Disconnected)

    public func registerProject(
        rootPath: String,
        name: String? = nil,
        maxRuntimeMode: KotoRuntimeMode? = nil,
        worktreeSetupCommand: String? = nil,
        machineId: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProject {
        let params = KotoProjectRegisterParams(
            rootPath: rootPath,
            name: name,
            maxRuntimeMode: maxRuntimeMode,
            worktreeSetupCommand: worktreeSetupCommand
        )
        let result: KotoProjectRegisterResult = try await sendRoutedMachineRequest(
            targetMachineId: machineId,
            method: "project.register",
            params: params,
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
        let params = KotoProjectUpdateParams(
            projectId: projectId,
            name: name,
            maxRuntimeMode: maxRuntimeMode,
            worktreeSetupCommand: worktreeSetupCommand
        )
        let result: KotoProjectUpdateResult = try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "project.update",
            params: params,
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
        let _: KotoProjectRemoveResult = try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "project.remove",
            params: KotoProjectRemoveParams(projectId: projectId),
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
        let request = UUID()
        diffSummaryRequests[sessionId] = request
        let summary: KotoSessionDiffSummaryResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.diff.summary",
            params: KotoSessionDiffSummaryParams(sessionId: sessionId)
        )
        guard diffSummaryRequests[sessionId] == request else { throw CancellationError() }
        guard summary.sessionId == sessionId else { throw KotoCoreError.decodingFailed("变更清单与会话不符") }
        diffSummariesBySessionId[sessionId] = summary
        return summary
    }

    public func fetchSessionDiffPatch(
        sessionId: String,
        diffHash: String? = nil,
        path: String? = nil,
        scope: KotoGitFileScope = .all,
        baseRef: String? = nil,
        includeContext: Bool = false
    ) async throws -> KotoSessionDiffPatchResult {
        if !includeContext, let diffHash {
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

        let result: KotoSessionDiffPatchResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.diff.patch",
            params: KotoSessionDiffPatchParams(
                includeContext: includeContext ? true : nil,
                baseRef: baseRef,
                sessionId: sessionId,
                diffHash: diffHash,
                path: path,
                scope: scope
            )
        )

        guard result.sessionId == sessionId, result.path == path, result.scope == scope else {
            throw KotoCoreError.decodingFailed("变更内容与所选文件或范围不符")
        }
        if includeContext {
            guard diffHash == nil || diffHash == result.diffHash else {
                throw KotoCoreError.decodingFailed("变更已更新，请刷新后重试")
            }
            return result
        }
        let canonicalKey = DiffPatchCacheKey(
            sessionId: sessionId,
            diffHash: result.diffHash,
            path: result.path ?? path,
            scope: result.scope
        )
        diffPatchCache.set(result, for: canonicalKey)
        if scope != .all, let diffHash, diffHash != result.diffHash {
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
        expectedVersion: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitFileActionResult {
        try requireWorkspaceGitAccess(sessionId)
        let result: KotoSessionGitFileActionResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.git.file_action",
            params: KotoSessionGitFileActionParams(
                sessionId: sessionId,
                path: path,
                action: action,
                expectedVersion: expectedVersion,
                confirmDiscard: action == .discard ? confirmDiscard : nil
            ),
            clientActionId: clientActionId
        )
        diffSummaryRequests[sessionId] = nil
        diffSummariesBySessionId[sessionId] = result.summary
        return result
    }

    public func listProjectBranches(projectId: String) async throws -> KotoProjectBranchesListResult {
        try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "project.branches.list",
            params: KotoProjectBranchesListParams(projectId: projectId)
        )
    }

    @discardableResult
    public func refreshWorktrees(
        projectId: String? = nil,
        machineId: String? = nil,
        includeDirtyStatus: Bool = true
    ) async throws -> [KotoManagedWorktree] {
        let targetMachineId = machineId ?? projectId.flatMap { projectsById[$0]?.machineId }
        let result: KotoWorktreeListResult = try await sendRoutedMachineRequest(
            targetMachineId: targetMachineId,
            method: "worktree.list",
            params: KotoWorktreeListParams(projectId: projectId, includeDirtyStatus: includeDirtyStatus)
        )
        let scopeMachineId = targetMachineId ?? effectiveLocalMachineId
        let incomingIds = Set(result.worktrees.map(\.worktreeId))
        for existing in worktreesById.values where (projectId == nil || existing.projectId == projectId) && (scopeMachineId == nil || existing.machineId == scopeMachineId) && !incomingIds.contains(existing.worktreeId) {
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
        let result: KotoWorktreeCreateResult = try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "worktree.create",
            params: KotoWorktreeCreateParams(
                projectId: projectId,
                branch: branch,
                createBranch: createBranch,
                baseBranch: baseBranch,
                slug: slug,
                runSetupCommand: runSetupCommand
            ),
            clientActionId: clientActionId,
            timeout: .seconds(60)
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
        let result: KotoWorktreeRemoveResult = try await sendRoutedMachineRequest(
            targetMachineId: worktreesById[worktreeId]?.machineId,
            method: "worktree.remove",
            params: KotoWorktreeRemoveParams(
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
        sideChat: KotoSideChatOrigin? = nil,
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
        let attachmentIds = attachments.isEmpty ? nil : attachments.map(\.attachmentId)
        let result: KotoSessionCreateResult = try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "session.create",
            params: KotoSessionCreateParams(
                sideChat: sideChat,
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
            clientActionId: clientActionId,
            timeout: createWorktree != nil ? .seconds(60) : nil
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
        let targetMachineId = targetProjectId.flatMap { projectsById[$0]?.machineId }
            ?? sessionsById[sourceSessionId]?.machineId
        let result: KotoSessionHandoffResult = try await sendRoutedMachineRequest(
            targetMachineId: targetMachineId,
            method: "session.handoff",
            params: KotoSessionHandoffParams(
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
            clientActionId: clientActionId,
            timeout: createWorktree != nil ? .seconds(60) : nil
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
        data: Data? = nil,
        file: URL? = nil,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource? = nil,
        target: KotoAttachmentTarget = .localMachine,
        attachmentId: String? = nil
    ) async throws -> KotoAttachmentMetadata {
        await syncLocalMachineIdFromDualRouter()
        let effectiveLocalId = effectiveLocalMachineId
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
            file: file,
            filename: filename,
            mimeType: mimeType,
            source: source,
            target: target,
            attachmentId: attachmentId
        )
    }

    public func fetchAttachmentData(
        for attachment: KotoAttachmentMetadata,
        target: KotoAttachmentTarget = .localMachine,
        thumbnail: Bool = false
    ) async throws -> AttachmentDownloadResult {
        if attachment.status == .expired {
            return .expired(metadata: attachment)
        }
        if !thumbnail, attachment.kind != .image, let cached = await attachmentClient.cachedData(for: attachment.attachmentId) {
            return .available(data: cached, contentType: attachment.mimeType)
        }
        await syncLocalMachineIdFromDualRouter()
        let effectiveLocalId = effectiveLocalMachineId
        if let effectiveLocalId {
            lastKnownLocalMachineId = effectiveLocalId
            await attachmentClient.setLocalMachineId(effectiveLocalId)
        }
        let route = try await attachmentClient.resolveRoute(
            for: target,
            localMachineId: effectiveLocalId
        )
        if route == .localLoopback, !connectionState.isConnected {
            throw KotoCoreError.readOnlyDisconnected
        }
        let result = try await attachmentClient.download(
            attachmentId: attachment.attachmentId,
            target: target,
            thumbnail: thumbnail,
            version: attachment.kind == .image ? attachment.sha256 : nil,
            originalSize: !thumbnail && attachment.kind == .image ? attachment.sizeBytes : nil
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

    internal static func discoverMachineId(from reader: (any DaemonDiscoveryReader)?) -> String? {
        guard let raw = try? reader?.readEndpoint().discovery.machineId else {
            return nil
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    @discardableResult
    internal func syncLocalMachineIdFromDualRouter(triggerResubscribe: Bool = false) async -> String? {
        if let dualId = await dualRouter?.effectiveLocalMachineId() {
            observeLocalMachineId(dualId, triggerResubscribe: triggerResubscribe)
            return dualId
        }
        if let discovered = Self.discoverMachineId(from: localDiscoveryReader) {
            observeLocalMachineId(discovered, triggerResubscribe: triggerResubscribe)
            return discovered
        }
        return effectiveLocalMachineId
    }

    internal func observeLocalMachineId(_ machineId: String?, triggerResubscribe: Bool = true) {
        guard let trimmed = machineId?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return
        }
        let changed = localMachineId != trimmed
        localMachineId = trimmed
        lastKnownLocalMachineId = trimmed
        let client = attachmentClient
        let dual = dualRouter
        Task {
            await client.setLocalMachineId(trimmed)
            await dual?.setKnownLocalMachineId(trimmed)
        }
        if triggerResubscribe && changed && isHubConnected {
            triggerHubResubscribeWithUpdatedExclusions()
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
                if case .userMessage(let text, var atts, let actionId, let deliveryState, let steered) = detail.transcript[idx].kind {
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
                            deliveryState: deliveryState,
                            steered: steered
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

    /// Capture synchronously when the user taps Send, before attachment work
    /// or any suspension can let a failed batch disappear from the queue.
    public func pendingStrategySave(for sessionId: String) -> Task<Void, Error>? {
        guard let pending = strategyBatches[sessionId], !pending.isEmpty else { return nil }
        strategyBatches[sessionId]?[pending.count - 1].sealed = true
        return Task {
            for batch in pending { try await batch.completion.value }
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
        clearDraft: Bool = true,
        delivery: KotoPromptDeliveryMode = .auto,
        expectedTurn: String? = nil
    ) async throws -> KotoSessionPromptResult {
        try await pendingStrategySave(for: sessionId)?.value
        let confirmed = sessionsById[sessionId]
        let runtimeMode = runtimeMode ?? confirmed?.runtimeMode
        let interactionMode = interactionMode ?? confirmed?.interactionMode
        let model = model ?? confirmed?.model
        let thinkingLevel = thinkingLevel ?? confirmed?.thinkingLevel
        let targetMachineId = sessionsById[sessionId]?.machineId
        await syncLocalMachineIdFromDualRouter()
        let executionRoute = try resolveExecutionRoute(forMachineId: targetMachineId)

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

        let tracked = trackDelivery(id: clientActionId, session: sessionId, text: prompt, mind: false, attachments: attachments)
        do {
            let result: KotoSessionPromptResult = try await sendRoutedMachineRequest(
                targetMachineId: targetMachineId,
                method: "session.prompt",
                params: KotoSessionPromptParams(
                    sessionId: sessionId,
                    prompt: prompt,
                    attachmentIds: attachmentIds,
                    runtimeMode: runtimeMode,
                    interactionMode: interactionMode,
                    model: model,
                    thinkingLevel: thinkingLevel,
                    deliveryMode: delivery == .auto ? nil : delivery,
                    expectedTurnId: expectedTurn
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

            if case .hubProxy(let remoteMachineId) = executionRoute {
                promotePendingUserMessageInDetail(
                    &updatedDetail,
                    clientActionId: clientActionId,
                    turnId: result.turn.turnId,
                    sessionSeq: result.sessionSeq,
                    epochId: result.epochId,
                    steered: result.steered == true
                )
                sessionDetailsById[sessionId] = updatedDetail
                try? cache?.saveSessionDetail(updatedDetail, machineId: remoteMachineId)
                scheduleRemoteSessionRefresh(sessionId: sessionId, machineId: remoteMachineId, immediate: true)
            } else {
                sessionDetailsById[sessionId] = updatedDetail
            }
            finishDelivery(tracked)
            return result
        } catch {
            finishDelivery(tracked, error: error)
            let kotoError = Self.localizedCodingSendError(from: error)
            markPendingUserMessageFailed(sessionId: sessionId, clientActionId: clientActionId, error: kotoError)
            throw error
        }
    }

    /// Maps Coding Session send/cancel/retry errors to concise Chinese copy matching Mac,
    /// distinguishing unknown outcomes (timeout/disconnect) from explicit rejections.
    public static func localizedCodingSendError(from error: Error) -> KotoError {
        if error is CancellationError {
            return KotoError(code: .machineDisconnected, message: "尚未收到发送确认", retryable: true)
        }
        if case KotoCoreError.decodingFailed = error {
            return KotoError(code: .timeout, message: "未收到完整回执，发送结果尚未确认", retryable: true)
        }
        if case KotoCoreError.timeout = error {
            return KotoError(
                code: .timeout,
                message: "连接中断或回执延迟，发送结果尚未确认",
                retryable: true
            )
        }
        if case KotoCoreError.transportClosed = error {
            return KotoError(
                code: .machineDisconnected,
                message: "连接中断或回执延迟，发送结果尚未确认",
                retryable: true
            )
        }
        if case KotoCoreError.readOnlyDisconnected = error {
            return KotoError(
                code: .machineDisconnected,
                message: "连接已断开，请恢复连接后重试",
                retryable: true
            )
        }
        if let coreErr = error as? KotoCoreError, let wireErr = coreErr.kotoError {
            let localized: String
            switch wireErr.code {
            case .timeout, .machineDisconnected:
                localized = "连接中断或回执延迟，发送结果尚未确认"
            case .forbidden:
                localized = "权限不足，无法发送此消息"
            case .unauthorized:
                localized = "身份校验已失效，请重新连接后重试"
            case .notFound:
                localized = "目标会话或项目不存在，请刷新后重试"
            case .conflict:
                localized = "当前回复已结束或状态已变更，请重试"
            case .invalidRequest:
                localized = "消息内容或参数无效，请检查后重试"
            case .rateLimited:
                localized = "发送过于频繁，请稍后重试"
            default:
                localized = "消息发送失败，请重试"
            }
            return KotoError(
                code: wireErr.code,
                message: localized,
                retryable: wireErr.retryable,
                details: wireErr.details
            )
        }
        return KotoError(
            code: .internalError,
            message: "消息发送失败，请重试",
            retryable: true
        )
    }

    /// Records a failed user message directly in the session transcript (used when a pre-flight
    /// step such as attachment re-upload fails after the composer was already cleared).
    @discardableResult
    public func recordFailedUserMessage(
        sessionId: String,
        text: String,
        attachments: [KotoAttachmentMetadata] = [],
        clientActionId: String = UUID().uuidString,
        error: KotoError
    ) -> String {
        let entryId = Self.actionEntryId(clientActionId)
        var detail = sessionDetailsById[sessionId] ?? SessionDetailState(sessionId: sessionId)
        let now = ISO8601DateFormatter().string(from: Date())
        let kind: TranscriptEntryKind = .userMessage(
            text: text,
            attachments: attachments,
            clientActionId: clientActionId,
            deliveryState: .failed(error),
            steered: false
        )
        if let index = detail.transcript.firstIndex(where: { $0.id == entryId }) {
            detail.transcript[index].kind = kind
        } else {
            detail.transcript.append(
                TranscriptEntry(
                    id: entryId,
                    seq: nil,
                    turnId: nil,
                    timestamp: now,
                    kind: kind
                )
            )
        }
        sessionDetailsById[sessionId] = detail
        return entryId
    }

    /// Removes a `.failed` user message from the transcript and returns its payload for edit-back.
    @discardableResult
    public func takeFailedUserMessage(
        sessionId: String,
        entryId: String
    ) -> (text: String, attachments: [KotoAttachmentMetadata])? {
        guard var detail = sessionDetailsById[sessionId],
              let index = detail.transcript.firstIndex(where: { $0.id == entryId }),
              case .userMessage(let text, let attachments, _, .failed, _) = detail.transcript[index].kind else {
            return nil
        }
        detail.transcript.remove(at: index)
        sessionDetailsById[sessionId] = detail
        return (text, attachments)
    }

    /// Reconciles an unknown-outcome user message against the server's authoritative snapshot.
    /// Returns `true` if the message was confirmed on the server; returns `false` if confirmed absent
    /// (transitioning the bubble to an explicit retryable failure).
    @discardableResult
    public func reconcileUnknownUserMessage(
        sessionId: String,
        entryId: String
    ) async throws -> Bool {
        if let item = outbox.first(where: { !$0.mind && $0.sessionId == sessionId && Self.actionEntryId($0.id) == entryId && $0.checking }) {
            await resumeOutbox(checkingOnly: item.id)
            return !outbox.contains(where: { Self.actionEntryId($0.id) == entryId })
        }
        try await openSession(sessionId)
        guard var detail = sessionDetailsById[sessionId],
              let index = detail.transcript.firstIndex(where: { $0.id == entryId }) else {
            return true
        }
        if case .userMessage(_, _, _, .confirmed, _) = detail.transcript[index].kind {
            return true
        }
        if case .userMessage(let text, let attachments, let actionId, .failed(let err), let steered) = detail.transcript[index].kind,
           err.isUnknownSendOutcome {
            detail.transcript[index].kind = .userMessage(
                text: text,
                attachments: attachments,
                clientActionId: actionId,
                deliveryState: .failed(
                    KotoError(
                        code: .internalError,
                        message: "已核对，消息未送达，可重试或退回编辑",
                        retryable: true,
                        details: ["reconciledUnknownOutcome": .bool(true)]
                    )
                ),
                steered: steered
            )
            sessionDetailsById[sessionId] = detail
            return false
        }
        return false
    }

    /// A timed-out prompt might already be committed. Reconcile using its original ID
    /// without clearing any unrelated draft currently typed in the Composer.
    @discardableResult
    public func retryFailedUserMessage(
        sessionId: String,
        entryId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionPromptResult {
        await syncLocalMachineIdFromDualRouter()
        _ = try resolveExecutionRoute(forMachineId: sessionsById[sessionId]?.machineId)

        guard var detail = sessionDetailsById[sessionId],
              let index = detail.transcript.firstIndex(where: { $0.id == entryId }),
              case .userMessage(let text, let attachments, let previousID, .failed(let failure), _) = detail.transcript[index].kind else {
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
            clientActionId: failure.shouldPreserveClientActionIdOnRetry ? (previousID ?? clientActionId) : clientActionId,
            clearDraft: false
        )
    }

    public func cancelTurn(
        sessionId: String,
        turnId: String? = nil,
        queuedOnly: Bool = false,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionCancelResult {
        guard let turnId = turnId ?? sessionDetailsById[sessionId]?.activeTurn?.turnId ?? sessionsById[sessionId]?.activeTurnId,
              !turnId.isEmpty else {
            throw KotoCoreError.wire(KotoError(code: .conflict, message: "当前没有可停止的回复", retryable: false))
        }
        return try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.cancel",
            params: KotoSessionCancelParams(sessionId: sessionId, turnId: turnId, reason: queuedOnly ? "queued_only" : nil),
            clientActionId: clientActionId
        )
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
        try requireWorkspaceGitAccess(sessionId)
        let result: KotoSessionGitCommitPushResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.git.commit_push",
            params: KotoSessionGitCommitPushParams(
                sessionId: sessionId,
                message: message,
                stageAll: stageAll,
                push: push,
                remote: remote,
                branch: branch
            ),
            clientActionId: clientActionId,
            timeout: .seconds(60)
        )
        diffSummaryRequests[sessionId] = nil
        diffSummariesBySessionId[sessionId] = result.summary
        return result
    }

    public func checkoutSessionBranch(
        sessionId: String,
        branch: String,
        createBranch: Bool = false,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionGitCheckoutResult {
        try requireWorkspaceGitAccess(sessionId)
        let result: KotoSessionGitCheckoutResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.git.checkout",
            params: KotoSessionGitCheckoutParams(
                sessionId: sessionId,
                branch: branch,
                createBranch: createBranch
            ),
            clientActionId: clientActionId
        )
        diffSummaryRequests[sessionId] = nil
        diffSummariesBySessionId[sessionId] = result.summary
        return result
    }

    public func updateProjectScripts(
        projectId: String,
        scripts: [KotoProjectQuickScript],
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProject {
        let result: KotoProjectScriptsUpdateResult = try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "project.scripts.update",
            params: KotoProjectScriptsUpdateParams(projectId: projectId, scripts: scripts),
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
        try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "project.scripts.run",
            params: KotoProjectScriptRunParams(
                projectId: projectId,
                scriptId: scriptId,
                sessionId: sessionId,
                timeoutMs: timeoutMs
            ),
            clientActionId: clientActionId,
            timeout: .seconds(130)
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
        harnessIds: [KotoHarnessId]? = nil,
        machineId: String? = nil
    ) async throws -> KotoHarnessCatalogSnapshot {
        let result: KotoHarnessCatalogGetResult = try await sendRoutedMachineRequest(
            targetMachineId: machineId,
            method: "harness.catalog.get",
            params: KotoHarnessCatalogGetParams(harnessIds: harnessIds)
        )
        let resolvedMachineId = machineId ?? effectiveLocalMachineId
        applyHarnessCatalog(
            result.catalog,
            forMachineId: resolvedMachineId,
            isPartial: harnessIds != nil && !(harnessIds?.isEmpty ?? true)
        )
        if let resolvedMachineId, let stored = harnessCatalogsByMachineId[resolvedMachineId] {
            return stored
        }
        return harnessCatalog ?? result.catalog
    }

    @discardableResult
    public func refreshHarnessCatalog(
        harnessIds: [KotoHarnessId]? = nil,
        machineId: String? = nil
    ) async throws -> KotoHarnessCatalogSnapshot {
        let isLocalTarget = machineId == nil || (effectiveLocalMachineId != nil && machineId == effectiveLocalMachineId)
        if isLocalTarget {
            isRefreshingHarnessCatalog = true
        }
        defer {
            if isLocalTarget {
                isRefreshingHarnessCatalog = false
            }
        }
        let result: KotoHarnessCatalogRefreshResult = try await sendRoutedMachineRequest(
            targetMachineId: machineId,
            method: "harness.catalog.refresh",
            params: KotoHarnessCatalogRefreshParams(harnessIds: harnessIds),
            timeout: .seconds(30)
        )
        let resolvedMachineId = machineId ?? effectiveLocalMachineId
        applyHarnessCatalog(
            result.catalog,
            forMachineId: resolvedMachineId,
            isPartial: harnessIds != nil && !(harnessIds?.isEmpty ?? true)
        )
        if let resolvedMachineId, let stored = harnessCatalogsByMachineId[resolvedMachineId] {
            return stored
        }
        return harnessCatalog ?? result.catalog
    }

    @discardableResult
    public func updateMachineConfig(
        name: String? = nil,
        harnesses: [KotoHarnessConfigPatch]? = nil,
        localCeiling: KotoAuthorizationLevel? = nil,
        maxRuntimeMode: KotoRuntimeMode? = nil,
        mindMaxRuntimeMode: KotoRuntimeMode? = nil,
        allowRemoteTerminal: Bool? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMachineConfigView {
        // Strictly local loopback ONLY (ADR-0005 / ADR-0009)
        let router = try requireWritableRouter()
        let result = try await router.updateMachineConfig(
            KotoMachineConfigUpdateParams(
                name: name, harnesses: harnesses, localCeiling: localCeiling,
                maxRuntimeMode: maxRuntimeMode, mindMaxRuntimeMode: mindMaxRuntimeMode,
                allowRemoteTerminal: allowRemoteTerminal
            ),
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
        contextWindow: String? = nil,
        fastMode: Bool? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        let result: KotoSessionStrategyUpdateResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.strategy.update",
            params: KotoSessionStrategyUpdateParams(
                sessionId: sessionId,
                runtimeMode: runtimeMode,
                interactionMode: interactionMode,
                model: model,
                contextWindow: contextWindow,
                fastMode: fastMode,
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
        try await submitSessionEdit(sessionId: sessionId, actionId: clientActionId, change: .status(.settled),
                                    method: "session.settle", params: KotoSessionSettleParams(sessionId: sessionId))
    }

    @discardableResult
    public func reopenSession(
        sessionId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        try await submitSessionEdit(sessionId: sessionId, actionId: clientActionId, change: .status(.idle),
                                    method: "session.reopen", params: KotoSessionReopenParams(sessionId: sessionId))
    }

    @discardableResult
    public func renameSession(
        sessionId: String,
        title: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoCodingSession {
        try await submitSessionEdit(sessionId: sessionId, actionId: clientActionId, change: .title(title),
                                    method: "session.rename", params: KotoSessionRenameParams(sessionId: sessionId, title: title))
    }

    @discardableResult
    public func deleteSession(
        sessionId: String,
        removeWorktree: Bool = false,
        forceRemoveWorktree: Bool = false,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoSessionDeleteResult {
        let result: KotoSessionDeleteResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionId]?.machineId,
            method: "session.delete",
            params: KotoSessionDeleteParams(
                sessionId: sessionId,
                removeWorktree: removeWorktree,
                forceRemoveWorktree: forceRemoveWorktree
            ),
            clientActionId: clientActionId,
            timeout: removeWorktree ? .seconds(60) : nil
        )
        removeSessionLocally(sessionId: sessionId)
        if result.worktreeRemoved, let removedWorktreeId = result.removedWorktreeId {
            worktreesById.removeValue(forKey: removedWorktreeId)
            try? cache?.deleteWorktree(worktreeId: removedWorktreeId)
        }
        return result
    }

    /// Hydrates full `KotoRuntimeRequest` records for every online Coding Session reporting
    /// `pendingRuntimeRequestCount > 0` whose detail snapshot is missing, stale, or behind.
    ///
    /// Offline Machines are cleanly skipped so a single disconnected Machine never blocks
    /// the global Approval Sheet from displaying pending approvals from online Machines.
    public func hydratePendingRuntimeRequests() async {
        await syncLocalMachineIdFromDualRouter()
        let candidates = sessionsById.values.filter { session in
            guard session.pendingRuntimeRequestCount > 0 else { return false }
            if let detail = sessionDetailsById[session.sessionId],
               !detail.isStale,
               detail.pendingRuntimeRequests.filter({ $0.status == .pending }).count >= session.pendingRuntimeRequestCount {
                return false
            }
            return true
        }

        for session in candidates {
            if isLocalMachine(session.machineId) {
                if connectionState.isConnected, let router {
                    try? await syncAndSubscribeSession(session.sessionId, via: router)
                }
                continue
            }

            guard hubConnectionState.isConnected,
                  let hubRouter,
                  machinesById[session.machineId]?.status != .offline else {
                continue
            }

            if let snapshot: KotoSessionSnapshot = try? await hubRouter.proxyMachineRequest(
                machineId: session.machineId,
                method: "session.snapshot",
                params: KotoSessionSnapshotParams(sessionId: session.sessionId)
            ) {
                applySessionSnapshot(snapshot, history: [])
            }
        }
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
        let targetMachineId = sessionsById[sessionId]?.machineId
        await syncLocalMachineIdFromDualRouter()
        let executionRoute = try resolveExecutionRoute(forMachineId: targetMachineId)
        localRuntimeRequestActionIds.insert(clientActionId)
        do {
            let result: KotoSessionRuntimeRequestRespondResult = try await sendRoutedMachineRequest(
                targetMachineId: targetMachineId,
                method: "session.runtime_request.respond",
                params: KotoSessionRuntimeRequestRespondParams(
                    sessionId: sessionId,
                    requestId: requestId,
                    decision: decision,
                    selectedOptionId: selectedOptionId,
                    responsePayload: responsePayload
                ),
                clientActionId: clientActionId
            )
            resolveRuntimeRequestLocally(result.request)
            if case .hubProxy(let remoteMachineId) = executionRoute {
                scheduleRemoteSessionRefresh(sessionId: sessionId, machineId: remoteMachineId, immediate: true)
            }
        } catch let error as KotoCoreError {
            localRuntimeRequestActionIds.remove(clientActionId)
            if case .wire(let kotoErr) = error, kotoErr.code == .alreadyResolved {
                removePendingRuntimeRequest(sessionId: sessionId, requestId: requestId)
                markApprovalTerminallyResolved(
                    kind: .runtimeRequest,
                    approvalId: requestId,
                    epochId: hubEpochId,
                    hubSeq: lastHubSeq,
                    status: .resolved
                )
                lastNotice = .alreadyResolvedOnAnotherDevice(requestId: requestId)
                if case .hubProxy(let remoteMachineId) = executionRoute {
                    scheduleRemoteSessionRefresh(sessionId: sessionId, machineId: remoteMachineId, immediate: true)
                }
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
        let previousLocalMachineId = effectiveLocalMachineId
        let localId = snapshot.machine.machineId

        epochId = snapshot.epochId
        lastMachineSeq = snapshot.machineSeq
        machine = snapshot.machine
        machinesById[localId] = snapshot.machine
        observeLocalMachineId(localId)
        if snapshot.machine.panicLocked != true {
            machinePanicsById.removeValue(forKey: localId)
        }

        let replacedMachineIds: Set<String> = Set([localId, previousLocalMachineId].compactMap { $0 })

        // Replace ONLY local Machine projects/sessions/worktrees; preserve all remote Machines untouched!
        for (id, project) in projectsById where replacedMachineIds.contains(project.machineId) {
            projectsById.removeValue(forKey: id)
        }
        for project in snapshot.projects {
            projectsById[project.projectId] = project
        }

        let previousLocalSessionIds = Set(
            sessionsById.values
                .filter { replacedMachineIds.contains($0.machineId) }
                .map(\.sessionId)
        )
        for id in previousLocalSessionIds {
            sessionsById.removeValue(forKey: id)
        }
        let incomingLocalSessions = snapshot.sessions ?? []
        for session in incomingLocalSessions {
            sessionsById[session.sessionId] = session
        }

        for (id, worktree) in worktreesById where replacedMachineIds.contains(worktree.machineId) {
            worktreesById.removeValue(forKey: id)
        }
        for worktree in snapshot.worktrees ?? [] {
            worktreesById[worktree.worktreeId] = worktree
        }

        if let incomingCatalog = snapshot.harnessCatalog {
            harnessCatalog = incomingCatalog
            harnessCatalogsByMachineId[localId] = incomingCatalog
        }

        if markSessionDetailsStale {
            let validLocalSessionIds = Set(incomingLocalSessions.map(\.sessionId))
            let remoteSessionIds = Set(
                sessionsById.values
                    .filter { !replacedMachineIds.contains($0.machineId) }
                    .map(\.sessionId)
            )
            for sessionId in Array(sessionDetailsById.keys) {
                if remoteSessionIds.contains(sessionId) {
                    // NEVER disrupt remote Machine session details on local epoch/resync!
                    continue
                }
                if !validLocalSessionIds.contains(sessionId) {
                    sessionDetailsById.removeValue(forKey: sessionId)
                }
            }
            try? cache?.pruneSessionDetails(keeping: validLocalSessionIds, forMachineId: localId)
            markLocalSessionDetailsStale(localMachineIds: replacedMachineIds)
        }

        try? cache?.saveDirectoryState(
            epochId: snapshot.epochId,
            lastMachineSeq: snapshot.machineSeq,
            machine: snapshot.machine,
            projects: snapshot.projects,
            sessions: incomingLocalSessions,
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

        // Detect epoch change on live local machine event (isolated strictly to local Machine!)
        if let currentEpoch = epochId, currentEpoch != frame.epochId {
            markLocalSessionDetailsStale()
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
        case .machineStatusChanged, .machinePolicyUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoMachineStatusChangedPayload.self, from: frame.payload) {
                machine = payload.machine
                machinesById[payload.machine.machineId] = payload.machine
                observeLocalMachineId(payload.machine.machineId)
            } else if let payload = try? KotoJSONCodec.decode(KotoDispatchPolicyUpdatedPayload.self, from: frame.payload),
                      let updatedMachine = payload.machine {
                machine = updatedMachine
                machinesById[updatedMachine.machineId] = updatedMachine
                observeLocalMachineId(updatedMachine.machineId)
            }
        case .panicTriggered:
            if let payload = try? KotoJSONCodec.decode(KotoPanicTriggeredPayload.self, from: frame.payload) {
                if let updatedMachine = payload.machine {
                    machine = updatedMachine
                    machinesById[updatedMachine.machineId] = updatedMachine
                    observeLocalMachineId(updatedMachine.machineId)
                }
                if let targetMachineId = payload.panic.machineId ?? effectiveLocalMachineId {
                    machinePanicsById[targetMachineId] = payload.panic
                }
            }
        case .panicCleared:
            if let payload = try? KotoJSONCodec.decode(KotoPanicClearedPayload.self, from: frame.payload) {
                if let updatedMachine = payload.machine {
                    machine = updatedMachine
                    machinesById[updatedMachine.machineId] = updatedMachine
                    observeLocalMachineId(updatedMachine.machineId)
                }
                if let targetMachineId = payload.panic.machineId ?? effectiveLocalMachineId {
                    machinePanicsById.removeValue(forKey: targetMachineId)
                    if payload.machine == nil {
                        clearMachinePanicLockedFlagIfPresent(targetMachineId)
                    }
                }
            }
        case .harnessCatalogUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoHarnessCatalogUpdatedPayload.self, from: frame.payload) {
                applyHarnessCatalog(payload.catalog, forMachineId: effectiveLocalMachineId, isPartial: false)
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
        applySessionSnapshot(snapshot, history: nil)
    }

    internal func applySessionSnapshot(_ snapshot: KotoSessionSnapshot, history: [KotoEventFrame]?) {
        let sessionId = snapshot.session.sessionId
        // A live refresh can finish while the older Hub pages are in flight.
        // Prepend the missing prefix without rolling back the live draft or approvals.
        if let history, var current = sessionDetailsById[sessionId],
           current.epochId == snapshot.epochId,
           current.lastSessionSeq > snapshot.sessionSeq || (!history.isEmpty && current.lastSessionSeq == snapshot.sessionSeq) {
            let boundary = current.events.first?.seq ?? current.lastSessionSeq + 1
            var older = SessionDetailState(sessionId: sessionId)
            var seen: Set<Int> = []
            let frames = (history + snapshot.recentEvents).sorted { $0.seq < $1.seq }
                .filter { $0.seq < boundary && seen.insert($0.seq).inserted }
            replaySessionEvents(frames, into: &older)
            guard !older.events.isEmpty else { return }
            let indices = Dictionary(current.transcript.enumerated().map { ($0.element.id, $0.offset) },
                                     uniquingKeysWith: { first, _ in first })
            let sequences = Set(current.transcript.compactMap(\.seq))
            for previous in older.transcript {
                if let index = indices[previous.id] {
                    current.transcript[index].afterSeq = previous.afterSeq ?? previous.seq
                }
            }
            current.events.insert(contentsOf: older.events, at: 0)
            current.transcript.insert(contentsOf: older.transcript.filter {
                indices[$0.id] == nil && !sequences.contains($0.seq ?? -1)
            }, at: 0)
            current.transcript.sort(by: SessionDetailState.precedes)
            sessionDetailsById[sessionId] = current
            try? cache?.saveSessionDetail(current, machineId: snapshot.session.machineId)
            return
        }
        // A delayed detail page can still fill missing history. Its summary must
        // not undo a newer directory update, including a same-seq manual edit.
        let incoming = snapshot.session
        let knownEpoch = machinesById[incoming.machineId]?.epochId ?? sessionDetailsById[sessionId]?.epochId
        let keepSummary = sessionsById[sessionId].map { current in
            current.machineId == incoming.machineId &&
                (knownEpoch == nil || knownEpoch == snapshot.epochId) &&
                (current.sessionSeq > snapshot.sessionSeq ||
                 (current.sessionSeq == snapshot.sessionSeq && incoming.sessionSeq == snapshot.sessionSeq &&
                  current.updatedAt > incoming.updatedAt))
        } ?? false
        if !keepSummary {
            sessionsById[sessionId] = incoming
            try? cache?.upsertSession(incoming)
        }

        // Preserve any local unconfirmed pending/failed bubbles whose clientActionId is not yet in snapshot events,
        // as well as any freshly confirmed remote user messages whose seq is ahead of a lagging snapshot.
        let existingTranscript = sessionDetailsById[sessionId]?.transcript ?? []
        let existingPendingOrFailed: [TranscriptEntry] = existingTranscript.filter { entry in
            if case .userMessage(_, _, _, let state, _) = entry.kind {
                if case .confirmed = state { return entry.seq == nil && entry.id.hasPrefix("action:") }
                return true
            }
            return false
        }
        let existingConfirmedNewer: [TranscriptEntry] = existingTranscript.filter { entry in
            if case .userMessage(_, _, _, .confirmed(let seq), _) = entry.kind {
                return seq > snapshot.sessionSeq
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
        var sortedEvents = snapshot.recentEvents.sorted { $0.seq < $1.seq }
        if let history, let first = sortedEvents.first?.seq, first > 1 {
            let previous = sessionDetailsById[sessionId]?.epochId == snapshot.epochId
                ? sessionDetailsById[sessionId]?.events ?? [] : []
            var prefix: [Int: KotoEventFrame] = [:]
            for frame in previous where frame.seq < first { prefix[frame.seq] = frame }
            for frame in history where frame.seq < first { prefix[frame.seq] = frame }
            sortedEvents = prefix.values.sorted { $0.seq < $1.seq } + sortedEvents
        }
        replaySessionEvents(sortedEvents, into: &detail)

        // Ensure authoritative snapshot fields win after replay
        detail.epochId = snapshot.epochId
        detail.lastSessionSeq = max(detail.lastSessionSeq, snapshot.sessionSeq)
        detail.activeTurn = snapshot.activeTurn
        detail.latestPlan = snapshot.plan ?? detail.latestPlan
        if let draft = snapshot.draftSnapshot, draft.turnId == snapshot.activeTurn?.turnId {
            detail.applySpeed(draft.generationSpeed, turn: draft.turnId, at: draft.updatedAt, final: false)
        } else if let speed = snapshot.generationSpeed, snapshot.activeTurn == nil {
            detail.applySpeed(speed, turn: speed.turnId, at: snapshot.generatedAt, final: true)
        }
        detail.queuedTurns = snapshot.queuedTurns
        detail.pendingRuntimeRequests = snapshot.pendingRuntimeRequests.filter { req in
            !isApprovalTerminallyResolvedByWatermark(
                kind: .runtimeRequest,
                approvalId: req.requestId
            )
        }
        detail.activeDraft = snapshot.draftSnapshot.flatMap { draft in
            draft.turnId == detail.finalizedReplyTurnId ? nil : ActiveTurnDraft(from: draft)
        }
        if let previous = sessionDetailsById[sessionId], previous.epochId == snapshot.epochId,
           let draft = previous.activeDraft, draft.turnId == detail.activeTurn?.turnId,
           draft.turnId != detail.finalizedReplyTurnId,
           draft.lastChunkIndex > (detail.activeDraft?.lastChunkIndex ?? -1) {
            detail.activeDraft = draft
        }
        detail.isStale = false

        // Re-attach any pending/failed or ahead-of-snapshot confirmed bubbles not yet in snapshot
        let previousDetail = sessionDetailsById[sessionId]
        for newer in existingConfirmedNewer {
            if !detail.transcript.contains(where: { $0.id == newer.id || ($0.seq != nil && $0.seq == newer.seq) }) {
                detail.transcript.append(newer)
                if let seq = newer.seq {
                    detail.lastSessionSeq = max(detail.lastSessionSeq, seq)
                }
            }
        }
        if detail.activeTurn == nil,
           let previousDetail,
           previousDetail.epochId == snapshot.epochId,
           let previousActiveTurn = previousDetail.activeTurn,
           existingConfirmedNewer.contains(where: { $0.turnId == previousActiveTurn.turnId }),
           detail.finalizedReplyTurnId != previousActiveTurn.turnId {
            detail.activeTurn = previousActiveTurn
        }
        for pending in existingPendingOrFailed {
            if !detail.transcript.contains(where: { $0.id == pending.id }) {
                detail.transcript.append(pending)
            }
        }

        sessionDetailsById[sessionId] = detail
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.saveSessionDetail(detail, machineId: snapshot.session.machineId)
    }

    public func applySessionEvent(_ frame: KotoEventFrame) {
        // Flush any buffered ephemeral deltas before applying authoritative event
        ephemeralBatcher?.flushNow()

        guard let sessionId = Self.sessionId(fromChannel: frame.channel) else {
            return
        }

        if let payloadSessionId = frame.payload["sessionId"], payloadSessionId != .string(sessionId) {
            triggerSessionResyncIfConnected(sessionId: sessionId)
            return
        }

        var detail = sessionDetailsById[sessionId] ?? SessionDetailState(sessionId: sessionId)

        // If epoch changed on session stream, mark stale and trigger resync
        let detailEpochMismatch = detail.epochId != nil && detail.epochId != frame.epochId
        let isRemote = sessionsById[sessionId].map { !isLocalMachine($0.machineId) } ?? false
        let storeEpochMismatch = !isRemote && epochId != nil && epochId != frame.epochId
        if detailEpochMismatch || storeEpochMismatch {
            detail.isStale = true
            detail.pendingRuntimeRequests = []
            sessionDetailsById[sessionId] = detail
            rebuildPendingRuntimeRequestsIndex()
            try? cache?.saveSessionDetail(detail, machineId: sessionsById[sessionId]?.machineId ?? effectiveLocalMachineId)
            if storeEpochMismatch {
                markLocalSessionDetailsStale()
                triggerDirectoryResyncIfConnected(includingSessionId: sessionId)
            } else {
                triggerSessionResyncIfConnected(sessionId: sessionId)
            }
            return
        }

        // Keep the last contiguous cursor for incremental replay. Snapshot history can
        // be truncated and is folded separately by applySessionSnapshot.
        if detail.epochId == frame.epochId {
            guard frame.seq > detail.lastSessionSeq else { return }
            guard frame.seq == detail.lastSessionSeq + 1 else {
                triggerSessionResyncIfConnected(sessionId: sessionId)
                return
            }
        }

        reduceSessionEvent(frame, into: &detail, emitNotices: true)
        sessionDetailsById[sessionId] = detail
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.saveSessionDetail(detail, machineId: sessionsById[sessionId]?.machineId ?? effectiveLocalMachineId)
    }

    public func enqueueEphemeral(_ frame: KotoEphemeralFrame) {
        ephemeralBatcher?.enqueue(frame)
    }

    public func applyEphemeralBatch(_ frames: [KotoEphemeralFrame]) {
        var modifiedSessions: [String: SessionDetailState] = [:]
        var modifiedMindSessions: [String: MindSessionDetailState] = [:]

        for frame in frames {
            if frame.channel == "events" {
                let machineEphemeral = decodeEnum(KotoMachineEphemeralEventType.self, rawValue: frame.event)
                if machineEphemeral == .machineMetricsUpdated,
                   let payload = try? KotoJSONCodec.decode(KotoMachineMetricsSnapshot.self, from: frame.payload) {
                    machineMetrics = payload
                }
                continue
            }

            if frame.event.hasPrefix("mind.") {
                reduceMindEphemeralFrame(frame, into: &modifiedMindSessions)
                continue
            }

            guard let sessionId = Self.sessionId(fromChannel: frame.channel) else {
                continue
            }
            // A batch may still be queued when a session closes and reopens.
            guard frame.subscriptionId == remoteSubscriptionIds[sessionId] else { continue }
            var detail = modifiedSessions[sessionId]
                ?? sessionDetailsById[sessionId]
                ?? SessionDetailState(sessionId: sessionId)

            // A late frame cannot replace another session's draft or resurrect a
            // completed turn. Before hydration the stream may start with a draft.
            guard frame.payload["sessionId"] == .string(sessionId),
                  case .string(let turnId) = frame.payload["turnId"],
                  detail.finalizedReplyTurnId != turnId,
                  detail.epochId == nil || detail.activeTurn?.turnId == turnId else { continue }

            let eventType = decodeEnum(KotoSessionEphemeralEventType.self, rawValue: frame.event)
            switch eventType {
            case .turnDraftSnapshot:
                if let payload = try? KotoJSONCodec.decode(KotoTurnDraftSnapshotPayload.self, from: frame.payload) {
                    guard frame.chunkIndex == nil || frame.chunkIndex == payload.chunkIndex else { continue }
                    if let draft = detail.activeDraft, draft.turnId == turnId {
                        guard payload.chunkIndex > draft.lastChunkIndex ||
                            (payload.chunkIndex == draft.lastChunkIndex && draft.hasChunkGap == true)
                        else { continue }
                    }
                    detail.applySpeed(payload.generationSpeed, turn: turnId, at: payload.updatedAt, final: false)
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
                        draft.apply(payload, kind: "text")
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
                        draft.apply(payload, kind: "thinking")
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

            case .turnGenerationSpeed:
                guard let raw = frame.payload["generationSpeed"],
                      case .string(let timestamp) = frame.payload["updatedAt"] else { continue }
                let speed = try? KotoJSONCodec.decode(KotoGenerationSpeed.self, from: raw)
                guard raw == .null || speed != nil else { continue }
                detail.applySpeed(speed, turn: turnId, at: timestamp, final: false)
            case .unknown:
                break
            }

            modifiedSessions[sessionId] = detail
        }

        // Single batched write back to @Observable dictionaries
        for (sessionId, detail) in modifiedSessions {
            sessionDetailsById[sessionId] = detail
            if let machine = sessionsById[sessionId]?.machineId, !isLocalMachine(machine) {
                if detail.activeDraft?.hasChunkGap == true {
                    scheduleRemoteSessionRefresh(sessionId: sessionId, machineId: machine)
                } else {
                    scheduleDraftCheck(sessionId: sessionId, machineId: machine)
                }
            }
        }
        for (sessionId, detail) in modifiedMindSessions {
            mindSessionDetailsById[sessionId] = detail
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
        if case .userMessage(let text, let attachments, let actionId, let state, let steered) = detail.transcript[index].kind,
           case .pending = state {
            detail.transcript[index].kind = .userMessage(
                text: text,
                attachments: attachments,
                clientActionId: actionId,
                deliveryState: .failed(error),
                steered: steered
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
            observeLocalMachineId(trimmedMachineId)
        }

        if let existingEpoch = epochId, existingEpoch != info.epochId {
            markLocalSessionDetailsStale()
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
                    markLocalSessionDetailsStale()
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

            // Re-subscribe all open LOCAL sessions seamlessly
            for sessionId in activeSubscribedSessionIds {
                if let machineId = sessionsById[sessionId]?.machineId, !isLocalMachine(machineId) {
                    continue
                }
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
                try? cache?.saveSessionDetail(detail, machineId: sessionsById[sessionId]?.machineId ?? effectiveLocalMachineId)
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
        guard !resyncInFlight, connectionState.isConnected, let router else { return }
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
        if let machineId = sessionsById[sessionId]?.machineId, !isLocalMachine(machineId) {
            scheduleRemoteSessionRefresh(sessionId: sessionId, machineId: machineId)
            return
        }
        guard !sessionResyncInFlight.contains(sessionId), connectionState.isConnected, let router else { return }
        sessionResyncInFlight.insert(sessionId)
        Task { @MainActor [weak self] in
            defer { self?.sessionResyncInFlight.remove(sessionId) }
            guard let self else { return }
            try? await self.syncAndSubscribeSession(sessionId, via: router)
        }
    }

    // MARK: - Session Event Reduction

    // During replay, rows are only appended or replaced. Keep their positions
    // stable until the batch is complete. Live events still sort immediately.
    private final class ReplayIndex {
        var positions: [String: Int] = [:]
        var orderedCount = 0
    }

    func replaySessionEvents(_ frames: some Sequence<KotoEventFrame>, into detail: inout SessionDetailState) {
        let index = ReplayIndex()
        for (offset, entry) in detail.transcript.enumerated() where index.positions[entry.id] == nil {
            index.positions[entry.id] = offset
        }
        for frame in frames {
            let count = detail.transcript.count
            reduceSessionEvent(frame, into: &detail, emitNotices: false, replay: index)
            for offset in count..<detail.transcript.count {
                let id = detail.transcript[offset].id
                if index.positions[id] == nil { index.positions[id] = offset }
            }
        }
        // Preserve the same append-only tail as the live reducer.
        if index.orderedCount > 1 {
            detail.transcript[..<index.orderedCount].sort(by: SessionDetailState.precedes)
        }
    }

    internal func reduceSessionEvent(
        _ frame: KotoEventFrame,
        into detail: inout SessionDetailState,
        emitNotices: Bool = false
    ) {
        reduceSessionEvent(frame, into: &detail, emitNotices: emitNotices, replay: nil)
    }

    private func reduceSessionEvent(
        _ frame: KotoEventFrame, into detail: inout SessionDetailState,
        emitNotices: Bool, replay: ReplayIndex?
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
            let steered = payload.steered == true
            let actionId = payload.clientActionId ?? frame.clientActionId
            // Live `session.user_message` (seq N) arrives one frame before `session.turn.started`
            // (seq N+1). Seed `activeTurn` immediately when idle so promoting the pending bubble
            // never drops the working state row for a frame between the two events.
            func seedActiveTurnIfStarting() {
                let turnId = payload.turnId
                guard emitNotices, !steered, detail.activeTurn == nil,
                      !turnId.isEmpty,
                      detail.finalizedReplyTurnId != turnId else {
                    return
                }
                let existingSession = sessionsById[detail.sessionId]
                detail.activeTurn = KotoSessionTurn(
                    turnId: turnId,
                    sessionId: detail.sessionId,
                    status: .running,
                    prompt: payload.text,
                    runtimeMode: existingSession?.runtimeMode ?? .approvalRequired,
                    interactionMode: existingSession?.interactionMode ?? .default,
                    clientActionId: actionId,
                    stopReason: nil,
                    errorMessage: nil,
                    createdAt: frame.timestamp,
                    startedAt: frame.timestamp,
                    completedAt: nil
                )
            }
            if let actionId {
                let targetId = Self.actionEntryId(actionId)
                if let existingIndex = transcriptIndex(targetId, in: detail, replay: replay) {
                    // Promote pending user message bubble IN-PLACE!
                    detail.transcript[existingIndex].seq = frame.seq
                    detail.transcript[existingIndex].turnId = payload.turnId
                    detail.transcript[existingIndex].timestamp = frame.timestamp
                    detail.transcript[existingIndex].kind = .userMessage(
                        text: payload.text,
                        attachments: attachments,
                        clientActionId: actionId,
                        deliveryState: .confirmed(seq: frame.seq),
                        steered: steered
                    )
                    seedActiveTurnIfStarting()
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
                        deliveryState: .confirmed(seq: frame.seq),
                        steered: steered
                    )
                )
            )
            seedActiveTurnIfStarting()

        case .sessionAssistantMessage:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionAssistantMessagePayload.self, from: frame.payload) else {
                return
            }
            var entry = TranscriptEntry(
                id: payload.itemId.map { "\(payload.turnId):text:\($0)" } ?? "seq:\(frame.seq)",
                seq: frame.seq, turnId: payload.turnId, timestamp: frame.timestamp,
                kind: .assistantMessage(text: payload.text)
            )
            entry.replyImages = ReplyImage.resolve(payload)
            if payload.itemId != nil {
                entry.afterSeq = payload.afterSeq
                entry.firstChunk = payload.firstChunk
                upsertTranscriptEntry(entry, into: &detail, replay: replay, ordered: true)
                return
            }
            detail.transcript.append(entry)
            if detail.activeTurn?.turnId == payload.turnId || detail.activeTurn == nil {
                detail.finalizedReplyTurnId = payload.turnId
            }
            if detail.activeDraft?.turnId == payload.turnId {
                detail.activeDraft?.text = ""
            }

        case .sessionThinking:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionThinkingPayload.self, from: frame.payload) else {
                return
            }
            if let itemId = payload.itemId {
                var entry = TranscriptEntry(id: "\(payload.turnId):thinking:\(itemId)", seq: frame.seq,
                    turnId: payload.turnId, timestamp: frame.timestamp, kind: .thinking(text: payload.text))
                entry.afterSeq = payload.afterSeq
                entry.firstChunk = payload.firstChunk
                upsertTranscriptEntry(entry, into: &detail, replay: replay, ordered: true)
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
            var entry = TranscriptEntry(
                id: "tool:\(payload.turnId):\(payload.toolCall.toolCallId)",
                seq: frame.seq,
                turnId: payload.turnId,
                timestamp: frame.timestamp,
                kind: .toolCall(payload.toolCall)
            )
            entry.afterSeq = payload.toolCall.position
            upsertTranscriptEntry(entry, into: &detail, replay: replay)

        case .sessionPlanUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionPlanUpdatedPayload.self, from: frame.payload) else {
                return
            }
            detail.latestPlan = payload
            let entry = Self.makePlanTranscriptEntry(payload: payload, seq: frame.seq, timestamp: frame.timestamp)
            upsertTranscriptEntry(entry, into: &detail, replay: replay, ordered: true)

        case .sessionContextCompaction:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionContextCompactionPayload.self, from: frame.payload) else {
                return
            }
            var entry = TranscriptEntry(
                id: payload.itemId,
                seq: frame.seq,
                turnId: payload.turnId,
                timestamp: frame.timestamp,
                kind: .contextCompaction(payload)
            )
            entry.afterSeq = payload.afterSeq ?? frame.seq
            upsertTranscriptEntry(entry, into: &detail, replay: replay, ordered: true)

        case .sessionDiffUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionDiffUpdatedPayload.self, from: frame.payload) else {
                return
            }
            detail.latestDiff = payload

        case .sessionTelemetryUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTelemetryUpdatedPayload.self, from: frame.payload) else {
                return
            }
            if let raw = frame.payload["generationSpeed"], let turn = payload.turnId,
               detail.activeTurn == nil || detail.activeTurn?.turnId == turn {
                let speed = try? KotoJSONCodec.decode(KotoGenerationSpeed.self, from: raw)
                if raw == .null || speed != nil {
                    detail.applySpeed(speed, turn: turn, at: payload.updatedAt, final: true)
                }
            }
            let existing = detail.latestTelemetry
            detail.latestTelemetry = KotoSessionTelemetryUpdatedPayload(
                sessionId: payload.sessionId,
                turnId: payload.turnId ?? existing?.turnId,
                tokenUsage: payload.tokenUsage ?? existing?.tokenUsage,
                quota: payload.quota ?? existing?.quota,
                generationSpeed: frame.payload["generationSpeed"] ?? existing?.generationSpeed,
                updatedAt: payload.updatedAt
            )

        case .sessionRuntimeRequestCreated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionRuntimeRequestCreatedPayload.self, from: frame.payload) else {
                return
            }
            let request = payload.request
            let alreadyTerminated = isApprovalTerminallyResolvedByWatermark(
                kind: .runtimeRequest,
                approvalId: request.requestId
            )
            if request.status == .pending && !alreadyTerminated {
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
            upsertTranscriptEntry(entry, into: &detail, replay: replay)

        case .sessionRuntimeRequestResolved:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionRuntimeRequestResolvedPayload.self, from: frame.payload) else {
                return
            }
            let request = payload.request
            let wasPending = detail.pendingRuntimeRequests.contains { $0.requestId == request.requestId }
            detail.pendingRuntimeRequests.removeAll { $0.requestId == request.requestId }
            markApprovalTerminallyResolved(
                kind: .runtimeRequest,
                approvalId: request.requestId,
                epochId: hubEpochId,
                hubSeq: lastHubSeq,
                status: request.status == .cancelled ? .cancelled : .resolved
            )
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
            upsertTranscriptEntry(entry, into: &detail, replay: replay)

        case .sessionTurnQueued:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTurnQueuedPayload.self, from: frame.payload) else {
                return
            }
            if !detail.queuedTurns.contains(where: { $0.turnId == payload.turn.turnId }) {
                detail.queuedTurns.append(payload.turn)
            }

        case .sessionTurnUpdated:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTurnUpdatedPayload.self, from: frame.payload) else {
                return
            }
            if let existingIndex = detail.queuedTurns.firstIndex(where: { $0.turnId == payload.turn.turnId }) {
                detail.queuedTurns[existingIndex] = payload.turn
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
            upsertTranscriptEntry(entry, into: &detail, replay: replay)

        case .sessionTurnStarted:
            guard let payload = try? KotoJSONCodec.decode(KotoSessionTurnStartedPayload.self, from: frame.payload) else {
                return
            }
            if detail.generationSpeed?.turnId != payload.turnId {
                detail.generationSpeed = nil
                detail.generationUpdatedAt = nil
                detail.generationSamples = nil
                detail.generationFinal = nil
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
            if let existing = sessionsById[detail.sessionId], frame.seq >= existing.sessionSeq {
                let updatedThinkingLevels = payload.availableThinkingLevels ?? existing.availableThinkingLevels
                let updatedThinkingLevel: String?
                if let levels = payload.availableThinkingLevels, levels.isEmpty {
                    updatedThinkingLevel = nil
                } else {
                    updatedThinkingLevel = payload.thinkingLevel ?? existing.thinkingLevel
                }
                let updatedSession = KotoCodingSession(
                    sideChat: existing.sideChat,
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
                    contextWindow: payload.contextWindow ?? existing.contextWindow,
                    fastMode: payload.fastMode ?? existing.fastMode,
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
            if let existing = sessionsById[detail.sessionId], frame.seq >= existing.sessionSeq {
                let updatedSession = KotoCodingSession(
                    sideChat: existing.sideChat,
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
                    runtimeMode: existing.runtimeMode,
                    interactionMode: existing.interactionMode,
                    model: existing.model,
                    contextWindow: existing.contextWindow,
                    fastMode: existing.fastMode,
                    thinkingLevel: existing.thinkingLevel,
                    availableThinkingLevels: existing.availableThinkingLevels,
                    origin: existing.origin,
                    sourceMindSessionId: existing.sourceMindSessionId,
                    sourceDispatchProposalId: existing.sourceDispatchProposalId,
                    handoffFromSessionId: existing.handoffFromSessionId,
                    handoffSource: existing.handoffSource,
                    capabilities: existing.capabilities,
                    sessionSeq: max(existing.sessionSeq, frame.seq),
                    activeTurnId: existing.activeTurnId,
                    queuedTurnCount: existing.queuedTurnCount,
                    pendingRuntimeRequestCount: existing.pendingRuntimeRequestCount,
                    harnessLoaded: eventType == .sessionHarnessResumed,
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

    internal func resolveExecutionRoute(forMachineId targetMachineId: String?) throws -> MachineRoute {
        let normalizedTarget = targetMachineId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveTarget = (normalizedTarget?.isEmpty == false) ? normalizedTarget : nil

        let resolvedLocalId = effectiveLocalMachineId ?? Self.discoverMachineId(from: localDiscoveryReader)
        if let resolvedLocalId, localMachineId == nil {
            observeLocalMachineId(resolvedLocalId, triggerResubscribe: false)
        }

        if effectiveTarget == nil || (resolvedLocalId != nil && effectiveTarget == resolvedLocalId) {
            // ADR-0001: Local Machine ALWAYS executes via local loopback ONLY — NEVER falls back to Hub!
            guard connectionState.isConnected, router != nil else {
                throw KotoCoreError.readOnlyDisconnected
            }
            return .localLoopback
        }

        guard let remoteMachineId = effectiveTarget else {
            throw KotoCoreError.readOnlyDisconnected
        }
        guard hubConnectionState.isConnected, hubRouter != nil else {
            throw KotoCoreError.readOnlyDisconnected
        }
        if let remoteMachine = machinesById[remoteMachineId], remoteMachine.status == .offline {
            throw KotoCoreError.wire(
                KotoError(
                    code: .machineDisconnected,
                    message: "Target machine \"\(remoteMachineId)\" is offline",
                    retryable: true,
                    details: ["machineId": .string(remoteMachineId)]
                )
            )
        }
        return .hubProxy(machineId: remoteMachineId)
    }

    internal func sendRoutedMachineRequest<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        targetMachineId: String?,
        method: String,
        params: Params,
        clientActionId: String? = nil,
        timeout: Duration? = nil
    ) async throws -> Result {
        await syncLocalMachineIdFromDualRouter()
        let route = try resolveExecutionRoute(forMachineId: targetMachineId)
        switch route {
        case .localLoopback:
            let localRouter = try requireWritableRouter()
            let encoded = try KotoJSONCodec.encodeToObject(params)
            return try await localRouter.sendRawRequest(
                method: method,
                params: encoded,
                clientActionId: clientActionId,
                timeout: timeout
            )
        case .hubProxy(let remoteMachineId):
            let hub = try requireConnectedHubRouter()
            let encoded = try KotoJSONCodec.encodeToObject(params)
            return try await hub.proxyMachineRawRequest(
                machineId: remoteMachineId,
                method: method,
                params: encoded,
                clientActionId: clientActionId,
                timeout: timeout
            )
        }
    }

    internal func requireConnectedHubRouter() throws -> HubConnectionRouter {
        guard hubConnectionState.isConnected, let hubRouter else {
            throw KotoCoreError.readOnlyDisconnected
        }
        return hubRouter
    }

    /// Synchronizes both `globalPanic` and `hubState` (`panicActive`, `panicReason`, `panicTriggeredAt`)
    /// so `isGlobalPanicActive` never remains stale after `panic.cleared` / `clearPanicStop`.
    internal func applyGlobalPanicState(_ panic: KotoPanicLockState?) {
        globalPanic = panic
        guard let existingHub = hubState else { return }
        let isActive = panic?.active == true
        hubState = KotoHubState(
            hubId: existingHub.hubId,
            status: existingHub.status,
            epochId: existingHub.epochId,
            hubSeq: existingHub.hubSeq,
            protocolVersion: existingHub.protocolVersion,
            connectedMachineCount: existingHub.connectedMachineCount,
            connectedClientCount: existingHub.connectedClientCount,
            panicActive: isActive,
            panicReason: isActive ? panic?.reason : nil,
            panicTriggeredAt: isActive ? panic?.triggeredAt : nil,
            startedAt: existingHub.startedAt,
            version: existingHub.version
        )
    }

    internal func clearMachinePanicLockedFlagIfPresent(_ machineId: String) {
        guard let existing = machinesById[machineId], existing.panicLocked == true else {
            return
        }
        let updated = KotoMachineState(
            machineId: existing.machineId,
            name: existing.name,
            platform: existing.platform,
            arch: existing.arch,
            formFactor: existing.formFactor,
            status: existing.status,
            epochId: existing.epochId,
            machineSeq: existing.machineSeq,
            localCeiling: existing.localCeiling,
            effectiveAuthorizationLevel: existing.effectiveAuthorizationLevel,
            maxRuntimeMode: existing.maxRuntimeMode,
            mindMaxRuntimeMode: existing.mindMaxRuntimeMode,
            effectiveMindMaxRuntimeMode: existing.effectiveMindMaxRuntimeMode,
            allowRemoteTerminal: existing.allowRemoteTerminal,
            panicLocked: false,
            panicReason: nil,
            panicTriggeredAt: nil,
            startedAt: existing.startedAt,
            version: existing.version
        )
        machinesById[machineId] = updated
        if machineId == effectiveLocalMachineId {
            machine = updated
        } else {
            try? cache?.upsertMachine(updated, isLocal: false)
        }
    }

    internal func applyHarnessCatalog(
        _ incoming: KotoHarnessCatalogSnapshot,
        forMachineId machineId: String? = nil,
        isPartial: Bool
    ) {
        let targetId = machineId ?? effectiveLocalMachineId
        let isLocalTarget = targetId == nil || targetId == effectiveLocalMachineId
        let existingCatalog = targetId.flatMap { harnessCatalogsByMachineId[$0] } ?? (isLocalTarget ? harnessCatalog : nil)

        let nextCatalog: KotoHarnessCatalogSnapshot
        if isPartial, let existing = existingCatalog {
            var merged = existing.harnesses
            for entry in incoming.harnesses {
                if let idx = merged.firstIndex(where: { $0.harnessId == entry.harnessId }) {
                    merged[idx] = entry
                } else {
                    merged.append(entry)
                }
            }
            nextCatalog = KotoHarnessCatalogSnapshot(
                harnesses: merged,
                updatedAt: incoming.updatedAt,
                fromCache: incoming.fromCache
            )
        } else {
            nextCatalog = incoming
        }

        if let targetId {
            harnessCatalogsByMachineId[targetId] = nextCatalog
            try? cache?.saveHarnessCatalog(nextCatalog, forMachineId: targetId, isLocal: isLocalTarget)
        } else if isLocalTarget {
            try? cache?.saveHarnessCatalog(nextCatalog)
        }
        if isLocalTarget {
            harnessCatalog = nextCatalog
        }
    }

    internal func requireWritableRouter() throws -> ConnectionRouter {
        guard connectionState.isConnected, let router else {
            throw KotoCoreError.readOnlyDisconnected
        }
        return router
    }

    private func promotePendingUserMessageInDetail(
        _ detail: inout SessionDetailState,
        clientActionId: String,
        turnId: String,
        sessionSeq: Int,
        epochId: String,
        steered: Bool = false
    ) {
        detail.epochId = epochId
        detail.lastSessionSeq = max(detail.lastSessionSeq, sessionSeq)
        let targetId = Self.actionEntryId(clientActionId)
        guard let index = detail.transcript.firstIndex(where: { $0.id == targetId }) else { return }
        if case .userMessage(let text, let attachments, let actionId, .pending, _) = detail.transcript[index].kind {
            detail.transcript[index].seq = sessionSeq
            detail.transcript[index].turnId = turnId
            detail.transcript[index].kind = .userMessage(
                text: text,
                attachments: attachments,
                clientActionId: actionId,
                deliveryState: .confirmed(seq: sessionSeq),
                steered: steered
            )
        }
    }

    internal func resolveRuntimeRequestLocally(_ request: KotoRuntimeRequest) {
        removePendingRuntimeRequest(sessionId: request.sessionId, requestId: request.requestId)
        markApprovalTerminallyResolved(
            kind: .runtimeRequest,
            approvalId: request.requestId,
            epochId: hubEpochId,
            hubSeq: lastHubSeq,
            status: request.status == .cancelled ? .cancelled : .resolved
        )
        if var detail = sessionDetailsById[request.sessionId] {
            let entryId = "req:\(request.requestId)"
            if let idx = detail.transcript.firstIndex(where: { $0.id == entryId }) {
                detail.transcript[idx].kind = .runtimeRequest(request)
                sessionDetailsById[request.sessionId] = detail
                try? cache?.saveSessionDetail(detail, machineId: sessionsById[request.sessionId]?.machineId)
            }
        }
    }

    internal func removePendingRuntimeRequest(sessionId: String, requestId: String) {
        pendingRuntimeRequestsById.removeValue(forKey: requestId)
        var remainingPendingCount: Int?
        if var detail = sessionDetailsById[sessionId] {
            detail.pendingRuntimeRequests.removeAll { $0.requestId == requestId }
            remainingPendingCount = detail.pendingRuntimeRequests.filter { $0.status == .pending }.count
            sessionDetailsById[sessionId] = detail
            try? cache?.saveSessionDetail(detail, machineId: sessionsById[sessionId]?.machineId)
        }
        if let existing = sessionsById[sessionId] {
            let nextCount = remainingPendingCount ?? max(0, existing.pendingRuntimeRequestCount - 1)
            if nextCount != existing.pendingRuntimeRequestCount {
                // Keep authoritative `status` untouched and avoid speculative GRDB overwrites;
                // authoritative `session.updated` will converge both status and persisted cache.
                sessionsById[sessionId] = KotoCodingSession(
                    sideChat: existing.sideChat,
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
                    runtimeMode: existing.runtimeMode,
                    interactionMode: existing.interactionMode,
                    model: existing.model,
                    contextWindow: existing.contextWindow,
                    fastMode: existing.fastMode,
                    thinkingLevel: existing.thinkingLevel,
                    availableThinkingLevels: existing.availableThinkingLevels,
                    origin: existing.origin,
                    sourceMindSessionId: existing.sourceMindSessionId,
                    sourceDispatchProposalId: existing.sourceDispatchProposalId,
                    handoffFromSessionId: existing.handoffFromSessionId,
                    handoffSource: existing.handoffSource,
                    capabilities: existing.capabilities,
                    sessionSeq: existing.sessionSeq,
                    activeTurnId: existing.activeTurnId,
                    queuedTurnCount: existing.queuedTurnCount,
                    pendingRuntimeRequestCount: nextCount,
                    harnessLoaded: existing.harnessLoaded,
                    createdAt: existing.createdAt,
                    updatedAt: existing.updatedAt,
                    lastActivityAt: existing.lastActivityAt
                )
            }
        }
    }

    internal func removeSessionLocally(sessionId: String) {
        forgetRecentSession(sessionId)
        activeSubscribedSessionIds.remove(sessionId)
        cancelRemoteSessionRefreshTask(for: sessionId)
        sessionResyncInFlight.remove(sessionId)
        overviewHydrationInFlightSessionIds.remove(sessionId)
        hydratedOverviewSeqBySessionId.removeValue(forKey: sessionId)
        readProgress.removeValue(forKey: sessionId)
        sessionsById.removeValue(forKey: sessionId)
        sessionDetailsById.removeValue(forKey: sessionId)
        indexedDiffRequests[sessionId] = nil
        diffSummaryRequests[sessionId] = nil
        diffSummariesBySessionId.removeValue(forKey: sessionId)
        composerDrafts.removeValue(forKey: sessionId)
        sessionFilePanes.removeValue(forKey: sessionId)
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.deleteSession(sessionId: sessionId)
    }

    internal func rebuildPendingRuntimeRequestsIndex() {
        var next: [String: KotoRuntimeRequest] = [:]
        for detail in sessionDetailsById.values {
            for request in detail.pendingRuntimeRequests where request.status == .pending {
                next[request.requestId] = request
            }
        }
        pendingRuntimeRequestsById = next
    }

    internal func markLocalSessionDetailsStale(localMachineIds explicitIds: Set<String>? = nil) {
        let localIds = explicitIds ?? Set([effectiveLocalMachineId].compactMap { $0 })
        let remoteSessionIds = Set(
            sessionsById.values
                .filter { !localIds.isEmpty && !localIds.contains($0.machineId) }
                .map(\.sessionId)
        )
        for (sessionId, var detail) in sessionDetailsById where !remoteSessionIds.contains(sessionId) {
            detail.isStale = true
            detail.pendingRuntimeRequests = []
            sessionDetailsById[sessionId] = detail
        }
        rebuildPendingRuntimeRequestsIndex()
        if !localIds.isEmpty {
            for localId in localIds {
                try? cache?.markSessionDetailsStale(forMachineId: localId)
            }
        } else {
            try? cache?.markAllSessionDetailsStale()
        }
    }

    internal func markRemoteSessionDetailsStale(excludingLocalMachineId localId: String?) {
        let localSessionIds = Set(
            sessionsById.values
                .filter { localId != nil && $0.machineId == localId }
                .map(\.sessionId)
        )
        for (sessionId, var detail) in sessionDetailsById where !localSessionIds.contains(sessionId) {
            detail.isStale = true
            detail.pendingRuntimeRequests = []
            sessionDetailsById[sessionId] = detail
        }
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.markRemoteSessionDetailsStale(excludingLocalMachineId: localId)
    }

    private func transcriptIndex(_ id: String, in detail: SessionDetailState, replay: ReplayIndex?) -> Int? {
        if let replay { return replay.positions[id] }
        return detail.transcript.firstIndex { $0.id == id }
    }

    private func upsertTranscriptEntry(_ entry: TranscriptEntry, into detail: inout SessionDetailState,
                                       replay: ReplayIndex?, ordered: Bool = false) {
        if let existingIndex = transcriptIndex(entry.id, in: detail, replay: replay) {
            let previous = detail.transcript[existingIndex]
            detail.transcript[existingIndex] = entry
            detail.transcript[existingIndex].afterSeq = previous.afterSeq ?? previous.seq
        } else {
            detail.transcript.append(entry)
        }
        if ordered {
            if let replay { replay.orderedCount = detail.transcript.count }
            else { detail.transcript.sort(by: SessionDetailState.precedes) }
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
        if chunkIndex > max(0, draft.lastChunkIndex) + 1 { draft.hasChunkGap = true }
        mutate(&draft)
        draft.lastChunkIndex = chunkIndex
        draft.updatedAt = timestamp
        detail.activeDraft = draft
    }

    internal func markAllSubscriptionsInactive() {
        let localId = effectiveLocalMachineId
        for (sessionId, var detail) in sessionDetailsById {
            if let sessionMachineId = sessionsById[sessionId]?.machineId,
               let localId,
               sessionMachineId != localId {
                continue
            }
            detail.isSubscribed = false
            sessionDetailsById[sessionId] = detail
        }
    }

    internal func decodeEnum<T: Decodable>(_ type: T.Type, rawValue: String) -> T {
        let quoted = (try? JSONEncoder().encode(rawValue)) ?? Data()
        return (try? JSONDecoder().decode(T.self, from: quoted))
            ?? (try! JSONDecoder().decode(T.self, from: Data("\"__unknown__\"".utf8)))
    }

    public static func actionEntryId(_ clientActionId: String) -> String {
        "action:\(clientActionId)"
    }

    internal static func sessionId(fromChannel channel: String) -> String? {
        let prefix = "session:"
        guard channel.hasPrefix(prefix) else { return nil }
        let id = String(channel.dropFirst(prefix.count))
        return id.isEmpty ? nil : id
    }

    internal static func makePlanTranscriptEntry(
        payload: KotoSessionPlanUpdatedPayload,
        seq: Int,
        timestamp: String
    ) -> TranscriptEntry {
        let isProseOnly = payload.steps.isEmpty
            && !(payload.explanation?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let entryId = isProseOnly
            ? "\(payload.turnId):plan:\(payload.itemId ?? "plan")"
            : "\(payload.turnId):plan:seq:\(seq)"
        var entry = TranscriptEntry(
            id: entryId,
            seq: seq,
            turnId: payload.turnId,
            timestamp: timestamp,
            kind: .planUpdate(payload)
        )
        entry.afterSeq = payload.afterSeq ?? seq
        return entry
    }

    // Older cached transcripts kept only text, but still have the original events.
    internal static func restoreReplyImages(_ detail: SessionDetailState) -> SessionDetailState {
        var restored = detail
        let frames = Dictionary(detail.events.lazy.filter {
            $0.event == "session.assistant_message" && $0.payload["imageRefs"] != nil
        }.map { ($0.seq, $0) }, uniquingKeysWith: { _, last in last })
        guard !frames.isEmpty else { return detail }
        for (index, entry) in detail.transcript.enumerated() where entry.replyImages == nil {
            guard let seq = entry.seq, let frame = frames[seq], case .assistantMessage(let text) = entry.kind,
                  let payload = try? KotoJSONCodec.decode(KotoSessionAssistantMessagePayload.self, from: frame.payload),
                  payload.sessionId == detail.sessionId, payload.turnId == entry.turnId, payload.text == text else { continue }
            restored.transcript[index].replyImages = ReplyImage.resolve(payload)
        }
        return restored
    }

    internal static func migrateLegacyPlanEntries(_ detail: SessionDetailState) -> SessionDetailState {
        let hasLegacyPlan = detail.transcript.contains { entry in
            guard entry.id.contains(":plan:"), case .assistantMessage = entry.kind else { return false }
            return true
        }
        guard hasLegacyPlan else { return detail }

        var migrated = detail
        var planPayloadsBySeq: [Int: (frame: KotoEventFrame, payload: KotoSessionPlanUpdatedPayload)] = [:]
        var planPayloadsByLegacyId: [String: (frame: KotoEventFrame, payload: KotoSessionPlanUpdatedPayload)] = [:]
        for frame in detail.events where frame.event == "session.plan.updated" {
            guard let payload = try? KotoJSONCodec.decode(KotoSessionPlanUpdatedPayload.self, from: frame.payload) else {
                continue
            }
            planPayloadsBySeq[frame.seq] = (frame, payload)
            planPayloadsByLegacyId["\(payload.turnId):plan:\(payload.itemId ?? "plan")"] = (frame, payload)
        }

        migrated.transcript = detail.transcript.map { entry in
            guard entry.id.contains(":plan:"), case .assistantMessage(let text) = entry.kind else {
                return entry
            }
            if let seq = entry.seq, let matched = planPayloadsBySeq[seq] {
                return makePlanTranscriptEntry(
                    payload: matched.payload,
                    seq: matched.frame.seq,
                    timestamp: matched.frame.timestamp
                )
            }
            if let matched = planPayloadsByLegacyId[entry.id] {
                return makePlanTranscriptEntry(
                    payload: matched.payload,
                    seq: matched.frame.seq,
                    timestamp: matched.frame.timestamp
                )
            }
            // Fallback when cached event history was truncated: parse legacy "计划\n..." body.
            let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
            let bodyLines = lines.first == "计划" ? Array(lines.dropFirst()) : lines
            var steps: [KotoSessionPlanStep] = []
            var explanationLines: [String] = []
            for line in bodyLines {
                if line.hasPrefix("待处理 · ") {
                    steps.append(KotoSessionPlanStep(step: String(line.dropFirst("待处理 · ".count)), status: .pending))
                } else if line.hasPrefix("进行中 · ") {
                    steps.append(KotoSessionPlanStep(step: String(line.dropFirst("进行中 · ".count)), status: .inProgress))
                } else if line.hasPrefix("已完成 · ") {
                    steps.append(KotoSessionPlanStep(step: String(line.dropFirst("已完成 · ".count)), status: .completed))
                } else if line.hasPrefix("状态未知 · ") {
                    steps.append(KotoSessionPlanStep(step: String(line.dropFirst("状态未知 · ".count)), status: .unknown("unknown")))
                } else if !line.isEmpty {
                    explanationLines.append(line)
                }
            }
            let explanation = explanationLines.isEmpty ? nil : explanationLines.joined(separator: "\n")
            let payload = KotoSessionPlanUpdatedPayload(
                itemId: nil,
                afterSeq: entry.afterSeq,
                sessionId: detail.sessionId,
                turnId: entry.turnId ?? "",
                explanation: explanation,
                steps: steps,
                updatedAt: entry.timestamp
            )
            var updated = entry
            updated.kind = .planUpdate(payload)
            return updated
        }
        migrated.transcript.sort(by: SessionDetailState.precedes)
        return migrated
    }
}
