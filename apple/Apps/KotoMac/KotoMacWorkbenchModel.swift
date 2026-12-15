import AppKit
import Foundation
import KotoCore
import KotoDesign
import KotoProtocol
import Observation
import UniformTypeIdentifiers

enum DraftWorktreeMode: String, CaseIterable, Identifiable, Sendable {
    case mainWorkspace
    case createNew
    case reuseExisting

    var id: String { rawValue }

    var label: String {
        switch self {
        case .mainWorkspace:
            return "主工作区"
        case .createNew:
            return "新建 Worktree"
        case .reuseExisting:
            return "复用 Worktree"
        }
    }

    var icon: KotoIconName {
        switch self {
        case .mainWorkspace:
            return .folder
        case .createNew:
            return .gitForkPlus
        case .reuseExisting:
            return .gitFork
        }
    }
}

enum HubPairingInputMode: String, CaseIterable, Identifiable, Sendable {
    case uri
    case manual

    var id: String { rawValue }

    var label: String {
        switch self {
        case .uri: return "配对链接"
        case .manual: return "手动输入"
        }
    }
}

struct LocalHandoffWorkspaceWarning: Equatable, Sendable {
    let isDirty: Bool
    let changedFilesCount: Int
    let unpushedCommitCount: Int
    let dirtySummary: String?
    let branch: String?
    let warnings: [String]
}

struct SettledUndoToast: Identifiable, Equatable, Sendable {
    let id: UUID
    let sessionId: String
    let sessionTitle: String
}

struct GlobalWorkbenchFeedback: Identifiable, Equatable, Sendable {
    let id: UUID
    let message: String
    let isError: Bool
}

struct PendingSessionDeletion: Identifiable, Equatable, Sendable {
    let sessionId: String
    let title: String
    let isRunningOrPendingApproval: Bool
    let exclusiveWorktree: KotoManagedWorktree?

    var id: String { sessionId }
}

struct PendingDirtyWorktreeSessionDelete: Equatable, Sendable {
    let sessionId: String
    let conflict: WorktreeDirtyConflict
}

struct PendingNewSessionLaunch: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case starting
        case failed(String)
    }

    let id: UUID
    let projectId: String
    let harnessId: KotoHarnessId
    let title: String
    let prompt: String
    let attachments: [KotoAttachmentMetadata]
    let runtimeMode: KotoRuntimeMode
    let modelId: String?
    let thinkingLevel: String?
    let worktreeMode: DraftWorktreeMode
    let worktreeId: String?
    let createWorktree: KotoSessionCreateWorktreeSpec?
    let branchLabel: String?
    var phase: Phase
}

@MainActor
@Observable
final class KotoMacWorkbenchModel {
    let store: KotoStore

    var selectedSessionId: String?
    var isComposingNewSession: Bool = false
    var pendingNewSessionLaunch: PendingNewSessionLaunch?
    var searchQuery: String = ""
    var isCompletedSectionExpanded: Bool = false

    var draftProjectId: String?
    var draftHarnessId: KotoHarnessId = .antigravity
    var draftModel: String?
    var draftThinkingLevel: String?
    var draftRuntimeMode: KotoRuntimeMode = .approvalRequired
    var draftWorktreeMode: DraftWorktreeMode = .mainWorkspace
    var draftWorktreeBranch: String = ""
    var draftWorktreeCreateNewBranch: Bool = true
    var draftWorktreeBaseBranch: String = ""
    var draftSelectedWorktreeId: String?
    var branchesByProjectId: [String: KotoProjectBranchesListResult] = [:]
    var isLoadingBranches: Bool = false
    var isRemovingWorktree: Bool = false
    var pendingDirtyWorktreeConflict: WorktreeDirtyConflict?
    var isHandoffSheetPresented: Bool = false
    var handoffSourceSessionId: String?
    var handoffTargetMachineId: String?
    var handoffTargetProjectId: String?
    var handoffTargetHarnessId: KotoHarnessId = .codex
    var handoffWorktreeMode: DraftWorktreeMode = .mainWorkspace
    var handoffWorktreeBranch: String = ""
    var handoffWorktreeCreateNewBranch: Bool = true
    var handoffWorktreeBaseBranch: String = ""
    var handoffSelectedWorktreeId: String?
    var handoffNote: String = ""
    var handoffPreview: KotoHubSessionHandoffPreviewResult?
    var handoffLocalWorkspaceWarning: LocalHandoffWorkspaceWarning?
    var isLoadingHandoffPreview: Bool = false
    var isSubmittingHandoff: Bool = false
    var handoffErrorMessage: String?

    // MARK: - Hub Pairing & Machine Enroll Issuance State

    var hubPairingMode: HubPairingInputMode = .uri
    var hubEnrollURIInput: String = ""
    var hubManualURLInput: String = ""
    var hubManualCodeInput: String = ""
    var hubDeviceNameInput: String = Host.current().localizedName ?? "KotoMac"
    var isEnrollingHub: Bool = false
    var isConfirmingHubUnpair: Bool = false
    var isUnpairingHub: Bool = false
    var machineEnrollLabelInput: String = ""
    var isIssuingMachineEnrollCode: Bool = false
    var issuedMachineEnrollResult: KotoHubEnrollIssueMachineResult?
    var loadingRemoteCatalogMachineIds: Set<String> = []
    var isSubmitting: Bool = false
    var inFlightRuntimeRequestIds: Set<String> = []
    var inlineErrorMessage: String?

    // MARK: - Session Lifecycle (Settled / Undo / Rename / Delete) State

    var settledUndoToast: SettledUndoToast?
    @ObservationIgnored private var settledUndoDismissTask: Task<Void, Never>?
    var inFlightLifecycleSessionIds: Set<String> = []
    var renamingSidebarSessionId: String?
    var isRenamingTopbarTitle: Bool = false
    var renameDraftTitle: String = ""
    var isSubmittingRename: Bool = false
    var pendingSessionDeletion: PendingSessionDeletion?
    var deleteShouldRemoveWorktree: Bool = false
    var isDeletingSession: Bool = false
    var pendingDirtyWorktreeSessionDelete: PendingDirtyWorktreeSessionDelete?

    // MARK: - Right-Side Diff Review Island State

    var currentPane: KotoSessionFilePane? {
        selectedSession.flatMap { store.sessionFilePanes[$0.sessionId] }
    }

    var isDiffSidebarOpen: Bool {
        currentPane?.isVisible == true && currentPane?.workbench.selected == .diff
            && currentPane?.pendingLocation == nil && currentPane?.failure == nil
    }
    var diffViewMode: KotoDiffViewMode = .split
    var diffScope: KotoGitFileScope { currentPane?.workbench.diff.scope ?? .all }
    var selectedDiffFilePath: String? { currentPane?.workbench.diff.path }
    private var summaryRequest: UUID?
    private var patchRequest: UUID?
    var activeDiffPatch: KotoSessionDiffPatchResult?
    var activeLineSelection: DiffLineSelectionQuote?
    var isLoadingDiffSummary: Bool { summaryRequest != nil }
    var isLoadingDiffPatch: Bool { patchRequest != nil }
    var inFlightGitFilePaths: Set<String> = []
    struct PendingDiscard {
        let sessionID: String
        let targetID: UUID
        let path: String
        let hash: String
    }
    var pendingDiscard: PendingDiscard?
    var diffErrorMessage: String?

    // MARK: - Bottom Interactive PTY Terminal Drawer State

    var maximizedSession: String?
    private var bottomTerminalSessions: Set<String> = []
    private var bottomSelection: [String: UUID] = [:]
    private var terminalControllers: [String: [KotoTerminalSessionController]] = [:]
    var terminalDrawerHeight: CGFloat = 260

    var isTerminalDrawerOpen: Bool {
        guard let id = selectedSession?.sessionId else { return false }
        return bottomTerminalSessions.contains(id) && bottomTerminal(in: id) != nil
    }

    var isTerminalVisible: Bool {
        if isTerminalDrawerOpen { return true }
        guard let pane = currentPane, pane.isVisible, pane.pendingLocation == nil, pane.failure == nil,
              case .terminal = pane.workbench.selected else { return false }
        return true
    }

    // MARK: - Composer & Message Stream Attachments State

    var pendingAttachmentsByDraftKey: [String: [KotoAttachmentMetadata]] = [:]
    var pendingUploadCount: Int = 0
    var attachmentDataCacheById: [String: Data] = [:]
    var attachmentExpiredIds: Set<String> = []
    var attachmentLoadFailuresById: [String: String] = [:]
    var loadingAttachmentIds: Set<String> = []
    var previewingAttachment: KotoAttachmentMetadata?

    // MARK: - Floating Project & Session Info Popover State

    private static let defaultExternalEditorKey = "koto.mac.defaultExternalEditor"
    private static let machineMetricsMonitoringKey = "koto.mac.machineMetricsMonitoringEnabled"
    private static let onboardingCompletedKey = "koto.mac.onboardingCompleted"
    private static let lastDraftProjectIdKey = "koto.mac.lastDraftProjectId"
    private static let lastDraftHarnessIdKey = "koto.mac.lastDraftHarnessId"
    private static let lastDraftModelKey = "koto.mac.lastDraftModel"
    private static let lastDraftThinkingLevelKey = "koto.mac.lastDraftThinkingLevel"
    private static let lastDraftRuntimeModeKey = "koto.mac.lastDraftRuntimeMode"

    // MARK: - Settings Modal & 2-Step Onboarding State

    var isSettingsPresented: Bool = false
    var isSessionSearchPresented: Bool = false
    var selectedSettingsTab: KotoSettingsTab = .harness
    var globalTransientFeedback: GlobalWorkbenchFeedback?
    @ObservationIgnored private var globalFeedbackDismissTask: Task<Void, Never>?

    var isWorkbenchModalBlockingShortcuts: Bool {
        isOnboardingPresented || isSettingsPresented || isSessionSearchPresented
    }

    var hasActiveCodingSessionForShortcuts: Bool {
        !isWorkbenchModalBlockingShortcuts && !isMindViewActive && selectedSession != nil
    }

    // MARK: - Mind View, Right Drawer, @koto:// Focus & Task Kanban State

    var isMindViewActive: Bool = false
    var selectedMindSessionId: String?
    var isMindDrawerOpen: Bool = false
    var selectedMindDrawerTab: KotoMindDrawerTab = .overview
    var isKanbanFullscreen: Bool = false
    var focusedKanbanTaskId: String?
    var kanbanSearchQuery: String = ""
    var kanbanIncludeDone: Bool = true
    /// Live pending Dispatch Proposal count from KotoStore (M4).
    var pendingDispatchProposalCount: Int {
        store.pendingDispatchProposalCount
    }

    // MARK: - Dispatch Proposal, Panic Stop & Policy Tightening UI State

    var inFlightDispatchProposalIds: Set<String> = []
    var dispatchProposalErrorById: [String: String] = [:]
    var isConfirmingGlobalPanicTrigger: Bool = false
    var isConfirmingGlobalPanicClear: Bool = false
    var globalPanicReasonDraft: String = ""
    var isMutatingGlobalPanic: Bool = false
    var confirmingPanicMachineId: String?
    var inFlightPanicMachineIds: Set<String> = []
    var panicActionErrorMessage: String?
    var inFlightPolicyMachineIds: Set<String> = []
    var inFlightPolicyProjectIds: Set<String> = []

    var mindStagedReferencesByKey: [String: [KotoMindContextReferenceInput]] = [:]
    var mindPendingAttachmentsByKey: [String: [KotoAttachmentMetadata]] = [:]
    var mindPendingUploadCount: Int = 0
    var mindMentionQuery: KotoMindMentionQuery?
    var mindMentionSelectedIndex: Int = 0
    var mindMentionDismissedToken: String?
    var isMindSubmitting: Bool = false
    var mindInlineErrorMessage: String?
    var mindTransientFeedback: String?
    @ObservationIgnored var mindFeedbackDismissTask: Task<Void, Never>?
    @ObservationIgnored var mindSessionOpenTask: Task<Void, Never>?
    @ObservationIgnored var mindWorkbenchRefreshTask: Task<Void, Never>?
    var isResolvingUnknownMindTurn: Bool = false
    var mindUnknownTurnErrorMessage: String?
    var inFlightMindPinURIs: Set<String> = []
    var retryingMindEntryIds: Set<String> = []

    var renamingMindSessionId: String?
    var mindRenameDraftTitle: String = ""
    var pendingMindSessionDeletion: KotoMindSession?
    var isMutatingMindSession: Bool = false

    var assistantDisplayName: String {
        store.assistantDisplayName
    }

    var mindSettingsDisplayNameDraft: String = ""
    var mindSettingsModelDraft: String = ""
    var mindSettingsProviderDraft: String = ""
    var mindSettingsEffortDraft: String = ""
    var mindSettingsApiKeyDraft: String = ""
    var mindSettingsSoulDraft: String = ""
    var isLoadingMindSettings: Bool = false
    var isSavingMindSettings: Bool = false
    var mindSettingsFeedbackMessage: String?
    var mindSettingsErrorMessage: String?
    var hasLoadedMindSettingsDraft: Bool = false

    var inFlightKanbanTaskIds: Set<String> = []
    var isMutatingKanbanTask: Bool = false
    var kanbanErrorMessage: String?
    var isCreatingKanbanTask: Bool = false
    var editingKanbanTaskId: String?
    var schedulingKanbanTaskId: String?
    var pendingKanbanTaskDeletion: KotoKanbanTask?
    var highlightedMachineIdInDrawer: String?
    var probingHarnessKeys: Set<String> = []
    var isRefreshingAllHarnesses: Bool = false
    var inFlightHarnessConfigKeys: Set<String> = []
    var inFlightProjectMutationIds: Set<String> = []
    var settingsErrorMessage: String?
    var settingsFeedbackMessage: String?
    @ObservationIgnored private var settingsFeedbackDismissTask: Task<Void, Never>?

    var isOnboardingPresented: Bool = false
    var onboardingMode: KotoOnboardingMode = .localWorkbench
    var onboardingStep: KotoOnboardingStep = .welcome
    var hasCompletedOnboarding: Bool = false
    var hasSkippedOnboardingThisLaunch: Bool = false
    var hasEvaluatedStartupOnboarding: Bool = false
    var hasTriggeredInitialOnboardingProbe: Bool = false
    var onboardingManuallyToggledHarnesses: [KotoHarnessId] = []
    var onboardingShowOptionalHubPairing: Bool = false
    var macPermissionsSnapshot: MacSystemPermissionsSnapshot = MacSystemPermissionsSnapshot()
    var isRequestingTerminalAutomation: Bool = false

    var isProjectInfoPopoverOpen: Bool = false
    var preferredExternalEditorId: KotoExternalEditorId?
    var isMachineMetricsMonitoringEnabled: Bool = true
    var commitMessageDraft: String = ""
    var commitStageAll: Bool = true
    var commitShouldPush: Bool = true
    var isCommittingAndPushing: Bool = false
    var commitStatusMessage: String?
    var commitErrorMessage: String?
    var isSwitchingBranch: Bool = false
    var branchSwitchErrorMessage: String?
    var isTogglingMachineMetrics: Bool = false
    var metricsErrorMessage: String?

    @ObservationIgnored let localMachineService = LocalMachineServiceController()
    var localMachineSnapshot: LocalMachineServiceSnapshot
    var isUpdatingLocalMachineService: Bool = false
    var isEnrollingLocalMachine: Bool = false
    var showMenuBarStatusItem: Bool = false
    var isResetLocalMachineDataConfirmPresented: Bool = false

    @ObservationIgnored private let externalEditorCatalog = KotoCachedExternalEditorCatalog { editor in
        guard let bundleIdentifier = editor.bundleIdentifier else { return nil }
        return NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier)
    }

    init(store: KotoStore) {
        self.store = store
        self.localMachineSnapshot = localMachineService.snapshot
        self.showMenuBarStatusItem = localMachineService.showMenuBarStatusItem
        if let rawEditor = UserDefaults.standard.string(forKey: Self.defaultExternalEditorKey) {
            self.preferredExternalEditorId = KotoExternalEditorId(rawValue: rawEditor)
        }
        if UserDefaults.standard.object(forKey: Self.machineMetricsMonitoringKey) != nil {
            self.isMachineMetricsMonitoringEnabled = UserDefaults.standard.bool(forKey: Self.machineMetricsMonitoringKey)
        }
        self.hasCompletedOnboarding = UserDefaults.standard.bool(forKey: Self.onboardingCompletedKey)
        if let savedProjectId = UserDefaults.standard.string(forKey: Self.lastDraftProjectIdKey),
           !savedProjectId.isEmpty {
            self.draftProjectId = savedProjectId
        } else {
            self.draftProjectId = store.projects.first?.projectId
        }
        if let rawHarness = UserDefaults.standard.string(forKey: Self.lastDraftHarnessIdKey),
           let parsed: KotoHarnessId = Self.decodeEnum(rawHarness) {
            self.draftHarnessId = parsed
        }
        if let savedModel = UserDefaults.standard.string(forKey: Self.lastDraftModelKey),
           !savedModel.isEmpty {
            self.draftModel = savedModel
        }
        if let savedThinking = UserDefaults.standard.string(forKey: Self.lastDraftThinkingLevelKey),
           !savedThinking.isEmpty {
            self.draftThinkingLevel = savedThinking
        }
        if let rawRuntime = UserDefaults.standard.string(forKey: Self.lastDraftRuntimeModeKey),
           let parsed: KotoRuntimeMode = Self.decodeEnum(rawRuntime) {
            if case .unknown = parsed {
                // ignore unknown persisted value
            } else {
                self.draftRuntimeMode = parsed
            }
        }
        if let firstSession = store.sessions.first {
            self.selectedSessionId = firstSession.sessionId
            self.isComposingNewSession = false
        } else {
            self.isComposingNewSession = true
        }
    }

    var selectedSession: KotoCodingSession? {
        guard !isComposingNewSession, let selectedSessionId else { return nil }
        return store.displaySession(selectedSessionId)
    }

    var isShowingConversationCanvas: Bool {
        selectedSession != nil || pendingNewSessionLaunch != nil
    }

    var selectedProject: KotoProject? {
        if let session = selectedSession {
            return store.projectsById[session.projectId]
        }
        if let pending = pendingNewSessionLaunch {
            return store.projectsById[pending.projectId]
        }
        if let draftProjectId {
            return store.projectsById[draftProjectId]
        }
        return store.projects.first
    }

    var activeSessionDetail: SessionDetailState? {
        guard let session = selectedSession else { return nil }
        return store.sessionDetailsById[session.sessionId]
    }

    var activeDiffSummary: KotoSessionDiffSummaryResult? {
        if let comparison = currentPane?.workbench.comparison { return comparison.summary }
        return workspaceDiffSummary
    }

    var workspaceDiffSummary: KotoSessionDiffSummaryResult? {
        guard let session = selectedSession else { return nil }
        return store.diffSummariesBySessionId[session.sessionId]
    }

    var activeRemoteIndexedDiffSummary: KotoHubSessionDiffSummaryRecord? {
        guard let session = selectedSession else { return nil }
        return store.remoteIndexedDiffSummariesBySessionId[session.sessionId]
    }

    var activeDiffFileCount: Int {
        if let summary = activeDiffSummary {
            return summary.files.count
        }
        if let indexed = activeRemoteIndexedDiffSummary {
            return indexed.files.count
        }
        return activeSessionDetail?.latestDiff?.files.count ?? 0
    }

    var isMultiMachineActive: Bool {
        store.isHubConfigured || store.machines.count > 1
    }

    var activeTargetMachineId: String? {
        if let session = selectedSession {
            return session.machineId
        }
        if let pending = pendingNewSessionLaunch,
           let project = store.projectsById[pending.projectId] {
            return project.machineId
        }
        if let project = selectedProject {
            return project.machineId
        }
        return store.localMachineId ?? store.machine?.machineId
    }

    var activeTargetMachine: KotoMachineState? {
        if let machineId = activeTargetMachineId, let machine = store.machinesById[machineId] {
            return machine
        }
        return store.machine
    }

    var isActiveTargetLocalMachine: Bool {
        guard let machineId = activeTargetMachineId else {
            return true
        }
        if store.isLocalMachine(machineId) {
            return true
        }
        if store.localMachineId == nil && store.machine == nil && !store.isHubConfigured {
            return true
        }
        return false
    }

    var isActiveTargetReadOnly: Bool {
        if let session = selectedSession {
            return !store.isSessionWritable(session.sessionId)
        }
        if let projectId = effectiveDraftProjectId {
            return !store.isProjectWritable(projectId)
        }
        return store.isLocalMachineReadOnly
    }

    var activeTargetOfflineSubject: String {
        if isActiveTargetLocalMachine {
            return "本机后台服务离线"
        }
        if let name = activeTargetMachine?.name.trimmingCharacters(in: .whitespacesAndNewlines),
           !name.isEmpty {
            return "远程设备「\(name)」离线"
        }
        return "远程设备离线"
    }

    var canShowTerminalForSelectedSession: Bool {
        guard let session = selectedSession else { return false }
        return store.canUseInteractiveTerminal(forSessionId: session.sessionId)
    }

    var activeAttachmentTarget: KotoAttachmentTarget {
        if isMindViewActive {
            return .mindSession
        }
        if let session = selectedSession {
            return store.attachmentTarget(forSessionId: session.sessionId)
        }
        if let projectId = effectiveDraftProjectId,
           let machineId = store.projectsById[projectId]?.machineId {
            return .codingSession(machineId: machineId)
        }
        return .localMachine
    }

    var draftProjectMachineGroups: [KotoDraftProjectMachineGroup] {
        KotoDraftProjectGrouper.groups(
            projects: store.projects,
            machinesById: store.machinesById,
            localMachineId: store.localMachineId ?? store.machine?.machineId,
            isLocalConnected: store.connectionState.isConnected,
            isHubConnected: store.isHubConnected
        )
    }

    var sidebarSections: [KotoSessionSidebarSection] {
        KotoSessionSidebarGrouper.sections(
            sessions: store.sessions,
            projectsById: store.projectsById,
            machinesById: store.machinesById,
            searchQuery: ""
        )
    }

    func sessionSearchResult(query: String) -> KotoSessionSearchResult {
        KotoSessionSidebarGrouper.searchResult(
            sessions: store.sessions,
            projectsById: store.projectsById,
            machinesById: store.machinesById,
            searchQuery: query
        )
    }

    func openSessionSearch() {
        guard !isOnboardingPresented && !isSettingsPresented else { return }
        if isProjectInfoPopoverOpen {
            closeProjectInfoPopover()
        }
        isSessionSearchPresented = true
    }

    func dismissSessionSearch() {
        isSessionSearchPresented = false
    }

    var composerTarget: KotoComposerTarget {
        if let session = selectedSession {
            return .existingSession(sessionId: session.sessionId)
        }
        return .newSession(projectId: effectiveDraftProjectId)
    }

    var effectiveDraftProjectId: String? {
        if let draftProjectId, store.projectsById[draftProjectId] != nil {
            return draftProjectId
        }
        return store.projects.first?.projectId
    }

    var draftProjectBranches: KotoProjectBranchesListResult? {
        guard let projectId = effectiveDraftProjectId else { return nil }
        return branchesByProjectId[projectId]
    }

    var draftProjectWorktrees: [KotoManagedWorktree] {
        guard let projectId = effectiveDraftProjectId else { return [] }
        return store.worktrees(forProjectId: projectId)
    }

    var selectedSessionWorktree: KotoManagedWorktree? {
        guard let worktreeId = selectedSession?.worktreeId else { return nil }
        return store.worktreesById[worktreeId]
    }

    var selectedSessionHandoffSource: KotoCodingSession? {
        guard let session = selectedSession else { return nil }
        return store.handoffSourceSession(for: session)
    }

    var selectedSessionDerivedHandoffs: [KotoCodingSession] {
        guard let session = selectedSession else { return [] }
        return store.handoffDerivedSessions(for: session.sessionId)
    }

    var handoffSourceSession: KotoCodingSession? {
        guard let sessionId = handoffSourceSessionId ?? selectedSession?.sessionId else { return nil }
        return store.sessionsById[sessionId]
    }

    var effectiveHandoffTargetProjectId: String? {
        if let explicit = handoffTargetProjectId, store.projectsById[explicit] != nil {
            return explicit
        }
        return handoffSourceSession?.projectId
    }

    var effectiveHandoffTargetMachineId: String? {
        if let explicit = handoffTargetMachineId, store.machinesById[explicit] != nil {
            return explicit
        }
        if let projId = effectiveHandoffTargetProjectId,
           let proj = store.projectsById[projId] {
            return proj.machineId
        }
        return handoffSourceSession?.machineId
    }

    var handoffTargetProjectRecommendations: [HandoffTargetProjectRecommendation] {
        guard let source = handoffSourceSession else { return [] }
        return store.recommendedHandoffTargetProjects(
            for: source,
            targetMachineId: effectiveHandoffTargetMachineId
        )
    }

    var handoffAllTargetRecommendations: [HandoffTargetProjectRecommendation] {
        guard let source = handoffSourceSession else { return [] }
        return store.recommendedHandoffTargetProjects(for: source)
    }

    var handoffTargetHarnessEntries: [KotoHarnessCatalogEntry] {
        if let targetMachineId = effectiveHandoffTargetMachineId,
           !store.isLocalMachine(targetMachineId),
           store.harnessCatalog(forMachineId: targetMachineId) == nil {
            return []
        }
        return KotoHarnessSettingsPresentation.orderedEntries(
            from: store.harnessCatalogEntries(forMachineId: effectiveHandoffTargetMachineId)
        )
    }

    var handoffProjectBranches: KotoProjectBranchesListResult? {
        guard let projectId = effectiveHandoffTargetProjectId else { return nil }
        return branchesByProjectId[projectId]
    }

    var handoffProjectWorktrees: [KotoManagedWorktree] {
        guard let projectId = effectiveHandoffTargetProjectId else { return [] }
        return store.worktrees(forProjectId: projectId)
    }

    var isCrossMachineHandoffSelection: Bool {
        guard let source = handoffSourceSession,
              let targetMachineId = effectiveHandoffTargetMachineId else {
            return false
        }
        return source.machineId != targetMachineId
    }

    var handoffActiveWarnings: [String] {
        if let preview = handoffPreview {
            return preview.warnings
        }
        if let localWarn = handoffLocalWorkspaceWarning {
            return localWarn.warnings
        }
        return []
    }

    var handoffWorkspaceDirtySummary: String? {
        if let preview = handoffPreview {
            return preview.workspace.dirtySummary
        }
        return handoffLocalWorkspaceWarning?.dirtySummary
    }

    var currentDraftText: String {
        get { store.composerDraft(for: composerTarget.draftKey) }
        set { store.setComposerDraft(newValue, for: composerTarget.draftKey) }
    }

    var currentPendingAttachments: [KotoAttachmentMetadata] {
        get { pendingAttachmentsByDraftKey[composerTarget.draftKey] ?? [] }
        set { pendingAttachmentsByDraftKey[composerTarget.draftKey] = newValue }
    }

    var isUploadingAttachments: Bool {
        pendingUploadCount > 0
    }

    var effectiveMaxRuntimeMode: KotoRuntimeMode {
        let machineMax = isActiveTargetLocalMachine
            ? (store.machineConfig?.maxRuntimeMode ?? activeTargetMachine?.maxRuntimeMode)
            : activeTargetMachine?.maxRuntimeMode
        let mindMax = isActiveTargetLocalMachine
            ? (store.machineConfig?.mindMaxRuntimeMode ?? activeTargetMachine?.mindMaxRuntimeMode)
            : activeTargetMachine?.mindMaxRuntimeMode
        return KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: machineMax,
            projectMax: selectedProject?.maxRuntimeMode,
            origin: selectedSession?.origin ?? .user,
            mindMax: mindMax
        )
    }

    var composerCapabilities: KotoHarnessCapabilities? {
        let catalog = activeHarnessCatalogEntries.first { $0.harnessId == (selectedSession?.harnessId ?? draftHarnessId) }
        if let session = selectedSession, session.capabilities.availableModes != nil {
            return session.capabilities
        }
        return catalog?.capabilities ?? selectedSession?.capabilities
    }

    var activeRuntimeMode: KotoRuntimeMode {
        let raw = selectedSession?.runtimeMode ?? pendingNewSessionLaunch?.runtimeMode ?? draftRuntimeMode
        return KotoStrategyPolicy.clamped(raw, ceiling: effectiveMaxRuntimeMode)
    }

    var queuedTurns: [KotoSessionTurn] {
        activeSessionDetail?.queuedTurns ?? []
    }

    var queuedTurnCount: Int {
        max(queuedTurns.count, selectedSession?.queuedTurnCount ?? 0)
    }

    var supportsSteerTurn: Bool {
        selectedSession?.capabilities.steerTurn ?? false
    }

    var activeHarnessCatalogEntries: [KotoHarnessCatalogEntry] {
        store.harnessCatalogEntries(forMachineId: activeTargetMachineId)
    }

    var composerModelPicker: KotoComposerModelPickerPresentation {
        let entries = activeHarnessCatalogEntries
        if let session = selectedSession {
            return KotoComposerModelPickerPresentation.buildForExistingSession(
                session: session,
                catalogEntries: entries
            )
        }
        if let pending = pendingNewSessionLaunch {
            return KotoComposerModelPickerPresentation.buildForNewSession(
                catalogEntries: entries,
                selectedHarnessId: pending.harnessId,
                selectedModelId: pending.modelId,
                selectedThinkingLevel: pending.thinkingLevel
            )
        }
        return KotoComposerModelPickerPresentation.buildForNewSession(
            catalogEntries: entries,
            selectedHarnessId: draftHarnessId,
            selectedModelId: draftModel,
            selectedThinkingLevel: draftThinkingLevel
        )
    }

    var draftWorkspaceValidationError: String? {
        guard selectedSession == nil, let projectId = effectiveDraftProjectId else { return nil }
        switch draftWorktreeMode {
        case .mainWorkspace:
            return nil
        case .reuseExisting:
            guard let selectedWtId = draftSelectedWorktreeId,
                  let selectedWt = store.worktreesById[selectedWtId],
                  selectedWt.projectId == projectId else {
                return "请选择要复用的受管 Worktree"
            }
            return nil
        case .createNew:
            if !draftWorktreeCreateNewBranch {
                let trimmed = draftWorktreeBranch.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty {
                    return "请选择要检出的已有分支"
                }
            }
            return nil
        }
    }

    var composerGate: KotoComposerGateState {
        if let pending = pendingNewSessionLaunch {
            let harnessName = KotoHarnessDescriptor.descriptor(for: pending.harnessId).displayName
            let placeholder: String
            switch pending.phase {
            case .starting:
                placeholder = "正在启动 \(harnessName)…"
            case .failed:
                placeholder = "启动失败，可重试或返回编辑草稿…"
            }
            return KotoComposerGateState(
                canSend: false,
                isReadOnly: isActiveTargetReadOnly,
                offlineNotice: nil,
                placeholder: placeholder
            )
        }
        let workspaceError = draftWorkspaceValidationError
        return KotoComposerGateState.evaluateForTargetMachine(
            isTargetLocalMachine: isActiveTargetLocalMachine,
            localConnectionState: store.connectionState,
            hubConnectionState: store.hubConnectionState,
            targetMachineName: activeTargetMachine?.name,
            targetMachineStatus: activeTargetMachine?.status,
            draftText: currentDraftText,
            target: composerTarget,
            isSubmitting: isSubmitting,
            isRunningTurn: isActiveSessionRunning,
            supportsSteerTurn: supportsSteerTurn,
            queuedTurnCount: queuedTurnCount,
            pendingAttachmentCount: currentPendingAttachments.count,
            isUploadingAttachments: isUploadingAttachments,
            isDraftWorkspaceValid: workspaceError == nil,
            draftWorkspaceError: workspaceError
        )
    }

    var timelinePresentation: KotoTimelinePresentation {
        KotoTimelinePresentation.build(from: activeSessionDetail, session: selectedSession)
    }

    var isActiveSessionRunning: Bool {
        guard let session = selectedSession else { return false }
        return session.status == .running || activeSessionDetail?.activeTurn != nil
    }

    // MARK: - Navigation

    func start() {
        evaluateAutoOnboardingIfNeeded()
        store.start()
        if !(isOnboardingPresented && onboardingStep == .welcome) {
            bootstrapLocalMachineIfEnabled()
        }
        if let selectedSessionId {
            Task {
                try? await store.openSession(selectedSessionId)
            }
        }
    }

    // MARK: - Local Machine SMAppService Lifecycle

    var hasActiveLocalCodingSessions: Bool {
        store.sessions.contains { session in
            store.isLocalMachine(session.machineId) && session.status == .running
        }
    }

    var shouldShowBackgroundQuitNotice: Bool {
        guard localMachineSnapshot.state.isLocalMachineAvailable else { return false }
        return !localMachineService.hasShownBackgroundQuitNotice || hasActiveLocalCodingSessions
    }

    func markBackgroundQuitNoticeShown() {
        localMachineService.hasShownBackgroundQuitNotice = true
    }

    func bootstrapLocalMachineIfEnabled() {
        localMachineSnapshot = localMachineService.refresh()
        guard localMachineSnapshot.preferenceEnabled else { return }
        Task {
            isUpdatingLocalMachineService = true
            let snap = await localMachineService.enableLocalMachine()
            localMachineSnapshot = snap
            isUpdatingLocalMachineService = false
            if snap.state.isLocalMachineAvailable {
                store.refreshDirectory(includingSessionId: selectedSession?.sessionId)
            }
        }
    }

    func refreshLocalMachineServiceStatus() {
        localMachineSnapshot = localMachineService.refresh()
    }

    func refreshMacSystemPermissions() {
        localMachineSnapshot = localMachineService.refresh()
        Task {
            let snapshot = await Task.detached(priority: .userInitiated) {
                MacSystemPermissionsProbe.snapshot()
            }.value
            macPermissionsSnapshot = snapshot
        }
    }

    func openFullDiskAccessSettings() {
        MacSystemPermissionsProbe.openFullDiskAccessSettings()
    }

    func openApplicationsFolder() {
        MacSystemPermissionsProbe.openApplicationsFolder()
    }

    func requestTerminalAutomationPermission() {
        guard !isRequestingTerminalAutomation else { return }
        isRequestingTerminalAutomation = true
        Task {
            defer { isRequestingTerminalAutomation = false }
            let status = await MacSystemPermissionsProbe.requestTerminalAutomation()
            macPermissionsSnapshot = MacSystemPermissionsSnapshot(
                fullDiskAccess: macPermissionsSnapshot.fullDiskAccess,
                terminalAutomation: status
            )
            if status == .granted {
                showSettingsFeedback("已获得「终端」自动化权限")
            }
        }
    }

    func setLocalMachineEnabled(_ enabled: Bool) {
        Task {
            isUpdatingLocalMachineService = true
            settingsErrorMessage = nil
            let snap: LocalMachineServiceSnapshot
            if enabled {
                snap = await localMachineService.enableLocalMachine()
            } else {
                snap = await localMachineService.disableLocalMachine { [store] in
                    try? await store.requestLocalMachineShutdown(reason: "client_disabled")
                }
            }
            localMachineSnapshot = snap
            isUpdatingLocalMachineService = false
            if enabled && snap.state.isLocalMachineAvailable {
                store.refreshDirectory(includingSessionId: selectedSession?.sessionId)
                showSettingsFeedback("本机后台服务已启用")
            } else if !enabled {
                showSettingsFeedback("已切换为仅远程模式（已保留本地数据）")
            }
        }
    }

    func takeOverExternalCLILocalMachine() {
        Task {
            isUpdatingLocalMachineService = true
            settingsErrorMessage = nil
            let snap = await localMachineService.takeOverExternalCLI { [store] in
                try? await store.requestLocalMachineShutdown(reason: "app_takeover")
            }
            localMachineSnapshot = snap
            isUpdatingLocalMachineService = false
            if case .error(let msg) = snap.state {
                settingsErrorMessage = msg
            } else {
                store.refreshDirectory(includingSessionId: selectedSession?.sessionId)
                showSettingsFeedback("已切换为由 Koto 托管的本机后台服务")
            }
        }
    }

    func toggleCLISymlink() {
        settingsErrorMessage = nil
        do {
            if localMachineSnapshot.cliSymlinkInstalled {
                localMachineSnapshot = try localMachineService.uninstallCLISymlink()
                showSettingsFeedback("已移除 ~/.local/bin/koto-machine 软链")
            } else {
                localMachineSnapshot = try localMachineService.installCLISymlink()
                showSettingsFeedback("已安装命令行软链至 \(localMachineSnapshot.cliSymlinkPath)")
            }
        } catch {
            settingsErrorMessage = error.localizedDescription
        }
    }

    func setShowMenuBarStatusItem(_ enabled: Bool) {
        localMachineService.showMenuBarStatusItem = enabled
        showMenuBarStatusItem = enabled
    }

    func openSystemSettingsLoginItems() {
        localMachineService.openSystemSettingsLoginItems()
    }

    func enrollLocalMachineWithActiveHub() {
        guard store.isHubConnected else {
            settingsErrorMessage = "请先在「Hub 与多机」中连接你的自建 Hub。"
            return
        }
        Task {
            isEnrollingLocalMachine = true
            settingsErrorMessage = nil
            do {
                let hostName = Host.current().localizedName
                let result = try await store.enrollLocalMachineWithActiveHub(
                    deviceName: hostName,
                    force: true
                )
                showSettingsFeedback("本机已一键配对至 Hub")
                store.refreshDirectory(includingSessionId: selectedSession?.sessionId)
            } catch {
                settingsErrorMessage = "本机一键配对失败：\(error.localizedDescription)"
            }
            isEnrollingLocalMachine = false
        }
    }

    func resetLocalMachineData() {
        Task {
            isUpdatingLocalMachineService = true
            settingsErrorMessage = nil
            do {
                let snap = try await localMachineService.resetLocalMachineData { [store] in
                    try? await store.requestLocalMachineShutdown(reason: "user_reset_data")
                }
                localMachineSnapshot = snap
                showSettingsFeedback("已停止本机后台服务并重置本机数据")
            } catch {
                settingsErrorMessage = "重置本机数据失败：\(error.localizedDescription)"
            }
            isUpdatingLocalMachineService = false
        }
    }

    func refreshWorkbench() {
        externalEditorCatalog.refresh()
        store.refreshDirectory(includingSessionId: selectedSession?.sessionId)
        if store.isHubConnected {
            refreshMindWorkbenchState()
        }
        if isDiffSidebarOpen || isProjectInfoPopoverOpen {
            Task {
                await refreshDiffSummary()
            }
        }
        if let projectId = selectedProject?.projectId, store.isProjectWritable(projectId) {
            refreshBranches(forProjectId: projectId)
        }
        if let machineId = activeTargetMachineId, !store.isLocalMachine(machineId) {
            ensureHarnessCatalogLoaded(forMachineId: machineId)
        }
    }

    func selectSession(_ sessionId: String) {
        let previousId = selectedSessionId
        if previousId != sessionId {
            isRenamingTopbarTitle = false
        }
        isMindViewActive = false
        isKanbanFullscreen = false
        selectedSessionId = sessionId
        isComposingNewSession = false
        pendingNewSessionLaunch = nil
        inlineErrorMessage = nil
        resetDiffRequests()
        commitStatusMessage = nil
        commitErrorMessage = nil
        branchSwitchErrorMessage = nil

        if !store.canUseInteractiveTerminal(forSessionId: sessionId) {
            bottomTerminalSessions.remove(sessionId)
        }

        if let machineId = store.sessionsById[sessionId]?.machineId, !store.isLocalMachine(machineId) {
            ensureHarnessCatalogLoaded(forMachineId: machineId)
        }

        Task {
            if let previousId, previousId != sessionId {
                await store.closeSession(previousId)
            }
            do {
                try await store.openSession(sessionId)
            } catch {
                // Offline read-only mode is handled gracefully inside KotoStore.openSession
                inlineErrorMessage = error.localizedDescription
            }
            if isDiffSidebarOpen || isProjectInfoPopoverOpen {
                await refreshDiffSummary()
            }
            if isProjectInfoPopoverOpen,
               let projectId = selectedProject?.projectId,
               store.isProjectWritable(projectId) {
                refreshBranches(forProjectId: projectId)
            }
        }
    }

    // MARK: - Bottom Interactive PTY Terminal Controls

    func toggleWorkbench() {
        guard let id = selectedSession?.sessionId else { return }
        if currentPane?.isVisible == true {
            store.hideSessionFiles(sessionID: id)
        } else {
            store.revealWorkbench(sessionID: id)
        }
    }

    func showWorkbenchTab(_ tab: KotoWorkbenchTab) {
        guard let id = selectedSession?.sessionId else { return }
        if case .terminal(let key) = tab {
            guard canShowTerminalForSelectedSession, terminal(key, in: id) != nil else { return }
        }
        store.showWorkbenchTab(tab, sessionID: id)
    }

    func closeWorkbenchTab(_ tab: KotoWorkbenchTab) {
        guard let id = selectedSession?.sessionId else { return }
        if tab == .diff { resetDiffRequests() }
        if case .terminal(let key) = tab, let controller = terminal(key, in: id) {
            closeTerminal(controller)
        } else {
            store.closeWorkbenchTab(tab, sessionID: id)
        }
    }

    func terminal(_ key: UUID, in sessionID: String) -> KotoTerminalSessionController? {
        terminalControllers[sessionID]?.first { $0.id == key }
    }

    func bottomTerminals(in sessionID: String) -> [KotoTerminalSessionController] {
        terminalControllers[sessionID]?.filter { $0.atBottom } ?? []
    }

    func bottomTerminal(in sessionID: String) -> KotoTerminalSessionController? {
        let terminals = bottomTerminals(in: sessionID)
        return terminals.first { $0.id == bottomSelection[sessionID] } ?? terminals.last
    }

    func selectBottomTerminal(_ controller: KotoTerminalSessionController) {
        maximizedSession = nil
        bottomSelection[controller.sessionId] = controller.id
        bottomTerminalSessions.insert(controller.sessionId)
    }

    func terminals(in sessionID: String) -> [KotoTerminalSessionController] {
        terminalControllers[sessionID] ?? []
    }

    func stageCommand(_ command: String, terminalID: UUID?, sessionID: String) {
        guard selectedSession?.sessionId == sessionID, canShowTerminalForSelectedSession else { return }
        let target: KotoTerminalSessionController?
        if let terminalID {
            target = terminal(terminalID, in: sessionID)
        } else {
            target = createTerminal()
        }
        guard let target else { return }
        if target.atBottom { selectBottomTerminal(target) } else { showWorkbenchTab(.terminal(target.id)) }
        target.commands.stage(command)
    }

    @discardableResult
    func createTerminal(cwd: String? = nil, atBottom: Bool? = nil, action: KotoRunAction? = nil) -> KotoTerminalSessionController? {
        guard let session = selectedSession, canShowTerminalForSelectedSession else { return nil }
        let id = session.sessionId
        let names = Set(terminalControllers[id]?.map(\.name) ?? [])
        var index = 1
        while names.contains("终端 \(index)") { index += 1 }
        let controller = KotoTerminalSessionController(
            sessionId: id, machineId: session.machineId, name: action?.name ?? "终端 \(index)", cwd: action?.directory ?? cwd,
            atBottom: atBottom ?? UserDefaults.standard.bool(forKey: "workbench.terminalAtBottom")
        )
        terminalControllers[id, default: []].append(controller)
        if controller.atBottom {
            selectBottomTerminal(controller)
        } else {
            showWorkbenchTab(.terminal(controller.id))
        }
        // Starting belongs to the instance, independent of the view's task lifetime.
        Task {
            await controller.ensureStarted(store: store)
            // Only a user-created instance can launch an action. Recovery never replays it.
            guard let action, terminal(controller.id, in: id) === controller, controller.status == .running,
                  let pty = controller.ptyId else { return }
            do {
                try await store.sendPtyInput(ptyId: pty, data: action.launchInput, machineId: controller.machineId)
            } catch { showGlobalFeedback("命令发送失败，请检查终端连接", isError: true) }
        }
        return controller
    }

    func moveTerminal(_ controller: KotoTerminalSessionController) {
        let id = controller.sessionId
        guard selectedSession?.sessionId == id, canShowTerminalForSelectedSession else { return }
        controller.atBottom.toggle()
        UserDefaults.standard.set(controller.atBottom, forKey: "workbench.terminalAtBottom")
        if controller.atBottom {
            store.closeWorkbenchTab(.terminal(controller.id), sessionID: id)
            if currentPane?.workbench.order.isEmpty == true { store.hideSessionFiles(sessionID: id) }
            selectBottomTerminal(controller)
        } else {
            updateBottomSelection(in: id)
            showWorkbenchTab(.terminal(controller.id))
        }
    }

    private func updateBottomSelection(in id: String) {
        bottomSelection[id] = bottomTerminal(in: id)?.id
        if bottomSelection[id] == nil { bottomTerminalSessions.remove(id) }
    }

    func collapseTerminal(_ controller: KotoTerminalSessionController) {
        if controller.atBottom {
            bottomTerminalSessions.remove(controller.sessionId)
        } else {
            store.hideSessionFiles(sessionID: controller.sessionId)
        }
    }

    func toggleTerminalDrawer() {
        guard let id = selectedSession?.sessionId, canShowTerminalForSelectedSession else { return }
        if isTerminalDrawerOpen {
            bottomTerminalSessions.remove(id)
        } else if let bottom = bottomTerminal(in: id) {
            selectBottomTerminal(bottom)
        } else if isTerminalVisible {
            store.hideSessionFiles(sessionID: id)
        } else if let controller = terminalControllers[id]?.last {
            if case .terminal(let key) = currentPane?.workbench.selected {
                showWorkbenchTab(.terminal(key))
            } else {
                showWorkbenchTab(.terminal(controller.id))
            }
        } else {
            createTerminal()
        }
    }

    func closeTerminal(_ controller: KotoTerminalSessionController) {
        let id = controller.sessionId
        terminalControllers[id]?.removeAll { $0.id == controller.id }
        if controller.atBottom {
            updateBottomSelection(in: id)
        } else {
            store.closeWorkbenchTab(.terminal(controller.id), sessionID: id)
        }
        controller.dispose(store: store)
    }

    private func releaseTerminals(in id: String) {
        for controller in terminalControllers[id] ?? [] { closeTerminal(controller) }
        terminalControllers[id] = nil
    }

    var restorableTerminalSessions: [String] {
        store.sessionsById.values.compactMap { session in
            let id = session.sessionId
            guard store.canUseInteractiveTerminal(forSessionId: id), store.isSessionWritable(id) else { return nil }
            return id
        }.sorted()
    }

    func restoreTerminals() {
        let recovery = KotoTerminalRecovery()
        for id in restorableTerminalSessions {
            guard let session = store.sessionsById[id] else { continue }
            for record in recovery.records(machineID: session.machineId, sessionID: id) {
                guard terminal(record.id, in: id) == nil else { continue }
                let controller = KotoTerminalSessionController(
                    sessionId: id, machineId: session.machineId, name: record.name,
                    cwd: record.cwd, atBottom: record.atBottom, restoring: record.id
                )
                if record.pendingClose {
                    controller.dispose(store: store)
                    continue
                }
                terminalControllers[id, default: []].append(controller)
                if controller.atBottom {
                    selectBottomTerminal(controller)
                } else {
                    store.showWorkbenchTab(.terminal(controller.id), sessionID: id)
                }
                Task { await controller.ensureStarted(store: store) }
            }
        }
    }

    func releaseSettledTerminals() {
        for id in Array(terminalControllers.keys) {
            if let session = store.sessionsById[id], KotoSessionSidebarGrouper.isSettled(session.status) {
                releaseTerminals(in: id)
            }
        }
    }

    func beginNewSession() {
        let previousId = selectedSessionId
        let previousDraftMachineId = effectiveDraftProjectId.flatMap { store.projectsById[$0]?.machineId }
        isMindViewActive = false
        isKanbanFullscreen = false
        isComposingNewSession = true
        pendingNewSessionLaunch = nil
        inlineErrorMessage = nil
        if draftProjectId == nil || store.projectsById[draftProjectId ?? ""] == nil {
            draftProjectId = store.projects.first?.projectId
        }
        let nextDraftMachineId = effectiveDraftProjectId.flatMap { store.projectsById[$0]?.machineId }
        clearNewSessionDraftAttachmentsIfMachineChanged(
            from: previousDraftMachineId,
            to: nextDraftMachineId
        )
        if let machineId = nextDraftMachineId, !store.isLocalMachine(machineId) {
            ensureHarnessCatalogLoaded(forMachineId: machineId)
        }
        if let previousId {
            Task {
                await store.closeSession(previousId)
            }
        }
    }

    // MARK: - Project Registration (macOS NSOpenPanel)

    func presentRegisterProjectPicker(allowsMultipleSelection: Bool = false) {
        guard !store.isLocalMachineReadOnly else {
            let msg = "本机后台服务离线，无法添加项目文件夹"
            inlineErrorMessage = msg
            settingsErrorMessage = msg
            return
        }

        let panel = NSOpenPanel()
        panel.title = "选择项目文件夹"
        panel.prompt = "添加项目"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = allowsMultipleSelection
        panel.canCreateDirectories = false

        guard panel.runModal() == .OK else {
            return
        }

        let urls = allowsMultipleSelection ? panel.urls : panel.url.map { [$0] } ?? []
        guard !urls.isEmpty else { return }

        Task {
            for url in urls {
                await registerProject(at: url)
            }
        }
    }

    func registerProject(at url: URL) async {
        inlineErrorMessage = nil
        settingsErrorMessage = nil
        do {
            let project = try await store.registerProject(rootPath: url.path)
            selectDraftProject(project.projectId)
            showSettingsFeedback("已添加项目：\(project.name)")
        } catch {
            let msg = "添加项目失败：\(error.localizedDescription)"
            inlineErrorMessage = msg
            settingsErrorMessage = msg
        }
    }

    // MARK: - Prompt & Turn Lifecycle

    var retryingMessageEntryIds: Set<String> = []

    func retryFailedUserMessage(entryId: String) {
        guard let sessionId = selectedSessionId,
              store.isSessionWritable(sessionId),
              !retryingMessageEntryIds.contains(entryId) else { return }

        inlineErrorMessage = nil
        retryingMessageEntryIds.insert(entryId)

        Task {
            defer { retryingMessageEntryIds.remove(entryId) }
            do {
                _ = try await store.retryFailedUserMessage(sessionId: sessionId, entryId: entryId)
            } catch {
                inlineErrorMessage = error.localizedDescription
            }
        }
    }

    func submitComposer() {
        let prompt = currentDraftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let draftKey = composerTarget.draftKey
        let attachments = pendingAttachmentsByDraftKey[draftKey] ?? []
        guard composerGate.canSend, (!prompt.isEmpty || !attachments.isEmpty) else { return }

        let modes = composerCapabilities?.availableModes
        guard KotoStrategyPolicy.supports(activeRuntimeMode, availableModes: modes) else {
            inlineErrorMessage = "当前版本不支持所选权限，请更换后重试"
            return
        }
        inlineErrorMessage = nil

        switch composerTarget {
        case .existingSession(let sessionId):
            isSubmitting = true
            pendingAttachmentsByDraftKey[draftKey] = []
            Task {
                defer { isSubmitting = false }
                do {
                    _ = try await store.sendPrompt(
                        sessionId: sessionId,
                        prompt: prompt,
                        attachments: attachments
                    )
                } catch {
                    if (pendingAttachmentsByDraftKey[draftKey] ?? []).isEmpty {
                        pendingAttachmentsByDraftKey[draftKey] = attachments
                    }
                    inlineErrorMessage = error.localizedDescription
                }
            }

        case .newSession(let projectId):
            guard let projectId else {
                inlineErrorMessage = "请先添加并选择项目"
                return
            }
            let clampedRuntimeMode = KotoStrategyPolicy.clamped(
                draftRuntimeMode,
                ceiling: effectiveMaxRuntimeMode
            )
            var targetWorktreeId: String?
            var targetCreateWorktree: KotoSessionCreateWorktreeSpec?
            var resolvedBranchLabel: String?

            switch draftWorktreeMode {
            case .mainWorkspace:
                resolvedBranchLabel = draftProjectBranches?.currentBranch ?? selectedProject?.defaultBranch
            case .reuseExisting:
                guard let selectedWtId = draftSelectedWorktreeId,
                      let selectedWt = store.worktreesById[selectedWtId],
                      selectedWt.projectId == projectId else {
                    inlineErrorMessage = "请选择要复用的受管 Worktree"
                    return
                }
                targetWorktreeId = selectedWtId
                resolvedBranchLabel = selectedWt.branch
            case .createNew:
                let trimmedBranch = draftWorktreeBranch.trimmingCharacters(in: .whitespacesAndNewlines)
                let trimmedBase = draftWorktreeBaseBranch.trimmingCharacters(in: .whitespacesAndNewlines)
                if draftWorktreeCreateNewBranch {
                    targetCreateWorktree = KotoSessionCreateWorktreeSpec(
                        branch: trimmedBranch.isEmpty ? nil : trimmedBranch,
                        createBranch: true,
                        baseBranch: trimmedBase.isEmpty ? nil : trimmedBase
                    )
                    resolvedBranchLabel = trimmedBranch.isEmpty ? "自动分支 (koto/…)" : trimmedBranch
                } else {
                    guard !trimmedBranch.isEmpty else {
                        inlineErrorMessage = "请选择要检出的已有分支"
                        return
                    }
                    targetCreateWorktree = KotoSessionCreateWorktreeSpec(
                        branch: trimmedBranch,
                        createBranch: false,
                        baseBranch: nil
                    )
                    resolvedBranchLabel = trimmedBranch
                }
            }

            let pickerState = composerModelPicker
            let targetModel = pickerState.activeModelId
            let targetThinking = pickerState.showsThinkingPicker ? pickerState.activeThinkingLevel : nil
            let previewTitle = Self.deriveOptimisticSessionTitle(prompt: prompt, attachments: attachments)

            draftModel = targetModel
            draftThinkingLevel = targetThinking
            draftRuntimeMode = clampedRuntimeMode
            persistDraftPreferences()

            store.setComposerDraft("", for: draftKey)
            pendingAttachmentsByDraftKey[draftKey] = []
            draftWorktreeBranch = ""

            let launch = PendingNewSessionLaunch(
                id: UUID(),
                projectId: projectId,
                harnessId: draftHarnessId,
                title: previewTitle,
                prompt: prompt,
                attachments: attachments,
                runtimeMode: clampedRuntimeMode,
                modelId: targetModel,
                thinkingLevel: targetThinking,
                worktreeMode: draftWorktreeMode,
                worktreeId: targetWorktreeId,
                createWorktree: targetCreateWorktree,
                branchLabel: resolvedBranchLabel,
                phase: .starting
            )

            // Transition immediately into the conversation canvas while Harness starts asynchronously.
            pendingNewSessionLaunch = launch
            selectedSessionId = nil
            isComposingNewSession = false

            executePendingNewSessionLaunch(launch)
        }
    }

    func retryPendingNewSessionLaunch() {
        guard var pending = pendingNewSessionLaunch else { return }
        pending.phase = .starting
        pendingNewSessionLaunch = pending
        inlineErrorMessage = nil
        executePendingNewSessionLaunch(pending)
    }

    func restorePendingLaunchToDraft() {
        guard let pending = pendingNewSessionLaunch else { return }
        let draftKey = KotoComposerTarget.newSession(projectId: pending.projectId).draftKey
        draftProjectId = pending.projectId
        draftHarnessId = pending.harnessId
        draftModel = pending.modelId
        draftThinkingLevel = pending.thinkingLevel
        draftRuntimeMode = pending.runtimeMode
        store.setComposerDraft(pending.prompt, for: draftKey)
        pendingAttachmentsByDraftKey[draftKey] = pending.attachments
        pendingNewSessionLaunch = nil
        selectedSessionId = nil
        isComposingNewSession = true
        inlineErrorMessage = nil
    }

    private func executePendingNewSessionLaunch(_ launch: PendingNewSessionLaunch) {
        Task {
            do {
                let session = try await store.createSession(
                    projectId: launch.projectId,
                    harnessId: launch.harnessId,
                    title: nil,
                    runtimeMode: launch.runtimeMode,
                    interactionMode: .default,
                    model: launch.modelId,
                    thinkingLevel: launch.thinkingLevel,
                    worktreeId: launch.worktreeId,
                    createWorktree: launch.createWorktree,
                    prompt: launch.prompt,
                    attachments: launch.attachments
                )

                // Preload initial snapshot so swapping from optimistic launch to live stream has zero flash.
                var openError: Error?
                do {
                    try await store.openSession(session.sessionId)
                } catch {
                    openError = error
                }

                guard pendingNewSessionLaunch?.id == launch.id else {
                    return
                }
                selectedSessionId = session.sessionId
                pendingNewSessionLaunch = nil
                if let openError {
                    inlineErrorMessage = openError.localizedDescription
                }
            } catch {
                guard pendingNewSessionLaunch?.id == launch.id else {
                    return
                }
                pendingNewSessionLaunch?.phase = .failed(error.localizedDescription)
            }
        }
    }

    private static func deriveOptimisticSessionTitle(
        prompt: String,
        attachments: [KotoAttachmentMetadata]
    ) -> String {
        let firstLine = prompt
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty }) ?? ""
        if !firstLine.isEmpty {
            if firstLine.count > 36 {
                return String(firstLine.prefix(36)) + "…"
            }
            return firstLine
        }
        if let filename = attachments.first?.filename, !filename.isEmpty {
            return filename
        }
        return "新会话"
    }

    // MARK: - Composer Attachments (File Picker, Paste Screenshot, >32 KiB Text Auto-Convert)

    func chooseAttachmentsFromPanel() {
        guard !isActiveTargetReadOnly else {
            inlineErrorMessage = "目标设备离线，暂不可上传附件"
            return
        }
        let remaining = KotoAttachmentLimits.maxPerMessage - currentPendingAttachments.count
        guard remaining > 0 else {
            inlineErrorMessage = "单条消息最多附加 \(KotoAttachmentLimits.maxPerMessage) 个附件"
            return
        }

        let panel = NSOpenPanel()
        panel.title = "选择要附加的文件"
        panel.message = "单个文件不超过 10 MiB，单条消息最多 5 个附件"
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true

        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }
        addAttachmentFiles(urls: panel.urls)
    }

    func addAttachmentFiles(urls: [URL]) {
        guard !isActiveTargetReadOnly else {
            inlineErrorMessage = "\(activeTargetOfflineSubject)，暂不可上传附件"
            return
        }
        inlineErrorMessage = nil
        let targetKey = composerTarget.draftKey
        var projectedCount = (pendingAttachmentsByDraftKey[targetKey] ?? []).count
        var batchErrors: [String] = []

        for url in urls {
            if projectedCount >= KotoAttachmentLimits.maxPerMessage {
                batchErrors.append("单条消息最多附加 \(KotoAttachmentLimits.maxPerMessage) 个附件，已忽略超出文件")
                break
            }
            do {
                let data = try Data(contentsOf: url)
                if let validationError = KotoAttachmentComposerPolicy.validateAddition(
                    currentCount: projectedCount,
                    byteSize: data.count
                ) {
                    batchErrors.append("\(url.lastPathComponent)：\(validationError)")
                    continue
                }
                let mimeType = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                projectedCount += 1
                uploadAndAttach(
                    data: data,
                    filename: url.lastPathComponent,
                    mimeType: mimeType,
                    source: .upload,
                    draftKey: targetKey,
                    clearExistingError: false
                )
            } catch {
                batchErrors.append("无法读取文件 \(url.lastPathComponent)：\(error.localizedDescription)")
            }
        }

        if !batchErrors.isEmpty {
            inlineErrorMessage = batchErrors.joined(separator: "；")
        }
    }

    /// Intercepts clipboard paste in the composer:
    /// - Image/screenshot for a remote session -> uploads as `image/png` attachment (`paste_image`).
    /// - Plain text `> 32 KiB` -> automatically converts to `text/plain` attachment (`paste_text`).
    /// Returns `true` if handled as an attachment, `false` to allow normal text paste.
    @discardableResult
    func handlePasteFromClipboard(allowImageUpload: Bool) -> Bool {
        let pb = NSPasteboard.general

        // 1. Check for pasted image/screenshot (only when there are no file URLs or plain small text taking precedence)
        if allowImageUpload, let pngData = Self.extractPNGData(from: pb) {
            validateAndUploadAttachment(
                data: pngData,
                filename: KotoAttachmentComposerPolicy.makePastedImageFilename(),
                mimeType: "image/png",
                source: .pasteImage,
                readOnlyMessage: "\(activeTargetOfflineSubject)，暂不可粘贴图片附件"
            )
            return true
        }

        // 2. Check for pasted plain text > 32 KiB -> auto-convert to text/plain attachment
        if let pastedString = pb.string(forType: .string),
           KotoAttachmentComposerPolicy.shouldConvertPastedTextToAttachment(pastedString) {
            validateAndUploadAttachment(
                data: Data(pastedString.utf8),
                filename: KotoAttachmentComposerPolicy.makePastedTextFilename(),
                mimeType: "text/plain",
                source: .pasteText,
                readOnlyMessage: "\(activeTargetOfflineSubject)，超长文本（> 32 KiB）暂不可转为附件上传"
            )
            return true
        }

        return false
    }

    /// Safety net for Edit -> Paste or context-menu paste of > 32 KiB text directly into TextField.
    func handleDraftTextChange(_ newValue: String) {
        let oldValue = currentDraftText
        let deltaBytes = newValue.utf8.count - oldValue.utf8.count
        if deltaBytes > KotoAttachmentLimits.pasteTextThresholdBytes {
            let pastedText: String
            if let pbStr = NSPasteboard.general.string(forType: .string),
               KotoAttachmentComposerPolicy.shouldConvertPastedTextToAttachment(pbStr) {
                pastedText = pbStr
            } else {
                pastedText = newValue
            }
            validateAndUploadAttachment(
                data: Data(pastedText.utf8),
                filename: KotoAttachmentComposerPolicy.makePastedTextFilename(),
                mimeType: "text/plain",
                source: .pasteText,
                readOnlyMessage: "\(activeTargetOfflineSubject)，超长文本（> 32 KiB）暂不可转为附件上传"
            )
            // Keep prior draft text intact instead of flooding the TextField
            return
        }
        currentDraftText = newValue
    }

    func removePendingAttachment(_ attachmentId: String) {
        let key = composerTarget.draftKey
        var list = pendingAttachmentsByDraftKey[key] ?? []
        list.removeAll { $0.attachmentId == attachmentId }
        pendingAttachmentsByDraftKey[key] = list
    }

    private func validateAndUploadAttachment(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource,
        readOnlyMessage: String
    ) {
        guard !isActiveTargetReadOnly else {
            inlineErrorMessage = readOnlyMessage
            return
        }
        let targetKey = composerTarget.draftKey
        let count = (pendingAttachmentsByDraftKey[targetKey] ?? []).count
        if let validationError = KotoAttachmentComposerPolicy.validateAddition(
            currentCount: count,
            byteSize: data.count
        ) {
            inlineErrorMessage = validationError
            return
        }
        uploadAndAttach(
            data: data,
            filename: filename,
            mimeType: mimeType,
            source: source,
            draftKey: targetKey
        )
    }

    private func uploadAndAttach(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource,
        draftKey: String,
        clearExistingError: Bool = true
    ) {
        if clearExistingError {
            inlineErrorMessage = nil
        }
        pendingUploadCount += 1
        let target = activeAttachmentTarget

        Task {
            defer { pendingUploadCount = max(0, pendingUploadCount - 1) }
            do {
                let metadata = try await store.uploadAttachment(
                    data: data,
                    filename: filename,
                    mimeType: mimeType,
                    source: source,
                    target: target
                )
                attachmentDataCacheById[metadata.attachmentId] = data
                if draftKey == Self.newSessionDraftKey && activeAttachmentTarget != target {
                    // User switched the draft Project to a different Machine while this upload was in flight.
                    // Discard from the shared new-session draft key so cross-Machine attachmentIds are never mixed.
                    return
                }
                var list = pendingAttachmentsByDraftKey[draftKey] ?? []
                if list.count < KotoAttachmentLimits.maxPerMessage {
                    list.append(metadata)
                    pendingAttachmentsByDraftKey[draftKey] = list
                }
            } catch {
                inlineErrorMessage = "上传附件 \(filename) 失败：\(error.localizedDescription)"
            }
        }
    }

    func clearAttachmentLoadFailures() {
        attachmentLoadFailuresById.removeAll()
    }

    func loadAttachmentDataIfNeeded(for attachment: KotoAttachmentMetadata) {
        let id = attachment.attachmentId
        if attachment.status == .expired || attachmentExpiredIds.contains(id) {
            attachmentExpiredIds.insert(id)
            attachmentLoadFailuresById.removeValue(forKey: id)
            return
        }
        if attachmentDataCacheById[id] != nil || loadingAttachmentIds.contains(id) {
            return
        }
        attachmentLoadFailuresById.removeValue(forKey: id)
        loadingAttachmentIds.insert(id)
        let target = activeAttachmentTarget
        Task {
            defer { loadingAttachmentIds.remove(id) }
            do {
                let result = try await store.fetchAttachmentData(for: attachment, target: target)
                switch result {
                case .available(let data, _):
                    attachmentDataCacheById[id] = data
                    attachmentLoadFailuresById.removeValue(forKey: id)
                case .expired:
                    attachmentExpiredIds.insert(id)
                    attachmentDataCacheById.removeValue(forKey: id)
                    attachmentLoadFailuresById.removeValue(forKey: id)
                case .notFound:
                    attachmentExpiredIds.insert(id)
                    attachmentLoadFailuresById.removeValue(forKey: id)
                }
            } catch {
                if case KotoCoreError.readOnlyDisconnected = error {
                    attachmentLoadFailuresById[id] = "设备离线，未缓存的预览暂不可用"
                } else {
                    attachmentLoadFailuresById[id] = "预览加载失败：\(error.localizedDescription)"
                }
            }
        }
    }

    func savePastedScreenshotReference(_ png: Data) -> String? {
        do {
            let fileManager = FileManager.default
            let support = try fileManager.url(
                for: .applicationSupportDirectory, in: .userDomainMask,
                appropriateFor: nil, create: true
            )
            let directory = support.appendingPathComponent("Koto/PastedImages", isDirectory: true)
                .appendingPathComponent(UUID().uuidString, isDirectory: true)
            try fileManager.createDirectory(
                at: directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            let file = directory.appendingPathComponent(KotoAttachmentComposerPolicy.makePastedImageFilename())
            try png.write(to: file, options: .atomic)
            return KotoInlineChipDocument.finderReference(for: file, local: true, root: nil, isDirectory: false)
        } catch {
            inlineErrorMessage = "无法保存粘贴的截图，请检查本机存储空间和权限。"
            return nil
        }
    }

    static func extractPNGData(from pasteboard: NSPasteboard) -> Data? {
        if let png = pasteboard.data(forType: .png), !png.isEmpty {
            return png
        }
        guard let image = NSImage(pasteboard: pasteboard),
              let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff) else { return nil }
        return rep.representation(using: .png, properties: [:])
    }

    func cancelActiveTurn() {
        guard let session = selectedSession, store.isSessionWritable(session.sessionId) else { return }
        inlineErrorMessage = nil
        Task {
            do {
                _ = try await store.cancelTurn(
                    sessionId: session.sessionId,
                    turnId: activeSessionDetail?.activeTurn?.turnId ?? session.activeTurnId
                )
            } catch {
                inlineErrorMessage = "中断回合失败：\(error.localizedDescription)"
            }
        }
    }

    func updateStrategy(
        runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil
    ) {
        let ceiling = effectiveMaxRuntimeMode
        if let runtimeMode, !KotoStrategyPolicy.isAllowed(runtimeMode, ceiling: ceiling) {
            return
        }

        if let session = selectedSession {
            guard store.isSessionWritable(session.sessionId) else { return }
            let targetRuntime = runtimeMode ?? session.runtimeMode
            let targetInteraction = interactionMode ?? session.interactionMode
            let targetModel = model ?? session.model
            let targetThinking = thinkingLevel ?? session.thinkingLevel
            guard targetRuntime != session.runtimeMode
                || targetInteraction != session.interactionMode
                || targetModel != session.model
                || targetThinking != session.thinkingLevel else {
                return
            }
            inlineErrorMessage = nil
            let save = store.stageStrategy(
                sessionId: session.sessionId, runtimeMode: runtimeMode, interactionMode: interactionMode,
                model: model, thinkingLevel: thinkingLevel
            )
            Task {
                do {
                    try await save.value
                } catch {
                    if selectedSessionId == session.sessionId {
                        inlineErrorMessage = "会话设置未保存，请重试"
                    }
                }
            }
        } else {
            if let runtimeMode {
                draftRuntimeMode = KotoStrategyPolicy.clamped(runtimeMode, ceiling: ceiling)
                if let encoded = Self.encodeEnum(draftRuntimeMode) {
                    UserDefaults.standard.set(encoded, forKey: Self.lastDraftRuntimeModeKey)
                }
            }
            if let model {
                draftModel = model
                UserDefaults.standard.set(model, forKey: Self.lastDraftModelKey)
            }
            if let thinkingLevel {
                draftThinkingLevel = thinkingLevel
                UserDefaults.standard.set(thinkingLevel, forKey: Self.lastDraftThinkingLevelKey)
            }
        }
    }

    func syncDraftHarnessDefaultsIfNeeded() {
        let entries = activeHarnessCatalogEntries
        guard !entries.isEmpty else { return }
        let ordered = KotoHarnessSettingsPresentation.orderedEntries(from: entries)
        let currentEntry = ordered.first(where: { $0.harnessId == draftHarnessId })
        if currentEntry == nil || !(currentEntry!.enabled && currentEntry!.status == .ready) {
            let preferred = KotoComposerModelPickerPresentation.preferredReadyHarnessId(
                in: ordered,
                fallback: draftHarnessId
            )
            if preferred != draftHarnessId {
                draftHarnessId = preferred
                draftModel = nil
                draftThinkingLevel = nil
            }
        }
        if let activeEntry = ordered.first(where: { $0.harnessId == draftHarnessId }) {
            let validModelIds = Set(activeEntry.models.map(\.id))
            if let currentModel = draftModel, !validModelIds.isEmpty, !validModelIds.contains(currentModel) {
                draftModel = KotoHarnessModelSelectionPolicy.effectiveModelId(for: activeEntry)
            } else if draftModel == nil {
                draftModel = KotoHarnessModelSelectionPolicy.effectiveModelId(for: activeEntry)
            }
            let draftPicker = KotoComposerModelPickerPresentation.buildForNewSession(
                catalogEntries: entries,
                selectedHarnessId: draftHarnessId,
                selectedModelId: draftModel,
                selectedThinkingLevel: draftThinkingLevel
            )
            if draftPicker.showsThinkingPicker {
                if let resolved = draftPicker.activeThinkingLevel {
                    draftThinkingLevel = resolved
                }
            } else {
                draftThinkingLevel = nil
            }
        }
    }

    func selectComposerModel(_ modelId: String, harnessId: KotoHarnessId? = nil) {
        let entries = activeHarnessCatalogEntries
        if let session = selectedSession {
            // Existing session is locked to its own Harness (ADR-0004)
            let activeEntry = entries.first(where: { $0.harnessId == session.harnessId })
            let targetModel = activeEntry?.models.first(where: { $0.id == modelId })
            let nextThinking = KotoComposerModelPickerPresentation.resolveThinkingLevel(
                preferred: session.thinkingLevel,
                options: targetModel?.supportedThinkingLevels ?? [],
                fallback: targetModel?.defaultThinkingLevel
            )
            updateStrategy(model: modelId, thinkingLevel: nextThinking)
            return
        }

        let targetHarness = harnessId ?? draftHarnessId
        let targetEntry = entries.first(where: { $0.harnessId == targetHarness })
        if let targetEntry, !(targetEntry.enabled && targetEntry.status == .ready) {
            return
        }

        draftHarnessId = targetHarness
        draftModel = modelId
        let targetModel = targetEntry?.models.first(where: { $0.id == modelId })
        draftThinkingLevel = KotoComposerModelPickerPresentation.resolveThinkingLevel(
            preferred: draftThinkingLevel,
            options: targetModel?.supportedThinkingLevels ?? [],
            fallback: targetModel?.defaultThinkingLevel
        )
        persistDraftPreferences()
    }

    func selectComposerHarnessDefault(_ harnessId: KotoHarnessId) {
        guard selectedSession == nil else { return }
        let entries = activeHarnessCatalogEntries
        guard let entry = entries.first(where: { $0.harnessId == harnessId }),
              entry.enabled && entry.status == .ready else {
            return
        }
        draftHarnessId = harnessId
        draftModel = KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)
        draftThinkingLevel = KotoHarnessModelSelectionPolicy.effectiveThinkingLevel(for: entry)
        persistDraftPreferences()
    }

    func selectComposerThinkingLevel(_ level: String) {
        if selectedSession != nil {
            updateStrategy(thinkingLevel: level)
        } else {
            draftThinkingLevel = level
            UserDefaults.standard.set(level, forKey: Self.lastDraftThinkingLevelKey)
        }
    }

    private func persistDraftPreferences() {
        if let projectId = effectiveDraftProjectId, !projectId.isEmpty {
            UserDefaults.standard.set(projectId, forKey: Self.lastDraftProjectIdKey)
        }
        if let encodedHarness = Self.encodeEnum(draftHarnessId) {
            UserDefaults.standard.set(encodedHarness, forKey: Self.lastDraftHarnessIdKey)
        }
        if let model = draftModel, !model.isEmpty {
            UserDefaults.standard.set(model, forKey: Self.lastDraftModelKey)
        } else {
            UserDefaults.standard.removeObject(forKey: Self.lastDraftModelKey)
        }
        if let thinkingLevel = draftThinkingLevel, !thinkingLevel.isEmpty {
            UserDefaults.standard.set(thinkingLevel, forKey: Self.lastDraftThinkingLevelKey)
        } else {
            UserDefaults.standard.removeObject(forKey: Self.lastDraftThinkingLevelKey)
        }
        if let encodedRuntime = Self.encodeEnum(draftRuntimeMode) {
            UserDefaults.standard.set(encodedRuntime, forKey: Self.lastDraftRuntimeModeKey)
        }
    }

    private static func encodeEnum<T: Encodable>(_ value: T) -> String? {
        guard let data = try? JSONEncoder().encode(value) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func decodeEnum<T: Decodable>(_ raw: String) -> T? {
        guard let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    func respondToRuntimeRequest(
        _ request: KotoRuntimeRequest,
        decision: KotoRuntimeRequestDecision,
        optionId: String? = nil,
        responsePayload: [String: KotoJSONValue]? = nil
    ) {
        guard store.isSessionWritable(request.sessionId), !inFlightRuntimeRequestIds.contains(request.requestId) else { return }
        inlineErrorMessage = nil
        inFlightRuntimeRequestIds.insert(request.requestId)
        Task {
            defer { inFlightRuntimeRequestIds.remove(request.requestId) }
            do {
                try await store.respondToRuntimeRequest(
                    sessionId: request.sessionId,
                    requestId: request.requestId,
                    decision: decision,
                    selectedOptionId: optionId,
                    responsePayload: responsePayload
                )
            } catch {
                inlineErrorMessage = "处理审批请求失败：\(error.localizedDescription)"
            }
        }
    }

    func dismissTransientNotice() {
        store.clearNotice()
    }

    func showGlobalFeedback(_ message: String, isError: Bool = false) {
        let feedback = GlobalWorkbenchFeedback(id: UUID(), message: message, isError: isError)
        globalTransientFeedback = feedback
        globalFeedbackDismissTask?.cancel()
        globalFeedbackDismissTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            if self?.globalTransientFeedback?.id == feedback.id {
                self?.globalTransientFeedback = nil
            }
        }
    }

    func dismissGlobalFeedback() {
        globalFeedbackDismissTask?.cancel()
        globalFeedbackDismissTask = nil
        globalTransientFeedback = nil
    }

    // MARK: - Coding Session Lifecycle (Settled, Reopen, Rename, Delete, Clipboard)

    func canSettle(_ session: KotoCodingSession) -> Bool {
        guard store.isSessionWritable(session.sessionId) else { return false }
        guard !KotoSessionSidebarGrouper.isSettled(session.status) else { return false }
        if session.status == .running || session.status == .awaitingApproval {
            return false
        }
        if session.activeTurnId != nil || session.queuedTurnCount > 0 || session.pendingRuntimeRequestCount > 0 {
            return false
        }
        return true
    }

    func settleSession(_ session: KotoCodingSession) {
        guard store.isSessionWritable(session.sessionId), !inFlightLifecycleSessionIds.contains(session.sessionId) else { return }
        inlineErrorMessage = nil
        inFlightLifecycleSessionIds.insert(session.sessionId)
        let sessionId = session.sessionId
        let displayTitle = session.title.isEmpty ? "未命名会话" : session.title

        Task {
            defer { inFlightLifecycleSessionIds.remove(sessionId) }
            do {
                _ = try await store.settleSession(sessionId: sessionId)
                releaseTerminals(in: sessionId)
                showSettledUndoToast(sessionId: sessionId, title: displayTitle)
            } catch {
                inlineErrorMessage = "标记完成失败：\(error.localizedDescription)"
            }
        }
    }

    func reopenSession(_ sessionId: String) {
        guard store.isSessionWritable(sessionId), !inFlightLifecycleSessionIds.contains(sessionId) else { return }
        inlineErrorMessage = nil
        inFlightLifecycleSessionIds.insert(sessionId)

        Task {
            defer { inFlightLifecycleSessionIds.remove(sessionId) }
            do {
                _ = try await store.reopenSession(sessionId: sessionId)
                if settledUndoToast?.sessionId == sessionId {
                    dismissSettledUndoToast()
                }
            } catch {
                inlineErrorMessage = "重新打开会话失败：\(error.localizedDescription)"
            }
        }
    }

    func undoLastSettle() {
        guard let toast = settledUndoToast else { return }
        dismissSettledUndoToast()
        reopenSession(toast.sessionId)
    }

    func dismissSettledUndoToast() {
        settledUndoDismissTask?.cancel()
        settledUndoDismissTask = nil
        settledUndoToast = nil
    }

    private func showSettledUndoToast(sessionId: String, title: String) {
        settledUndoDismissTask?.cancel()
        let toast = SettledUndoToast(id: UUID(), sessionId: sessionId, sessionTitle: title)
        settledUndoToast = toast
        settledUndoDismissTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard let self, !Task.isCancelled else { return }
            if self.settledUndoToast?.id == toast.id {
                self.settledUndoToast = nil
                self.settledUndoDismissTask = nil
            }
        }
    }

    func beginSidebarRename(for session: KotoCodingSession) {
        guard store.isSessionWritable(session.sessionId) else { return }
        isRenamingTopbarTitle = false
        renamingSidebarSessionId = session.sessionId
        renameDraftTitle = session.title
    }

    func beginTopbarRename() {
        guard let session = selectedSession, store.isSessionWritable(session.sessionId) else { return }
        renamingSidebarSessionId = nil
        isRenamingTopbarTitle = true
        renameDraftTitle = session.title
    }

    func cancelRename() {
        renamingSidebarSessionId = nil
        isRenamingTopbarTitle = false
        renameDraftTitle = ""
    }

    func commitRename(forSessionId sessionId: String) {
        let trimmed = renameDraftTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let currentTitle = store.sessionsById[sessionId]?.title
        cancelRename()

        guard store.isSessionWritable(sessionId), !trimmed.isEmpty, trimmed != currentTitle, !isSubmittingRename else {
            return
        }

        inlineErrorMessage = nil
        isSubmittingRename = true
        Task {
            defer { isSubmittingRename = false }
            do {
                _ = try await store.renameSession(sessionId: sessionId, title: trimmed)
            } catch {
                inlineErrorMessage = "重命名会话失败：\(error.localizedDescription)"
            }
        }
    }

    func requestDeleteSession(_ session: KotoCodingSession) {
        guard store.isSessionWritable(session.sessionId) else { return }
        let detail = store.sessionDetailsById[session.sessionId]
        let isRunningOrPending = session.status == .running
            || session.status == .awaitingApproval
            || session.activeTurnId != nil
            || session.pendingRuntimeRequestCount > 0
            || detail?.activeTurn != nil
            || !(detail?.pendingRuntimeRequests.isEmpty ?? true)
        let exclusiveWt = store.exclusiveWorktree(forSessionId: session.sessionId)

        deleteShouldRemoveWorktree = false
        pendingSessionDeletion = PendingSessionDeletion(
            sessionId: session.sessionId,
            title: session.title.isEmpty ? "未命名会话" : session.title,
            isRunningOrPendingApproval: isRunningOrPending,
            exclusiveWorktree: exclusiveWt
        )
    }

    func cancelDeleteSession() {
        pendingSessionDeletion = nil
        deleteShouldRemoveWorktree = false
    }

    func confirmDeleteSession() {
        guard let pending = pendingSessionDeletion else { return }
        let shouldRemoveWt = pending.exclusiveWorktree != nil && deleteShouldRemoveWorktree
        executeDeleteSession(
            sessionId: pending.sessionId,
            removeWorktree: shouldRemoveWt,
            forceRemoveWorktree: false
        )
    }

    func confirmForceDeleteWithDirtyWorktree() {
        guard let dirty = pendingDirtyWorktreeSessionDelete else { return }
        executeDeleteSession(
            sessionId: dirty.sessionId,
            removeWorktree: true,
            forceRemoveWorktree: true
        )
    }

    private func executeDeleteSession(
        sessionId: String,
        removeWorktree: Bool,
        forceRemoveWorktree: Bool
    ) {
        guard store.isSessionWritable(sessionId), !isDeletingSession else { return }
        inlineErrorMessage = nil
        isDeletingSession = true

        Task {
            defer { isDeletingSession = false }
            do {
                _ = try await store.deleteSession(
                    sessionId: sessionId,
                    removeWorktree: removeWorktree,
                    forceRemoveWorktree: forceRemoveWorktree
                )
                pendingSessionDeletion = nil
                pendingDirtyWorktreeSessionDelete = nil
                deleteShouldRemoveWorktree = false
                pendingAttachmentsByDraftKey.removeValue(forKey: sessionId)
                bottomTerminalSessions.remove(sessionId)
                if renamingSidebarSessionId == sessionId {
                    cancelRename()
                }
                if settledUndoToast?.sessionId == sessionId {
                    dismissSettledUndoToast()
                }
                releaseTerminals(in: sessionId)
                if selectedSessionId == sessionId {
                    isRenamingTopbarTitle = false
                    if let nextActive = store.sessions.first(where: { !KotoSessionSidebarGrouper.isSettled($0.status) })
                        ?? store.sessions.first {
                        selectSession(nextActive.sessionId)
                    } else {
                        selectedSessionId = nil
                        isComposingNewSession = true
                    }
                }
            } catch {
                if !forceRemoveWorktree, let dirtyConflict = WorktreeDirtyConflict.extract(from: error) {
                    pendingSessionDeletion = nil
                    pendingDirtyWorktreeSessionDelete = PendingDirtyWorktreeSessionDelete(
                        sessionId: sessionId,
                        conflict: dirtyConflict
                    )
                } else {
                    pendingSessionDeletion = nil
                    pendingDirtyWorktreeSessionDelete = nil
                    inlineErrorMessage = "永久删除会话失败：\(error.localizedDescription)"
                }
            }
        }
    }

    func copyToPasteboard(_ value: String) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(value, forType: .string)
    }

    // MARK: - Git Branches & Managed Worktree Lifecycle

    private static let newSessionDraftKey = KotoComposerTarget.newSession(projectId: nil).draftKey

    private func clearNewSessionDraftAttachmentsIfMachineChanged(
        from previousMachineId: String?,
        to nextMachineId: String?
    ) {
        if previousMachineId != nextMachineId {
            pendingAttachmentsByDraftKey.removeValue(forKey: Self.newSessionDraftKey)
        }
    }

    func selectDraftProject(_ projectId: String) {
        guard draftProjectId != projectId else { return }
        let previousMachineId = effectiveDraftProjectId.flatMap { store.projectsById[$0]?.machineId }
        let nextMachineId = store.projectsById[projectId]?.machineId
        draftProjectId = projectId
        clearNewSessionDraftAttachmentsIfMachineChanged(
            from: previousMachineId,
            to: nextMachineId
        )
        UserDefaults.standard.set(projectId, forKey: Self.lastDraftProjectIdKey)
        draftSelectedWorktreeId = nil
        draftWorktreeBaseBranch = ""
        if !draftWorktreeCreateNewBranch {
            draftWorktreeBranch = ""
        }
        if let machineId = nextMachineId, !store.isLocalMachine(machineId) {
            ensureHarnessCatalogLoaded(forMachineId: machineId)
        }
        syncDraftHarnessDefaultsIfNeeded()
        Task {
            await loadGitContextForDraftProject()
        }
    }

    func ensureHarnessCatalogLoaded(forMachineId machineId: String) {
        guard store.isMachineWritable(machineId),
              store.harnessCatalog(forMachineId: machineId) == nil,
              !loadingRemoteCatalogMachineIds.contains(machineId) else {
            return
        }
        loadingRemoteCatalogMachineIds.insert(machineId)
        Task {
            defer { loadingRemoteCatalogMachineIds.remove(machineId) }
            if (try? await store.fetchHarnessCatalog(machineId: machineId)) != nil {
                if activeTargetMachineId == machineId {
                    syncDraftHarnessDefaultsIfNeeded()
                }
                if isHandoffSheetPresented,
                   effectiveHandoffTargetMachineId == machineId,
                   let source = handoffSourceSession {
                    selectDefaultHandoffHarness(forSource: source, targetMachineId: machineId)
                }
            }
        }
    }

    func selectDraftWorktreeMode(_ mode: DraftWorktreeMode) {
        draftWorktreeMode = mode
        if mode == .reuseExisting {
            let selected = draftSelectedWorktreeId.flatMap { store.worktreesById[$0] }
            if selected == nil || selected?.projectId != effectiveDraftProjectId {
                draftSelectedWorktreeId = draftProjectWorktrees.first?.worktreeId
            }
        }
    }

    func setDraftWorktreeCreateNewBranch(_ createNew: Bool) {
        draftWorktreeCreateNewBranch = createNew
        if !createNew {
            let localBranches = (draftProjectBranches?.branches ?? []).filter { !$0.isRemote }
            let matchesLocal = localBranches.contains { $0.name == draftWorktreeBranch }
            if draftWorktreeBranch.isEmpty || !matchesLocal {
                draftWorktreeBranch = localBranches.first(where: { $0.worktreePath == nil })?.name ?? ""
            }
        }
    }

    func loadGitContextForDraftProject() async {
        guard let projectId = effectiveDraftProjectId, store.isProjectWritable(projectId) else { return }
        isLoadingBranches = true
        defer { isLoadingBranches = false }
        do {
            let branchResult = try await store.listProjectBranches(projectId: projectId)
            branchesByProjectId[projectId] = branchResult
            guard effectiveDraftProjectId == projectId else { return }

            if !branchResult.isGitRepository {
                draftWorktreeMode = .mainWorkspace
                draftWorktreeBaseBranch = ""
                draftSelectedWorktreeId = nil
            } else {
                let localBranches = branchResult.branches.filter { !$0.isRemote }
                let localBranchNames = Set(localBranches.map(\.name))
                if draftWorktreeBaseBranch.isEmpty || !localBranchNames.contains(draftWorktreeBaseBranch) {
                    draftWorktreeBaseBranch = branchResult.defaultBranch ?? branchResult.currentBranch ?? ""
                }
                if !draftWorktreeCreateNewBranch,
                   !draftWorktreeBranch.isEmpty,
                   !localBranchNames.contains(draftWorktreeBranch) {
                    draftWorktreeBranch = localBranches.first(where: { $0.worktreePath == nil })?.name ?? ""
                }
            }
            _ = try? await store.refreshWorktrees(projectId: projectId, includeDirtyStatus: true)
            guard effectiveDraftProjectId == projectId else { return }

            let selectedWorktree = draftSelectedWorktreeId.flatMap { store.worktreesById[$0] }
            if selectedWorktree == nil || selectedWorktree?.projectId != projectId {
                draftSelectedWorktreeId = draftWorktreeMode == .reuseExisting
                    ? store.worktrees(forProjectId: projectId).first?.worktreeId
                    : nil
            }
        } catch {
            // Keep existing cached branch metadata if query fails
        }
    }

    func requestRemoveWorktree(_ worktreeId: String, force: Bool = false) {
        let targetMachineId = store.worktreesById[worktreeId]?.machineId
        let writable = targetMachineId.map { store.isMachineWritable($0) } ?? !store.isLocalMachineReadOnly
        guard writable, !isRemovingWorktree else { return }
        inlineErrorMessage = nil
        isRemovingWorktree = true
        Task {
            defer { isRemovingWorktree = false }
            do {
                _ = try await store.removeWorktree(worktreeId: worktreeId, force: force)
                pendingDirtyWorktreeConflict = nil
                if draftSelectedWorktreeId == worktreeId {
                    draftSelectedWorktreeId = draftProjectWorktrees.first?.worktreeId
                }
            } catch {
                if !force, let dirtyConflict = WorktreeDirtyConflict.extract(from: error) {
                    pendingDirtyWorktreeConflict = dirtyConflict
                } else {
                    inlineErrorMessage = "回收 Worktree 失败：\(error.localizedDescription)"
                }
            }
        }
    }

    // MARK: - Cross-Machine & Cross-Harness Handoff

    func canHandoffSession(_ session: KotoCodingSession) -> Bool {
        if store.isSessionWritable(session.sessionId) {
            return true
        }
        // Even if the source Machine is offline, cross-Machine Handoff is allowed whenever Hub is
        // connected and at least one online target Machine with a Project exists.
        if store.isHubConnected {
            return store.projects.contains { store.isProjectWritable($0.projectId) }
        }
        return false
    }

    func presentHandoffSheet(forSessionId explicitSessionId: String? = nil) {
        let targetSession: KotoCodingSession?
        if let explicitSessionId {
            targetSession = store.sessionsById[explicitSessionId]
        } else {
            targetSession = selectedSession
        }
        guard let session = targetSession, canHandoffSession(session) else { return }
        handoffSourceSessionId = session.sessionId
        handoffPreview = nil
        handoffLocalWorkspaceWarning = nil
        handoffNote = ""
        handoffErrorMessage = nil

        // Choose default target Machine & Project:
        // - If source Machine is offline, pick the #1 recommended online target Project (preferring same repoIdentity).
        // - If multi-machine with a same-repoIdentity match on another online Machine, highlight & keep smart default:
        //   when source is online, keep same-machine default if user only wants Harness switch, OR if source is offline
        //   automatically pick the top online recommendation.
        let allRecs = store.recommendedHandoffTargetProjects(for: session)
        let defaultRec: HandoffTargetProjectRecommendation?
        if !store.isMachineWritable(session.machineId) {
            defaultRec = allRecs.first(where: \.isTargetOnline)
        } else if let sameRepoCross = allRecs.first(where: { $0.isTargetOnline && $0.isCrossMachine && $0.isSameRepoIdentity }) {
            defaultRec = sameRepoCross
        } else {
            defaultRec = allRecs.first(where: { $0.project.projectId == session.projectId && $0.isTargetOnline })
                ?? allRecs.first(where: \.isTargetOnline)
        }

        let targetProjectId = defaultRec?.project.projectId ?? session.projectId
        let targetMachineId = defaultRec?.project.machineId ?? session.machineId
        handoffTargetMachineId = targetMachineId
        handoffTargetProjectId = targetProjectId

        selectDefaultHandoffHarness(forSource: session, targetMachineId: targetMachineId)

        if targetMachineId == session.machineId && targetProjectId == session.projectId,
           let wtId = session.worktreeId,
           store.worktreesById[wtId]?.status == .active {
            handoffWorktreeMode = .reuseExisting
            handoffSelectedWorktreeId = wtId
        } else {
            handoffWorktreeMode = .mainWorkspace
            handoffSelectedWorktreeId = store.worktrees(forProjectId: targetProjectId).first?.worktreeId
        }
        handoffWorktreeBranch = ""
        handoffWorktreeCreateNewBranch = true
        handoffWorktreeBaseBranch = (targetProjectId == session.projectId ? session.branch : nil)
            ?? store.projectsById[targetProjectId]?.defaultBranch
            ?? ""
        isHandoffSheetPresented = true

        if !store.isLocalMachine(targetMachineId) {
            ensureHarnessCatalogLoaded(forMachineId: targetMachineId)
        }

        Task {
            await loadGitContextForProject(targetProjectId)
            await loadHandoffPreview(for: session)
        }
    }

    private func selectDefaultHandoffHarness(
        forSource sourceSession: KotoCodingSession,
        targetMachineId: String
    ) {
        if let catalog = store.harnessCatalog(forMachineId: targetMachineId) {
            let ready = KotoHarnessSettingsPresentation.orderedEntries(from: catalog.harnesses)
                .filter { $0.enabled && $0.status == .ready }
            if targetMachineId != sourceSession.machineId,
               let sameTrack = ready.first(where: { $0.harnessId == sourceSession.harnessId }) {
                handoffTargetHarnessId = sameTrack.harnessId
                return
            }
            if let alternate = ready.first(where: { $0.harnessId != sourceSession.harnessId }) {
                handoffTargetHarnessId = alternate.harnessId
                return
            }
            if let firstReady = ready.first {
                handoffTargetHarnessId = firstReady.harnessId
                return
            }
        }
        switch sourceSession.harnessId {
        case .antigravity:
            handoffTargetHarnessId = targetMachineId == sourceSession.machineId ? .codex : .antigravity
        case .codex:
            handoffTargetHarnessId = targetMachineId == sourceSession.machineId ? .claude : .codex
        case .claude:
            handoffTargetHarnessId = targetMachineId == sourceSession.machineId ? .antigravity : .claude
        default:
            handoffTargetHarnessId = .codex
        }
    }

    func selectHandoffTargetMachine(_ machineId: String) {
        guard handoffTargetMachineId != machineId else { return }
        handoffTargetMachineId = machineId
        handoffErrorMessage = nil

        if let source = handoffSourceSession {
            let machineRecs = store.recommendedHandoffTargetProjects(for: source, targetMachineId: machineId)
            if let top = machineRecs.first {
                selectHandoffTargetProject(top.project.projectId)
            } else {
                handoffTargetProjectId = nil
            }
            selectDefaultHandoffHarness(forSource: source, targetMachineId: machineId)
        }
        if !store.isLocalMachine(machineId) {
            ensureHarnessCatalogLoaded(forMachineId: machineId)
        }
    }

    func selectHandoffTargetProject(_ projectId: String) {
        handoffTargetProjectId = projectId
        if let proj = store.projectsById[projectId] {
            handoffTargetMachineId = proj.machineId
            if !store.isLocalMachine(proj.machineId) {
                ensureHarnessCatalogLoaded(forMachineId: proj.machineId)
            }
        }
        handoffWorktreeMode = .mainWorkspace
        handoffSelectedWorktreeId = store.worktrees(forProjectId: projectId).first?.worktreeId
        handoffWorktreeBranch = ""
        handoffWorktreeBaseBranch = store.projectsById[projectId]?.defaultBranch ?? ""
        handoffErrorMessage = nil

        Task {
            await loadGitContextForProject(projectId)
        }
    }

    func loadHandoffPreview(for sourceSession: KotoCodingSession) async {
        isLoadingHandoffPreview = true
        defer { isLoadingHandoffPreview = false }

        if store.isHubConnected {
            do {
                let preview = try await store.previewCrossMachineHandoff(
                    sourceSessionId: sourceSession.sessionId,
                    sourceMachineId: sourceSession.machineId
                )
                if handoffSourceSessionId == sourceSession.sessionId {
                    handoffPreview = preview
                }
                return
            } catch {
                // Fall back to direct local git status inspection when local Machine isn't enrolled in Hub
            }
        }

        // Pure local or local-only Machine fallback: live-check local git status for uncommitted/unpushed warnings
        if store.isSessionWritable(sourceSession.sessionId) {
            if let gitStatus = try? await store.fetchProjectGitStatus(
                projectId: sourceSession.projectId,
                sessionId: sourceSession.sessionId
            ) {
                var warnings: [String] = []
                if gitStatus.dirty && !gitStatus.entries.isEmpty {
                    warnings.append("源工作区存在 \(gitStatus.entries.count) 个未提交更改的文件；跨设备交接不会自动同步未提交源码。")
                }
                if gitStatus.ahead > 0 {
                    let branchLabel = gitStatus.branch.map { "（分支 \($0)）" } ?? ""
                    warnings.append("源工作区存在 \(gitStatus.ahead) 次未推送的本地提交\(branchLabel)。")
                }
                let dirtyLines = gitStatus.entries.prefix(10).map { "\($0.indexStatus)\($0.worktreeStatus) \($0.path)" }
                let dirtySummary = dirtyLines.isEmpty ? nil : dirtyLines.joined(separator: "\n")
                if handoffSourceSessionId == sourceSession.sessionId {
                    handoffLocalWorkspaceWarning = LocalHandoffWorkspaceWarning(
                        isDirty: gitStatus.dirty,
                        changedFilesCount: gitStatus.entries.count,
                        unpushedCommitCount: gitStatus.ahead,
                        dirtySummary: dirtySummary,
                        branch: gitStatus.branch,
                        warnings: warnings
                    )
                }
            }
        }
    }

    func selectHandoffWorktreeMode(_ mode: DraftWorktreeMode) {
        handoffWorktreeMode = mode
        if mode == .reuseExisting, let projectId = effectiveHandoffTargetProjectId {
            let selected = handoffSelectedWorktreeId.flatMap { store.worktreesById[$0] }
            if selected == nil || selected?.projectId != projectId {
                handoffSelectedWorktreeId = store.worktrees(forProjectId: projectId).first?.worktreeId
            }
        }
    }

    func setHandoffWorktreeCreateNewBranch(_ createNew: Bool) {
        handoffWorktreeCreateNewBranch = createNew
        if !createNew {
            let localBranches = (handoffProjectBranches?.branches ?? []).filter { !$0.isRemote }
            let matchesLocal = localBranches.contains { $0.name == handoffWorktreeBranch }
            if handoffWorktreeBranch.isEmpty || !matchesLocal {
                handoffWorktreeBranch = localBranches.first(where: { $0.worktreePath == nil })?.name ?? ""
            }
        }
    }

    func loadGitContextForProject(_ projectId: String) async {
        guard store.isProjectWritable(projectId) else { return }
        isLoadingBranches = true
        defer {
            if effectiveHandoffTargetProjectId == projectId {
                isLoadingBranches = false
            }
        }
        do {
            let branchResult = try await store.listProjectBranches(projectId: projectId)
            branchesByProjectId[projectId] = branchResult
            guard effectiveHandoffTargetProjectId == projectId else { return }

            if !branchResult.isGitRepository {
                handoffWorktreeMode = .mainWorkspace
                handoffWorktreeBaseBranch = ""
                handoffSelectedWorktreeId = nil
            } else {
                let localBranches = branchResult.branches.filter { !$0.isRemote }
                let localBranchNames = Set(localBranches.map(\.name))
                if handoffWorktreeBaseBranch.isEmpty || !localBranchNames.contains(handoffWorktreeBaseBranch) {
                    handoffWorktreeBaseBranch = branchResult.defaultBranch ?? branchResult.currentBranch ?? ""
                }
                if !handoffWorktreeCreateNewBranch,
                   !handoffWorktreeBranch.isEmpty,
                   !localBranchNames.contains(handoffWorktreeBranch) {
                    handoffWorktreeBranch = localBranches.first(where: { $0.worktreePath == nil })?.name ?? ""
                }
            }
            _ = try? await store.refreshWorktrees(projectId: projectId, includeDirtyStatus: true)
            guard effectiveHandoffTargetProjectId == projectId else { return }

            let selectedWorktree = handoffSelectedWorktreeId.flatMap { store.worktreesById[$0] }
            if selectedWorktree == nil || selectedWorktree?.projectId != projectId {
                handoffSelectedWorktreeId = handoffWorktreeMode == .reuseExisting
                    ? store.worktrees(forProjectId: projectId).first?.worktreeId
                    : nil
            }
        } catch {
            // Keep existing cached branch metadata if query fails
        }
    }

    func submitHandoff() {
        guard let sourceSession = handoffSourceSession,
              let targetProjectId = effectiveHandoffTargetProjectId,
              let targetMachineId = effectiveHandoffTargetMachineId,
              store.isMachineWritable(targetMachineId),
              !isSubmittingHandoff else { return }
        handoffErrorMessage = nil

        var targetWorktreeId: String?
        var targetCreateWorktree: KotoSessionCreateWorktreeSpec?
        var useMainWorkspace: Bool?

        switch handoffWorktreeMode {
        case .mainWorkspace:
            useMainWorkspace = true
        case .reuseExisting:
            guard let selectedWtId = handoffSelectedWorktreeId,
                  let selectedWt = store.worktreesById[selectedWtId],
                  selectedWt.projectId == targetProjectId else {
                handoffErrorMessage = "请选择要复用的受管 Worktree"
                return
            }
            targetWorktreeId = selectedWtId
        case .createNew:
            let trimmedBranch = handoffWorktreeBranch.trimmingCharacters(in: .whitespacesAndNewlines)
            if !handoffWorktreeCreateNewBranch && trimmedBranch.isEmpty {
                handoffErrorMessage = "请选择要检出的已有分支"
                return
            }
            let trimmedBase = handoffWorktreeBaseBranch.trimmingCharacters(in: .whitespacesAndNewlines)
            targetCreateWorktree = KotoSessionCreateWorktreeSpec(
                branch: trimmedBranch.isEmpty ? nil : trimmedBranch,
                createBranch: handoffWorktreeCreateNewBranch,
                baseBranch: handoffWorktreeCreateNewBranch && !trimmedBase.isEmpty ? trimmedBase : nil
            )
        }

        let trimmedNote = handoffNote.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetMachine = store.machinesById[targetMachineId]
        let targetProjectMax = store.projectsById[targetProjectId]?.maxRuntimeMode
        let targetCeiling = KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: store.isLocalMachine(targetMachineId)
                ? (store.machineConfig?.maxRuntimeMode ?? targetMachine?.maxRuntimeMode)
                : targetMachine?.maxRuntimeMode,
            projectMax: targetProjectMax,
            origin: .handoff,
            mindMax: targetMachine?.mindMaxRuntimeMode
        )
        let clampedRuntimeMode = KotoStrategyPolicy.clamped(
            sourceSession.runtimeMode,
            ceiling: targetCeiling
        )
        let isCrossMachine = targetMachineId != sourceSession.machineId

        isSubmittingHandoff = true
        Task {
            defer { isSubmittingHandoff = false }
            do {
                let newSessionId: String
                if isCrossMachine {
                    let result = try await store.executeCrossMachineHandoff(
                        sourceSessionId: sourceSession.sessionId,
                        sourceMachineId: sourceSession.machineId,
                        targetMachineId: targetMachineId,
                        targetProjectId: targetProjectId,
                        targetHarnessId: handoffTargetHarnessId,
                        runtimeMode: clampedRuntimeMode,
                        interactionMode: .default,
                        worktreeId: targetWorktreeId,
                        createWorktree: targetCreateWorktree,
                        useMainWorkspace: useMainWorkspace,
                        note: trimmedNote.isEmpty ? nil : trimmedNote,
                        autoStartTurn: true
                    )
                    newSessionId = result.session.sessionId
                } else {
                    let result = try await store.handoffSession(
                        sourceSessionId: sourceSession.sessionId,
                        targetHarnessId: handoffTargetHarnessId,
                        targetProjectId: targetProjectId,
                        runtimeMode: clampedRuntimeMode,
                        interactionMode: .default,
                        worktreeId: targetWorktreeId,
                        createWorktree: targetCreateWorktree,
                        useMainWorkspace: useMainWorkspace,
                        note: trimmedNote.isEmpty ? nil : trimmedNote,
                        autoStartTurn: true
                    )
                    newSessionId = result.session.sessionId
                }
                isHandoffSheetPresented = false
                handoffSourceSessionId = nil
                handoffPreview = nil
                handoffLocalWorkspaceWarning = nil
                selectSession(newSessionId)
            } catch {
                handoffErrorMessage = "发起交接失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Diff Review Island & File-Level Git Actions

    func toggleDiffSidebar() {
        if isDiffSidebarOpen { toggleWorkbench() } else { openDiffSidebar() }
    }

    func openDiffSidebar() {
        showWorkbenchTab(.diff)
    }

    func setDiffViewMode(_ mode: KotoDiffViewMode) {
        activeLineSelection = nil
        diffViewMode = mode
    }

    private func resetDiffRequests() {
        pendingDiscard = nil
        summaryRequest = nil
        patchRequest = nil
        activeDiffPatch = nil
        activeLineSelection = nil
        diffErrorMessage = nil
    }

    var comparingBranches: Bool { currentPane?.workbench.comparison != nil }
    var onlyUnreviewed: Bool { currentPane?.workbench.onlyUnreviewed == true }
    private var reviews = KotoDiffReview()

    var reviewProgress: KotoReviewProgress? {
        guard let summary = activeDiffSummary, let target = currentPane?.workbench.diff else { return nil }
        return reviews.progress(in: summary, target: target)
    }

    func compareBranches(_ enabled: Bool, baseRef: String? = nil) {
        guard let id = selectedSession?.sessionId else { return }
        resetDiffRequests()
        store.setBranchComparison(enabled, baseRef: baseRef, sessionID: id)
        let target = currentPane?.workbench.diff.id
        Task {
            guard selectedSession?.sessionId == id, currentPane?.workbench.diff.id == target else { return }
            await refreshDiffSummary()
        }
    }

    func canReview(_ file: KotoGitDiffFileSummary) -> Bool {
        switch diffScope {
        case .staged: file.stagedHash != nil && (file.path != selectedDiffFilePath || activeDiffPatch?.diffHash == file.stagedHash)
        case .unstaged: file.unstagedHash != nil && (file.path != selectedDiffFilePath || activeDiffPatch?.diffHash == file.unstagedHash)
        case .all: true
        case .unknown: false
        }
    }

    func toggleReview(_ file: KotoGitDiffFileSummary, summary: KotoSessionDiffSummaryResult, targetID: UUID) {
        guard let target = currentPane?.workbench.diff, target.id == targetID,
              summary == activeDiffSummary, canReview(file) else { return }
        reviews.toggle(file.path, in: summary, target: target)
        if onlyUnreviewed, file.path == selectedDiffFilePath {
            selectDiffFile(reviewProgress?.jump(from: file.path, backwards: false))
        }
    }

    func toggleReviewFilter() {
        guard let id = selectedSession?.sessionId else { return }
        store.setOnlyUnreviewed(!onlyUnreviewed, sessionID: id)
        if onlyUnreviewed {
            alignReviewSelection()
            if selectedDiffFilePath == nil {
                activeLineSelection = nil
                activeDiffPatch = nil
                patchRequest = nil
            }
        } else if selectedDiffFilePath == nil {
            selectDiffFile(nil)
        }
    }

    func jumpToUnreviewed(backwards: Bool) {
        guard let path = reviewProgress?.jump(from: selectedDiffFilePath, backwards: backwards) else { return }
        selectDiffFile(path)
    }

    private func alignReviewSelection() {
        guard onlyUnreviewed, let progress = reviewProgress else { return }
        let remaining = progress.remaining
        if !remaining.contains(where: { $0.path == selectedDiffFilePath }),
           remaining.first?.path != selectedDiffFilePath {
            selectDiffFile(remaining.first?.path)
        }
    }

    func setDiffScope(_ scope: KotoGitFileScope) {
        guard diffScope != scope else { return }
        changeDiffTarget {
            store.setOnlyUnreviewed(false, sessionID: $0)
            store.setWorkbenchDiffScope(scope, sessionID: $0)
        }
    }

    func selectDiffFile(_ path: String?) {
        changeDiffTarget { id in
            store.selectWorkbenchDiff(path: path, scope: diffScope, sessionID: id)
            let files = onlyUnreviewed ? reviewProgress?.remaining : reviewProgress?.files
            if let row = files?.firstIndex(where: { $0.path == path }) {
                store.saveWorkbenchScroll(row, tab: .diff, sessionID: id)
            }
        }
    }

    private func changeDiffTarget(_ update: (String) -> Void) {
        guard let id = selectedSession?.sessionId else { return }
        let needsRefresh = isLoadingDiffSummary || activeDiffSummary == nil
        resetDiffRequests()
        update(id)
        let target = currentPane?.workbench.diff.id
        Task {
            guard selectedSession?.sessionId == id, currentPane?.workbench.diff.id == target else { return }
            if needsRefresh { await refreshDiffSummary() } else { await loadActiveDiffPatch() }
        }
    }

    func refreshDiffSummary() async {
        guard let session = selectedSession else { return }
        let request = UUID()
        let target = currentPane?.workbench.diff.id
        summaryRequest = request
        patchRequest = nil
        diffErrorMessage = nil
        defer { if summaryRequest == request { summaryRequest = nil } }
        if !store.isSessionWritable(session.sessionId) {
            if !store.isLocalMachine(session.machineId) && store.isHubConnected {
                _ = try? await store.fetchRemoteSessionDiffSummary(
                    sessionId: session.sessionId, machineId: session.machineId
                )
            }
            return
        }
        do {
            if comparingBranches {
                try await store.refreshBranchComparison(sessionID: session.sessionId)
            } else {
                _ = try await store.refreshSessionDiffSummary(sessionId: session.sessionId)
            }
            guard summaryRequest == request, selectedSession?.sessionId == session.sessionId,
                  currentPane?.workbench.diff.id == target else { return }
            summaryRequest = nil
            alignReviewSelection()
            guard currentPane?.workbench.diff.id == target else { return }
            await loadActiveDiffPatch()
        } catch {
            guard !(error is CancellationError), summaryRequest == request,
                  selectedSession?.sessionId == session.sessionId, currentPane?.workbench.diff.id == target else { return }
            diffErrorMessage = "读取变更清单失败，请重试"
        }
    }

    func loadActiveDiffPatch() async {
        guard let session = selectedSession, store.isSessionWritable(session.sessionId),
              let target = currentPane?.workbench.diff, currentPane?.workbench.order.contains(.diff) == true else { return }
        patchRequest = nil
        guard let summary = activeDiffSummary, target.hasChanges(in: summary),
              !onlyUnreviewed || target.path != nil else {
            activeDiffPatch = nil
            activeLineSelection = nil
            return
        }
        if let existing = activeDiffPatch,
           target.cacheHash(in: summary) == nil || !target.accepts(existing, in: summary) {
            activeDiffPatch = nil
            activeLineSelection = nil
        }
        let request = UUID()
        patchRequest = request
        diffErrorMessage = nil
        defer { if patchRequest == request { patchRequest = nil } }
        func isCurrent() -> Bool {
            patchRequest == request && selectedSession?.sessionId == session.sessionId
                && currentPane?.workbench.diff.id == target.id && activeDiffSummary?.diffHash == summary.diffHash
        }

        do {
            let patch = try await store.fetchSessionDiffPatch(
                sessionId: session.sessionId, diffHash: target.cacheHash(in: summary),
                path: target.path, scope: target.scope, baseRef: summary.baseRef
            )
            guard isCurrent() else { return }
            guard target.accepts(patch, in: summary) else {
                diffErrorMessage = "变更已更新，请刷新后重试"
                return
            }
            if activeDiffPatch?.diffHash != patch.diffHash { activeLineSelection = nil }
            activeDiffPatch = patch
        } catch {
            guard isCurrent() else { return }
            diffErrorMessage = "读取变更内容失败，请重试"
        }
    }

    func injectLineSelectionIntoComposer(_ explicitQuote: DiffLineSelectionQuote? = nil) {
        guard let quote = explicitQuote ?? activeLineSelection,
              let patch = activeDiffPatch, patch.sessionId == selectedSession?.sessionId,
              let summary = activeDiffSummary, currentPane?.workbench.diff.accepts(patch, in: summary) == true,
              quote.diffHash == patch.diffHash,
              store.appendDiffSelection(quote, sessionID: patch.sessionId) else { return }
        activeLineSelection = nil
    }

    func confirmDiscard(_ pending: PendingDiscard) {
        pendingDiscard = nil
        guard selectedSession?.sessionId == pending.sessionID, currentPane?.workbench.diff.id == pending.targetID,
              activeDiffSummary?.diffHash == pending.hash else {
            diffErrorMessage = "变更已更新，请重新确认"
            return
        }
        performGitAction(.discard, path: pending.path, confirmedDiscard: true)
    }

    func performGitAction(_ action: KotoGitFileAction, path: String) {
        performGitAction(action, path: path, confirmedDiscard: false)
    }

    private func performGitAction(
        _ action: KotoGitFileAction,
        path: String,
        confirmedDiscard: Bool
    ) {
        guard let session = selectedSession, store.isSessionWritable(session.sessionId) else { return }
        guard !comparingBranches else { return }
        if action == .discard && !confirmedDiscard {
            guard let summary = activeDiffSummary, let target = currentPane?.workbench.diff else { return }
            pendingDiscard = PendingDiscard(sessionID: session.sessionId, targetID: target.id, path: path, hash: summary.diffHash)
            return
        }
        guard !inFlightGitFilePaths.contains(path) else { return }

        inFlightGitFilePaths.insert(path)
        diffErrorMessage = nil
        Task {
            defer { inFlightGitFilePaths.remove(path) }
            do {
                _ = try await store.performGitFileAction(
                    sessionId: session.sessionId,
                    path: path,
                    action: action,
                    confirmDiscard: confirmedDiscard
                )
                guard selectedSession?.sessionId == session.sessionId, !comparingBranches else { return }
                alignReviewSelection()
                await loadActiveDiffPatch()
            } catch {
                guard selectedSession?.sessionId == session.sessionId, !comparingBranches else { return }
                diffErrorMessage = "Git 操作失败，请重试"
            }
        }
    }

    // MARK: - Floating Project & Session Info Popover Actions

    var activeSessionTelemetryPresentation: KotoSessionTelemetryPresentation {
        KotoSessionTelemetryPresentation.build(
            capabilities: selectedSession?.capabilities,
            detail: activeSessionDetail
        )
    }

    var selectedProjectBranches: KotoProjectBranchesListResult? {
        guard let projectId = selectedProject?.projectId else { return nil }
        return branchesByProjectId[projectId]
    }

    var selectedProjectWorktrees: [KotoManagedWorktree] {
        guard let projectId = selectedProject?.projectId else { return [] }
        return store.worktrees(forProjectId: projectId)
    }

    var activeWorkingDirectoryPath: String? {
        selectedSession?.cwd ?? selectedProject?.rootPath
    }

    var defaultExternalEditor: KotoExternalEditorId {
        externalEditorCatalog.resolveDefaultEditor(preferredId: preferredExternalEditorId)
    }

    var availableExternalEditors: [KotoExternalEditorId] {
        externalEditorCatalog.menuEditors
    }

    func toggleProjectInfoPopover() {
        setProjectInfoPopoverOpen(!isProjectInfoPopoverOpen)
    }

    func closeProjectInfoPopover() {
        setProjectInfoPopoverOpen(false)
    }

    func setProjectInfoPopoverOpen(_ isOpen: Bool) {
        guard isProjectInfoPopoverOpen != isOpen else { return }
        isProjectInfoPopoverOpen = isOpen
        syncMachineMetricsSubscription()
        guard isOpen else { return }

        if let projectId = selectedProject?.projectId, store.isProjectWritable(projectId) {
            refreshBranches(forProjectId: projectId)
        }
        if selectedSession != nil {
            Task {
                await refreshDiffSummary()
            }
        }
    }

    func openWorkspaceFile(_ path: String, session: KotoCodingSession, reveal: Bool) {
        guard selectedSession?.sessionId == session.sessionId, store.isLocalMachine(session.machineId) else { return }
        let root = URL(fileURLWithPath: session.cwd, isDirectory: true).resolvingSymlinksInPath()
        let file = root.appending(path: path).resolvingSymlinksInPath()
        guard file.path.hasPrefix(root.path + "/"),
              (try? file.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { return }
        if reveal {
            NSWorkspace.shared.activateFileViewerSelecting([file])
        } else if let editor = externalEditorCatalog.applicationURL(for: defaultExternalEditor),
                  defaultExternalEditor != .finder {
            NSWorkspace.shared.open([file], withApplicationAt: editor, configuration: NSWorkspace.OpenConfiguration())
        } else if let textEdit = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.TextEdit") {
            NSWorkspace.shared.open([file], withApplicationAt: textEdit, configuration: NSWorkspace.OpenConfiguration())
        }
    }

    func openInFinder() {
        openInExternalEditor(.finder)
    }

    func openInDefaultExternalEditor() {
        openInExternalEditor(defaultExternalEditor)
    }

    func selectAndOpenExternalEditor(_ editor: KotoExternalEditorId) {
        if editor != .finder {
            preferredExternalEditorId = editor
            UserDefaults.standard.set(editor.rawValue, forKey: Self.defaultExternalEditorKey)
        }
        openInExternalEditor(editor)
    }

    func openInExternalEditor(_ editor: KotoExternalEditorId) {
        guard let path = activeWorkingDirectoryPath else { return }
        let targetURL = URL(fileURLWithPath: path)
        if editor == .finder {
            NSWorkspace.shared.activateFileViewerSelecting([targetURL])
            return
        }
        if let appURL = externalEditorCatalog.applicationURL(for: editor) {
            let config = NSWorkspace.OpenConfiguration()
            NSWorkspace.shared.open([targetURL], withApplicationAt: appURL, configuration: config)
        } else {
            NSWorkspace.shared.open(targetURL)
        }
    }

    func checkoutBranch(_ branch: String, createBranch: Bool = false) {
        guard let session = selectedSession, store.isSessionWritable(session.sessionId) else { return }
        let trimmed = branch.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isSwitchingBranch else { return }

        isSwitchingBranch = true
        branchSwitchErrorMessage = nil
        Task {
            defer { isSwitchingBranch = false }
            do {
                _ = try await store.checkoutSessionBranch(
                    sessionId: session.sessionId,
                    branch: trimmed,
                    createBranch: createBranch
                )
                if let projectId = selectedProject?.projectId {
                    refreshBranches(forProjectId: projectId)
                }
                if isDiffSidebarOpen {
                    await loadActiveDiffPatch()
                }
            } catch {
                branchSwitchErrorMessage = "切换分支失败：\(error.localizedDescription)"
            }
        }
    }

    func refreshBranches(forProjectId projectId: String) {
        guard store.isProjectWritable(projectId) else { return }
        Task {
            isLoadingBranches = true
            defer { isLoadingBranches = false }
            if let branchResult = try? await store.listProjectBranches(projectId: projectId) {
                branchesByProjectId[projectId] = branchResult
            }
            _ = try? await store.refreshWorktrees(projectId: projectId, includeDirtyStatus: true)
        }
    }

    func openOrCreateSession(in worktree: KotoManagedWorktree) {
        if let existing = store.sessions.first(where: { $0.worktreeId == worktree.worktreeId }) {
            selectSession(existing.sessionId)
            return
        }
        let previousDraftMachineId = effectiveDraftProjectId.flatMap { store.projectsById[$0]?.machineId }
        draftProjectId = worktree.projectId
        clearNewSessionDraftAttachmentsIfMachineChanged(
            from: previousDraftMachineId,
            to: worktree.machineId
        )
        beginNewSession()
        draftWorktreeMode = .reuseExisting
        draftSelectedWorktreeId = worktree.worktreeId
        closeProjectInfoPopover()
    }

    func submitCommitAndPush() {
        guard let session = selectedSession, store.isSessionWritable(session.sessionId) else { return }
        let trimmed = commitMessageDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isCommittingAndPushing else { return }

        isCommittingAndPushing = true
        commitErrorMessage = nil
        commitStatusMessage = nil

        let stageAll = commitStageAll
        let shouldPush = commitShouldPush

        Task {
            defer { isCommittingAndPushing = false }
            do {
                let result = try await store.commitAndPushSession(
                    sessionId: session.sessionId,
                    message: trimmed,
                    stageAll: stageAll,
                    push: shouldPush
                )
                commitMessageDraft = ""
                let shortSha = String(result.commitSha.prefix(7))
                if result.pushed, let upstream = result.upstream {
                    commitStatusMessage = "已提交 \(shortSha) 并推送至 \(upstream)"
                } else {
                    commitStatusMessage = "已本地提交 \(shortSha)"
                }
                if isDiffSidebarOpen, selectedSession?.sessionId == session.sessionId {
                    await loadActiveDiffPatch()
                }
            } catch {
                commitErrorMessage = error.localizedDescription
            }
        }
    }

    private var desiredMachineMetricsSubscription: Bool {
        KotoProjectInfoLayoutPolicy.shouldSubscribeMachineMetrics(
            isPanelOpen: isProjectInfoPopoverOpen && isActiveTargetLocalMachine,
            isMonitoringEnabled: isMachineMetricsMonitoringEnabled,
            isReadOnly: store.isLocalMachineReadOnly
        )
    }

    func setMachineMetricsMonitoringEnabled(_ enabled: Bool) {
        isMachineMetricsMonitoringEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: Self.machineMetricsMonitoringKey)
        syncMachineMetricsSubscription()
    }

    func syncMachineMetricsSubscription() {
        let desired = desiredMachineMetricsSubscription
        guard desired != store.wantsMachineMetricsSubscribed else { return }
        guard !isTogglingMachineMetrics else { return }
        isTogglingMachineMetrics = true
        metricsErrorMessage = nil
        Task {
            defer {
                isTogglingMachineMetrics = false
                let latestDesired = desiredMachineMetricsSubscription
                // Only re-sync if user/panel intent changed while in-flight;
                // do NOT retry infinitely when the same intent failed.
                if latestDesired != desired && latestDesired != store.wantsMachineMetricsSubscribed {
                    syncMachineMetricsSubscription()
                }
            }
            do {
                try await store.setMachineMetricsEnabled(desired)
            } catch {
                metricsErrorMessage = "切换性能监控失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Settings Modal & 2-Step Onboarding Actions

    var orderedHarnessEntries: [KotoHarnessCatalogEntry] {
        KotoHarnessSettingsPresentation.orderedEntries(from: store.harnesses)
    }

    var readyEnabledHarnessCount: Int {
        KotoOnboardingPolicy.readyEnabledCount(in: orderedHarnessEntries)
    }

    var canCompleteOnboarding: Bool {
        KotoOnboardingPolicy.canCompleteOnboarding(entries: orderedHarnessEntries)
    }

    var localConfigFileURL: URL {
        KotoSecurityCeilingPresentation.configFileURL()
    }

    var securityCeilingRows: [KotoSecurityCeilingRow] {
        KotoSecurityCeilingPresentation.rows(
            for: store.machineConfig,
            assistantDisplayName: assistantDisplayName
        )
    }

    func isProbingHarness(_ harnessId: KotoHarnessId) -> Bool {
        isRefreshingAllHarnesses
            || probingHarnessKeys.contains(KotoHarnessSettingsPresentation.key(for: harnessId))
    }

    func isUpdatingHarnessConfig(_ harnessId: KotoHarnessId) -> Bool {
        inFlightHarnessConfigKeys.contains(KotoHarnessSettingsPresentation.key(for: harnessId))
    }

    func openSettings(tab: KotoSettingsTab? = nil) {
        if let tab {
            selectedSettingsTab = tab
        }
        if isProjectInfoPopoverOpen {
            closeProjectInfoPopover()
        }
        if isSessionSearchPresented {
            dismissSessionSearch()
        }
        settingsErrorMessage = nil
        isSettingsPresented = true

        if !store.isLocalMachineReadOnly {
            externalEditorCatalog.refresh()
            if store.harnessCatalog == nil {
                Task {
                    _ = try? await store.fetchHarnessCatalog()
                }
            }
        }
    }

    // MARK: - Hub Pairing, Unpair & In-App Machine Enroll Code Issuance

    func enrollHubFromSettings() {
        guard !isEnrollingHub else { return }
        settingsErrorMessage = nil

        let deviceName = hubDeviceNameInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? (Host.current().localizedName ?? "KotoMac")
            : hubDeviceNameInput.trimmingCharacters(in: .whitespacesAndNewlines)

        isEnrollingHub = true
        Task {
            defer { isEnrollingHub = false }
            do {
                switch hubPairingMode {
                case .uri:
                    let uri = hubEnrollURIInput.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !uri.isEmpty else {
                        settingsErrorMessage = "请粘贴 koto://enroll?... 配对链接"
                        return
                    }
                    _ = try await store.enrollHub(uriString: uri, deviceName: deviceName)
                    hubEnrollURIInput = ""

                case .manual:
                    let rawURL = hubManualURLInput.trimmingCharacters(in: .whitespacesAndNewlines)
                    let code = hubManualCodeInput.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard let hubURL = URL(string: rawURL), !rawURL.isEmpty else {
                        settingsErrorMessage = "请输入有效的 Hub 地址（例如 https://hub.example.com）"
                        return
                    }
                    guard !code.isEmpty else {
                        settingsErrorMessage = "请输入一次性客户端配对码"
                        return
                    }
                    _ = try await store.enrollHub(hubURL: hubURL, code: code, deviceName: deviceName)
                    hubManualCodeInput = ""
                }
                issuedMachineEnrollResult = nil
                isConfirmingHubUnpair = false
                showSettingsFeedback("已配对 Hub 并开始同步多设备上下文")
            } catch {
                settingsErrorMessage = "Hub 配对失败：\(error.localizedDescription)"
            }
        }
    }

    func reconnectHubFromSettings() {
        settingsErrorMessage = nil
        store.refreshDirectory(includingSessionId: selectedSession?.sessionId)
        showSettingsFeedback("正在尝试重新连接 Hub…")
    }

    func unpairHubFromSettings() {
        guard !isUnpairingHub else { return }
        settingsErrorMessage = nil
        isUnpairingHub = true
        Task {
            defer {
                isUnpairingHub = false
                isConfirmingHubUnpair = false
            }
            let currentSessionId = selectedSessionId
            let previousDraftMachineId = effectiveDraftProjectId.flatMap { store.projectsById[$0]?.machineId }
            await store.unpairHub()
            issuedMachineEnrollResult = nil
            resetMindLocalStateAfterHubUnpair()
            if let currentSessionId, store.sessionsById[currentSessionId] == nil {
                if let nextLocal = store.sessions.first {
                    selectSession(nextLocal.sessionId)
                } else {
                    selectedSessionId = nil
                    isComposingNewSession = true
                }
            }
            if let draftId = draftProjectId, store.projectsById[draftId] == nil {
                draftProjectId = store.projects.first?.projectId
            }
            let nextDraftMachineId = effectiveDraftProjectId.flatMap { store.projectsById[$0]?.machineId }
            clearNewSessionDraftAttachmentsIfMachineChanged(
                from: previousDraftMachineId,
                to: nextDraftMachineId
            )
            showSettingsFeedback("已解除 Hub 配对，本机模式保持可用")
        }
    }

    /// Strictly issues ONLY a one-time `machine` enroll code via `hub.enroll.issue_machine` (ADR-0009).
    /// NEVER offers `client` enroll code issuance in-app.
    func issueMachineEnrollCodeFromSettings() {
        guard store.isHubConnected, !isIssuingMachineEnrollCode else { return }
        settingsErrorMessage = nil
        isIssuingMachineEnrollCode = true
        let label = machineEnrollLabelInput.trimmingCharacters(in: .whitespacesAndNewlines)

        Task {
            defer { isIssuingMachineEnrollCode = false }
            do {
                let result = try await store.issueMachineEnrollCode(
                    label: label.isEmpty ? nil : label
                )
                issuedMachineEnrollResult = result
                showSettingsFeedback("已签发一次性设备配对码（10 分钟内有效）")
            } catch {
                settingsErrorMessage = "签发设备配对码失败：\(error.localizedDescription)"
            }
        }
    }

    func closeSettings() {
        isSettingsPresented = false
        settingsErrorMessage = nil
    }

    func toggleSettings() {
        if isOnboardingPresented {
            return
        }
        if isSettingsPresented {
            closeSettings()
        } else {
            if isSessionSearchPresented {
                dismissSessionSearch()
            }
            openSettings()
        }
    }

    func setDefaultExternalEditor(_ editor: KotoExternalEditorId) {
        preferredExternalEditorId = editor
        UserDefaults.standard.set(editor.rawValue, forKey: Self.defaultExternalEditorKey)
        showSettingsFeedback("默认外部编辑器已设为 \(editor.displayName)")
    }

    func openLocalConfigJSON() {
        let url = localConfigFileURL
        if FileManager.default.fileExists(atPath: url.path) {
            let editor = defaultExternalEditor
            if editor != .finder, let appURL = externalEditorCatalog.applicationURL(for: editor) {
                let config = NSWorkspace.OpenConfiguration()
                NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: config)
            } else {
                NSWorkspace.shared.open(url)
            }
            showSettingsFeedback("已打开 \(url.lastPathComponent)")
        } else {
            let parentDir = url.deletingLastPathComponent()
            if FileManager.default.fileExists(atPath: parentDir.path) {
                NSWorkspace.shared.open(parentDir)
                showSettingsFeedback("未找到 config.json，已打开 userdata 目录")
            } else {
                settingsErrorMessage = "未找到本机配置文件：\(url.path)"
            }
        }
    }

    func refreshAllHarnesses(autoEnableReady: Bool = false) {
        guard !store.isLocalMachineReadOnly else {
            settingsErrorMessage = "本机后台服务离线，暂不可刷新智能体"
            return
        }
        guard !isRefreshingAllHarnesses else { return }

        settingsErrorMessage = nil
        isRefreshingAllHarnesses = true
        Task {
            defer { isRefreshingAllHarnesses = false }
            do {
                let snapshot = try await store.refreshHarnessCatalog()
                if autoEnableReady {
                    await autoEnableReadyHarnessesIfNeeded(from: snapshot.harnesses)
                }
                showSettingsFeedback("已刷新全部智能体状态")
            } catch {
                settingsErrorMessage = "刷新智能体失败：\(error.localizedDescription)"
            }
        }
    }

    func refreshSingleHarness(_ harnessId: KotoHarnessId, autoEnableIfReady: Bool = false) {
        guard !store.isLocalMachineReadOnly else {
            settingsErrorMessage = "本机后台服务离线，暂不可刷新智能体"
            return
        }
        let key = KotoHarnessSettingsPresentation.key(for: harnessId)
        guard !probingHarnessKeys.contains(key) else { return }

        settingsErrorMessage = nil
        probingHarnessKeys.insert(key)
        Task {
            defer { probingHarnessKeys.remove(key) }
            do {
                let snapshot = try await store.refreshHarnessCatalog(harnessIds: [harnessId])
                if autoEnableIfReady {
                    await autoEnableReadyHarnessesIfNeeded(from: snapshot.harnesses)
                }
                let name = KotoHarnessDescriptor.descriptor(for: harnessId).displayName
                showSettingsFeedback("已刷新 \(name) 状态")
            } catch {
                settingsErrorMessage = "刷新失败：\(error.localizedDescription)"
            }
        }
    }

    func setHarnessEnabled(_ harnessId: KotoHarnessId, enabled: Bool, fromOnboarding: Bool = false) {
        guard !store.isLocalMachineReadOnly else {
            settingsErrorMessage = "本机后台服务离线，无法修改智能体开关"
            return
        }
        if fromOnboarding && !onboardingManuallyToggledHarnesses.contains(harnessId) {
            onboardingManuallyToggledHarnesses.append(harnessId)
        }
        let patch = KotoHarnessConfigPatch(harnessId: harnessId, enabled: enabled)
        let name = KotoHarnessDescriptor.descriptor(for: harnessId).displayName
        applyHarnessConfigPatch(patch, successMessage: "\(name) 已\(enabled ? "启用" : "停用")")
    }

    func setHarnessDefaultModel(entry: KotoHarnessCatalogEntry, modelId: String) {
        guard !store.isLocalMachineReadOnly else {
            settingsErrorMessage = "本机后台服务离线，无法修改默认模型"
            return
        }
        let patch = KotoHarnessModelSelectionPolicy.patchForModelSelection(
            entry: entry,
            selectedModelId: modelId
        )
        let modelName = entry.models.first(where: { $0.id == modelId })?.name ?? modelId
        applyHarnessConfigPatch(patch, successMessage: "默认模型已更新为 \(modelName)")
    }

    func setHarnessDefaultThinkingLevel(_ harnessId: KotoHarnessId, thinkingLevel: String) {
        guard !store.isLocalMachineReadOnly else {
            settingsErrorMessage = "本机后台服务离线，无法修改默认思考深度"
            return
        }
        let patch = KotoHarnessConfigPatch(harnessId: harnessId, defaultThinkingLevel: thinkingLevel)
        applyHarnessConfigPatch(patch, successMessage: "默认思考深度已更新")
    }

    @discardableResult
    func saveHarnessCliPath(_ harnessId: KotoHarnessId, cliPath: String) async -> Bool {
        guard !store.isLocalMachineReadOnly else {
            settingsErrorMessage = "本机后台服务离线，无法保存自定义 CLI 路径"
            return false
        }
        let trimmed = cliPath.trimmingCharacters(in: .whitespacesAndNewlines)
        let key = KotoHarnessSettingsPresentation.key(for: harnessId)
        guard !inFlightHarnessConfigKeys.contains(key) else { return false }

        settingsErrorMessage = nil
        inFlightHarnessConfigKeys.insert(key)
        probingHarnessKeys.insert(key)
        defer {
            inFlightHarnessConfigKeys.remove(key)
            probingHarnessKeys.remove(key)
        }

        do {
            let patch = KotoHarnessConfigPatch(harnessId: harnessId, cliPath: trimmed)
            _ = try await store.updateMachineConfig(harnesses: [patch])
            _ = try await store.refreshHarnessCatalog(harnessIds: [harnessId])
            let name = KotoHarnessDescriptor.descriptor(for: harnessId).displayName
            showSettingsFeedback(trimmed.isEmpty ? "已清除 \(name) 自定义路径并刷新" : "已保存 \(name) CLI 路径并刷新")
            return true
        } catch {
            settingsErrorMessage = "保存 CLI 路径失败：\(error.localizedDescription)"
            return false
        }
    }

    private func applyHarnessConfigPatch(_ patch: KotoHarnessConfigPatch, successMessage: String) {
        let key = KotoHarnessSettingsPresentation.key(for: patch.harnessId)
        guard !inFlightHarnessConfigKeys.contains(key) else { return }

        settingsErrorMessage = nil
        inFlightHarnessConfigKeys.insert(key)
        Task {
            defer { inFlightHarnessConfigKeys.remove(key) }
            do {
                _ = try await store.updateMachineConfig(harnesses: [patch])
                // Sync fresh catalog view immediately in case event arrives after RPC return
                _ = try? await store.fetchHarnessCatalog(harnessIds: [patch.harnessId])
                showSettingsFeedback(successMessage)
            } catch {
                settingsErrorMessage = "保存配置失败：\(error.localizedDescription)"
            }
        }
    }

    @discardableResult
    func updateProjectWorktreeSetupCommand(projectId: String, command: String) async -> Bool {
        guard store.isProjectWritable(projectId) else {
            settingsErrorMessage = "所属设备离线，无法修改项目配置"
            return false
        }
        guard !inFlightProjectMutationIds.contains(projectId) else { return false }
        let trimmed = command.trimmingCharacters(in: .whitespacesAndNewlines)

        settingsErrorMessage = nil
        inFlightProjectMutationIds.insert(projectId)
        defer { inFlightProjectMutationIds.remove(projectId) }

        do {
            let updated = try await store.updateProject(
                projectId: projectId,
                worktreeSetupCommand: trimmed
            )
            showSettingsFeedback("已保存 \(updated.name) 的 Worktree 初始化脚本")
            return true
        } catch {
            settingsErrorMessage = "保存初始化脚本失败：\(error.localizedDescription)"
            return false
        }
    }

    func removeRegisteredProject(projectId: String) {
        guard store.isProjectWritable(projectId) else {
            settingsErrorMessage = "所属设备离线，无法移除项目"
            return
        }
        guard !inFlightProjectMutationIds.contains(projectId) else { return }
        let projectName = store.projectsById[projectId]?.name ?? "项目"

        settingsErrorMessage = nil
        inFlightProjectMutationIds.insert(projectId)
        Task {
            defer { inFlightProjectMutationIds.remove(projectId) }
            do {
                let removedMachineId = store.projectsById[projectId]?.machineId
                try await store.removeProject(projectId: projectId)
                if draftProjectId == projectId {
                    draftProjectId = store.projects.first?.projectId
                    let nextDraftMachineId = effectiveDraftProjectId.flatMap { store.projectsById[$0]?.machineId }
                    clearNewSessionDraftAttachmentsIfMachineChanged(
                        from: removedMachineId,
                        to: nextDraftMachineId
                    )
                    if let nextDraftMachineId, !store.isLocalMachine(nextDraftMachineId) {
                        ensureHarnessCatalogLoaded(forMachineId: nextDraftMachineId)
                    }
                }
                showSettingsFeedback("已移除项目：\(projectName)")
            } catch {
                settingsErrorMessage = "移除项目失败：\(error.localizedDescription)"
            }
        }
    }

    func copyCommandToPasteboard(_ command: String) {
        copyToPasteboard(command)
        showSettingsFeedback("已复制命令：\(command)")
    }

    func openCommandInTerminal(_ command: String) {
        let sanitized = command
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\0", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sanitized.isEmpty else { return }

        let escaped = sanitized
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let scriptSource = """
        tell application "Terminal"
            activate
            do script "\(escaped)"
        end tell
        """

        Task {
            let succeeded = await Task.detached(priority: .userInitiated) {
                guard let appleScript = NSAppleScript(source: scriptSource) else {
                    return false
                }
                var errorDict: NSDictionary?
                appleScript.executeAndReturnError(&errorDict)
                return errorDict == nil
            }.value

            if succeeded {
                showSettingsFeedback("已在终端中打开命令")
                return
            }

            // Fallback: copy sanitized command & launch Terminal.app
            copyToPasteboard(sanitized)
            if let terminalURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal") {
                let config = NSWorkspace.OpenConfiguration()
                _ = try? await NSWorkspace.shared.openApplication(at: terminalURL, configuration: config)
            }
            showSettingsFeedback("已复制命令并打开终端，请直接粘贴运行")
        }
    }

    func evaluateAutoOnboardingIfNeeded() {
        guard !isOnboardingPresented, !hasEvaluatedStartupOnboarding else {
            return
        }
        let shouldPresent = KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: hasCompletedOnboarding,
            hasSkippedThisLaunch: hasSkippedOnboardingThisLaunch,
            hasEvaluatedStartup: hasEvaluatedStartupOnboarding,
            isSettingsPresented: isSettingsPresented
        )
        hasEvaluatedStartupOnboarding = true
        guard shouldPresent else { return }
        presentOnboarding()
    }

    func reopenOnboardingFromSettings() {
        closeSettings()
        hasSkippedOnboardingThisLaunch = false
        presentOnboarding()
    }

    private func presentOnboarding() {
        if isSettingsPresented {
            closeSettings()
        }
        if isSessionSearchPresented {
            dismissSessionSearch()
        }
        onboardingMode = localMachineSnapshot.preferenceEnabled ? .localWorkbench : .remoteOnly
        onboardingStep = .welcome
        onboardingManuallyToggledHarnesses = []
        onboardingShowOptionalHubPairing = false
        hasTriggeredInitialOnboardingProbe = false
        settingsErrorMessage = nil
        isOnboardingPresented = true
        refreshMacSystemPermissions()
    }

    func beginOnboardingFlow() {
        settingsErrorMessage = nil
        switch onboardingMode {
        case .localWorkbench:
            onboardingStep = .permissions
            if !localMachineSnapshot.preferenceEnabled {
                setLocalMachineEnabled(true)
            } else {
                bootstrapLocalMachineIfEnabled()
            }
            refreshMacSystemPermissions()
        case .remoteOnly:
            if localMachineSnapshot.preferenceEnabled {
                setLocalMachineEnabled(false)
            }
            onboardingStep = .remoteHub
        }
    }

    func advanceOnboardingStep() {
        settingsErrorMessage = nil
        switch onboardingStep {
        case .welcome:
            beginOnboardingFlow()
        case .permissions:
            onboardingStep = .keychain
        case .keychain:
            beginOnboardingHarnessProbe()
        case .harnesses:
            onboardingStep = .ready
        case .ready, .remoteHub:
            completeOnboarding()
        }
    }

    func goBackOnboardingStep() {
        settingsErrorMessage = nil
        if let previous = KotoOnboardingPolicy.previousStep(before: onboardingStep, in: onboardingMode) {
            onboardingStep = previous
            if previous == .permissions {
                refreshMacSystemPermissions()
            }
        }
    }

    func beginOnboardingHarnessProbe() {
        settingsErrorMessage = nil
        onboardingStep = .harnesses
        if !store.isLocalMachineReadOnly {
            hasTriggeredInitialOnboardingProbe = true
            refreshAllHarnesses(autoEnableReady: true)
        }
    }

    func skipOnboardingHarnessProbe() {
        settingsErrorMessage = nil
        onboardingStep = .ready
    }

    func triggerPendingOnboardingProbeIfNeeded() {
        guard isOnboardingPresented,
              onboardingStep == .harnesses,
              !hasTriggeredInitialOnboardingProbe,
              store.connectionState.isConnected,
              !store.isLocalMachineReadOnly else {
            return
        }
        hasTriggeredInitialOnboardingProbe = true
        refreshAllHarnesses(autoEnableReady: true)
    }

    func completeOnboarding() {
        hasCompletedOnboarding = true
        UserDefaults.standard.set(true, forKey: Self.onboardingCompletedKey)
        hasSkippedOnboardingThisLaunch = false
        isOnboardingPresented = false
        onboardingShowOptionalHubPairing = false
        settingsErrorMessage = nil
        if onboardingMode == .localWorkbench && localMachineSnapshot.preferenceEnabled {
            bootstrapLocalMachineIfEnabled()
        }
    }

    func skipOnboarding() {
        hasCompletedOnboarding = true
        UserDefaults.standard.set(true, forKey: Self.onboardingCompletedKey)
        hasSkippedOnboardingThisLaunch = true
        isOnboardingPresented = false
        onboardingShowOptionalHubPairing = false
        settingsErrorMessage = nil
        if onboardingMode == .localWorkbench && localMachineSnapshot.preferenceEnabled {
            bootstrapLocalMachineIfEnabled()
        }
    }

    private func autoEnableReadyHarnessesIfNeeded(from entries: [KotoHarnessCatalogEntry]) async {
        let toEnable = KotoOnboardingPolicy.harnessesToAutoEnable(
            entries: entries,
            manuallyToggledHarnessIds: onboardingManuallyToggledHarnesses
        )
        guard !toEnable.isEmpty, !store.isLocalMachineReadOnly else { return }
        let patches = toEnable.map { KotoHarnessConfigPatch(harnessId: $0, enabled: true) }
        _ = try? await store.updateMachineConfig(harnesses: patches)
        _ = try? await store.fetchHarnessCatalog(harnessIds: toEnable)
    }

    func showSettingsFeedback(_ message: String) {
        settingsFeedbackMessage = message
        settingsFeedbackDismissTask?.cancel()
        settingsFeedbackDismissTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.4))
            guard !Task.isCancelled else { return }
            self?.settingsFeedbackMessage = nil
        }
    }
}
