import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

private enum KotoIOSApprovalFilter: String, CaseIterable, Identifiable {
    case all
    case proposals
    case runtimeRequests

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return "全部"
        case .proposals: return "跨机派发"
        case .runtimeRequests: return "会话权限"
        }
    }
}

/// Global Stacked Approval Sheet opened directly from the floating Approval Orb (Issue #13, Issue #57, ADR-0005/0008).
///
/// Aggregates ALL pending cross-machine **Dispatch Proposals** and **Runtime Requests** across every Machine/Session:
/// - Auto-hydrates live Dispatch Proposals & pending Runtime Requests on open and manual refresh.
/// - **Dispatch Proposals**: Machine online/offline gating (offline disables approve), Project/branch/dirty state,
///   managed Worktree path, live 1s 15m TTL countdown, pre-approval editable prompt, and one-step
///   `RuntimeMode × InteractionMode` capped by `mindMaxRuntimeMode`.
/// - **Runtime Requests**: Full command/tool & reason, `批准本次` / `本会话允许` / `拒绝` (with optional supplemental
///   instruction), jump-to-session shortcut, and offline read-only gating.
/// - Concurrent CAS `already_resolved` from another device silently collapses the resolved card and displays the
///   lightweight `已在另一台设备处理` toast inside the sheet.
struct KotoIOSApprovalSheetView: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    @State private var selectedFilter: KotoIOSApprovalFilter = .all

    var body: some View {
        let stack = model.approvalStackPresentation
        let hasProposals = !stack.proposals.isEmpty
        let hasRuntimeItems = !stack.runtimeRequests.isEmpty || !stack.unloadedRuntimeRequestSessions.isEmpty
        let showsFilterStrip = hasProposals && hasRuntimeItems

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let notice = model.store.lastNotice {
                        KotoTransientNoticeToastView(notice: notice) {
                            if model.store.lastNotice == notice {
                                model.dismissTransientNotice()
                            }
                        }
                        .transition(.move(edge: .top).combined(with: .opacity))
                    }

                    if !model.store.isHubConnected {
                        HStack(spacing: 8) {
                            Image(systemName: "wifi.slash")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                            Text("Hub 当前离线 · 仅可查看缓存审批项，批复操作已禁用")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                    }

                    if showsFilterStrip {
                        approvalFilterBar(
                            totalCount: stack.totalCount,
                            proposalCount: stack.proposals.count,
                            runtimeCount: model.store.pendingRuntimeRequestCount
                        )
                    }

                    if stack.totalCount == 0 && !hasProposals && !hasRuntimeItems {
                        emptyApprovalsCard
                    } else {
                        if (selectedFilter == .all || selectedFilter == .proposals), hasProposals {
                            VStack(alignment: .leading, spacing: 10) {
                                Text("跨机派发审批 · Dispatch Proposals (\(stack.proposals.count))")
                                    .font(KotoDesignTokens.Typography.sectionLabel)
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                                ForEach(stack.proposals, id: \.proposalId) { proposal in
                                    KotoIOSBoundDispatchProposalCardView(model: model, proposal: proposal)
                                }
                            }
                        }

                        if (selectedFilter == .all || selectedFilter == .runtimeRequests), hasRuntimeItems {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack(spacing: 6) {
                                    Text("会话内权限审批 · Runtime Requests (\(model.store.pendingRuntimeRequestCount))")
                                        .font(KotoDesignTokens.Typography.sectionLabel)
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    if model.isHydratingApprovals {
                                        ProgressView()
                                            .controlSize(.mini)
                                    }
                                }

                                ForEach(stack.runtimeRequests) { item in
                                    KotoIOSRuntimeRequestCardView(
                                        request: item.request,
                                        contextTitle: item.sessionTitle,
                                        contextSubtitle: "\(item.projectName) · \(item.machineName)",
                                        harnessId: item.harnessId,
                                        isTargetMachineOnline: item.isTargetMachineOnline,
                                        isHubConnected: model.store.isHubConnected,
                                        isSubmitting: model.inFlightRuntimeRequestIds.contains(item.request.requestId),
                                        errorMessage: model.runtimeRequestErrorById[item.request.requestId],
                                        onRespond: { decision, optionId, payload in
                                            model.respondToRuntimeRequest(
                                                item.request,
                                                decision: decision,
                                                selectedOptionId: optionId,
                                                responsePayload: payload
                                            )
                                        },
                                        onJumpToSession: {
                                            model.jumpToCodingSession(item.request.sessionId)
                                        }
                                    )
                                }

                                ForEach(stack.unloadedRuntimeRequestSessions, id: \.sessionId) { session in
                                    unloadedRuntimeRequestSessionCard(session)
                                }
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(KotoDesignTokens.Colors.canvasBackground)
            .navigationTitle(stack.totalCount > 0 ? "审批中心 (\(stack.totalCount))" : "审批中心")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        model.hydrateApprovalSheetData()
                    } label: {
                        if model.isHydratingApprovals {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .disabled(!model.store.isHubConnected || model.isHydratingApprovals)
                    .accessibilityLabel("刷新待审批列表")
                }
            }
            .onAppear {
                model.hydrateApprovalSheetData()
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let feedback = model.transientFeedback {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                        Text(feedback)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .kotoFloatingControlGlass(interactive: false)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 12)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.easeInOut(duration: 0.18), value: model.store.lastNotice)
            .animation(.easeInOut(duration: 0.18), value: model.transientFeedback)
            .animation(.easeInOut(duration: 0.18), value: stack.totalCount)
        }
    }

    // MARK: - Filter Pills

    private func approvalFilterBar(totalCount: Int, proposalCount: Int, runtimeCount: Int) -> some View {
        HStack(spacing: 8) {
            filterChip(.all, count: totalCount)
            filterChip(.proposals, count: proposalCount)
            filterChip(.runtimeRequests, count: runtimeCount)
            Spacer(minLength: 0)
        }
    }

    private func filterChip(_ filter: KotoIOSApprovalFilter, count: Int) -> some View {
        let isSelected = (selectedFilter == filter)
        return Button {
            withAnimation(.easeInOut(duration: 0.15)) {
                selectedFilter = filter
            }
        } label: {
            HStack(spacing: 5) {
                Text(filter.label)
                    .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                Text("\(count)")
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
            }
            .foregroundStyle(isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 11)
            .padding(.vertical, 6)
            .background(
                Capsule()
                    .fill(
                        isSelected
                            ? KotoDesignTokens.accentColor.opacity(0.14)
                            : KotoDesignTokens.Colors.surfaceElevated
                    )
            )
            .overlay(
                Capsule()
                    .strokeBorder(
                        isSelected ? KotoDesignTokens.accentColor.opacity(0.45) : KotoDesignTokens.Colors.borderSubtle,
                        lineWidth: isSelected ? 0.8 : 0.5
                    )
            )
        }
        .buttonStyle(.plain)
    }

    // MARK: - Unloaded / Offline Runtime Request Session Fallback Card

    private func unloadedRuntimeRequestSessionCard(_ session: KotoCodingSession) -> some View {
        let projectName = model.store.projectsById[session.projectId]?.name ?? session.projectId
        let machine = model.store.machinesById[session.machineId]
        let machineName = machine?.name ?? session.machineId
        let isOnline = model.store.isSessionWritable(session.sessionId)

        return HStack(spacing: 10) {
            KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false, iconSize: 16)
            VStack(alignment: .leading, spacing: 3) {
                Text(session.title.isEmpty ? session.sessionId : session.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                Text(
                    isOnline
                        ? "\(projectName) · \(machineName) · \(session.pendingRuntimeRequestCount) 项待审批（点击进入详情）"
                        : "\(projectName) · \(machineName)（离线，暂不可批复）"
                )
                .font(.system(size: 11.5))
                .foregroundStyle(isOnline ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.Colors.textSecondary)
                .lineLimit(2)
            }
            Spacer(minLength: 4)
            Button("查看") {
                model.jumpToCodingSession(session.sessionId)
            }
            .font(.system(size: 12, weight: .semibold))
            .buttonStyle(.bordered)
            .controlSize(.small)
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

    // MARK: - Empty State

    private var emptyApprovalsCard: some View {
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
    }
}
