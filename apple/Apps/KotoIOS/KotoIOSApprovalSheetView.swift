import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Approval Orb Sheet aggregating pending **Dispatch Proposals** and **Runtime Requests**.
/// Interactive Dispatch Proposal approval works end-to-end in Issue #56; full stacked Runtime Request
/// approval controls and APNs quick-open flow expand cleanly here in Issue #57.
struct KotoIOSApprovalSheetView: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let pendingProposals = model.store.pendingDispatchProposals
        let pendingRequests = model.store.pendingRuntimeRequests
        let totalCount = model.approvalOrbPresentation.totalCount

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if totalCount == 0 {
                        VStack(spacing: 10) {
                            Image(systemName: "checkmark.shield.fill")
                                .font(.system(size: 36))
                                .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                            Text("当前无待审批事项")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("当 Mind 发起跨机派发（Dispatch Proposal）或远程 Harness 请求工具权限（Runtime Request）时，审批球将实时高亮并在此汇聚。")
                                .font(KotoDesignTokens.Typography.bodyCompact)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                        .padding(.horizontal, 20)
                    } else {
                        if !pendingProposals.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("跨机派发审批 · Dispatch Proposals (\(pendingProposals.count))")
                                    .font(KotoDesignTokens.Typography.sectionLabel)
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                                ForEach(pendingProposals, id: \.proposalId) { proposal in
                                    KotoIOSDispatchProposalCardView(
                                        proposal: proposal,
                                        isHubConnected: model.store.isHubConnected,
                                        isTargetMachineOnline: model.store.isTargetMachineOnlineForDispatch(proposal.targetMachineId),
                                        isTargetMachinePanicLocked: model.store.isMachinePanicLocked(proposal.targetMachineId),
                                        worktreePath: model.resolvedWorktreePath(for: proposal),
                                        isSubmitting: model.inFlightDispatchProposalIds.contains(proposal.proposalId),
                                        errorMessage: model.dispatchProposalErrorById[proposal.proposalId],
                                        onApprove: { editedPrompt, runtimeMode, interactionMode in
                                            model.approveDispatchProposal(
                                                proposal,
                                                editedPrompt: editedPrompt,
                                                runtimeMode: runtimeMode,
                                                interactionMode: interactionMode
                                            )
                                        },
                                        onReject: {
                                            model.rejectDispatchProposal(proposal)
                                        },
                                        onJumpToSession: {
                                            model.jumpToSession(from: proposal)
                                        }
                                    )
                                }
                            }
                        }

                        if !pendingRequests.isEmpty || model.store.pendingRuntimeRequestCount > 0 {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("会话内权限审批 · Runtime Requests (\(model.store.pendingRuntimeRequestCount))")
                                    .font(KotoDesignTokens.Typography.sectionLabel)
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                                if pendingRequests.isEmpty {
                                    Text("有 \(model.store.pendingRuntimeRequestCount) 项会话内 Runtime Request 待处理（将在会话监看切片补齐直批）。")
                                        .font(KotoDesignTokens.Typography.bodyCompact)
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                        .padding(12)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(
                                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                                        )
                                } else {
                                    ForEach(pendingRequests, id: \.requestId) { request in
                                        VStack(alignment: .leading, spacing: 4) {
                                            HStack {
                                                Image(systemName: "hand.raised.fill")
                                                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                                Text(request.title)
                                                    .font(.system(size: 14, weight: .semibold))
                                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                Spacer()
                                                Text(request.sessionId)
                                                    .font(.system(size: 10.5, design: .monospaced))
                                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            }
                                            if let message = request.message, !message.isEmpty {
                                                Text(message)
                                                    .font(KotoDesignTokens.Typography.bodyCompact)
                                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                            }
                                        }
                                        .padding(12)
                                        .background(
                                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(KotoDesignTokens.Colors.canvasBackground)
            .navigationTitle("审批中心")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        model.refreshMindAndKanbanState()
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .disabled(!model.store.isHubConnected)
                }
            }
        }
    }
}
