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
    var isSubmitting: Bool = false
    var isUpdatingStrategy: Bool = false
    var inFlightRuntimeRequestIds: Set<String> = []
    var inlineErrorMessage: String?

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
}
