import Foundation
import KotoCore
import KotoDesign
import KotoProtocol
import Observation
import UIKit
import UniformTypeIdentifiers

enum SettingsPage: Hashable { case hub, pairing, notifications, assistant, harnesses, diagnostics, appearance }

enum KotoIOSPairingInputMode: String, CaseIterable, Identifiable, Sendable {
    case manual
    case uri

    var id: String { rawValue }

    var label: String {
        switch self {
        case .uri: return "配对链接"
        case .manual: return "手动输入"
        }
    }
}

@MainActor
@Observable
final class KotoIOSModel {
    static let newMindDraftKey = "mind:__new__"

    let store: KotoStore
    let lifecycleController: MobileConnectionLifecycleController
    let apnsCoordinator: ApnsNotificationCoordinator

    struct RecoveryPresentation {
        let list: KotoIOSSessionsListPresentation
        let unread: Set<String>
        let turns: [String: KotoSessionTurn]
        let codingID: String?
        let coding: SessionDetailState?
        let mindID: String?
        let mind: MindSessionDetailState?
    }

    private(set) var recovery: RecoveryPresentation?

    private func updateRecoveryPresentation(_ recovering: Bool) {
        guard recovering else { recovery = nil; return }
        let list = sessionsListPresentation
        let ids = list.sections.flatMap(\.rows).map(\.id)
        recovery = RecoveryPresentation(
            list: list, unread: Set(ids.filter { store.hasUnreadReply($0) }),
            turns: store.sessionDetailsById.compactMapValues(\.activeTurn),
            codingID: activeCodingSessionId, coding: activeCodingSessionDetail,
            mindID: activeMindSessionId, mind: activeMindSessionDetail
        )
    }

    // MARK: - Navigation & Global Sheets

    var selectedTab: KotoIOSTab = .mind
    var settingsPath: [SettingsPage] = []
    var isSettingsSheetPresented: Bool = false
    var isPanicSheetPresented: Bool = false
    var isApprovalSheetPresented: Bool = false
    var isTaskBoardPresented = false
    var isMindSessionSwitcherPresented: Bool = false
    var isReferencePickerPresented: Bool = false
    private var approvalAfterReferenceDismiss = false

    var isQRScannerPresented: Bool = false

    var highlightedSessionId: String?
    var transientFeedback: String?

    // MARK: - Hub Pairing Draft State

    var pairingInputMode: KotoIOSPairingInputMode = .manual
    var pairingURIDraft: String = ""
    var pairingHubURLDraft: String = ""
    var pairingCodeDraft: String = ""
    private(set) var isEnrollingHub = false
    private(set) var isUnpairingHub = false
    var isChangingHub: Bool { isEnrollingHub || isUnpairingHub }
    var pairingErrorMessage: String?
    var isConfirmingUnpair: Bool = false
    var pendingReplacement: KotoEnrollURI?

    // MARK: - Mind Session State

    struct MindSubmissionPayload {
        var steerTurn: String? = nil
        let entryId: String
        let clientActionId: String
        let draftKey: String
        let draftText: String
        let outboundText: String
        let resolvedText: String
        let stagedReferences: [KotoMindContextReferenceInput]
        let pendingAttachments: [KotoAttachmentMetadata]
        let linkedTaskId: String?
        var sessionId: String?
    }

    let mindFlights = ConversationFlights()
    let codingFlights = ConversationFlights()
    var lastMindSendID: String?
    var codingSendAttempt = UUID()
    var lastCodingSendID: String? {
        didSet { codingSendAttempt = UUID() }
    }
    var selectedMindSessionId: String?
    var pendingNewMindEntry: MindTranscriptEntry?
    var seamlessNewMindSessionId: String?
    var mindFailedSubmissionsByEntryId: [String: MindSubmissionPayload] = [:]
    var reconcilingMindEntryIds: Set<String> = []
    var reconciledMindEntryIds: Set<String> = []
    let mindSelection = ComposerSelection()
    var draftIDs: [String: UUID] = [:]
    var mindStagedReferencesByKey: [String: [KotoMindContextReferenceInput]] = [:]
    var mindPendingAttachmentsByKey: [String: [KotoAttachmentMetadata]] = [:]
    var activeMindUploads: [PendingUpload] { pendingUploads.filter { $0.mind && $0.sessionId == activeMindDraftKey } }
    var isMindSubmitting: Bool = false
    var isMutatingMindSession: Bool = false
    var isResolvingUnknownMindTurn: Bool = false
    var mindInlineErrorMessage: String?
    var mindUnknownTurnErrorMessage: String?
    var pendingMindSessionDeletion: KotoMindSession?
    var renamingMindSession: KotoMindSession?
    var renameMindSessionDraft: String = ""

    // MARK: - Dispatch Proposal & Panic State

    var inFlightDispatchProposalIds: Set<String> = []
    var dispatchProposalErrorById: [String: String] = [:]
    enum StopReason: String, CaseIterable {
        case unspecified = "不填写"
        case unexpected = "执行异常"
        case wrongTarget = "选错设备或会话"
        case security = "安全风险"
        case custom = "自定义"
    }

    var globalPanicReason: StopReason = .unspecified
    var globalPanicReasonDraft: String = ""
    var isMutatingGlobalPanic: Bool = false
    var inFlightPanicMachineIds: Set<String> = []
    var panicActionErrorMessage: String?

    // MARK: - Task Board State

    var selectedTaskFilter: KotoIOSTaskFilter = .all
    var taskSearchQuery: String = ""
    var inFlightTaskIds: Set<String> = []
    var taskInlineErrorMessage: String?
    var selectedTaskIdForDetail: String?
    var isCreateTaskSheetPresented: Bool = false
    var editingTask: KotoKanbanTask?
    var pendingTaskDeletion: KotoKanbanTask?

    // MARK: - Multi-Machine Coding Sessions, Diff, Settings & Approvals State (#57)

    var isSettledSectionExpanded: Bool = false
    let newDraft = NewCodingDraft()
    var choosingTarget = false
    var creating = false
    var activeNewCreationActionId: String?
    var draftError: String?
    var newCreationFailureMessage: String?
    var isReconcilingNewCreation: Bool = false
    static let newRoute = "local:new-coding"
    var codingPath: [String] = []
    let sessionTransition = SessionPageTransition()
    var loadingCodingSessionID: String?
    var codingHistory: [String: KotoIOSMessageHistory] = [:]
    @ObservationIgnored var codingReading: [String: ConversationReadingState] = [:]
    var activeCodingSessionId: String?

    struct FailedCodingPayload {
        let rawText: String
        let attachments: [KotoAttachmentMetadata]
    }
    var stoppingCodingTurnIdBySessionId: [String: String] = [:]
    var failedCodingPayloadsByEntryId: [String: FailedCodingPayload] = [:]
    var reconcilingCodingEntryIds: Set<String> = []

    var isCodingDiffViewActive: Bool = false
    var isLoadingCodingDiffSummary: Bool = false
    var codingDiffErrorMessage: String?
    var expandedDiffFilePaths: Set<String> = []
    var diffPatchesByCacheKey: [DiffPatchCacheKey: KotoSessionDiffPatchResult] = [:]
    var loadingDiffFilePaths: Set<String> = []
    var diffFileErrorByPath: [String: String] = [:]

    var codingPendingAttachmentsBySessionId: [String: [KotoAttachmentMetadata]] = [:]
    struct PendingUpload: Identifiable {
        let mind: Bool
        var receipt: KotoAttachmentMetadata?
        let id: UUID
        let sessionId: String
        let file: URL
        let filename: String
        let mimeType: String
        let source: KotoAttachmentSource
        let feedback: String?
        var task: Task<Void, Never>?
        var failed = false
        var staged = false
    }

    var pendingUploads: [PendingUpload] = []
    var activeCodingUploads: [PendingUpload] { pendingUploads.filter { !$0.mind && $0.sessionId == activeCodingSessionId } }
    var codingPendingUploadCount: Int { activeCodingUploads.count }
    var isCodingSubmitting: Bool = false
    var codingInlineErrorMessage: String?

    var isSessionSettingsSheetPresented: Bool = false
    var pendingOpenHandoffAfterSettingsDismiss: Bool = false

    var isHandoffSheetPresented: Bool = false
    var handoffPreview: KotoHubSessionHandoffPreviewResult?
    var isLoadingHandoffPreview: Bool = false
    var isExecutingHandoff: Bool = false
    var handoffErrorMessage: String?

    var selectedMindQuestionId: String?
    var questionCards: [QuestionKey: QuestionCardState] = [:]
    // Only an authoritative detail can retire a draft. During resync the pending
    // list can temporarily be empty, even if the question is still open.
    var retiredQuestions: Set<QuestionKey> {
        Set(questionCards.keys.filter { key in
            if let detail = store.mindSessionDetailsById[key.sessionId] {
                return !detail.isStale && detail.isSubscribed && detail.lastSyncedAt != nil &&
                    !detail.pendingQuestions.contains { $0.requestId == key.requestId }
            }
            guard let detail = store.sessionDetailsById[key.sessionId], !detail.isStale else { return false }
            return !detail.pendingRuntimeRequests.contains { $0.requestId == key.requestId && $0.status == .pending }
        })
    }

    var inFlightRuntimeRequestIds: Set<String> = []
    var runtimeRequestErrorById: [String: String] = [:]
    var isHydratingApprovals: Bool = false
    var isSavingAssistantName: Bool = false

    var hubHostLabel: String {
        guard let value = store.hubCredential?.hubUrl,
              let url = URL(string: value), let host = url.host else { return "尚未配对" }
        return host + (url.port.map { ":\($0)" } ?? "")
    }

    var assistantDisplayName: String {
        store.assistantDisplayName
    }

    func updateAssistantDisplayName(_ rawName: String) {
        guard store.isHubConnected, !isSavingAssistantName else { return }
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        isSavingAssistantName = true
        Task {
            defer { isSavingAssistantName = false }
            do {
                try await store.renameMind(trimmed)
                showFeedback(trimmed.isEmpty ? "已恢复默认名称「助理」" : "已将助理改名为「\(trimmed)」")
            } catch {
                showFeedback("名称未保存，请检查 Hub 连接后重试")
            }
        }
    }

    // MARK: - Internal Tasks

    @ObservationIgnored private var hasStarted: Bool = false
    @ObservationIgnored private var mindSessionOpenTask: Task<Void, Never>?
    @ObservationIgnored private var mindRefreshTask: Task<Void, Never>?
    @ObservationIgnored private var feedbackClearTask: Task<Void, Never>?
    @ObservationIgnored var codingSessionOpenTask: Task<Void, Never>?
    @ObservationIgnored var handoffPreviewTask: Task<Void, Never>?
    @ObservationIgnored var pendingWakeRuntimeSessionId: String?

    init(
        store: KotoStore,
        lifecycleController: MobileConnectionLifecycleController,
        apnsCoordinator: ApnsNotificationCoordinator
    ) {
        self.store = store
        self.lifecycleController = lifecycleController
        self.apnsCoordinator = apnsCoordinator
        self.selectedMindSessionId = store.mindSessions.first?.sessionId
        store.registerNewDraft(newDraft)
        lifecycleController.onRecoveryChange = { [weak self] in self?.updateRecoveryPresentation($0) }
        configureApnsCoordinatorCallbacks()
    }

    func referencePickerDidDismiss() {
        guard approvalAfterReferenceDismiss else { return }
        approvalAfterReferenceDismiss = false
        isApprovalSheetPresented = true
    }

    private func configureApnsCoordinatorCallbacks() {
        apnsCoordinator.onOpenApprovalSheetForWake = { [weak self] _ in
            guard let self else { return }
            self.isSettingsSheetPresented = false
            self.isPanicSheetPresented = false
            self.isSessionSettingsSheetPresented = false
            self.isHandoffSheetPresented = false
            self.isQRScannerPresented = false
            if self.isReferencePickerPresented {
                self.approvalAfterReferenceDismiss = true
                self.isReferencePickerPresented = false
                return
            }
            // Avoid closing/reopening if already presented (zero flicker / no duplicate sheet)
            if !self.isApprovalSheetPresented {
                self.isApprovalSheetPresented = true
            }
        }

        apnsCoordinator.onTriggerBackgroundCatchUp = { [weak self] target in
            guard let self else { return }
            if target.kind == .runtimeRequest, let sessionId = target.sessionId, !sessionId.isEmpty {
                self.pendingWakeRuntimeSessionId = sessionId
            }
            self.lifecycleController.handleScenePhaseChange(.active)
            if self.store.isHubConnected {
                self.hydrateApprovalSheetData()
                self.hydratePendingWakeRuntimeSessionIfNeeded()
            }
        }

        apnsCoordinator.onQuickDeclineFeedback = { [weak self] message in
            self?.showFeedback(message)
        }

        apnsCoordinator.onOpenSessionForNotification = { [weak self] link in
            self?.handleNotificationDeepLink(link)
        }
    }

    @ObservationIgnored private var pendingNotification: KotoNotificationDeepLink?
    @ObservationIgnored private var notificationTask: Task<Void, Never>?
    private(set) var notificationScrollToken = 0

    private func resumeNotificationIfReady() {
        guard hasStarted, store.isHubConnected, let link = pendingNotification,
              notificationTask == nil else { return }
        notificationTask = Task { [weak self] in
            guard let self, !Task.isCancelled else { return }
            defer {
                if !Task.isCancelled { self.notificationTask = nil }
            }
            do {
                let found: Bool
                switch link {
                case .codingSession(let id):
                    try await self.store.refreshHubDirectory()
                    found = self.store.sessionsById[id] != nil
                case .mindSession(let id):
                    found = try await self.store.resolveMindSession(id)
                default:
                    return
                }
                guard !Task.isCancelled, self.store.isHubConnected else { return }
                self.pendingNotification = nil
                self.dismissTransientOverlaysForNavigation()
                switch link {
                case .codingSession(let id) where found:
                    self.isCodingDiffViewActive = false
                    self.openCodingSession(id)
                case .mindSession(let id) where found:
                    self.codingPath = []
                    self.selectMindSession(id)
                default:
                    self.codingPath = []
                    if case .mindSession = link {
                        self.selectedTab = .mind
                        self.isMindSessionSwitcherPresented = true
                    } else {
                        self.selectedTab = .sessions
                    }
                    self.showFeedback("该会话已不存在")
                    return
                }
                self.notificationScrollToken += 1
            } catch {
                guard !Task.isCancelled, self.store.isHubConnected else { return }
                self.showFeedback("暂时无法同步会话，请检查连接后重试")
            }
        }
    }

    private func dismissTransientOverlaysForNavigation() {
        choosingTarget = false
        isSettingsSheetPresented = false
        isPanicSheetPresented = false
        isApprovalSheetPresented = false
        isSessionSettingsSheetPresented = false
        isHandoffSheetPresented = false
        isQRScannerPresented = false
        isReferencePickerPresented = false
        isMindSessionSwitcherPresented = false
        pendingOpenHandoffAfterSettingsDismiss = false
    }

    struct FocusedNotificationSession: Equatable {
        let kind: KotoApnsTurnNotificationSessionKind?
        let sessionId: String?
    }

    var focusedNotificationSession: FocusedNotificationSession {
        if showsUnpairedOnboarding
            || isSettingsSheetPresented
            || isPanicSheetPresented
            || isApprovalSheetPresented
            || isSessionSettingsSheetPresented
            || isHandoffSheetPresented
            || isQRScannerPresented {
            return FocusedNotificationSession(kind: nil, sessionId: nil)
        }
        if let codingId = activeCodingSessionId, !codingPath.isEmpty {
            return FocusedNotificationSession(kind: .coding, sessionId: codingId)
        }
        if selectedTab == .mind && codingPath.isEmpty, let mindId = activeMindSessionId {
            return FocusedNotificationSession(kind: .mind, sessionId: mindId)
        }
        return FocusedNotificationSession(kind: nil, sessionId: nil)
    }

    func syncFocusedSessionForNotifications() {
        let focused = focusedNotificationSession
        apnsCoordinator.setFocusedSession(kind: focused.kind, sessionId: focused.sessionId)
    }

    // MARK: - Lifecycle

    func startIfNeeded() {
        guard !hasStarted else { return }
        hasStarted = true
        lifecycleController.start()
        resumeNotificationIfReady()
        Task {
            await apnsCoordinator.bootstrap()
        }
        if store.isHubConnected {
            refreshMindAndKanbanState()
        }
    }

    func handleScenePhaseChange(_ phase: MobileScenePhase) {
        store.readTrackingSuspended = phase != .active
        lifecycleController.handleScenePhaseChange(phase)
        if phase == .active {
            resumeNotificationIfReady()
            syncFocusedSessionForNotifications()
            Task {
                await apnsCoordinator.refreshAuthorizationStatus()
                await apnsCoordinator.reconcileLiveActivityOnForeground()
            }
            if store.isHubConnected {
                refreshMindAndKanbanState()
            }
        } else {
            apnsCoordinator.setFocusedSession(kind: nil, sessionId: nil)
        }
    }

    func handleHubConnectionStateChange(_ newState: HubConnectionState) {
        lifecycleController.handlePairingStateChanged()
        if newState.isConnected {
            resumeNotificationIfReady()
            refreshMindAndKanbanState()
            hydratePendingWakeRuntimeSessionIfNeeded()
        } else {
            notificationTask?.cancel()
            notificationTask = nil
        }
    }

    // MARK: - APNs Push Controls & Two-Phase Wake Helpers

    func setPushNotificationsEnabled(_ enabled: Bool) {
        Task {
            await apnsCoordinator.setPushEnabled(enabled)
            guard apnsCoordinator.notificationsEnabled == enabled else { return }
            if enabled {
                if apnsCoordinator.authorizationStatus == .denied {
                    showFeedback("通知权限已关闭，请前往系统设置开启（端内审批仍可用）")
                } else {
                    showFeedback("已开启设备通知")
                }
            } else {
                showFeedback("已关闭设备通知")
            }
        }
    }

    func setOnlyWhenNeededEnabled(_ enabled: Bool) {
        Task {
            await apnsCoordinator.setOnlyWhenNeeded(enabled)
            guard apnsCoordinator.onlyWhenNeeded == enabled else { return }
            showFeedback(enabled ? "已开启仅在需要我时通知" : "已恢复单轮回复完成提醒")
        }
    }

    func setLiveActivitiesEnabled(_ enabled: Bool) {
        Task {
            await apnsCoordinator.setLiveActivitiesEnabled(enabled)
            guard apnsCoordinator.liveActivitiesEnabled == enabled else { return }
            if enabled {
                if !apnsCoordinator.areLiveActivitiesSupportedBySystem {
                    showFeedback("系统灵动岛权限已关闭，请前往系统设置开启")
                } else {
                    showFeedback("已开启灵动岛实时更新")
                }
            } else {
                showFeedback("已关闭灵动岛实时更新")
            }
        }
    }

    func requestPushNotificationPermission() {
        Task {
            await apnsCoordinator.requestPermissionIfNeededAndRegister()
        }
    }

    func openSystemNotificationSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    func clearFocusedApprovalWake() {
        pendingWakeRuntimeSessionId = nil
        apnsCoordinator.clearFocusedApproval()
    }

    private func hydratePendingWakeRuntimeSessionIfNeeded() {
        guard store.isHubConnected,
              let sessionId = pendingWakeRuntimeSessionId,
              !sessionId.isEmpty else {
            return
        }
        pendingWakeRuntimeSessionId = nil
        Task { [weak self] in
            guard let self else { return }
            if self.store.sessionsById[sessionId] == nil {
                await self.store.refreshDirectoryNow(includingSessionId: sessionId)
            }
            await self.store.hydratePendingRuntimeRequests()
            if self.store.sessionsById[sessionId] != nil {
                try? await self.store.openSession(sessionId)
            }
        }
    }

    // MARK: - Derived Presentations

    /// Shows the dedicated unpaired onboarding flow only when Hub is not paired AND there is no
    /// cached Hub content in GRDB to browse read-only.
    var showsUnpairedOnboarding: Bool {
        !store.isHubConfigured
            && store.mindSessions.isEmpty
            && store.kanbanTasks.isEmpty
            && mainSessions.isEmpty
            && store.dispatchProposals.isEmpty
    }

    var approvalOrbPresentation: KotoIOSApprovalOrbPresentation {
        KotoIOSApprovalOrbPresentation(
            pendingDispatchProposalCount: store.pendingDispatchProposalCount,
            pendingRuntimeRequestCount: store.pendingRuntimeRequestCount + store.pendingMindApprovalCount
        )
    }

    var topChromeContentInset: CGFloat {
        (store.isGlobalPanicActive || !store.isHubConnected) ? 104 : 60
    }

    var activeMindSession: KotoMindSession? {
        if let selectedMindSessionId, let session = store.mindSessionsById[selectedMindSessionId] {
            return session
        }
        return store.mindSessions.first
    }

    var activeMindSessionId: String? {
        activeMindSession?.sessionId ?? store.mindBinding?.sessionId
    }

    var activeMindSessionDetail: MindSessionDetailState? {
        guard let sessionId = activeMindSessionId else { return nil }
        return store.mindSessionDetailsById[sessionId]
    }

    var activeMindDraftKey: String {
        if let sessionId = activeMindSessionId {
            return "mind:\(sessionId)"
        }
        return Self.newMindDraftKey
    }

    var currentMindDraftText: String {
        get { store.composerDraft(for: activeMindDraftKey) }
        set {
            store.setComposerDraft(newValue, for: activeMindDraftKey)
        }
    }

    var currentMindStagedReferences: [KotoMindContextReferenceInput] {
        get { mindStagedReferencesByKey[activeMindDraftKey] ?? [] }
        set { mindStagedReferencesByKey[activeMindDraftKey] = newValue }
    }

    var currentMindPendingAttachments: [KotoAttachmentMetadata] {
        get { mindPendingAttachmentsByKey[activeMindDraftKey] ?? [] }
        set { mindPendingAttachmentsByKey[activeMindDraftKey] = newValue }
    }

    var activeMindPinnedFocus: [KotoMindPinnedFocusItem] {
        if let detailPins = activeMindSessionDetail?.pinnedFocus, !detailPins.isEmpty {
            return detailPins
        }
        return activeMindSession?.pinnedFocus ?? []
    }

    var activeMindUnknownTurn: KotoMindUnknownTurn? {
        activeMindSessionDetail?.unknownTurn ?? activeMindSession?.unknownTurn
    }

    var activeMindUnknownTurnPresentation: KotoMindUnknownTurnPresentation? {
        guard let unknown = activeMindUnknownTurn else { return nil }
        return KotoMindUnknownTurnPresentation.build(
            from: unknown,
            isResolving: isResolvingUnknownMindTurn,
            errorMessage: mindUnknownTurnErrorMessage,
            isHubConnected: store.isHubConnected,
            assistantDisplayName: assistantDisplayName
        )
    }

    var isActiveMindSessionRunning: Bool {
        if activeMindSession?.status == .running {
            return true
        }
        return activeMindSessionDetail?.activeDraft != nil
    }

    var isArchivedMindSession: Bool {
        guard let binding = store.mindBinding, let session = activeMindSessionId else { return false }
        return session != binding.sessionId
    }

    var waitingForHub: Bool {
        !store.isHubConnected || lifecycleController.networkPath?.isSatisfied == false || lifecycleController.isRecovering
    }

    var mindComposerGate: KotoMindComposerGateState {
        if waitingForHub || !store.isMindOnline, activeMindSessionId != nil, !isArchivedMindSession,
           store.mindBinding?.bindingId != nil, activeMindUnknownTurn == nil {
            let allowed = !store.isGlobalPanicActive && !isMindSubmitting
                && activeMindUploads.allSatisfy { $0.staged }
                && (!currentMindPendingAttachments.isEmpty || !activeMindUploads.isEmpty || !currentMindStagedReferences.isEmpty
                    || !currentMindDraftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            return KotoMindComposerGateState(canSend: allowed, isReadOnly: false, isBlockedByUnknownTurn: false,
                offlineNotice: nil, placeholder: "恢复连接后发送")
        }
        return KotoMindComposerGateState.evaluate(
            hubConnectionState: store.hubConnectionState,
            bindingStatus: isArchivedMindSession ? "archived" : store.mindBinding?.status,
            hasUnknownTurn: activeMindUnknownTurn != nil,
            draftText: currentMindDraftText,
            pendingAttachmentCount: currentMindPendingAttachments.count,
            stagedReferenceCount: currentMindStagedReferences.count,
            isSubmitting: isMindSubmitting,
            isUploadingAttachments: !activeMindUploads.isEmpty,
            assistantDisplayName: assistantDisplayName
        )
    }

    var allReferencePickerCandidates: [KotoMindMentionCandidate] {
        referencePickerCandidates(query: "")
    }

    func referencePickerCandidates(query: String) -> [KotoMindMentionCandidate] {
        let stagedURIs = Set(currentMindStagedReferences.map(\.uri))
        let context = store.mindBinding?.capabilities.contains("context") == true
        return KotoMindMentionAutocompleteEngine.candidates(
            query: query,
            machines: context ? store.machines : [],
            projects: context ? store.projects : [],
            sessions: context ? mainSessions : [],
            tasks: store.mindBinding?.capabilities.contains("kanban") == true ? store.kanbanTasks : [],
            excludingURIs: stagedURIs,
            limit: 40
        )
    }

    var activeMindSessionDispatchProposals: [KotoDispatchProposal] {
        guard let sessionId = activeMindSessionId else { return [] }
        return store.dispatchProposals(forMindSessionId: sessionId)
    }

    var taskBoardPresentation: KotoIOSTaskBoardPresentation {
        KotoIOSTaskBoardPresentation.build(
            tasks: store.kanbanTasks,
            filter: selectedTaskFilter,
            searchQuery: taskSearchQuery
        )
    }

    var selectedTaskForDetail: KotoKanbanTask? {
        guard let selectedTaskIdForDetail else { return nil }
        return store.kanbanTasksById[selectedTaskIdForDetail]
    }

    var machinePostureItems: [KotoMindMachinePostureItem] {
        var pendingByMachine: [String: Int] = [:]
        for proposal in store.pendingDispatchProposals {
            pendingByMachine[proposal.targetMachineId, default: 0] += 1
        }
        return KotoMindMachinePosturePresentation.build(
            machines: store.machines,
            projects: store.projects,
            sessions: mainSessions,
            localMachineId: nil,
            isLocalConnected: false,
            isHubConnected: store.isHubConnected,
            globalPanicActive: store.isGlobalPanicActive,
            machinePanicsById: store.machinePanicsById,
            pendingDispatchProposalsByMachineId: pendingByMachine
        )
    }

    var onlineMachineCount: Int {
        store.machines.filter { store.isMachineWritable($0.machineId) }.count
    }

    // MARK: - Deep Link Handling (`koto://enroll`, `koto://session/...`, `koto://mind/...`, `koto://approvals/...`, `koto://kanban/...`, `koto://machine/...`)

    func handleIncomingURL(_ url: URL) {
        if let notificationLink = KotoNotificationDeepLink.parse(url) {
            handleNotificationDeepLink(notificationLink)
            return
        }

        do {
            let link = try KotoIOSDeepLink.parse(url)
            switch link {
            case .enroll(let enrollURI):
                guard !isChangingHub else { return }
                clearPairingInput()
                enrollHub(using: enrollURI)

            case .contextReference(let target):
                navigateToContextReference(target)
            }
        } catch {
            pairingErrorMessage = "链接无效，请检查后重试"
            showFeedback("链接无效，请检查后重试")
        }
    }

    private func handleNotificationDeepLink(_ link: KotoNotificationDeepLink) {
        notificationTask?.cancel()
        notificationTask = nil
        pendingNotification = nil
        switch link {
        case .codingSession, .mindSession:
            pendingNotification = link
            resumeNotificationIfReady()

        case .sessionsList:
            dismissTransientOverlaysForNavigation()
            codingPath = []
            selectedTab = .sessions
            syncFocusedSessionForNotifications()

        case .approval(let kind, let approvalId):
            let target = KotoFocusedApprovalTarget(kind: kind, approvalId: approvalId)
            Task {
                await apnsCoordinator.wakeForApprovalReview(target: target)
            }

        case .approvalsList:
            dismissTransientOverlaysForNavigation()
            isApprovalSheetPresented = true
            syncFocusedSessionForNotifications()
        }
    }

    func navigateToContextReference(_ target: KotoContextReferenceTarget) {
        switch target {
        case .kanbanTask(let taskId):
            isApprovalSheetPresented = false
            codingPath = []
            selectedTab = .status
            if store.kanbanTasksById[taskId] != nil {
                selectedTaskIdForDetail = taskId
            } else {
                showFeedback("任务暂未同步至本地")
            }

        case .codingSession(_, _, let sessionId):
            isApprovalSheetPresented = false
            pendingOpenHandoffAfterSettingsDismiss = false
            isSessionSettingsSheetPresented = false
            isHandoffSheetPresented = false
            selectedTab = .sessions
            highlightedSessionId = sessionId
            openCodingSession(sessionId, refreshDirectoryIfMissing: true)

        case .project(let machineId, let projectId):
            codingPath = []
            isApprovalSheetPresented = false
            selectedTab = .sessions
            if let firstSession = mainSessions.first(where: { $0.projectId == projectId && (machineId == nil || $0.machineId == machineId) }) {
                highlightedSessionId = firstSession.sessionId
            }

        case .machine(let machineId):
            codingPath = []
            isApprovalSheetPresented = false
            selectedTab = .sessions
            if let firstSession = mainSessions.first(where: { $0.machineId == machineId }) {
                highlightedSessionId = firstSession.sessionId
            }
        }
    }

    // MARK: - Hub Pairing & Unpair

    func enrollHubFromCurrentDraft() {
        guard !isChangingHub else { return }
        pairingErrorMessage = nil

        switch pairingInputMode {
        case .uri:
            let trimmed = pairingURIDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            do {
                let parsed = try KotoEnrollURI.parseClient(trimmed)
                enrollHub(using: parsed)
            } catch {
                pairingErrorMessage = "配对链接无效，请使用客户端配对链接"
            }

        case .manual:
            let rawHub = pairingHubURLDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            let code = pairingCodeDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let url = URL(string: rawHub) else {
                pairingErrorMessage = "请输入有效的 https:// Hub 地址"
                return
            }
            guard !code.isEmpty else {
                pairingErrorMessage = "请输入一次性配对码"
                return
            }
            do {
                try HubEnrollmentClient.validateHubHTTPURL(url)
                enrollHub(using: KotoEnrollURI(hubURL: url, code: code, role: .client))
            } catch {
                pairingErrorMessage = "请输入有效的 HTTPS 地址"
            }
        }
    }

    func clearPairingInput() {
        pendingReplacement = nil
        pairingURIDraft = ""
        pairingCodeDraft = ""
        pairingHubURLDraft = ""
        pairingErrorMessage = nil
    }

    private func enrollHub(using uri: KotoEnrollURI) {
        guard !isChangingHub else { return }
        guard uri.hubURL.scheme?.lowercased() == "https", uri.hubURL.user == nil,
              uri.hubURL.password == nil, uri.hubURL.query == nil, uri.hubURL.fragment == nil else {
            pairingErrorMessage = "请输入有效的 HTTPS 地址"
            if store.isHubConfigured { showFeedback("请输入有效的 HTTPS 地址") }
            return
        }
        if store.isHubConfigured {
            clearPairingInput()
            pendingReplacement = uri
            settingsPath = [.hub, .pairing]
            isSettingsSheetPresented = true
        } else {
            performEnrollment(uri)
        }
    }

    func confirmReplacement() {
        guard let target = pendingReplacement else { return }
        pendingReplacement = nil
        performEnrollment(target)
    }

    private func performEnrollment(_ uri: KotoEnrollURI) {
        guard !isChangingHub else { return }
        isEnrollingHub = true
        pairingErrorMessage = nil
        let deviceName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedName = deviceName.isEmpty ? "Koto iOS" : deviceName
        let wasAlreadyPaired = store.isHubConfigured

        Task {
            defer { isEnrollingHub = false }
            if wasAlreadyPaired {
                // Unregister APNs device token from the prior Hub BEFORE replacing Keychain credentials!
                await apnsCoordinator.prepareForHubUnpair()
            }
            do {
                _ = try await store.enrollHub(
                    uriString: uri.formattedString,
                    deviceName: resolvedName
                )
                clearPairingInput()
                if wasAlreadyPaired, isSettingsSheetPresented { settingsPath = [.hub] }
                lifecycleController.handlePairingStateChanged()
                await apnsCoordinator.handleHubPaired()
                showFeedback("已配对自建 Hub")
            } catch {
                if case KotoCoreError.wire(let failure) = error,
                   [.unauthorized, .forbidden, .invalidRequest, .conflict].contains(failure.code) {
                    pairingErrorMessage = "配对码无效或已过期，请获取新码后重试"
                } else {
                    pairingErrorMessage = "无法完成配对，请检查 Hub 地址和网络后重试"
                }
                if wasAlreadyPaired && store.isHubConfigured {
                    // Re-register with the still-paired prior Hub if re-enrollment failed.
                    await apnsCoordinator.handleHubPaired()
                }
            }
        }
    }

    func handleScannedQRCode(_ payload: String) {
        isQRScannerPresented = false
        let trimmed = payload.trimmingCharacters(in: .whitespacesAndNewlines)
        pairingInputMode = .uri
        pairingURIDraft = trimmed
        do {
            let parsed = try KotoEnrollURI.parseClient(trimmed)
            enrollHub(using: parsed)
        } catch {
            pairingErrorMessage = "二维码无效，请使用客户端配对二维码"
        }
    }

    func unpairHub() {
        guard !isChangingHub, store.isHubConfigured else { return }
        isUnpairingHub = true
        Task {
            defer { isUnpairingHub = false }
            // Unregister APNs Device Token BEFORE clearing Keychain credentials!
            await apnsCoordinator.prepareForHubUnpair()
            await store.unpairHub()
            resetLocalStateAfterUnpair()
            lifecycleController.handlePairingStateChanged()
            isSettingsSheetPresented = false
            isConfirmingUnpair = false
            showFeedback("已解除 Hub 配对并清除本机凭证")
        }
    }

    private func resetLocalStateAfterUnpair() {
        notificationTask?.cancel()
        notificationTask = nil
        pendingNotification = nil
        newDraft.reset()
        choosingTarget = false
        activeNewCreationActionId = nil
        mindSessionOpenTask?.cancel()
        mindSessionOpenTask = nil
        mindRefreshTask?.cancel()
        mindRefreshTask = nil
        selectedMindSessionId = nil
        pendingNewMindEntry = nil
        seamlessNewMindSessionId = nil
        mindFailedSubmissionsByEntryId.removeAll()
        reconcilingMindEntryIds.removeAll()
        reconciledMindEntryIds.removeAll()
        selectedTab = .mind
        approvalAfterReferenceDismiss = false
        isReferencePickerPresented = false
        mindStagedReferencesByKey.removeAll()
        mindPendingAttachmentsByKey.removeAll()
        mindInlineErrorMessage = nil
        mindUnknownTurnErrorMessage = nil
        pendingMindSessionDeletion = nil
        renamingMindSession = nil
        inFlightDispatchProposalIds.removeAll()
        dispatchProposalErrorById.removeAll()
        selectedTaskIdForDetail = nil
        editingTask = nil
        pendingTaskDeletion = nil
        highlightedSessionId = nil
        pendingReplacement = nil
        codingSessionOpenTask?.cancel()
        codingSessionOpenTask = nil
        loadingCodingSessionID = nil
        handoffPreviewTask?.cancel()
        handoffPreviewTask = nil
        codingPath = []
        activeCodingSessionId = nil
        isCodingDiffViewActive = false
        isLoadingCodingDiffSummary = false
        codingDiffErrorMessage = nil
        expandedDiffFilePaths.removeAll()
        diffPatchesByCacheKey.removeAll()
        loadingDiffFilePaths.removeAll()
        diffFileErrorByPath.removeAll()
        codingPendingAttachmentsBySessionId.removeAll()
        codingReading.removeAll()
        codingHistory.removeAll()
        for upload in pendingUploads {
            upload.task?.cancel()
            try? FileManager.default.removeItem(at: upload.file)
        }
        pendingUploads.removeAll()
        draftIDs.removeAll()
        isCodingSubmitting = false
        codingInlineErrorMessage = nil
        isSessionSettingsSheetPresented = false
        pendingOpenHandoffAfterSettingsDismiss = false
        isHandoffSheetPresented = false
        handoffPreview = nil
        isLoadingHandoffPreview = false
        isExecutingHandoff = false
        handoffErrorMessage = nil
        questionCards.removeAll()
        inFlightRuntimeRequestIds.removeAll()
        runtimeRequestErrorById.removeAll()
        isHydratingApprovals = false
        pendingWakeRuntimeSessionId = nil
    }

    // MARK: - Mind Session Operations

    func refreshMindAndKanbanState() {
        guard store.isHubConnected else { return }
        let previousSelected = selectedMindSessionId
        mindRefreshTask?.cancel()
        mindRefreshTask = Task { [weak self] in
            guard let self else { return }
            _ = try? await self.store.refreshMindSessions()
            guard !Task.isCancelled else { return }

            if self.pendingNewMindEntry == nil && (self.selectedMindSessionId == nil || self.store.mindSessionsById[self.selectedMindSessionId ?? ""] == nil) {
                if let first = self.store.mindSessions.first {
                    self.selectedMindSessionId = first.sessionId
                    self.openMindSessionSerialized(first.sessionId)
                }
            } else if let currentId = self.selectedMindSessionId, currentId == previousSelected {
                self.openMindSessionSerialized(currentId)
            }

            if self.store.mindBinding?.capabilities.contains("kanban") == true {
                _ = try? await self.store.refreshKanbanBoard(includeDone: true)
            }
            guard !Task.isCancelled else { return }

            _ = try? await self.store.refreshDispatchProposals(limit: 100)
            guard !Task.isCancelled else { return }

            await self.store.hydratePendingRuntimeRequests()
            guard !Task.isCancelled else { return }

            if self.selectedTab == .sessions { await self.hydrateVisibleSessionsOverview() }
        }
    }

    func selectMindSession(_ sessionId: String) {
        let previousId = selectedMindSessionId
        selectedMindSessionId = sessionId
        selectedTab = .mind
        mindInlineErrorMessage = nil
        mindUnknownTurnErrorMessage = nil
        isMindSessionSwitcherPresented = false
        openMindSessionSerialized(sessionId, closingPreviousId: previousId)
    }

    private func openMindSessionSerialized(_ sessionId: String, closingPreviousId previousId: String? = nil) {
        mindSessionOpenTask?.cancel()
        mindSessionOpenTask = Task { [weak self] in
            guard let self else { return }
            if let previousId, previousId != sessionId {
                await self.store.closeMindSession(previousId)
            }
            guard !Task.isCancelled, self.selectedMindSessionId == sessionId else { return }
            do {
                _ = try await self.store.openMindSession(sessionId)
            } catch {
                guard !Task.isCancelled, self.selectedMindSessionId == sessionId else { return }
                self.mindInlineErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: self.assistantDisplayName
                )
            }
        }
    }

    func createNewMindSession(title: String? = nil) {
        guard store.isHubConnected, !isMutatingMindSession else { return }
        mindInlineErrorMessage = nil
        isMutatingMindSession = true
        let previousId = selectedMindSessionId
        Task {
            defer { isMutatingMindSession = false }
            do {
                let result = try await store.createMindSession(title: title)
                selectedMindSessionId = result.session.sessionId
                selectedTab = .mind
                isMindSessionSwitcherPresented = false
                openMindSessionSerialized(result.session.sessionId, closingPreviousId: previousId)
                showFeedback("已新建会话")
            } catch {
                mindInlineErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: assistantDisplayName
                )
            }
        }
    }

    func beginRenamingMindSession(_ session: KotoMindSession) {
        renamingMindSession = session
        renameMindSessionDraft = session.title
    }

    func commitRenameMindSession() {
        guard let session = renamingMindSession, store.isHubConnected else {
            renamingMindSession = nil
            return
        }
        let trimmed = renameMindSessionDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        renamingMindSession = nil
        guard !trimmed.isEmpty, trimmed != session.title else { return }

        Task {
            do {
                _ = try await store.renameMindSession(sessionId: session.sessionId, title: trimmed)
                showFeedback("已重命名会话")
            } catch {
                mindInlineErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: assistantDisplayName
                )
            }
        }
    }

    func confirmDeleteMindSession() {
        guard let session = pendingMindSessionDeletion, store.isHubConnected else {
            pendingMindSessionDeletion = nil
            return
        }
        pendingMindSessionDeletion = nil
        let deletingActive = (selectedMindSessionId == session.sessionId)

        Task {
            do {
                _ = try await store.deleteMindSession(sessionId: session.sessionId)
                if deletingActive {
                    selectedMindSessionId = store.mindSessions.first?.sessionId
                    if let nextId = selectedMindSessionId {
                        openMindSessionSerialized(nextId)
                    }
                }
                showFeedback("已删除会话")
            } catch {
                mindInlineErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: assistantDisplayName
                )
            }
        }
    }

    func resolveUnknownMindTurn() {
        guard store.isHubConnected,
              let unknown = activeMindUnknownTurn,
              !isResolvingUnknownMindTurn else {
            return
        }
        isResolvingUnknownMindTurn = true
        mindUnknownTurnErrorMessage = nil

        Task {
            defer { isResolvingUnknownMindTurn = false }
            do {
                _ = try await store.resolveUnknownMindPrompt(
                    sessionId: unknown.sessionId,
                    admissionId: unknown.admissionId,
                    executionGeneration: unknown.executionGeneration
                )
                showFeedback("已确认恢复中断回合状态")
            } catch {
                mindUnknownTurnErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: assistantDisplayName
                )
            }
        }
    }

    func respondToMindQuestion(_ request: KotoRuntimeRequest, decision: KotoRuntimeRequestDecision,
                               payload: [String: KotoJSONValue]?) {
        let key = QuestionKey(request)
        guard request.sessionId == activeMindSessionId,
              inFlightRuntimeRequestIds.insert(request.requestId).inserted else { return }
        runtimeRequestErrorById.removeValue(forKey: request.requestId)
        var state = questionCards[key] ?? QuestionCardState()
        if state.lastDecision != decision || state.lastPayload != payload {
            state.actionId = UUID().uuidString
            state.lastDecision = decision
            state.lastPayload = payload
        }
        questionCards[key] = state
        Task {
            defer { inFlightRuntimeRequestIds.remove(request.requestId) }
            do {
                try await store.answerMindQuestion(request, decision: decision == .decline ? .decline : .accept,
                                                   payload: payload ?? [:], clientActionId: state.actionId)
                questionCards.removeValue(forKey: key)
            } catch {
                if questionCards[key] != nil {
                    runtimeRequestErrorById[request.requestId] = "未能确认回答，请重试"
                }
            }
        }
    }

    func sendMindMessage(steerTurn: String? = nil) {
        guard mindComposerGate.canSend else { return }
        let draftKey = activeMindDraftKey
        let draftText = store.composerDraft(for: draftKey)
        let stagedRefs = mindStagedReferencesByKey[draftKey] ?? []
        let pendingAttachments = mindPendingAttachmentsByKey[draftKey] ?? []

        if draftText.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/") {
            guard store.isMindOnline && !waitingForHub else { showFeedback("恢复连接后才能使用指令"); return }
            guard pendingAttachments.isEmpty, activeMindUploads.isEmpty, stagedRefs.isEmpty else {
                showFeedback("请移除附件和引用后再使用指令")
                return
            }
        }
        if let steerTurn {
            guard !waitingForHub, store.isMindOnline, activeMindSessionDetail?.activeDraft?.turnId == steerTurn,
                  pendingAttachments.isEmpty, activeMindUploads.isEmpty, stagedRefs.isEmpty else {
                showFeedback("当前无法立即补充，草稿已保留")
                return
            }
        }
        guard let outboundText = KotoMindComposerGateState.resolvedOutboundText(
            draftText: draftText,
            attachmentCount: pendingAttachments.count + activeMindUploads.count,
            referenceCount: stagedRefs.count
        ) else {
            return
        }

        let resolvedText = draftPrompt(outboundText, selected: pendingAttachments, refreshed: pendingAttachments)
        let clientActionId = UUID().uuidString
        let entryId = KotoStore.actionEntryId(clientActionId)
        let linkedTaskId: String? = stagedRefs.compactMap { ref in
            if case .kanbanTask(let taskId) = KotoMindReferenceParser.parse(uri: ref.uri) {
                return taskId
            }
            return nil
        }.first

        if waitingForHub || !store.isMindOnline, let session = activeMindSessionId {
            do { try queueMessage(outboundText, session: session, mind: true, linkedTaskId: linkedTaskId) }
            catch { showFeedback("未能保存待发消息，草稿已保留") }
            return
        }
        let payload = MindSubmissionPayload(
            steerTurn: steerTurn,
            entryId: entryId,
            clientActionId: clientActionId,
            draftKey: draftKey,
            draftText: draftText,
            outboundText: outboundText,
            resolvedText: resolvedText,
            stagedReferences: stagedRefs,
            pendingAttachments: pendingAttachments,
            linkedTaskId: linkedTaskId,
            sessionId: activeMindSessionId
        )

        // Clear composer immediately with zero delay; never auto-refill on error.
        mindInlineErrorMessage = nil
        store.setComposerDraft("", for: draftKey)
        mindStagedReferencesByKey[draftKey] = []
        mindPendingAttachmentsByKey[draftKey] = []

        submitMindPayload(payload)
    }

    func retryFailedMindUserMessage(entryId: String) {
        guard !isArchivedMindSession, store.isMindOnline, !isMindSubmitting, !reconcilingMindEntryIds.contains(entryId) else {
            return
        }
        mindInlineErrorMessage = nil

        let recovered = rejectedMindMessage(entryId)
        let retryID = UUID().uuidString
        if let recovered {
            do {
                try store.prepareRejectedMindRetry(recovered, actionId: retryID)
            } catch {
                showFeedback("未能重新发送，请重试")
                return
            }
            if recovered.files?.isEmpty == false {
                lastMindSendID = KotoStore.actionEntryId(retryID)
                Task { await store.resumeOutbox() }
                return
            }
        }
        let saved = mindFailedSubmissionsByEntryId.removeValue(forKey: entryId)
        reconciledMindEntryIds.remove(entryId)

        let removedEntry: MindTranscriptEntry?
        let targetSessionId: String?
        if pendingNewMindEntry?.id == entryId {
            removedEntry = pendingNewMindEntry
            pendingNewMindEntry = nil
            targetSessionId = activeMindSessionId
        } else if let sessionId = activeMindSessionId {
            removedEntry = store.removeFailedMindUserMessage(sessionId: sessionId, entryId: entryId)
            targetSessionId = sessionId
        } else {
            removedEntry = nil
            targetSessionId = nil
        }

        let nextActionId = KotoStore.retryClientActionId(for: removedEntry, fallback: retryID)
        let nextEntryId = KotoStore.actionEntryId(nextActionId)
        if let saved {
            let nextPayload = MindSubmissionPayload(
                steerTurn: saved.steerTurn,
                entryId: nextEntryId,
                clientActionId: nextActionId,
                draftKey: targetSessionId.map { "mind:\($0)" } ?? Self.newMindDraftKey,
                draftText: saved.draftText,
                outboundText: saved.outboundText,
                resolvedText: saved.resolvedText,
                stagedReferences: saved.stagedReferences,
                pendingAttachments: saved.pendingAttachments,
                linkedTaskId: saved.linkedTaskId,
                sessionId: targetSessionId
            )
            submitMindPayload(nextPayload)
            return
        }

        let text: String
        let refs: [KotoMindContextReferenceInput]
        if let recovered {
            text = recovered.text
            refs = recovered.references ?? []
        } else if let removedEntry, case .userMessage(let body, let references, _, _, _) = removedEntry.kind {
            text = body
            refs = references
        } else { return }
        let linkedTaskId: String? = refs.compactMap { ref in
            if case .kanbanTask(let taskId) = KotoMindReferenceParser.parse(uri: ref.uri) {
                return taskId
            }
            return nil
        }.first
        let fallbackPayload = MindSubmissionPayload(
            entryId: nextEntryId,
            clientActionId: nextActionId,
            draftKey: targetSessionId.map { "mind:\($0)" } ?? Self.newMindDraftKey,
            draftText: text,
            outboundText: text,
            resolvedText: text,
            stagedReferences: refs,
            pendingAttachments: recovered?.attachments ?? [],
            linkedTaskId: recovered?.linkedTaskId ?? linkedTaskId,
            sessionId: targetSessionId
        )
        submitMindPayload(fallbackPayload)
    }

    func reconcileUnknownMindUserMessage(entryId: String) {
        guard store.isHubConnected,
              let sessionId = activeMindSessionId,
              !reconcilingMindEntryIds.contains(entryId) else {
            return
        }
        mindInlineErrorMessage = nil
        reconcilingMindEntryIds.insert(entryId)

        Task {
            defer { reconcilingMindEntryIds.remove(entryId) }
            do {
                let outcome = try await store.reconcileUnknownMindUserMessage(
                    sessionId: sessionId,
                    entryId: entryId
                )
                switch outcome {
                case .confirmed:
                    if let saved = mindFailedSubmissionsByEntryId.removeValue(forKey: entryId) {
                        for file in saved.pendingAttachments { draftIDs[file.attachmentId] = nil }
                    }
                    reconciledMindEntryIds.remove(entryId)
                case .rejected:
                    reconciledMindEntryIds.remove(entryId)
                case .notConfirmed:
                    reconciledMindEntryIds.insert(entryId)
                }
            } catch { /* A failed lookup leaves the original message intact. */ }
        }
    }

    private func rejectedMindMessage(_ entryId: String) -> WaitingText? {
        store.outbox.first {
            $0.rejectedMindDelivery && $0.sessionId == activeMindSessionId && KotoStore.actionEntryId($0.id) == entryId
        }
    }

    func editFailedMindUserMessage(entryId: String) {
        guard !reconcilingMindEntryIds.contains(entryId) else { return }
        mindInlineErrorMessage = nil
        reconciledMindEntryIds.remove(entryId)
        if let item = rejectedMindMessage(entryId) {
            do {
                try editWaiting(item)
                mindFailedSubmissionsByEntryId[entryId] = nil
            } catch { showFeedback("未能退回编辑，请重试") }
            return
        }

        let removedEntry: MindTranscriptEntry?
        if pendingNewMindEntry?.id == entryId {
            removedEntry = pendingNewMindEntry
            pendingNewMindEntry = nil
        } else if let sessionId = activeMindSessionId {
            removedEntry = store.removeFailedMindUserMessage(sessionId: sessionId, entryId: entryId)
        } else {
            removedEntry = nil
        }

        let targetKey = activeMindDraftKey
        if let saved = mindFailedSubmissionsByEntryId.removeValue(forKey: entryId) {
            let existingDraft = store.composerDraft(for: targetKey)
            if existingDraft.isEmpty {
                store.setComposerDraft(saved.draftText, for: targetKey)
            } else if !saved.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                store.setComposerDraft("\(saved.draftText)\n\(existingDraft)", for: targetKey)
            }

            let otherRefs = mindStagedReferencesByKey[targetKey] ?? []
            mindStagedReferencesByKey[targetKey] = saved.stagedReferences + otherRefs.filter { ref in
                !saved.stagedReferences.contains { $0.uri == ref.uri }
            }

            let otherFiles = mindPendingAttachmentsByKey[targetKey] ?? []
            mindPendingAttachmentsByKey[targetKey] = saved.pendingAttachments + otherFiles.filter { file in
                !saved.pendingAttachments.contains { $0.attachmentId == file.attachmentId }
            }

            restoreTags(in: targetKey, attachments: saved.pendingAttachments, references: saved.stagedReferences)
            return
        }

        if let removedEntry,
           case .userMessage(let text, let refs, _, _, _) = removedEntry.kind {
            let existingDraft = store.composerDraft(for: targetKey)
            if existingDraft.isEmpty {
                store.setComposerDraft(text, for: targetKey)
            } else if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                store.setComposerDraft("\(text)\n\(existingDraft)", for: targetKey)
            }
            let otherRefs = mindStagedReferencesByKey[targetKey] ?? []
            mindStagedReferencesByKey[targetKey] = refs + otherRefs.filter { ref in
                !refs.contains { $0.uri == ref.uri }
            }
            restoreTags(in: targetKey, attachments: [], references: refs)
        }
    }

    private func submitMindPayload(_ initialPayload: MindSubmissionPayload) {
        let now = ISO8601DateFormatter().string(from: Date())
        let mergedRefs = Self.mergedMindReferences(
            explicit: initialPayload.stagedReferences,
            inlineText: initialPayload.resolvedText
        )
        let optimisticEntry = MindTranscriptEntry(
            id: initialPayload.entryId,
            messageId: nil,
            turnId: nil,
            timestamp: now,
            kind: .userMessage(
                text: initialPayload.resolvedText,
                references: mergedRefs,
                resolvedReferences: [],
                clientActionId: initialPayload.clientActionId,
                deliveryState: .pending
            )
        )

        mindFailedSubmissionsByEntryId[initialPayload.entryId] = initialPayload
        reconciledMindEntryIds.remove(initialPayload.entryId)
        reconcilingMindEntryIds.remove(initialPayload.entryId)
        lastMindSendID = initialPayload.entryId
        isMindSubmitting = true

        if let existingSessionId = initialPayload.sessionId {
            store.seedOptimisticMindUserMessage(sessionId: existingSessionId, entry: optimisticEntry)
        } else {
            pendingNewMindEntry = optimisticEntry
        }

        Task {
            defer { isMindSubmitting = false }
            var payload = initialPayload
            let referencesParam = payload.stagedReferences.isEmpty ? nil : payload.stagedReferences

            let targetSessionId: String
            if let existingId = payload.sessionId {
                targetSessionId = existingId
            } else {
                do {
                    let created = try await store.createMindSession(
                        linkedTaskId: payload.linkedTaskId,
                        references: referencesParam
                    )
                    targetSessionId = created.session.sessionId
                    payload.sessionId = targetSessionId
                    mindFailedSubmissionsByEntryId[payload.entryId] = payload

                    // Seed the exact same optimistic entry into the newly created session before switching IDs.
                    store.seedOptimisticMindUserMessage(sessionId: targetSessionId, entry: optimisticEntry)
                    seamlessNewMindSessionId = targetSessionId
                    selectedMindSessionId = targetSessionId
                    pendingNewMindEntry = nil
                    try? await store.subscribeMindSession(targetSessionId)
                } catch {
                    // createMindSession failed before sendMindMessage was ever called -> explicit failure.
                    let createError = Self.mindSessionCreateError(from: error)
                    if pendingNewMindEntry?.id == payload.entryId {
                        pendingNewMindEntry?.kind = .userMessage(
                            text: payload.resolvedText,
                            references: mergedRefs,
                            resolvedReferences: [],
                            clientActionId: payload.clientActionId,
                            deliveryState: .failed(createError)
                        )
                    }
                    return
                }
            }

            do {
                _ = try await store.sendMindMessage(
                    sessionId: targetSessionId,
                    text: payload.resolvedText,
                    attachments: payload.pendingAttachments,
                    linkedTaskId: payload.linkedTaskId,
                    references: referencesParam,
                    clientActionId: payload.clientActionId,
                    targetTurnId: payload.steerTurn,
                    clearDraft: false
                )
                mindFailedSubmissionsByEntryId.removeValue(forKey: payload.entryId)
                reconciledMindEntryIds.remove(payload.entryId)
                for file in payload.pendingAttachments { draftIDs[file.attachmentId] = nil }
            } catch {
                // Ensure the bubble is marked failed even if sendMindMessage rejected before RPC (e.g. offline).
                let alreadyFailed = store.mindSessionDetailsById[targetSessionId]?.transcript.contains(where: { entry in
                    guard entry.id == payload.entryId,
                          case .userMessage(_, _, _, _, .failed) = entry.kind else {
                        return false
                    }
                    return true
                }) ?? false
                if !alreadyFailed {
                    let deliveryError: KotoError
                    if case KotoCoreError.readOnlyDisconnected = error {
                        deliveryError = KotoError(code: .internalError, message: "当前未连接 Hub，请检查网络后重试", retryable: true)
                    } else {
                        deliveryError = KotoStore.mindDeliveryError(from: error)
                    }
                    store.markPendingMindUserMessageFailed(
                        sessionId: targetSessionId,
                        clientActionId: payload.clientActionId,
                        error: deliveryError
                    )
                }
            }
        }
    }

    private static func mindSessionCreateError(from error: Error) -> KotoError {
        if let coreError = error as? KotoCoreError, let wireError = coreError.kotoError,
           !wireError.isUnknownSendOutcome {
            return wireError
        }
        return KotoError(code: .internalError, message: "创建会话失败，请稍后重试", retryable: true)
    }

    private static func mergedMindReferences(
        explicit: [KotoMindContextReferenceInput],
        inlineText: String
    ) -> [KotoMindContextReferenceInput] {
        var seen = Set<String>()
        var result: [KotoMindContextReferenceInput] = []
        for item in explicit {
            let canonical = KotoURIParser.canonicalizeContextReferenceURI(item.uri) ?? item.uri
            if seen.insert(canonical).inserted {
                result.append(KotoMindContextReferenceInput(uri: canonical, label: item.label))
            }
        }
        for uri in KotoURIParser.extractInlineContextReferenceURIs(from: inlineText) {
            if seen.insert(uri).inserted {
                result.append(KotoMindContextReferenceInput(uri: uri))
            }
        }
        return result
    }

    func interruptActiveMindSession() {
        guard !isArchivedMindSession, store.isMindOnline, store.mindBinding?.capabilities.contains("interrupt") == true, let sessionId = activeMindSessionId else { return }
        Task {
            do {
                let result = try await store.interruptMindSession(sessionId: sessionId)
                showFeedback(result.interrupted ? "已停止\(assistantDisplayName)回复" : "已请求停止回复")
            } catch {
                mindInlineErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: assistantDisplayName
                )
            }
        }
    }

    // MARK: - Mind References, Pins & Attachments

    func stageReference(_ candidate: KotoMindMentionCandidate, replaceTrigger: Bool = false) {
        let key = activeMindDraftKey
        let list = mindStagedReferencesByKey[key] ?? []
        guard list.count < KotoMindReferenceParser.maxReferencesPerMessage else {
            showFeedback("单条消息最多引用 \(KotoMindReferenceParser.maxReferencesPerMessage) 项上下文")
            return
        }
        guard !list.contains(where: { $0.uri == candidate.uri }) else { return }
        let token = "@\(candidate.uri) "
        if replaceTrigger {
            guard mindSelection.insert(token) else { return }
        } else if !mindSelection.insertAtCaret(token) {
            currentMindDraftText += token
        }
        mindStagedReferencesByKey[key, default: []].append(
            KotoMindContextReferenceInput(uri: candidate.uri, label: candidate.title)
        )
    }

    func removeStagedReference(uri: String) {
        let key = activeMindDraftKey
        mindStagedReferencesByKey[key]?.removeAll { $0.uri == uri }
    }

    func pinReferenceToActiveMindSession(uri: String, label: String?) {
        guard store.isHubConnected, let sessionId = activeMindSessionId else { return }
        Task {
            do {
                _ = try await store.addMindSessionPin(sessionId: sessionId, uri: uri, label: label)
                showFeedback("已固定至当前会话")
            } catch {
                mindInlineErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: assistantDisplayName
                )
            }
        }
    }

    func unpinReferenceFromActiveMindSession(uri: String) {
        guard store.isHubConnected, let sessionId = activeMindSessionId else { return }
        Task {
            do {
                _ = try await store.removeMindSessionPin(sessionId: sessionId, uri: uri)
            } catch {
                mindInlineErrorMessage = KotoMindDeliveryFailurePresentation.localizedMessage(
                    for: error,
                    assistantDisplayName: assistantDisplayName
                )
            }
        }
    }

    func handleMindDraftChange(_ newValue: String) {
        let previous = currentMindDraftText
        let remaining = Set(KotoMindReferenceParser.extractReferenceURIs(from: newValue))
        mindStagedReferencesByKey[activeMindDraftKey]?.removeAll { !remaining.contains($0.uri) }
        reconcileAttachments(before: previous, after: newValue, mind: true)
        if let split = KotoAttachmentComposerPolicy.extractLargeTextForAttachment(
            previous: previous,
            new: newValue
        ) {
            let data = Data(split.attachmentText.utf8)
            guard store.isHubConnected else {
                // Offline: preserve text in the GRDB draft rather than discarding user content.
                currentMindDraftText = newValue
                showFeedback("Hub 离线，超过 32 KiB 的文本已暂存在草稿中")
                return
            }

            let existing = currentMindPendingAttachments
            if let validationError = KotoAttachmentComposerPolicy.validateAddition(
                currentCount: existing.count,
                byteSize: data.count
            ) {
                mindInlineErrorMessage = validationError
                return
            }

            currentMindDraftText = split.retainedDraftText
            let formattedSize = KotoAttachmentComposerPolicy.formatByteSize(data.count)
            uploadMindAttachment(
                data: data,
                filename: KotoAttachmentComposerPolicy.makePastedTextFilename(),
                mimeType: "text/plain",
                source: .pasteText,
                successFeedback: "文本超过 32 KiB（\(formattedSize)），已自动转为文本附件"
            )
            return
        }

        currentMindDraftText = newValue
    }

    func uploadMindAttachment(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource = .upload,
        successFeedback: String? = nil
    ) {
        guard store.isHubConnected else {
            mindInlineErrorMessage = "Hub 离线，暂不可上传附件"
            return
        }
        let key = activeMindDraftKey
        let existing = mindPendingAttachmentsByKey[key] ?? []
        if let validationError = KotoAttachmentComposerPolicy.validateAddition(
            currentCount: existing.count,
            byteSize: data.count
        ) {
            mindInlineErrorMessage = validationError
            return
        }

        stageAttachments([KotoAttachmentImport(filename: filename, mime: mimeType) { url in
            try await Task.detached(priority: .utility) { try data.write(to: url, options: .atomic) }.value
        }], mind: true, source: source, feedback: successFeedback)
    }

    func removePendingAttachment(attachmentId: String) {
        let key = activeMindDraftKey
        mindPendingAttachmentsByKey[key]?.removeAll { $0.attachmentId == attachmentId }
    }

    // MARK: - Dispatch Proposal Approval (Inline & Approval Orb)

    func resolvedWorktreePath(for proposal: KotoDispatchProposal) -> String? {
        if let worktreeId = proposal.workspace.worktreeId,
           let wt = store.worktreesById[worktreeId] {
            return wt.path
        }
        if let targetSessionId = proposal.targetSessionId,
           let session = store.sessionsById[targetSessionId],
           let wtPath = session.worktreePath, !wtPath.isEmpty {
            return wtPath
        }
        if proposal.workspace.target == .newWorktree {
            let slug = proposal.workspace.createWorktree?.branch?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let slug, !slug.isEmpty {
                return "~/.koto/worktrees/\(proposal.targetProjectId)/\(slug)"
            }
            return "~/.koto/worktrees/\(proposal.targetProjectId)/<auto-slug>"
        }
        if proposal.workspace.target == .main,
           let project = store.projectsById[proposal.targetProjectId] {
            return project.rootPath
        }
        return nil
    }

    func approveDispatchProposal(
        _ proposal: KotoDispatchProposal,
        editedPrompt: String?,
        runtimeMode: KotoRuntimeMode,
        interactionMode: KotoInteractionMode
    ) {
        let proposalId = proposal.proposalId
        guard !inFlightDispatchProposalIds.contains(proposalId) else { return }

        let clampedRuntime = KotoStrategyPolicy.clamped(runtimeMode, ceiling: proposal.mindMaxRuntimeMode)
        let normalizedEditedPrompt: String?
        if proposal.action == .interruptCodingSession {
            normalizedEditedPrompt = nil
        } else if let editedPrompt {
            let trimmed = editedPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && trimmed != proposal.prompt.trimmingCharacters(in: .whitespacesAndNewlines) {
                normalizedEditedPrompt = editedPrompt
            } else {
                normalizedEditedPrompt = nil
            }
        } else {
            normalizedEditedPrompt = nil
        }

        inFlightDispatchProposalIds.insert(proposalId)
        dispatchProposalErrorById.removeValue(forKey: proposalId)

        Task {
            defer { inFlightDispatchProposalIds.remove(proposalId) }
            do {
                let result = try await store.respondToDispatchProposal(
                    proposalId: proposalId,
                    decision: .approve,
                    prompt: normalizedEditedPrompt,
                    runtimeMode: proposal.action == .interruptCodingSession ? nil : clampedRuntime,
                    interactionMode: proposal.action == .interruptCodingSession ? nil : interactionMode
                )
                if let result {
                    showFeedback(result.dispatched ? "已批准并派发至「\(proposal.targetMachineName)」" : "派发请求已处理")
                }
            } catch {
                dispatchProposalErrorById[proposalId] = error.localizedDescription
            }
        }
    }

    func rejectDispatchProposal(_ proposal: KotoDispatchProposal, reason: String? = nil) {
        let proposalId = proposal.proposalId
        guard !inFlightDispatchProposalIds.contains(proposalId) else { return }
        inFlightDispatchProposalIds.insert(proposalId)
        dispatchProposalErrorById.removeValue(forKey: proposalId)

        Task {
            defer { inFlightDispatchProposalIds.remove(proposalId) }
            do {
                let result = try await store.respondToDispatchProposal(
                    proposalId: proposalId,
                    decision: .reject,
                    reason: reason
                )
                if result != nil {
                    showFeedback("已拒绝派发请求")
                }
            } catch {
                dispatchProposalErrorById[proposalId] = error.localizedDescription
            }
        }
    }

    func jumpToSession(from proposal: KotoDispatchProposal) {
        guard let sessionId = proposal.dispatchedSessionId ?? proposal.targetSessionId,
              !sessionId.isEmpty else {
            return
        }
        isApprovalSheetPresented = false
        selectedTab = .sessions
        highlightedSessionId = sessionId
        openCodingSession(sessionId, refreshDirectoryIfMissing: true)
    }

    // MARK: - Task Board Operations (Quick Toggle & Hand Off to Mind)

    func refreshKanbanBoard() {
        guard store.isHubConnected else { return }
        Task {
            _ = try? await store.refreshKanbanBoard(includeDone: true)
        }
    }

    func toggleTaskCompletion(_ task: KotoKanbanTask) {
        guard store.isHubConnected, !inFlightTaskIds.contains(task.taskId) else { return }
        let nextStatus = KotoIOSTaskBoardPresentation.nextToggleStatus(for: task.status)
        transitionTask(task, to: nextStatus)
    }

    func transitionTask(_ task: KotoKanbanTask, to status: KotoKanbanTaskStatus) {
        guard store.isHubConnected, !inFlightTaskIds.contains(task.taskId) else { return }
        inFlightTaskIds.insert(task.taskId)
        taskInlineErrorMessage = nil

        Task {
            defer { inFlightTaskIds.remove(task.taskId) }
            do {
                _ = try await store.transitionKanbanTask(taskId: task.taskId, status: status)
                let label = KotoKanbanTaskStatusPresentation.label(for: status)
                showFeedback("已将「\(task.title)」更新为\(label)")
            } catch {
                taskInlineErrorMessage = error.localizedDescription
            }
        }
    }

    func createTask(
        title: String,
        description: String,
        status: KotoKanbanTaskStatus,
        priority: KotoKanbanTaskPriority,
        labels: [String]
    ) {
        guard store.isHubConnected else { return }
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedTitle.isEmpty else { return }
        taskInlineErrorMessage = nil

        Task {
            do {
                _ = try await store.createKanbanTask(
                    title: trimmedTitle,
                    description: description.trimmingCharacters(in: .whitespacesAndNewlines),
                    status: status,
                    priority: priority,
                    labels: labels
                )
                isCreateTaskSheetPresented = false
                showFeedback("已创建任务")
            } catch {
                taskInlineErrorMessage = error.localizedDescription
            }
        }
    }

    func updateTask(
        taskId: String,
        title: String,
        description: String,
        status: KotoKanbanTaskStatus,
        priority: KotoKanbanTaskPriority,
        labels: [String]
    ) {
        guard store.isHubConnected else { return }
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedTitle.isEmpty else { return }
        taskInlineErrorMessage = nil

        Task {
            do {
                _ = try await store.updateKanbanTask(
                    taskId: taskId,
                    title: trimmedTitle,
                    description: description.trimmingCharacters(in: .whitespacesAndNewlines),
                    status: status,
                    priority: priority,
                    labels: labels
                )
                editingTask = nil
                showFeedback("已更新任务")
            } catch {
                taskInlineErrorMessage = error.localizedDescription
            }
        }
    }

    func addComment(to taskId: String, body: String) {
        guard store.isHubConnected else { return }
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        Task {
            do {
                _ = try await store.addKanbanTaskComment(taskId: taskId, body: trimmed)
                showFeedback("已添加评论")
            } catch {
                taskInlineErrorMessage = error.localizedDescription
            }
        }
    }

    func confirmDeleteTask() {
        guard let task = pendingTaskDeletion, store.isHubConnected else {
            pendingTaskDeletion = nil
            return
        }
        pendingTaskDeletion = nil
        Task {
            do {
                _ = try await store.deleteKanbanTask(taskId: task.taskId)
                if selectedTaskIdForDetail == task.taskId {
                    selectedTaskIdForDetail = nil
                }
                showFeedback("已删除任务")
            } catch {
                taskInlineErrorMessage = error.localizedDescription
            }
        }
    }

    /// One-tap transition from a Kanban Task into the Mind tab composer carrying
    /// the structured `koto://kanban/<taskId>` context reference chip.
    func handOffTaskToMind(_ task: KotoKanbanTask) {
        guard let target = store.mindBinding?.sessionId else { return }
        isTaskBoardPresented = false
        let taskURI = KotoURIFormatter.kanban(taskId: task.taskId)
        let refInput = KotoMindContextReferenceInput(uri: taskURI, label: task.title)
        selectedTaskIdForDetail = nil

        func attachChipAndFocusMind(sessionId: String?) {
            if let sessionId {
                selectedMindSessionId = sessionId
                openMindSessionSerialized(sessionId)
            }
            let key = sessionId.map { "mind:\($0)" } ?? Self.newMindDraftKey
            var refs = mindStagedReferencesByKey[key] ?? []
            if !refs.contains(where: { $0.uri == taskURI }) {
                refs.append(refInput)
                mindStagedReferencesByKey[key] = refs
                let old = store.composerDraft(for: key)
                if !KotoMindReferenceParser.extractReferenceURIs(from: old).contains(taskURI) {
                    store.setComposerDraft(old + (old.isEmpty ? "" : " ") + "@\(taskURI) ", for: key)
                }
            }
            selectedTab = .mind
            showFeedback("已携带任务引用转入\(assistantDisplayName)会话")
        }

        // If offline, still attach the koto://kanban/<taskId> chip locally as a preserved draft
        guard store.isHubConnected else {
            attachChipAndFocusMind(sessionId: target)
            return
        }

        if let existingLinkedId = task.linkedMindSessionIds.first(where: { store.mindSessionsById[$0] != nil }) {
            attachChipAndFocusMind(sessionId: existingLinkedId)
            return
        }

        inFlightTaskIds.insert(task.taskId)
        Task {
            defer { inFlightTaskIds.remove(task.taskId) }
            do {
                let result = try await store.openMindSessionForTask(
                    taskId: task.taskId,
                    mindSessionId: target
                )
                attachChipAndFocusMind(sessionId: result.session.sessionId)
            } catch {
                // Fallback: still switch to Mind with the chip attached so user isn't blocked
                attachChipAndFocusMind(sessionId: target)
            }
        }
    }

    // MARK: - Panic Stop Controls

    func triggerGlobalPanicStop() {
        guard store.isHubConnected, !isMutatingGlobalPanic else { return }
        let trimmed = switch globalPanicReason {
        case .unspecified: ""
        case .custom: globalPanicReasonDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        default: globalPanicReason.rawValue
        }
        let reason = trimmed.isEmpty ? "ios_manual_global_panic" : trimmed

        isMutatingGlobalPanic = true
        panicActionErrorMessage = nil
        Task {
            defer { isMutatingGlobalPanic = false }
            do {
                let result = try await store.triggerPanicStop(scope: .global, reason: reason)
                globalPanicReason = .unspecified
                globalPanicReasonDraft = ""
                showFeedback("全局紧急停止已激活（作废 \(result.cancelledProposalIds.count) 项派发请求）")
            } catch {
                panicActionErrorMessage = error.localizedDescription
            }
        }
    }

    func clearGlobalPanicStop() {
        guard store.isHubConnected, !isMutatingGlobalPanic else { return }
        isMutatingGlobalPanic = true
        panicActionErrorMessage = nil
        Task {
            defer { isMutatingGlobalPanic = false }
            do {
                _ = try await store.clearPanicStop(scope: .global, reason: "ios_manual_clear")
                showFeedback("已解除全局紧急停止锁定")
            } catch {
                panicActionErrorMessage = error.localizedDescription
            }
        }
    }

    func triggerMachinePanicStop(machineId: String) {
        guard store.isHubConnected, !inFlightPanicMachineIds.contains(machineId) else { return }
        inFlightPanicMachineIds.insert(machineId)
        panicActionErrorMessage = nil
        Task {
            defer { inFlightPanicMachineIds.remove(machineId) }
            do {
                _ = try await store.triggerPanicStop(
                    scope: .machine,
                    machineId: machineId,
                    reason: "ios_manual_machine_panic"
                )
                showFeedback("已触发单机紧急停止")
            } catch {
                panicActionErrorMessage = error.localizedDescription
            }
        }
    }

    func clearMachinePanicStop(machineId: String) {
        guard store.isHubConnected, !inFlightPanicMachineIds.contains(machineId) else { return }
        inFlightPanicMachineIds.insert(machineId)
        panicActionErrorMessage = nil
        Task {
            defer { inFlightPanicMachineIds.remove(machineId) }
            do {
                _ = try await store.clearPanicStop(
                    scope: .machine,
                    machineId: machineId,
                    reason: "ios_manual_machine_clear"
                )
                showFeedback("已解除单机紧急停止")
            } catch {
                panicActionErrorMessage = error.localizedDescription
            }
        }
    }

    // MARK: - Transient Feedback

    func showFeedback(_ message: String) {
        transientFeedback = message
        feedbackClearTask?.cancel()
        feedbackClearTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3.2))
            guard !Task.isCancelled else { return }
            self?.transientFeedback = nil
        }
    }

    func dismissTransientNotice() {
        store.clearNotice()
    }
}
