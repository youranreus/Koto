import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

struct SessionCommandOverlay: View {
    let model: KotoIOSModel
    let machine: String
    let harness: KotoHarnessId
    let cwd: String
    let session: KotoCodingSession?
    let selection: ComposerSelection

    @State private var requesting = false

    private var picker: KotoComposerModelPickerPresentation {
        if let session {
            return .buildForExistingSession(
                session: session, catalogEntries: model.store.harnessCatalogEntries(forMachineId: machine))
        }
        let draft = model.newDraft
        return .buildForNewSession(
            catalogEntries: model.readyAgents(machine), selectedHarnessId: harness,
            selectedModelId: draft.model, selectedThinkingLevel: draft.thinking)
    }

    private var busy: Bool {
        guard let session else { return false }
        if requesting || model.isActiveCodingTurnRunning || session.status == .awaitingApproval || session.activeTurnId != nil ||
            session.pendingRuntimeRequestCount > 0 || session.queuedTurnCount > 0 { return true }
        guard let detail = model.store.sessionDetailsById[session.sessionId] else { return false }
        for entry in detail.transcript.reversed() {
            if case .contextCompaction(let payload) = entry.kind { return payload.status == .running }
        }
        return false
    }

    private var commands: KotoSessionCommands {
        .init(compact: session?.capabilities.compactContext == true, busy: busy,
              supportsFastMode: picker.supportsFastMode)
    }

    var body: some View {
        if let trigger = selection.trigger, session != nil || trigger.kind != .file {
            ProjectCompletions(model: model, machine: machine, harness: harness, cwd: cwd,
                               trigger: trigger, selection: selection, commands: commands, run: run)
        }
    }

    private func run(_ action: KotoSessionCommands.Action) {
        switch action {
        case .context, .usage: return // Not offered by the iOS picker.
        case .sessionSettings:
            if let session {
                guard model.activeCodingSessionId == session.sessionId else { return }
                model.openSessionSettingsSheet()
            } else {
                model.choosingTarget = true
            }
        case .compact:
            guard let session, !busy else { return }
            requesting = true
            Task {
                defer { requesting = false }
                let accepted = try? await model.store.compactContext(session: session)
                if accepted != true, model.activeCodingSessionId == session.sessionId {
                    model.codingInlineErrorMessage = "暂时无法压缩上下文，请稍后重试"
                }
            }
        }
    }
}
