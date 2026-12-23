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
        case .proposals: return "派发请求"
        case .runtimeRequests: return "权限与提问"
        }
    }
}

/// Global Stacked Approval Sheet opened from the floating Approval Orb OR directly via
/// unlock "打开审阅" two-phase APNs wake (Issue #13, Issue #57, Issue #58, ADR-0005/0008).
///
/// Aggregates ALL pending cross-machine **Dispatch Proposals** and **Runtime Requests** across every Machine/Session:
/// - **Two-Phase Fast Wake (Issue #58)**:
///   - Phase 1: Renders 1-RTT `GET /api/v1/approvals/:kind/:id` immediately on open — focusing the
///     target card at the top or immediately presenting its authoritative terminal status (already
///     approved/rejected/resolved on another device, 15m TTL expired, or cancelled) / offline gate
///     BEFORE WebSocket handshake finishes.
///   - Phase 2: Concurrently catches up `lastHubSeq` and target Coding Session detail in background
///     with zero flicker or duplicate popup.
/// - **Dispatch Proposals**: Machine online/offline gating (offline disables approve), Project/branch/dirty state,
///   managed Worktree path, live 1s 15m TTL countdown, pre-approval editable prompt, and one-step
///   `RuntimeMode × InteractionMode` capped by `mindMaxRuntimeMode`.
/// - **Runtime Requests**: Full command/tool & reason, `批准本次` / `本会话允许` / `拒绝` (with optional supplemental
///   instruction), jump-to-session shortcut, and offline read-only gating.
struct KotoIOSApprovalSheetView: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    @State private var selectedFilter: KotoIOSApprovalFilter = .all

    private var focusedTarget: KotoFocusedApprovalTarget? {
        model.apnsCoordinator.activeFocusedTarget
    }

    private var wakePhase: KotoFocusedApprovalWakePhase {
        model.apnsCoordinator.focusedApprovalWakePhase
    }

    var body: some View {
        let stack = model.approvalStackPresentation
        let orderedProposals = Self.prioritizeFocusedProposals(stack.proposals, focusedTarget: focusedTarget)
        let orderedRuntimeRequests = Self.prioritizeFocusedRuntimeRequests(stack.runtimeRequests, focusedTarget: focusedTarget)
        let hasProposals = !orderedProposals.isEmpty
        let hasRuntimeItems = !orderedRuntimeRequests.isEmpty || !stack.unloadedRuntimeRequestSessions.isEmpty
        let showsFilterStrip = hasProposals && hasRuntimeItems
        let hasFocusedPhaseCard = Self.hasDedicatedFocusedCard(
            wakePhase: wakePhase,
            proposals: orderedProposals,
            runtimeRequests: orderedRuntimeRequests
        )

        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Color.clear
                            .frame(height: 0)
                            .id("focused-approval-anchor")

                        if let notice = model.store.lastNotice {
                            KotoTransientNoticeToastView(notice: notice) {
                                if model.store.lastNotice == notice {
                                    model.dismissTransientNotice()
                                }
                            }
                            .transition(.move(edge: .top).combined(with: .opacity))
                        }

                        // Focused two-phase wake status cards (loading skeleton, terminal status, or fallback notice)
                        focusedWakeStatusBanner(
                            proposals: orderedProposals,
                            runtimeRequests: orderedRuntimeRequests
                        )

                        if !model.store.isHubConnected {
                            connectionCatchUpBanner
                        }

                        if showsFilterStrip {
                            approvalFilterBar(
                                totalCount: stack.totalCount,
                                proposalCount: orderedProposals.count,
                                runtimeCount: model.store.pendingRuntimeRequestCount
                            )
                        }

                        if stack.totalCount == 0 && !hasProposals && !hasRuntimeItems && !hasFocusedPhaseCard {
                            emptyApprovalsCard
                        } else {
                            if (selectedFilter == .all || selectedFilter == .proposals), hasProposals {
                                VStack(alignment: .leading, spacing: 10) {
                                    Text("\(model.assistantDisplayName)派发请求 (\(orderedProposals.count))")
                                        .font(KotoDesignTokens.Typography.sectionLabel)
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                                    ForEach(orderedProposals, id: \.proposalId) { proposal in
                                        let isFocused = (focusedTarget?.kind == .dispatchProposal && focusedTarget?.approvalId == proposal.proposalId)
                                        let phase1MachineOnline = Self.phase1MachineOnlineOverride(
                                            store: model.store,
                                            wakePhase: wakePhase,
                                            kind: .dispatchProposal,
                                            approvalId: proposal.proposalId,
                                            machineId: proposal.targetMachineId,
                                            fallback: model.store.isTargetMachineOnlineForDispatch(proposal.targetMachineId)
                                        )
                                        VStack(alignment: .leading, spacing: 6) {
                                            if isFocused {
                                                focusedBadgeStrip(title: "通知定位")
                                            }
                                            KotoIOSBoundDispatchProposalCardView(
                                                model: model,
                                                proposal: proposal,
                                                isFocused: isFocused,
                                                phase1MachineOnlineOverride: phase1MachineOnline
                                            )
                                        }
                                    }
                                }
                            }

                            if (selectedFilter == .all || selectedFilter == .runtimeRequests), hasRuntimeItems {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack(spacing: 6) {
                                        Text("权限请求与补充提问 (\(max(model.store.pendingRuntimeRequestCount, orderedRuntimeRequests.count)))")
                                            .font(KotoDesignTokens.Typography.sectionLabel)
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                        if model.isHydratingApprovals {
                                            ProgressView()
                                                .controlSize(.mini)
                                        }
                                    }

                                    ForEach(orderedRuntimeRequests) { item in
                                        let isFocused = (focusedTarget?.kind == .runtimeRequest && focusedTarget?.approvalId == item.request.requestId)
                                        let phase1MachineOnline = Self.phase1MachineOnlineOverride(
                                            store: model.store,
                                            wakePhase: wakePhase,
                                            kind: .runtimeRequest,
                                            approvalId: item.request.requestId,
                                            machineId: item.machineId,
                                            fallback: item.isTargetMachineOnline
                                        )
                                        VStack(alignment: .leading, spacing: 6) {
                                            if isFocused {
                                                focusedBadgeStrip(title: "通知定位")
                                            }
                                            if item.request.questionGroup != nil {
                                                Button {
                                                    model.jumpToCodingSession(item.request.sessionId)
                                                } label: {
                                                    VStack(alignment: .leading) {
                                                        Text(item.sessionTitle).font(.caption)
                                                        Text(item.request.title)
                                                        Text("前往会话回答").foregroundStyle(KotoDesignTokens.accentColor)
                                                    }
                                                    .frame(maxWidth: .infinity, alignment: .leading)
                                                    .padding(KotoDesignTokens.Spacing.md)
                                                }
                                                .buttonStyle(.plain)
                                            } else {
                                                KotoIOSRuntimeRequestCardView(
                                                    request: item.request,
                                                    contextTitle: item.sessionTitle,
                                                    contextSubtitle: "\(item.projectName) · \(item.machineName)",
                                                    harnessId: item.harnessId,
                                                    isTargetMachineOnline: phase1MachineOnline,
                                                    isHubConnected: model.store.isHubConnected,
                                                    isSubmitting: model.inFlightRuntimeRequestIds.contains(item.request.requestId),
                                                    isFocused: isFocused,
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
                                        }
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
                .onChange(of: focusedTarget?.id) { _, newId in
                    guard newId != nil else { return }
                    selectedFilter = .all
                    withAnimation(.easeInOut(duration: 0.2)) {
                        proxy.scrollTo("focused-approval-anchor", anchor: .top)
                    }
                }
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
                            KotoIcon(.rotateCw, size: KotoDesignTokens.Icon.Size.sm)
                        }
                    }
                    .disabled(!model.store.isHubConnected || model.isHydratingApprovals)
                    .accessibilityLabel("刷新待审批列表")
                }
            }
            .onAppear {
                if focusedTarget != nil {
                    selectedFilter = .all
                }
                model.hydrateApprovalSheetData()
            }
            .onDisappear {
                model.clearFocusedApprovalWake()
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let feedback = model.transientFeedback {
                    HStack(spacing: 6) {
                        KotoIcon(.circleCheck, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.accentColor)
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
            .animation(.easeInOut(duration: 0.18), value: wakePhase)
        }
    }

    // MARK: - Two-Phase Wake Banners & Focused Terminal Card

    @ViewBuilder
    private var connectionCatchUpBanner: some View {
        let isWakingInParallel = (focusedTarget != nil && model.store.isHubConfigured)
        HStack(spacing: 8) {
            if isWakingInParallel {
                ProgressView()
                    .controlSize(.mini)
                Text("已获取最新审批快照 · 正在后台恢复实时连接…")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            } else {
                KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.statusAttention)
                Text("Hub 当前离线 · 仅可查看缓存审批项，批复操作已禁用")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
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

    @ViewBuilder
    private func focusedWakeStatusBanner(
        proposals: [KotoDispatchProposal],
        runtimeRequests: [KotoIOSRuntimeRequestItem]
    ) -> some View {
        switch wakePhase {
        case .idle:
            EmptyView()

        case .loadingSnapshot(let target):
            let alreadyVisible = proposals.contains { $0.proposalId == target.approvalId }
                || runtimeRequests.contains { $0.request.requestId == target.approvalId }
            if !alreadyVisible {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        ProgressView()
                            .controlSize(.small)
                        Text("正在获取最新审批快照…")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    }
                    if let summary = target.summary, !summary.isEmpty {
                        Text(summary)
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(3)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                        .strokeBorder(KotoDesignTokens.accentColor.opacity(0.4), lineWidth: 1)
                )
            }

        case .snapshotReady(let snapshot):
            if snapshot.status != .pending {
                focusedTerminalSnapshotCard(snapshot)
            } else if !snapshot.machineOnline {
                HStack(spacing: 8) {
                    KotoIcon(.monitorX, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.Colors.statusAttention)
                    Text("目标设备「\(snapshot.machineName ?? snapshot.machineId)」当前离线，已禁用批准操作。")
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
                        .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.4), lineWidth: 0.75)
                )
            }

        case .failed(_, let message):
            HStack(spacing: 8) {
                KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusAttention)
                Text("审批快照拉取失败（正在通过 Hub 实时连接恢复）：\(message)")
                    .font(.system(size: 12))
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
    }

    private func focusedTerminalSnapshotCard(_ snapshot: KotoApprovalSnapshotResponse) -> some View {
        let info = Self.terminalPresentation(for: snapshot.status)
        let targetSessionId = snapshot.dispatchProposal?.dispatchedSessionId ?? snapshot.sessionId

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                KotoIcon(info.icon, size: KotoDesignTokens.Icon.Size.base, variant: info.variant, color: info.tint)
                VStack(alignment: .leading, spacing: 2) {
                    Text(info.title)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("\(snapshot.projectName ?? snapshot.projectId ?? "项目") · \(snapshot.machineName ?? snapshot.machineId)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                Spacer(minLength: 4)
                Button("知道了") {
                    model.clearFocusedApprovalWake()
                }
                .font(.system(size: 12, weight: .semibold))
                .buttonStyle(.bordered)
                .controlSize(.small)
            }

            if let detailText = snapshot.dispatchProposal?.title
                ?? snapshot.dispatchProposal?.prompt
                ?? snapshot.runtimeRequest?.title,
               !detailText.isEmpty {
                Text(detailText)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(3)
            }

            if let targetSessionId, !targetSessionId.isEmpty {
                Button {
                    model.jumpToCodingSession(targetSessionId)
                } label: {
                    HStack(spacing: 5) {
                        KotoIcon(.squareArrowUpRight, size: KotoDesignTokens.Icon.Size.xs)
                        Text("查看关联会话")
                    }
                    .font(.system(size: 12.5, weight: .medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(info.tint.opacity(0.4), lineWidth: 1)
        )
    }

    private func focusedBadgeStrip(title: String) -> some View {
        HStack(spacing: 5) {
            KotoIcon(.bellDot, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.accentColor)
            Text(title)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
        }
        .padding(.horizontal, 4)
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
            KotoIcon(.shieldCheck, size: KotoDesignTokens.Icon.Size.hero, color: KotoDesignTokens.Colors.statusOnline)
            Text("当前无待审批事项")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text("当\(model.assistantDisplayName)发起跨设备派发请求，或远程智能体请求工具权限与补充提问时，审批球将实时高亮并在此汇聚。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 48)
        .padding(.horizontal, 20)
    }

    // MARK: - Helpers

    private static func prioritizeFocusedProposals(
        _ proposals: [KotoDispatchProposal],
        focusedTarget: KotoFocusedApprovalTarget?
    ) -> [KotoDispatchProposal] {
        guard let focusedTarget, focusedTarget.kind == .dispatchProposal else {
            return proposals
        }
        return proposals.sorted { lhs, rhs in
            let lMatch = (lhs.proposalId == focusedTarget.approvalId)
            let rMatch = (rhs.proposalId == focusedTarget.approvalId)
            if lMatch != rMatch { return lMatch }
            return false
        }
    }

    private static func prioritizeFocusedRuntimeRequests(
        _ items: [KotoIOSRuntimeRequestItem],
        focusedTarget: KotoFocusedApprovalTarget?
    ) -> [KotoIOSRuntimeRequestItem] {
        guard let focusedTarget, focusedTarget.kind == .runtimeRequest else {
            return items
        }
        return items.sorted { lhs, rhs in
            let lMatch = (lhs.request.requestId == focusedTarget.approvalId)
            let rMatch = (rhs.request.requestId == focusedTarget.approvalId)
            if lMatch != rMatch { return lMatch }
            return false
        }
    }

    private static func hasDedicatedFocusedCard(
        wakePhase: KotoFocusedApprovalWakePhase,
        proposals: [KotoDispatchProposal],
        runtimeRequests: [KotoIOSRuntimeRequestItem]
    ) -> Bool {
        switch wakePhase {
        case .idle:
            return false
        case .loadingSnapshot(let target):
            return !proposals.contains { $0.proposalId == target.approvalId }
                && !runtimeRequests.contains { $0.request.requestId == target.approvalId }
        case .snapshotReady(let snapshot):
            return snapshot.status != .pending
        case .failed:
            return true
        }
    }

    @MainActor
    private static func phase1MachineOnlineOverride(
        store: KotoStore,
        wakePhase: KotoFocusedApprovalWakePhase,
        kind: KotoApprovalKind,
        approvalId: String,
        machineId: String?,
        fallback: Bool
    ) -> Bool {
        if let machineId, let override = store.phase1MachineOnlineByMachineId[machineId] {
            return override
        }
        if case .snapshotReady(let snapshot) = wakePhase,
           snapshot.kind == kind,
           snapshot.approvalId == approvalId,
           let override = store.phase1MachineOnlineByMachineId[snapshot.machineId] {
            return override
        }
        return fallback
    }

    private static func terminalPresentation(
        for status: KotoApprovalSnapshotStatus
    ) -> (icon: KotoIconName, variant: KubaiLineVariant, title: String, tint: Color) {
        switch status {
        case .approved:
            return (.badgeVerified, .fill, "该审批已在另一台设备批准", KotoDesignTokens.Colors.statusOnline)
        case .rejected:
            return (.badgeX, .fill, "该审批已在另一台设备拒绝", KotoDesignTokens.Colors.statusDanger)
        case .resolved:
            return (.circleCheck, .fill, "该会话权限请求已在另一台设备处理", KotoDesignTokens.Colors.statusOnline)
        case .expired:
            return (.clockAlert, .outline, "该审批已超过 15 分钟有效期", KotoDesignTokens.Colors.statusAttention)
        case .cancelled:
            return (.circleSlash, .fill, "该审批已作废（紧急停止或会话取消）", KotoDesignTokens.Colors.statusDanger)
        case .pending, .unknown:
            return (.info, .outline, "审批状态已更新", KotoDesignTokens.accentColor)
        }
    }
}
