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

    var iconName: String {
        switch self {
        case .mainWorkspace:
            return "folder"
        case .createNew:
            return "plus.square.on.square"
        case .reuseExisting:
            return "square.stack.3d.up"
        }
    }
}

struct SettledUndoToast: Identifiable, Equatable, Sendable {
    let id: UUID
    let sessionId: String
    let sessionTitle: String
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
    let interactionMode: KotoInteractionMode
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
    var draftInteractionMode: KotoInteractionMode = .`default`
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
    var handoffTargetHarnessId: KotoHarnessId = .codex
    var handoffWorktreeMode: DraftWorktreeMode = .mainWorkspace
    var handoffWorktreeBranch: String = ""
    var handoffWorktreeCreateNewBranch: Bool = true
    var handoffWorktreeBaseBranch: String = ""
    var handoffSelectedWorktreeId: String?
    var handoffNote: String = ""
    var isSubmittingHandoff: Bool = false
    var handoffErrorMessage: String?
    var isSubmitting: Bool = false
    var isUpdatingStrategy: Bool = false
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

    var isDiffSidebarOpen: Bool = false
    var diffViewMode: KotoDiffViewMode = .split
    var diffScope: KotoGitFileScope = .all
    var selectedDiffFilePath: String?
    var activeDiffPatch: KotoSessionDiffPatchResult?
    var activeLineSelection: DiffLineSelectionQuote?
    var isLoadingDiffSummary: Bool = false
    var isLoadingDiffPatch: Bool = false
    var inFlightGitFilePaths: Set<String> = []
    var pendingDiscardFilePath: String?
    var diffErrorMessage: String?

    // MARK: - Bottom Interactive PTY Terminal Drawer State

    var isTerminalDrawerOpen: Bool = false
    var terminalDrawerHeight: CGFloat = 260
    @ObservationIgnored private var terminalControllersBySessionId: [String: KotoTerminalSessionController] = [:]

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
    private static let lastDraftInteractionModeKey = "koto.mac.lastDraftInteractionMode"

    // MARK: - Settings Modal & 2-Step Onboarding State

    var isSettingsPresented: Bool = false
    var selectedSettingsTab: KotoSettingsTab = .harness
    var probingHarnessKeys: Set<String> = []
    var isRefreshingAllHarnesses: Bool = false
    var inFlightHarnessConfigKeys: Set<String> = []
    var inFlightProjectMutationIds: Set<String> = []
    var settingsErrorMessage: String?
    var settingsFeedbackMessage: String?
    @ObservationIgnored private var settingsFeedbackDismissTask: Task<Void, Never>?

    var isOnboardingPresented: Bool = false
    var onboardingStep: KotoOnboardingStep = .harnesses
    var hasCompletedOnboarding: Bool = false
    var hasSkippedOnboardingThisLaunch: Bool = false
    var hasEvaluatedStartupOnboarding: Bool = false
    var hasTriggeredInitialOnboardingProbe: Bool = false
    var onboardingManuallyToggledHarnesses: [KotoHarnessId] = []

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

    @ObservationIgnored private let externalEditorCatalog = KotoCachedExternalEditorCatalog { editor in
        guard let bundleIdentifier = editor.bundleIdentifier else { return nil }
        return NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier)
    }

    init(store: KotoStore) {
        self.store = store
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
        if let rawInteraction = UserDefaults.standard.string(forKey: Self.lastDraftInteractionModeKey),
           let parsed: KotoInteractionMode = Self.decodeEnum(rawInteraction) {
            if case .unknown = parsed {
                // ignore unknown persisted value
            } else {
                self.draftInteractionMode = parsed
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
        return store.sessionsById[selectedSessionId]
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
        guard let session = selectedSession else { return nil }
        return store.diffSummariesBySessionId[session.sessionId]
    }

    var activeDiffFileCount: Int {
        if let summary = activeDiffSummary {
            return summary.files.count
        }
        return activeSessionDetail?.latestDiff?.files.count ?? 0
    }

    var sidebarSections: [KotoSessionSidebarSection] {
        KotoSessionSidebarGrouper.sections(
            sessions: store.sessions,
            projectsById: store.projectsById,
            searchQuery: searchQuery
        )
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

    var handoffProjectBranches: KotoProjectBranchesListResult? {
        guard let projectId = handoffSourceSession?.projectId else { return nil }
        return branchesByProjectId[projectId]
    }

    var handoffProjectWorktrees: [KotoManagedWorktree] {
        guard let projectId = handoffSourceSession?.projectId else { return [] }
        return store.worktrees(forProjectId: projectId)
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
        KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: store.machineConfig?.maxRuntimeMode,
            projectMax: selectedProject?.maxRuntimeMode,
            origin: selectedSession?.origin ?? .user,
            mindMax: store.machineConfig?.mindMaxRuntimeMode
        )
    }

    var activeRuntimeMode: KotoRuntimeMode {
        let raw = selectedSession?.runtimeMode ?? pendingNewSessionLaunch?.runtimeMode ?? draftRuntimeMode
        return KotoStrategyPolicy.clamped(raw, ceiling: effectiveMaxRuntimeMode)
    }

    var activeInteractionMode: KotoInteractionMode {
        selectedSession?.interactionMode ?? pendingNewSessionLaunch?.interactionMode ?? draftInteractionMode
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

    var composerModelPicker: KotoComposerModelPickerPresentation {
        let entries = store.harnessCatalog?.harnesses ?? []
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
                isReadOnly: store.isReadOnly,
                offlineNotice: nil,
                placeholder: placeholder
            )
        }
        let workspaceError = draftWorkspaceValidationError
        return KotoComposerGateState.evaluate(
            connectionState: store.connectionState,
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
        store.start()
        if let selectedSessionId {
            Task {
                try? await store.openSession(selectedSessionId)
            }
        }
    }

    func refreshWorkbench() {
        externalEditorCatalog.refresh()
        store.refreshDirectory(includingSessionId: selectedSession?.sessionId)
        if isDiffSidebarOpen || isProjectInfoPopoverOpen {
            Task {
                await refreshDiffSummary()
            }
        }
        if let projectId = selectedProject?.projectId, !store.isReadOnly {
            refreshBranches(forProjectId: projectId)
        }
    }

    func selectSession(_ sessionId: String) {
        let previousId = selectedSessionId
        if previousId != sessionId {
            isRenamingTopbarTitle = false
        }
        selectedSessionId = sessionId
        isComposingNewSession = false
        pendingNewSessionLaunch = nil
        inlineErrorMessage = nil
        selectedDiffFilePath = nil
        activeDiffPatch = nil
        activeLineSelection = nil
        diffErrorMessage = nil
        commitStatusMessage = nil
        commitErrorMessage = nil
        branchSwitchErrorMessage = nil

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
            if isProjectInfoPopoverOpen, let projectId = selectedProject?.projectId, !store.isReadOnly {
                refreshBranches(forProjectId: projectId)
            }
            if isTerminalDrawerOpen {
                let controller = ensureTerminalController(for: sessionId)
                await controller.ensureStarted(store: store)
            }
        }
    }

    // MARK: - Bottom Interactive PTY Terminal Controls

    func toggleTerminalDrawer() {
        isTerminalDrawerOpen.toggle()
        if isTerminalDrawerOpen, let sessionId = selectedSession?.sessionId {
            let controller = ensureTerminalController(for: sessionId)
            Task {
                await controller.ensureStarted(store: store)
            }
        }
    }

    func ensureTerminalController(for sessionId: String) -> KotoTerminalSessionController {
        if let existing = terminalControllersBySessionId[sessionId] {
            return existing
        }
        let controller = KotoTerminalSessionController(sessionId: sessionId)
        terminalControllersBySessionId[sessionId] = controller
        return controller
    }

    func closeTerminal(for sessionId: String) {
        guard let controller = terminalControllersBySessionId[sessionId] else { return }
        Task {
            await controller.close(store: store, clearError: true)
        }
    }

    func beginNewSession() {
        let previousId = selectedSessionId
        isComposingNewSession = true
        pendingNewSessionLaunch = nil
        inlineErrorMessage = nil
        if draftProjectId == nil || store.projectsById[draftProjectId ?? ""] == nil {
            draftProjectId = store.projects.first?.projectId
        }
        if let previousId {
            Task {
                await store.closeSession(previousId)
            }
        }
    }

    // MARK: - Project Registration (macOS NSOpenPanel)

    func presentRegisterProjectPicker(allowsMultipleSelection: Bool = false) {
        guard !store.isReadOnly else {
            let msg = "本机 koto-machine 离线，无法添加 Project"
            inlineErrorMessage = msg
            settingsErrorMessage = msg
            return
        }

        let panel = NSOpenPanel()
        panel.title = "选择项目目录"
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
              !store.isReadOnly,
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
                inlineErrorMessage = "请先添加并选择 Project"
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
                interactionMode: draftInteractionMode,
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
        draftInteractionMode = pending.interactionMode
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
                    interactionMode: launch.interactionMode,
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
        guard !store.isReadOnly else {
            inlineErrorMessage = "本机 Machine 离线，暂不可上传附件"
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
        guard !store.isReadOnly else {
            inlineErrorMessage = "本机 Machine 离线，暂不可上传附件"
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
    /// - Image/screenshot on pasteboard -> uploads as `image/png` attachment (`paste_image`).
    /// - Plain text `> 32 KiB` -> automatically converts to `text/plain` attachment (`paste_text`).
    /// Returns `true` if handled as an attachment, `false` to allow normal text paste.
    @discardableResult
    func handlePasteFromClipboard() -> Bool {
        let pb = NSPasteboard.general

        // 1. Check for pasted image/screenshot (only when there are no file URLs or plain small text taking precedence)
        if let pngData = Self.extractPNGData(from: pb) {
            validateAndUploadAttachment(
                data: pngData,
                filename: KotoAttachmentComposerPolicy.makePastedImageFilename(),
                mimeType: "image/png",
                source: .pasteImage,
                readOnlyMessage: "本机 Machine 离线，暂不可粘贴图片附件"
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
                readOnlyMessage: "本机 Machine 离线，超长文本（> 32 KiB）暂不可转为附件上传"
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
                readOnlyMessage: "本机 Machine 离线，超长文本（> 32 KiB）暂不可转为附件上传"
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
        guard !store.isReadOnly else {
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

        Task {
            defer { pendingUploadCount = max(0, pendingUploadCount - 1) }
            do {
                let metadata = try await store.uploadAttachment(
                    data: data,
                    filename: filename,
                    mimeType: mimeType,
                    source: source
                )
                attachmentDataCacheById[metadata.attachmentId] = data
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
        Task {
            defer { loadingAttachmentIds.remove(id) }
            do {
                let result = try await store.fetchAttachmentData(for: attachment)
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
                    attachmentLoadFailuresById[id] = "本机 Machine 离线，未缓存预览不可用"
                } else {
                    attachmentLoadFailuresById[id] = "预览加载失败：\(error.localizedDescription)"
                }
            }
        }
    }

    private static func extractPNGData(from pasteboard: NSPasteboard) -> Data? {
        if let png = pasteboard.data(forType: .png), !png.isEmpty {
            return png
        }
        if let tiff = pasteboard.data(forType: .tiff),
           let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            return png
        }
        return nil
    }

    func cancelActiveTurn() {
        guard let session = selectedSession, !store.isReadOnly else { return }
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
            guard !store.isReadOnly, !isUpdatingStrategy else { return }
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
            isUpdatingStrategy = true
            Task {
                defer { isUpdatingStrategy = false }
                do {
                    _ = try await store.updateSessionStrategy(
                        sessionId: session.sessionId,
                        runtimeMode: runtimeMode,
                        interactionMode: interactionMode,
                        model: model,
                        thinkingLevel: thinkingLevel
                    )
                } catch {
                    inlineErrorMessage = "切换策略失败：\(error.localizedDescription)"
                }
            }
        } else {
            if let runtimeMode {
                draftRuntimeMode = KotoStrategyPolicy.clamped(runtimeMode, ceiling: ceiling)
                if let encoded = Self.encodeEnum(draftRuntimeMode) {
                    UserDefaults.standard.set(encoded, forKey: Self.lastDraftRuntimeModeKey)
                }
            }
            if let interactionMode {
                draftInteractionMode = interactionMode
                if let encoded = Self.encodeEnum(draftInteractionMode) {
                    UserDefaults.standard.set(encoded, forKey: Self.lastDraftInteractionModeKey)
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
        guard let entries = store.harnessCatalog?.harnesses, !entries.isEmpty else { return }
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
        let entries = store.harnessCatalog?.harnesses ?? []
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
        let entries = store.harnessCatalog?.harnesses ?? []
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
        if let encodedInteraction = Self.encodeEnum(draftInteractionMode) {
            UserDefaults.standard.set(encodedInteraction, forKey: Self.lastDraftInteractionModeKey)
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
        guard !store.isReadOnly, !inFlightRuntimeRequestIds.contains(request.requestId) else { return }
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

    // MARK: - Coding Session Lifecycle (Settled, Reopen, Rename, Delete, Clipboard)

    func canSettle(_ session: KotoCodingSession) -> Bool {
        guard !store.isReadOnly else { return false }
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
        guard !store.isReadOnly, !inFlightLifecycleSessionIds.contains(session.sessionId) else { return }
        inlineErrorMessage = nil
        inFlightLifecycleSessionIds.insert(session.sessionId)
        let sessionId = session.sessionId
        let displayTitle = session.title.isEmpty ? "未命名会话" : session.title

        Task {
            defer { inFlightLifecycleSessionIds.remove(sessionId) }
            do {
                _ = try await store.settleSession(sessionId: sessionId)
                if selectedSessionId == sessionId {
                    isTerminalDrawerOpen = false
                }
                if let controller = terminalControllersBySessionId.removeValue(forKey: sessionId) {
                    await controller.close(store: store, clearError: true)
                }
                showSettledUndoToast(sessionId: sessionId, title: displayTitle)
            } catch {
                inlineErrorMessage = "设为完成失败：\(error.localizedDescription)"
            }
        }
    }

    func reopenSession(_ sessionId: String) {
        guard !store.isReadOnly, !inFlightLifecycleSessionIds.contains(sessionId) else { return }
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
        guard !store.isReadOnly else { return }
        isRenamingTopbarTitle = false
        renamingSidebarSessionId = session.sessionId
        renameDraftTitle = session.title
    }

    func beginTopbarRename() {
        guard let session = selectedSession, !store.isReadOnly else { return }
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

        guard !store.isReadOnly, !trimmed.isEmpty, trimmed != currentTitle, !isSubmittingRename else {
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
        guard !store.isReadOnly else { return }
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
        guard !store.isReadOnly, !isDeletingSession else { return }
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
                if renamingSidebarSessionId == sessionId {
                    cancelRename()
                }
                if settledUndoToast?.sessionId == sessionId {
                    dismissSettledUndoToast()
                }
                if let controller = terminalControllersBySessionId.removeValue(forKey: sessionId) {
                    await controller.close(store: store, clearError: true)
                }
                if selectedSessionId == sessionId {
                    isRenamingTopbarTitle = false
                    if let nextActive = store.sessions.first(where: { !KotoSessionSidebarGrouper.isSettled($0.status) })
                        ?? store.sessions.first {
                        selectSession(nextActive.sessionId)
                    } else {
                        isTerminalDrawerOpen = false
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

    func selectDraftProject(_ projectId: String) {
        guard draftProjectId != projectId else { return }
        draftProjectId = projectId
        UserDefaults.standard.set(projectId, forKey: Self.lastDraftProjectIdKey)
        draftSelectedWorktreeId = nil
        draftWorktreeBaseBranch = ""
        if !draftWorktreeCreateNewBranch {
            draftWorktreeBranch = ""
        }
        Task {
            await loadGitContextForDraftProject()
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
        guard !store.isReadOnly, let projectId = effectiveDraftProjectId else { return }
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
        guard !store.isReadOnly, !isRemovingWorktree else { return }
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

    // MARK: - Same-Machine Cross-Harness Handoff

    func presentHandoffSheet(forSessionId explicitSessionId: String? = nil) {
        let targetSession: KotoCodingSession?
        if let explicitSessionId {
            targetSession = store.sessionsById[explicitSessionId]
        } else {
            targetSession = selectedSession
        }
        guard let session = targetSession, !store.isReadOnly else { return }
        handoffSourceSessionId = session.sessionId
        switch session.harnessId {
        case .antigravity:
            handoffTargetHarnessId = .codex
        case .codex:
            handoffTargetHarnessId = .claude
        case .claude:
            handoffTargetHarnessId = .antigravity
        default:
            handoffTargetHarnessId = .codex
        }

        if let wtId = session.worktreeId, store.worktreesById[wtId]?.status == .active {
            handoffWorktreeMode = .reuseExisting
            handoffSelectedWorktreeId = wtId
        } else {
            handoffWorktreeMode = .mainWorkspace
            handoffSelectedWorktreeId = store.worktrees(forProjectId: session.projectId).first?.worktreeId
        }
        handoffWorktreeBranch = ""
        handoffWorktreeCreateNewBranch = true
        handoffWorktreeBaseBranch = session.branch ?? ""
        handoffNote = ""
        handoffErrorMessage = nil
        isHandoffSheetPresented = true

        let projectId = session.projectId
        Task {
            await loadGitContextForProject(projectId)
        }
    }

    func selectHandoffWorktreeMode(_ mode: DraftWorktreeMode) {
        handoffWorktreeMode = mode
        if mode == .reuseExisting, let projectId = handoffSourceSession?.projectId {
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
        guard !store.isReadOnly else { return }
        isLoadingBranches = true
        defer { isLoadingBranches = false }
        do {
            let branchResult = try await store.listProjectBranches(projectId: projectId)
            branchesByProjectId[projectId] = branchResult
            if !branchResult.isGitRepository {
                handoffWorktreeMode = .mainWorkspace
                handoffWorktreeBaseBranch = ""
            } else if handoffWorktreeBaseBranch.isEmpty {
                handoffWorktreeBaseBranch = branchResult.defaultBranch ?? branchResult.currentBranch ?? ""
            }
            _ = try? await store.refreshWorktrees(projectId: projectId, includeDirtyStatus: true)
        } catch {
            // Keep existing cached branch metadata if query fails
        }
    }

    func submitHandoff() {
        guard let sourceSession = handoffSourceSession, !store.isReadOnly, !isSubmittingHandoff else { return }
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
                  selectedWt.projectId == sourceSession.projectId else {
                handoffErrorMessage = "请选择要复用的受管 Worktree"
                return
            }
            targetWorktreeId = selectedWtId
        case .createNew:
            let trimmedBranch = handoffWorktreeBranch.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedBranch.isEmpty else {
                handoffErrorMessage = "请指定新建或检出的分支名称"
                return
            }
            let trimmedBase = handoffWorktreeBaseBranch.trimmingCharacters(in: .whitespacesAndNewlines)
            targetCreateWorktree = KotoSessionCreateWorktreeSpec(
                branch: trimmedBranch,
                createBranch: handoffWorktreeCreateNewBranch,
                baseBranch: handoffWorktreeCreateNewBranch && !trimmedBase.isEmpty ? trimmedBase : nil
            )
        }

        let trimmedNote = handoffNote.trimmingCharacters(in: .whitespacesAndNewlines)
        let sourceProjectMax = store.projectsById[sourceSession.projectId]?.maxRuntimeMode
        let sourceCeiling = KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: store.machineConfig?.maxRuntimeMode,
            projectMax: sourceProjectMax,
            origin: sourceSession.origin,
            mindMax: store.machineConfig?.mindMaxRuntimeMode
        )
        let clampedRuntimeMode = KotoStrategyPolicy.clamped(
            sourceSession.runtimeMode,
            ceiling: sourceCeiling
        )

        isSubmittingHandoff = true
        Task {
            defer { isSubmittingHandoff = false }
            do {
                let result = try await store.handoffSession(
                    sourceSessionId: sourceSession.sessionId,
                    targetHarnessId: handoffTargetHarnessId,
                    runtimeMode: clampedRuntimeMode,
                    interactionMode: sourceSession.interactionMode,
                    worktreeId: targetWorktreeId,
                    createWorktree: targetCreateWorktree,
                    useMainWorkspace: useMainWorkspace,
                    note: trimmedNote.isEmpty ? nil : trimmedNote,
                    autoStartTurn: true
                )
                isHandoffSheetPresented = false
                handoffSourceSessionId = nil
                selectSession(result.session.sessionId)
            } catch {
                handoffErrorMessage = "发起 Handoff 失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Diff Review Island & File-Level Git Actions

    func toggleDiffSidebar() {
        isDiffSidebarOpen.toggle()
        if isDiffSidebarOpen {
            Task {
                await refreshDiffSummary()
            }
        }
    }

    func openDiffSidebar() {
        guard selectedSession != nil else { return }
        if !isDiffSidebarOpen {
            isDiffSidebarOpen = true
        }
        Task {
            await refreshDiffSummary()
        }
    }

    func setDiffViewMode(_ mode: KotoDiffViewMode) {
        diffViewMode = mode
    }

    func setDiffScope(_ scope: KotoGitFileScope) {
        guard diffScope != scope else { return }
        diffScope = scope
        Task {
            await loadActiveDiffPatch()
        }
    }

    func selectDiffFile(_ path: String?) {
        selectedDiffFilePath = path
        activeLineSelection = nil
        Task {
            await loadActiveDiffPatch()
        }
    }

    func refreshDiffSummary() async {
        guard let session = selectedSession, !store.isReadOnly else { return }
        isLoadingDiffSummary = true
        diffErrorMessage = nil
        defer { isLoadingDiffSummary = false }

        do {
            let summary = try await store.refreshSessionDiffSummary(sessionId: session.sessionId)
            if let currentPath = selectedDiffFilePath,
               !summary.files.contains(where: { $0.path == currentPath }) {
                selectedDiffFilePath = summary.files.first?.path
            } else if selectedDiffFilePath == nil, summary.files.count == 1 {
                selectedDiffFilePath = summary.files.first?.path
            }
            await loadActiveDiffPatch()
        } catch {
            diffErrorMessage = "加载变更清单失败：\(error.localizedDescription)"
        }
    }

    func loadActiveDiffPatch() async {
        guard let session = selectedSession, !store.isReadOnly else { return }
        let summary = store.diffSummariesBySessionId[session.sessionId]
        let targetPath = selectedDiffFilePath

        // Use exact per-file diffHash for `.all` (matching server-side pre-populated cache)
        // and session summary `diffHash` for `.staged`/`.unstaged` (which updates on any content or
        // stage/unstage change) so `DiffPatchCache` hits across scope switches without stale reads.
        let targetDiffHash: String?
        if diffScope == .all, let targetPath {
            targetDiffHash = summary?.files.first(where: { $0.path == targetPath })?.diffHash
        } else {
            targetDiffHash = summary?.diffHash
        }

        isLoadingDiffPatch = true
        diffErrorMessage = nil
        defer { isLoadingDiffPatch = false }

        do {
            let patchResult = try await store.fetchSessionDiffPatch(
                sessionId: session.sessionId,
                diffHash: targetDiffHash,
                path: targetPath,
                scope: diffScope
            )
            // Guard against stale async completion after switching sessions
            guard selectedSession?.sessionId == session.sessionId else { return }
            activeDiffPatch = patchResult
        } catch {
            diffErrorMessage = "加载补丁失败：\(error.localizedDescription)"
        }
    }

    func injectLineSelectionIntoComposer(_ explicitQuote: DiffLineSelectionQuote? = nil) {
        guard let quote = explicitQuote ?? activeLineSelection else { return }
        currentDraftText = quote.injectIntoDraft(currentDraftText)
        activeLineSelection = nil
    }

    func performGitAction(
        _ action: KotoGitFileAction,
        path: String,
        confirmedDiscard: Bool = false
    ) {
        guard let session = selectedSession, !store.isReadOnly else { return }
        if action == .discard && !confirmedDiscard {
            pendingDiscardFilePath = path
            return
        }
        guard !inFlightGitFilePaths.contains(path) else { return }

        inFlightGitFilePaths.insert(path)
        diffErrorMessage = nil
        Task {
            defer { inFlightGitFilePaths.remove(path) }
            do {
                let result = try await store.performGitFileAction(
                    sessionId: session.sessionId,
                    path: path,
                    action: action,
                    confirmDiscard: confirmedDiscard
                )
                if let currentPath = selectedDiffFilePath,
                   !result.summary.files.contains(where: { $0.path == currentPath }) {
                    selectedDiffFilePath = result.summary.files.first?.path
                }
                await loadActiveDiffPatch()
            } catch {
                diffErrorMessage = "Git 操作失败：\(error.localizedDescription)"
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

        if let projectId = selectedProject?.projectId, !store.isReadOnly {
            refreshBranches(forProjectId: projectId)
        }
        if selectedSession != nil, !store.isReadOnly {
            Task {
                await refreshDiffSummary()
            }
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
        guard let session = selectedSession, !store.isReadOnly else { return }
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
        guard !store.isReadOnly else { return }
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
        draftProjectId = worktree.projectId
        beginNewSession()
        draftWorktreeMode = .reuseExisting
        draftSelectedWorktreeId = worktree.worktreeId
        closeProjectInfoPopover()
    }

    func submitCommitAndPush() {
        guard let session = selectedSession, !store.isReadOnly else { return }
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
                if isDiffSidebarOpen {
                    selectedDiffFilePath = result.summary.files.first?.path
                    await loadActiveDiffPatch()
                }
            } catch {
                commitErrorMessage = error.localizedDescription
            }
        }
    }

    private var desiredMachineMetricsSubscription: Bool {
        KotoProjectInfoLayoutPolicy.shouldSubscribeMachineMetrics(
            isPanelOpen: isProjectInfoPopoverOpen,
            isMonitoringEnabled: isMachineMetricsMonitoringEnabled,
            isReadOnly: store.isReadOnly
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
        KotoSecurityCeilingPresentation.rows(for: store.machineConfig)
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
        settingsErrorMessage = nil
        isSettingsPresented = true

        if !store.isReadOnly {
            externalEditorCatalog.refresh()
            if store.harnessCatalog == nil {
                Task {
                    _ = try? await store.fetchHarnessCatalog()
                }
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
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，暂不可刷新智能体提供商"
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
                showSettingsFeedback("已刷新全部智能体提供商状态")
            } catch {
                settingsErrorMessage = "刷新智能体提供商失败：\(error.localizedDescription)"
            }
        }
    }

    func refreshSingleHarness(_ harnessId: KotoHarnessId, autoEnableIfReady: Bool = false) {
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，暂不可刷新智能体提供商"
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
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，无法修改智能体提供商开关"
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
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，无法修改默认模型"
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
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，无法修改默认 Thinking 档位"
            return
        }
        let patch = KotoHarnessConfigPatch(harnessId: harnessId, defaultThinkingLevel: thinkingLevel)
        applyHarnessConfigPatch(patch, successMessage: "默认 Thinking 档位已更新")
    }

    @discardableResult
    func saveHarnessCliPath(_ harnessId: KotoHarnessId, cliPath: String) async -> Bool {
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，无法保存自定义 CLI 路径"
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
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，无法修改项目配置"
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
        guard !store.isReadOnly else {
            settingsErrorMessage = "本机 koto-machine 离线，无法移除项目"
            return
        }
        guard !inFlightProjectMutationIds.contains(projectId) else { return }
        let projectName = store.projectsById[projectId]?.name ?? "项目"

        settingsErrorMessage = nil
        inFlightProjectMutationIds.insert(projectId)
        Task {
            defer { inFlightProjectMutationIds.remove(projectId) }
            do {
                try await store.removeProject(projectId: projectId)
                if draftProjectId == projectId {
                    draftProjectId = store.projects.first?.projectId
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
        guard !isOnboardingPresented,
              !hasEvaluatedStartupOnboarding,
              store.connectionState.isConnected,
              store.harnessCatalog != nil else {
            return
        }
        let shouldPresent = KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: hasCompletedOnboarding,
            hasSkippedThisLaunch: hasSkippedOnboardingThisLaunch,
            hasEvaluatedStartup: hasEvaluatedStartupOnboarding,
            isSettingsPresented: isSettingsPresented,
            isConnected: store.connectionState.isConnected,
            hasReceivedCatalog: store.harnessCatalog != nil,
            entries: store.harnesses
        )
        hasEvaluatedStartupOnboarding = true
        guard shouldPresent else { return }
        presentOnboarding(triggerParallelProbe: !hasTriggeredInitialOnboardingProbe)
    }

    func reopenOnboardingFromSettings() {
        closeSettings()
        hasSkippedOnboardingThisLaunch = false
        presentOnboarding(triggerParallelProbe: true)
    }

    private func presentOnboarding(triggerParallelProbe: Bool) {
        if isSettingsPresented {
            closeSettings()
        }
        onboardingStep = .harnesses
        onboardingManuallyToggledHarnesses = []
        settingsErrorMessage = nil
        isOnboardingPresented = true
        if triggerParallelProbe && !store.isReadOnly {
            hasTriggeredInitialOnboardingProbe = true
            refreshAllHarnesses(autoEnableReady: true)
        }
    }

    func completeOnboarding() {
        guard canCompleteOnboarding else { return }
        hasCompletedOnboarding = true
        UserDefaults.standard.set(true, forKey: Self.onboardingCompletedKey)
        hasSkippedOnboardingThisLaunch = false
        isOnboardingPresented = false
        settingsErrorMessage = nil
    }

    func skipOnboarding() {
        hasSkippedOnboardingThisLaunch = true
        isOnboardingPresented = false
        settingsErrorMessage = nil
    }

    private func autoEnableReadyHarnessesIfNeeded(from entries: [KotoHarnessCatalogEntry]) async {
        let toEnable = KotoOnboardingPolicy.harnessesToAutoEnable(
            entries: entries,
            manuallyToggledHarnessIds: onboardingManuallyToggledHarnesses
        )
        guard !toEnable.isEmpty, !store.isReadOnly else { return }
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
