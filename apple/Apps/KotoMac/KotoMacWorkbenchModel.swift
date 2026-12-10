import AppKit
import Foundation
import KotoCore
import KotoDesign
import KotoProtocol
import Observation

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
}

@MainActor
@Observable
final class KotoMacWorkbenchModel {
    let store: KotoStore

    var selectedSessionId: String?
    var isComposingNewSession: Bool = false
    var searchQuery: String = ""
    var isCompletedSectionExpanded: Bool = false

    var draftProjectId: String?
    var draftHarnessId: KotoHarnessId = .antigravity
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

    init(store: KotoStore) {
        self.store = store
        self.draftProjectId = store.projects.first?.projectId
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

    var selectedProject: KotoProject? {
        if let session = selectedSession {
            return store.projectsById[session.projectId]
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

    var handoffProjectBranches: KotoProjectBranchesListResult? {
        guard let projectId = selectedSession?.projectId else { return nil }
        return branchesByProjectId[projectId]
    }

    var handoffProjectWorktrees: [KotoManagedWorktree] {
        guard let projectId = selectedSession?.projectId else { return [] }
        return store.worktrees(forProjectId: projectId)
    }

    var currentDraftText: String {
        get { store.composerDraft(for: composerTarget.draftKey) }
        set { store.setComposerDraft(newValue, for: composerTarget.draftKey) }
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
        let raw = selectedSession?.runtimeMode ?? draftRuntimeMode
        return KotoStrategyPolicy.clamped(raw, ceiling: effectiveMaxRuntimeMode)
    }

    var activeInteractionMode: KotoInteractionMode {
        selectedSession?.interactionMode ?? draftInteractionMode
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

    var composerGate: KotoComposerGateState {
        KotoComposerGateState.evaluate(
            connectionState: store.connectionState,
            draftText: currentDraftText,
            target: composerTarget,
            isSubmitting: isSubmitting,
            isRunningTurn: isActiveSessionRunning,
            supportsSteerTurn: supportsSteerTurn,
            queuedTurnCount: queuedTurnCount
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

    func selectSession(_ sessionId: String) {
        let previousId = selectedSessionId
        selectedSessionId = sessionId
        isComposingNewSession = false
        inlineErrorMessage = nil
        selectedDiffFilePath = nil
        activeDiffPatch = nil
        activeLineSelection = nil
        diffErrorMessage = nil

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
            if isDiffSidebarOpen {
                await refreshDiffSummary()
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

    func presentRegisterProjectPicker() {
        guard !store.isReadOnly else {
            inlineErrorMessage = "本机 koto-machine 离线，无法登记 Project"
            return
        }

        let panel = NSOpenPanel()
        panel.title = "选择本机 Project 目录"
        panel.prompt = "登记 Project"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false

        guard panel.runModal() == .OK, let url = panel.url else {
            return
        }

        Task {
            await registerProject(at: url)
        }
    }

    func registerProject(at url: URL) async {
        inlineErrorMessage = nil
        do {
            let project = try await store.registerProject(rootPath: url.path)
            selectDraftProject(project.projectId)
        } catch {
            inlineErrorMessage = "登记 Project 失败：\(error.localizedDescription)"
        }
    }

    // MARK: - Prompt & Turn Lifecycle

    func submitComposer() {
        let prompt = currentDraftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard composerGate.canSend, !prompt.isEmpty else { return }

        inlineErrorMessage = nil
        isSubmitting = true

        Task {
            defer { isSubmitting = false }
            do {
                switch composerTarget {
                case .existingSession(let sessionId):
                    _ = try await store.sendPrompt(sessionId: sessionId, prompt: prompt)

                case .newSession(let projectId):
                    guard let projectId else {
                        inlineErrorMessage = "请先登记并选择本机 Project"
                        return
                    }
                    let draftKey = composerTarget.draftKey
                    let rawDraft = currentDraftText
                    let clampedRuntimeMode = KotoStrategyPolicy.clamped(
                        draftRuntimeMode,
                        ceiling: effectiveMaxRuntimeMode
                    )
                    var targetWorktreeId: String?
                    var targetCreateWorktree: KotoSessionCreateWorktreeSpec?

                    switch draftWorktreeMode {
                    case .mainWorkspace:
                        break
                    case .reuseExisting:
                        guard let selectedWtId = draftSelectedWorktreeId,
                              let selectedWt = store.worktreesById[selectedWtId],
                              selectedWt.projectId == projectId else {
                            inlineErrorMessage = "请选择要复用的受管 Worktree"
                            return
                        }
                        targetWorktreeId = selectedWtId
                    case .createNew:
                        let trimmedBranch = draftWorktreeBranch.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !trimmedBranch.isEmpty else {
                            inlineErrorMessage = "请指定新建或检出的分支名称"
                            return
                        }
                        let trimmedBase = draftWorktreeBaseBranch.trimmingCharacters(in: .whitespacesAndNewlines)
                        targetCreateWorktree = KotoSessionCreateWorktreeSpec(
                            branch: trimmedBranch,
                            createBranch: draftWorktreeCreateNewBranch,
                            baseBranch: draftWorktreeCreateNewBranch && !trimmedBase.isEmpty ? trimmedBase : nil
                        )
                    }

                    let session = try await store.createSession(
                        projectId: projectId,
                        harnessId: draftHarnessId,
                        runtimeMode: clampedRuntimeMode,
                        interactionMode: draftInteractionMode,
                        worktreeId: targetWorktreeId,
                        createWorktree: targetCreateWorktree,
                        prompt: nil
                    )
                    // Transfer the draft to the newly created session so mid-flight failures
                    // during openSession/sendPrompt never lose the user's input.
                    store.setComposerDraft(rawDraft, for: session.sessionId)
                    selectedSessionId = session.sessionId
                    isComposingNewSession = false
                    do {
                        try await store.openSession(session.sessionId)
                        _ = try await store.sendPrompt(sessionId: session.sessionId, prompt: prompt)
                        store.setComposerDraft("", for: draftKey)
                    } catch {
                        if store.composerDraft(for: session.sessionId).isEmpty {
                            store.setComposerDraft(rawDraft, for: session.sessionId)
                        }
                        store.setComposerDraft("", for: draftKey)
                        throw error
                    }
                }
            } catch {
                inlineErrorMessage = error.localizedDescription
            }
        }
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
        interactionMode: KotoInteractionMode? = nil
    ) {
        let ceiling = effectiveMaxRuntimeMode
        if let runtimeMode, !KotoStrategyPolicy.isAllowed(runtimeMode, ceiling: ceiling) {
            return
        }

        if let session = selectedSession {
            guard !store.isReadOnly, !isUpdatingStrategy else { return }
            let targetRuntime = runtimeMode ?? session.runtimeMode
            let targetInteraction = interactionMode ?? session.interactionMode
            guard targetRuntime != session.runtimeMode || targetInteraction != session.interactionMode else {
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
                        interactionMode: interactionMode
                    )
                } catch {
                    inlineErrorMessage = "切换策略失败：\(error.localizedDescription)"
                }
            }
        } else {
            if let runtimeMode {
                draftRuntimeMode = KotoStrategyPolicy.clamped(runtimeMode, ceiling: ceiling)
            }
            if let interactionMode {
                draftInteractionMode = interactionMode
            }
        }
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

    // MARK: - Git Branches & Managed Worktree Lifecycle

    func selectDraftProject(_ projectId: String) {
        guard draftProjectId != projectId else { return }
        draftProjectId = projectId
        draftSelectedWorktreeId = nil
        draftWorktreeBaseBranch = ""
        if !draftWorktreeCreateNewBranch {
            draftWorktreeBranch = ""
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

    func presentHandoffSheet() {
        guard let session = selectedSession, !store.isReadOnly else { return }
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
        if mode == .reuseExisting, let projectId = selectedSession?.projectId {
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
        guard let sourceSession = selectedSession, !store.isReadOnly, !isSubmittingHandoff else { return }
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
        let clampedRuntimeMode = KotoStrategyPolicy.clamped(
            sourceSession.runtimeMode,
            ceiling: effectiveMaxRuntimeMode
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
}
