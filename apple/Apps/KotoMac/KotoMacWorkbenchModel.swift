import AppKit
import Foundation
import KotoCore
import KotoDesign
import KotoProtocol
import Observation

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
    var isSubmitting: Bool = false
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

    var currentDraftText: String {
        get { store.composerDraft(for: composerTarget.draftKey) }
        set { store.setComposerDraft(newValue, for: composerTarget.draftKey) }
    }

    var composerGate: KotoComposerGateState {
        KotoComposerGateState.evaluate(
            connectionState: store.connectionState,
            draftText: currentDraftText,
            target: composerTarget,
            isSubmitting: isSubmitting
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
            draftProjectId = project.projectId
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
                    let session = try await store.createSession(
                        projectId: projectId,
                        harnessId: draftHarnessId,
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

    func respondToRuntimeRequest(
        _ request: KotoRuntimeRequest,
        decision: KotoRuntimeRequestDecision,
        optionId: String? = nil
    ) {
        guard !store.isReadOnly else { return }
        inlineErrorMessage = nil
        Task {
            do {
                try await store.respondToRuntimeRequest(
                    sessionId: request.sessionId,
                    requestId: request.requestId,
                    decision: decision,
                    selectedOptionId: optionId
                )
            } catch {
                inlineErrorMessage = "处理审批请求失败：\(error.localizedDescription)"
            }
        }
    }
}
