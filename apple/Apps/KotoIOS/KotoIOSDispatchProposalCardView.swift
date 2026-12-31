import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

struct DispatchReview: View {
  let model: KotoIOSModel
  let proposal: KotoDispatchProposal
  var compact = false
  @State private var expanded = false
  @State private var prompt = ""
  @State private var mode = 0
  private var modes: [KotoRuntimeMode] {
    KotoDispatchPolicyPresentation.allowedRuntimeModes(
      for: proposal.targetHarnessId, ceiling: proposal.mindMaxRuntimeMode)
  }

  var body: some View {
    let p = proposal
    let store = model.store
    let interrupt = p.action == .interruptCodingSession
    let pending =
      p.status == .pending
      && !KotoDispatchProposalPresentation.ttlCountdown(expiresAt: p.expiresAt, now: .now).isExpired
    let busy = model.inFlightDispatchProposalIds.contains(p.proposalId)
    let reason = KotoDispatchProposalPresentation.approvalBlockReason(
      isHubConnected: store.isHubConnected,
      isTargetMachineOnline: store.isTargetMachineOnlineForDispatch(p.targetMachineId),
      isTargetMachinePanicLocked: store.isMachinePanicLocked(p.targetMachineId), isExpired: false)
    Group {
      if compact {
        if pending {
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              KotoIcon(.monitor, color: .orange)
              Text(p.title ?? KotoDispatchProposalPresentation.actionLabel(for: p.action)).font(
                .subheadline.bold())
              Spacer()
              Countdown(expiry: p.expiresAt)
            }
            Text(
              [
                p.targetMachineName, p.targetProjectName,
                KotoDispatchProposalPresentation.actionLabel(for: p.action),
                interrupt
                  ? ""
                  : KotoStrategyPolicy.displayName(
                    for: modes.indices.contains(mode) ? modes[mode] : p.requestedRuntimeMode),
              ]
              .filter { !$0.isEmpty }.joined(separator: " · ")
            ).font(.footnote).foregroundStyle(.secondary)
            if expanded {
              Text(
                KotoDispatchProposalPresentation.workspaceSummary(
                  for: p.workspace, worktreePath: model.resolvedWorktreePath(for: p)))
              if let note = p.reason { Text(note) }
              if interrupt { Text(p.prompt) } else { editor }
            }
            if let warning = model.dispatchProposalErrorById[p.proposalId] ?? reason {
              Text(warning).foregroundStyle(.secondary)
            }
            CompactReviewActions(title: "查看任务", expanded: $expanded) {
              HStack {
                Button { model.rejectDispatchProposal(p) } label: {
                  CompactActionLabel(title: "拒绝")
                }.disabled(busy || !store.canRejectDispatchProposal(p))
                Button { approve() } label: {
                  CompactActionLabel(title: interrupt ? "允许中断" : "允许派发")
                }.buttonStyle(.borderedProminent)
                  .disabled(busy || reason != nil || !validPrompt)
              }
            }
          }.font(.footnote).padding(12).overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl).stroke(KotoDesignTokens.Colors.borderSubtle))
        } else {
          let status =
            p.status == .pending
            ? "已过期" : KotoDispatchProposalPresentation.statusPresentation(for: p.status).label
          Text(status + " · " + (p.title ?? p.targetProjectName)).font(.subheadline)
            .foregroundStyle(.secondary).lineLimit(1)
        }
      } else {
        List {
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              Text(p.title ?? KotoDispatchProposalPresentation.actionLabel(for: p.action)).font(
                .headline)
              Spacer()
              if pending { Countdown(expiry: p.expiresAt) }
            }
            Text(p.targetMachineName + " · " + p.targetProjectName).font(.footnote).foregroundStyle(
              .secondary)
            Text(
              KotoDispatchProposalPresentation.workspaceSummary(
                for: p.workspace, worktreePath: model.resolvedWorktreePath(for: p)))
            if let note = p.reason { Text(note) }
          }
          if pending && !interrupt {
            editor
          } else {
            Text(p.editedPrompt ?? p.prompt).textSelection(.enabled)
          }
          if !pending {
            Text(
              p.status == .pending
                ? "已过期" : KotoDispatchProposalPresentation.statusPresentation(for: p.status).label)
          } else if let warning = model.dispatchProposalErrorById[p.proposalId] ?? reason {
            Text(warning).foregroundStyle(.secondary)
          }
          if p.targetSessionId != nil || p.dispatchedSessionId != nil {
            Button("前往会话") { model.jumpToSession(from: p) }
          }
        }
      }
    }.onAppear {
      prompt = p.editedPrompt ?? p.prompt
      let initial = KotoStrategyPolicy.defaultRuntimeMode(
        for: p.targetHarnessId, capabilities: nil, ceiling: p.mindMaxRuntimeMode, preferred: p.requestedRuntimeMode)
      mode = initial.flatMap { modes.firstIndex(of: $0) } ?? 0
    }.safeAreaInset(edge: .bottom) {
      if pending && !compact {
        ReviewButtons(
          reject: { model.rejectDispatchProposal(p) }, label: interrupt ? "允许中断" : "允许派发",
          disabled: busy || reason != nil || !validPrompt,
          rejectDisabled: busy || !store.isHubConnected
        ) {
          approve()
        }
      }
    }
  }

  private var validPrompt: Bool {
    proposal.action == .interruptCodingSession
      || (modes.indices.contains(mode)
        && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  @ViewBuilder private var editor: some View {
    TextField("任务内容", text: $prompt, axis: .vertical).lineLimit(3...12)
    Picker("执行权限", selection: $mode) {
      ForEach(modes.indices, id: \.self) { i in
        Text(KotoStrategyPolicy.displayName(for: modes[i])).tag(i)
      }
    }
    if modes.isEmpty { Text("当前设备的权限不足") }
  }

  private func approve() {
    guard model.store.isDispatchProposalApprovable(proposal), validPrompt else { return }
    model.approveDispatchProposal(
      proposal, editedPrompt: prompt,
      runtimeMode: modes.indices.contains(mode) ? modes[mode] : proposal.requestedRuntimeMode,
      interactionMode: .default)
  }
}
