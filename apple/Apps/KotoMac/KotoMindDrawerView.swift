import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Right Mind drawer anchored beside the Mind Session canvas.
/// Uses a calm solid surface with 0.5pt hairline border and flat un-nested sections per docs/spec/koto-v1.md §5.3.
struct KotoMindDrawerView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        HStack(spacing: 0) {
            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle)
                .frame(width: 0.5)

            VStack(alignment: .leading, spacing: 0) {
                drawerHeader
                    .padding(.horizontal, 14)
                    .padding(.top, 38)
                    .padding(.bottom, 10)

                tabBar
                    .padding(.horizontal, 14)
                    .padding(.bottom, 10)

                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderSubtle)
                    .frame(height: 0.5)

                Group {
                    switch model.selectedMindDrawerTab {
                    case .overview:
                        overviewAndSettingsTab
                    case .machines:
                        machinesPostureTab
                    case .kanban:
                        KotoKanbanDrawerSectionView(model: model)
                            .padding(14)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            .background(KotoDesignTokens.Colors.sidebarBackground)
        }
        .onAppear {
            if model.store.isHubConnected && !model.hasLoadedMindSettingsDraft {
                model.loadMindSettings(forceSyncDraft: true)
            }
        }
    }

    // MARK: - Header & 3-Tab Switcher

    private var drawerHeader: some View {
        let anchor = model.mindAnchorPresentation
        return HStack(spacing: 8) {
            KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.sm)
                .foregroundStyle(KotoDesignTokens.accentColor)

            VStack(alignment: .leading, spacing: 1) {
                Text("\(model.assistantDisplayName)设置与状态")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text("Hub · \(anchor.hubStatusLabel)")
                    .font(.system(size: 11))
                    .foregroundStyle(anchor.hubStatusTint)
            }

            Spacer(minLength: 0)

            Button {
                model.refreshMindWorkbenchState()
            } label: {
                KotoIcon(.rotateCw, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .disabled(!model.store.isHubConnected)
            .kotoPointerCursor(model.store.isHubConnected)
            .help("刷新状态、设置与任务看板")

            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    model.isMindDrawerOpen = false
                }
            } label: {
                KotoIcon(.x, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("收起抽屉")
        }
    }

    private var tabBar: some View {
        HStack(spacing: 4) {
            ForEach(KotoMindDrawerTab.allCases) { tab in
                let isSelected = model.selectedMindDrawerTab == tab
                Button {
                    model.selectMindDrawerTab(tab)
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(tab.icon, size: 11)
                        Text(tab.title)
                            .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                            .lineLimit(1)
                        if tab == .overview, model.pendingDispatchProposalCount > 0 {
                            Text("\(model.pendingDispatchProposalCount)")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 4.5)
                                .padding(.vertical, 0.5)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.statusDanger)
                                )
                        }
                        if tab == .kanban, model.mindAnchorPresentation.reviewPendingTaskCount > 0 {
                            Text("\(model.mindAnchorPresentation.reviewPendingTaskCount)")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                .padding(.horizontal, 4.5)
                                .padding(.vertical, 0.5)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.16))
                                )
                        }
                    }
                    .foregroundStyle(
                        isSelected
                            ? KotoDesignTokens.Colors.textPrimary
                            : KotoDesignTokens.Colors.textSecondary
                    )
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(isSelected ? KotoDesignTokens.Colors.cardSelected : Color.clear)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .strokeBorder(
                                isSelected ? KotoDesignTokens.Colors.borderSubtle : Color.clear,
                                lineWidth: 0.5
                            )
                    )
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
            }
        }
        .padding(3)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }

    // MARK: - Tab 1: Mind 概览与配置

    private var overviewAndSettingsTab: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                globalPanicControlSection

                sectionDivider

                pendingDispatchProposalsSection

                sectionDivider

                sidecarStatusSection

                sectionDivider

                mindSessionsSection

                sectionDivider

                mindSettingsEditorSection

                if let settings = model.store.mindSettings {
                    sectionDivider
                    managedConstraintsSection(settings)
                }
            }
            .padding(14)
        }
    }

    // MARK: - Global Panic Stop Control & Pending Dispatch Proposals Summary

    private var globalPanicControlSection: some View {
        let isGlobalLocked = model.store.isGlobalPanicActive
        let isHubConnected = model.store.isHubConnected
        let isBusy = model.isMutatingGlobalPanic

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                KotoIcon(
                    isGlobalLocked ? .octagonAlert : .shieldHalf,
                    size: KotoDesignTokens.Icon.Size.xs,
                    variant: isGlobalLocked ? .fill : .outline
                )
                .foregroundStyle(isGlobalLocked ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textTertiary)

                Text("紧急停止")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(isGlobalLocked ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textTertiary)

                Spacer(minLength: 0)

                if isGlobalLocked {
                    Text("全局已锁定")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(KotoDesignTokens.Colors.statusDanger))
                }
            }

            if let errorMsg = model.panicActionErrorMessage, !errorMsg.isEmpty {
                Text(errorMsg)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if isGlobalLocked {
                VStack(alignment: .leading, spacing: 6) {
                    Text("全局紧急停止已激活：所有设备的\(model.assistantDisplayName)派发已降级锁定为只读，待审批派发请求已作废，\(model.assistantDisplayName)发起的活跃会话已中断。")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)

                    if let reason = model.store.globalPanic?.reason ?? model.store.hubState?.panicReason,
                       !reason.isEmpty {
                        Text("原因：\(reason)")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }

                    if model.isConfirmingGlobalPanicClear {
                        sectionDivider
                            .padding(.vertical, 2)

                        VStack(alignment: .leading, spacing: 6) {
                            Text("确认环境安全并解除全局锁定？（如单台设备存在独立本机锁定，仍需在对应设备单独解除）")
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)

                            HStack(spacing: 8) {
                                Button(isBusy ? "解除中…" : "确认解除全局锁定") {
                                    model.clearGlobalPanicStop()
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(isHubConnected && !isBusy ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary.opacity(0.4))
                                )
                                .disabled(!isHubConnected || isBusy)
                                .kotoPointerCursor(isHubConnected && !isBusy)

                                Button("取消") {
                                    model.isConfirmingGlobalPanicClear = false
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .kotoPointerCursor()
                            }
                        }
                    } else {
                        Button {
                            model.isConfirmingGlobalPanicClear = true
                            model.panicActionErrorMessage = nil
                        } label: {
                            HStack(spacing: 5) {
                                KotoIcon(.lockOpen, size: KotoDesignTokens.Icon.Size.xs)
                                Text("解除全局锁定…")
                                    .font(.system(size: 11.5, weight: .semibold))
                            }
                            .foregroundStyle(isHubConnected ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textTertiary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5.5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.canvasBackground)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.4), lineWidth: 0.5)
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(!isHubConnected || isBusy)
                        .kotoPointerCursor(isHubConnected && !isBusy)
                    }
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.08))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.35), lineWidth: 0.5)
                )
            } else if model.isConfirmingGlobalPanicTrigger {
                VStack(alignment: .leading, spacing: 8) {
                    Text("确认触发全局紧急停止？将立即把全部在线设备锁定为只读、作废全部待审批派发请求，并中断所有\(model.assistantDisplayName)发起的活跃会话。")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)

                    TextField("停止原因（可选，记入审计日志）", text: $model.globalPanicReasonDraft)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 11.5))
                        .disabled(isBusy)

                    HStack(spacing: 8) {
                        Button(isBusy ? "执行中…" : "确认全局紧急停止") {
                            model.triggerGlobalPanicStop()
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(isHubConnected && !isBusy ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textTertiary.opacity(0.4))
                        )
                        .disabled(!isHubConnected || isBusy)
                        .kotoPointerCursor(isHubConnected && !isBusy)

                        Button("取消") {
                            model.isConfirmingGlobalPanicTrigger = false
                            model.globalPanicReasonDraft = ""
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .kotoPointerCursor()
                    }
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.07))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.35), lineWidth: 0.5)
                )
            } else {
                HStack(spacing: 8) {
                    Text("一键暂停全部跨设备派发并中断\(model.assistantDisplayName)活跃会话")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(2)

                    Spacer(minLength: 4)

                    Button {
                        model.isConfirmingGlobalPanicTrigger = true
                        model.panicActionErrorMessage = nil
                    } label: {
                        HStack(spacing: 4) {
                            KotoIcon(.octagonAlert, size: KotoDesignTokens.Icon.Size.xs)
                            Text("全局紧急停止")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        .foregroundStyle(isHubConnected ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textTertiary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(
                                    isHubConnected
                                        ? KotoDesignTokens.Colors.statusDanger.opacity(0.10)
                                        : KotoDesignTokens.Colors.surfaceSubtle
                                )
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!isHubConnected || isBusy)
                    .kotoPointerCursor(isHubConnected && !isBusy)
                    .help(isHubConnected ? "触发全局紧急停止（需二次确认）" : "Hub 未连接，无法触发全局紧急停止；本机单机紧急停止可前往「设备状态」页操作")
                }
            }
        }
    }

    private var pendingDispatchProposalsSection: some View {
        let pending = model.pendingDispatchProposals
        let recentResolved = model.store.dispatchProposals
            .filter { $0.status != .pending }
            .prefix(3)

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("待审批派发（\(pending.count)）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(
                        pending.isEmpty
                            ? KotoDesignTokens.Colors.textTertiary
                            : KotoDesignTokens.Colors.statusAttention
                    )
                Spacer(minLength: 0)
                if model.store.isHubConnected {
                    Button {
                        Task {
                            _ = try? await model.store.refreshDispatchProposals(limit: 100)
                        }
                    } label: {
                        KotoIcon(.rotateCw, size: 11)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                    .help("刷新待审批派发列表")
                }
            }

            if pending.isEmpty {
                Text("当前无待审批的跨设备派发请求。")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            } else {
                TimelineView(.periodic(from: .now, by: 1.0)) { context in
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(pending, id: \.proposalId) { proposal in
                            drawerPendingProposalRow(proposal, now: context.date)
                        }
                    }
                }
            }

            if !recentResolved.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("最近处理记录")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .padding(.top, 2)

                    ForEach(Array(recentResolved), id: \.proposalId) { proposal in
                        let statusInfo = KotoDispatchProposalPresentation.statusPresentation(for: proposal.status)
                        HStack(spacing: 6) {
                            Text(statusInfo.label)
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(statusInfo.tint)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(
                                    Capsule().fill(statusInfo.tint.opacity(0.12))
                                )

                            Text("\(proposal.targetProjectName) · \(KotoDispatchProposalPresentation.actionLabel(for: proposal.action))")
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)

                            Spacer(minLength: 4)

                            if proposal.dispatchedSessionId != nil || proposal.targetSessionId != nil {
                                Button("查看会话") {
                                    model.jumpToCodingSession(fromProposal: proposal)
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .kotoPointerCursor()
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
        }
    }

    private func drawerPendingProposalRow(_ proposal: KotoDispatchProposal, now: Date) -> some View {
        let countdown = KotoDispatchProposalPresentation.ttlCountdown(expiresAt: proposal.expiresAt, now: now)
        let isOnline = model.isTargetMachineOnline(for: proposal)
        let isLocked = model.isTargetMachinePanicLocked(for: proposal)
        let isSubmitting = model.inFlightDispatchProposalIds.contains(proposal.proposalId)
        let canReject = model.store.canRejectDispatchProposal(proposal, now: now) && !isSubmitting

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle()
                    .fill(
                        isLocked
                            ? KotoDesignTokens.Colors.statusDanger
                            : (isOnline ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                    )
                    .frame(width: 6, height: 6)

                Text(KotoDispatchProposalPresentation.actionLabel(for: proposal.action))
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)

                Spacer(minLength: 4)

                Text(countdown.text)
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .foregroundStyle(
                        countdown.isExpired || countdown.isUrgent
                            ? KotoDesignTokens.Colors.statusDanger
                            : KotoDesignTokens.Colors.statusAttention
                    )
            }

            Text("\(proposal.targetMachineName) · \(proposal.targetProjectName)\(proposal.workspace.branch.map { " (\($0))" } ?? "")")
                .font(.system(size: 10.5))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)

            Text(proposal.editedPrompt ?? proposal.prompt)
                .font(.system(size: 11))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .lineLimit(2)

            HStack(spacing: 8) {
                Button {
                    model.jumpToDispatchProposalInMind(proposal)
                } label: {
                    Text("在会话中审阅")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                .fill(KotoDesignTokens.accentColor.opacity(0.12))
                        )
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()

                Button {
                    model.rejectDispatchProposal(proposal)
                } label: {
                    Text(isSubmitting ? "处理中…" : "拒绝")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(canReject ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textTertiary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
                .disabled(!canReject)
                .kotoPointerCursor(canReject)

                Spacer(minLength: 0)

                if !isOnline {
                    Text("目标离线")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                } else if isLocked {
                    Text("已紧急停止")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                }
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.cardSelected)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.35), lineWidth: 0.5)
        )
    }

    private var sidecarStatusSection: some View {
        let sidecar = model.store.mindSidecar
        let badge = sidecar.map { KotoMindSettingsPresentation.sidecarBadge(for: $0.status) }

        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("\(model.assistantDisplayName)服务状态")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                if let badge {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(badge.tint)
                            .frame(width: 6, height: 6)
                        Text(badge.label)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(badge.tint)
                    }
                } else {
                    Text(model.store.isHubConnected ? "未上报" : "Hub 离线")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            }

            if let sidecar {
                HStack(spacing: 12) {
                    if let profile = sidecar.profileId, !profile.isEmpty {
                        HStack(spacing: 4) {
                            KotoIcon(.userRound, size: KotoDesignTokens.Icon.Size.xs)
                            Text(profile)
                        }
                    }
                    if sidecar.restartCount > 0 {
                        HStack(spacing: 4) {
                            KotoIcon(.rotateCcw, size: KotoDesignTokens.Icon.Size.xs)
                            Text("重启 \(sidecar.restartCount) 次")
                        }
                    }
                }
                .font(.system(size: 11))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                if let lastError = sidecar.lastError, !lastError.isEmpty {
                    Text(lastError)
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
                }
            }
        }
    }

    private var mindSessionsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("会话（\(model.store.mindSessions.count)）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                Button {
                    model.createNewMindSession()
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.plus, size: KotoDesignTokens.Icon.Size.xs)
                        Text("新建")
                    }
                    .font(.system(size: 11, weight: .semibold))
                }
                .buttonStyle(.borderless)
                .foregroundStyle(KotoDesignTokens.accentColor)
                .disabled(!model.store.isHubConnected || model.isMutatingMindSession)
                .kotoPointerCursor(model.store.isHubConnected && !model.isMutatingMindSession)
            }

            if model.store.mindSessions.isEmpty {
                Text("还没有会话。")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(model.store.mindSessions, id: \.sessionId) { session in
                        let isSelected = model.activeMindSessionId == session.sessionId
                        let isRenaming = model.renamingMindSessionId == session.sessionId

                        HStack(spacing: 6) {
                            if isRenaming {
                                TextField("重命名会话", text: $model.mindRenameDraftTitle)
                                    .textFieldStyle(.roundedBorder)
                                    .font(.system(size: 11.5))
                                    .onSubmit {
                                        model.commitRenameMindSession(sessionId: session.sessionId)
                                    }
                                Button("保存") {
                                    model.commitRenameMindSession(sessionId: session.sessionId)
                                }
                                .buttonStyle(.borderless)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                            } else {
                                Button {
                                    model.selectMindSession(session.sessionId)
                                } label: {
                                    HStack(spacing: 6) {
                                        Circle()
                                            .fill(
                                                session.status == .unknownTurn
                                                    ? KotoDesignTokens.Colors.statusAttention
                                                    : (session.status == .running
                                                        ? KotoDesignTokens.Colors.statusRunning
                                                        : KotoDesignTokens.Colors.textTertiary.opacity(0.45))
                                            )
                                            .frame(width: 6, height: 6)
                                        Text(session.title.isEmpty ? "未命名会话" : session.title)
                                            .font(.system(size: 12, weight: isSelected ? .semibold : .regular))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                            .lineLimit(1)
                                        Spacer(minLength: 4)
                                        Text(KotoRelativeTimeFormatter.format(isoTimestamp: session.updatedAt))
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .kotoPointerCursor()

                                if model.store.isHubConnected {
                                    Button {
                                        model.beginRenameMindSession(session)
                                    } label: {
                                        KotoIcon(.pencil, size: 11)
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }
                                    .buttonStyle(.plain)
                                    .kotoPointerCursor()
                                    .help("重命名")

                                    Button {
                                        model.requestDeleteMindSession(session)
                                    } label: {
                                        KotoIcon(.trash, size: 11)
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }
                                    .buttonStyle(.plain)
                                    .kotoPointerCursor()
                                    .help("删除")
                                }
                            }
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : Color.clear)
                        )
                    }
                }
            }
        }
    }

    private var mindSettingsEditorSection: some View {
        let settings = model.store.mindSettings
        let canEdit = model.store.isHubConnected && !model.isSavingMindSettings

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("\(model.assistantDisplayName)设置")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                if model.isLoadingMindSettings {
                    ProgressView()
                        .controlSize(.mini)
                }
            }

            if !model.store.isHubConnected && settings == nil {
                Text("连接 Hub 后可修改\(model.assistantDisplayName)名称、模型、API Key 与人格设置。")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            } else {
                // Assistant Display Name
                VStack(alignment: .leading, spacing: 4) {
                    Text("助理名称")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    TextField("默认「助理」，留空恢复默认", text: $model.mindSettingsDisplayNameDraft)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12))
                        .disabled(!canEdit)
                }

                // Provider
                VStack(alignment: .leading, spacing: 4) {
                    Text("模型服务商")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    HStack(spacing: 6) {
                        TextField("例如：anthropic / openai / openrouter", text: $model.mindSettingsProviderDraft)
                            .textFieldStyle(.roundedBorder)
                            .font(.system(size: 12))
                            .disabled(!canEdit)

                        Menu {
                            ForEach(KotoMindSettingsPresentation.commonProviders, id: \.self) { provider in
                                Button(provider) {
                                    model.mindSettingsProviderDraft = provider
                                }
                            }
                        } label: {
                            KotoIcon(.circleChevronDown, size: KotoDesignTokens.Icon.Size.sm)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .menuStyle(.borderlessButton)
                        .menuIndicator(.hidden)
                        .fixedSize()
                        .disabled(!canEdit)
                    }
                }

                // Model
                VStack(alignment: .leading, spacing: 4) {
                    Text("模型")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    TextField("例如：claude-sonnet-4-6 / gpt-5.4", text: $model.mindSettingsModelDraft)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12, design: .monospaced))
                        .disabled(!canEdit)
                }

                // Reasoning Effort
                VStack(alignment: .leading, spacing: 4) {
                    Text("思考深度")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Picker("", selection: $model.mindSettingsEffortDraft) {
                        ForEach(KotoMindSettingsPresentation.reasoningEffortOptions, id: \.value) { opt in
                            Text(opt.label).tag(opt.value)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .disabled(!canEdit)
                }

                // API Key (masked on read, optional replace or explicit clear)
                let editedProviderKeyStatus = settings.map {
                    KotoMindSettingsPresentation.apiKeyStatus(
                        forProviderDraft: model.mindSettingsProviderDraft,
                        in: $0
                    )
                }
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("API Key")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        Spacer(minLength: 0)
                        if let editedProviderKeyStatus {
                            Text(editedProviderKeyStatus.summaryText)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(
                                    editedProviderKeyStatus.configured
                                        ? KotoDesignTokens.Colors.statusOnline
                                        : KotoDesignTokens.Colors.textTertiary
                                )
                        }
                    }

                    HStack(spacing: 6) {
                        SecureField("留空保持不变，输入新 Key 覆盖…", text: $model.mindSettingsApiKeyDraft)
                            .textFieldStyle(.roundedBorder)
                            .font(.system(size: 12, design: .monospaced))
                            .disabled(!canEdit)

                        if editedProviderKeyStatus?.configured == true {
                            Button("清除") {
                                model.clearMindApiKey()
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(!canEdit)
                            .kotoPointerCursor(canEdit)
                        }
                    }
                }

                // SOUL.md editor
                VStack(alignment: .leading, spacing: 4) {
                    Text("人格与长期原则")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    TextEditor(text: $model.mindSettingsSoulDraft)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .frame(minHeight: 130, maxHeight: 200)
                        .padding(6)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.canvasBackground)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                        .disabled(!canEdit)
                }

                if let errorMessage = model.mindSettingsErrorMessage {
                    Text(errorMessage)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                } else if let feedback = model.mindSettingsFeedbackMessage {
                    Text(feedback)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                }

                HStack(spacing: 8) {
                    Button {
                        model.saveMindSettings()
                    } label: {
                        Text(model.isSavingMindSettings ? "保存中…" : "保存配置")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(KotoDesignTokens.accentColor)
                    .controlSize(.small)
                    .disabled(!canEdit || !model.hasUnsavedMindSettingsChanges)
                    .kotoPointerCursor(canEdit && model.hasUnsavedMindSettingsChanges)

                    if let settings, model.hasUnsavedMindSettingsChanges {
                        Button("还原") {
                            model.applyMindSettingsToDrafts(settings)
                        }
                        .buttonStyle(.borderless)
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
            }
        }
    }

    private func managedConstraintsSection(_ settings: KotoMindSettings) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                KotoIcon(.shieldLock, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Text("安全基线（只读）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            Text("外部消息通道与非本机端口已由 Hub 强制关闭，仅在 Hub 内部安全运行。")
                .font(.system(size: 11))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if !settings.managedLockedKeys.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(settings.managedLockedKeys, id: \.self) { key in
                        Text("• \(KotoMindSettingsPresentation.lockedKeyDescription(for: key))")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .padding(.top, 2)
            }
        }
    }

    // MARK: - Tab 2: Machine 状态态势

    private var machinesPostureTab: some View {
        let items = model.machinePostureItems

        return ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("已连接设备（\(items.count)）")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Spacer(minLength: 0)
                    Button("Hub 与设备设置") {
                        model.openSettings(tab: .hub)
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .kotoPointerCursor()
                }

                if items.isEmpty {
                    Text("当前尚未检测到已连接的设备。")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .padding(.vertical, 16)
                } else {
                    ForEach(items) { item in
                        machinePostureRow(item)
                    }
                }
            }
            .padding(14)
        }
    }

    private func machinePostureRow(_ item: KotoMindMachinePostureItem) -> some View {
        let isHighlighted = model.highlightedMachineIdInDrawer == item.machineId
        let isGlobalPanicActive = model.store.isGlobalPanicActive
        let isMachineIndividuallyLocked = (model.store.machinePanicsById[item.machineId]?.active == true)
            || (!isGlobalPanicActive && model.store.machinesById[item.machineId]?.panicLocked == true)
        let isConfirmingPanic = !isGlobalPanicActive && model.confirmingPanicMachineId == item.machineId
        let isPanicBusy = model.inFlightPanicMachineIds.contains(item.machineId)
        let canToggleMachinePanic = !isGlobalPanicActive
            && model.store.canTriggerOrClearPanic(scope: .machine, machineId: item.machineId)
            && !isPanicBusy

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle()
                    .fill(item.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : item.statusTint)
                    .frame(width: 7.5, height: 7.5)

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(item.name)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                        if item.isLocal {
                            Text("本机")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(
                                    Capsule().fill(KotoDesignTokens.accentColor.opacity(0.12))
                                )
                        }
                        if item.isPanicLocked {
                            Text("已紧急停止")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(
                                    Capsule().fill(KotoDesignTokens.Colors.statusDanger.opacity(0.14))
                                )
                        }
                    }
                    Text(item.platformArchLabel)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 0)

                Text(item.statusLabel)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(item.statusTint)
            }

            // Safety ceiling summary (localCeiling + effective policy + runtime mode ceilings)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text("硬上限")
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Text(item.localCeilingLabel)
                        .fontWeight(.medium)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                }
                HStack(spacing: 6) {
                    Text("当前生效")
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Text(item.effectiveAuthorizationLabel)
                        .fontWeight(.medium)
                        .foregroundStyle(
                            item.isPanicLocked
                                ? KotoDesignTokens.Colors.statusDanger
                                : KotoDesignTokens.Colors.textPrimary
                        )
                }
                HStack(spacing: 10) {
                    Text("手动上限：\(item.maxRuntimeModeLabel)")
                    Text("\(model.assistantDisplayName)上限：\(item.effectiveMindMaxRuntimeModeLabel)")
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
            .font(.system(size: 11))

            if isGlobalPanicActive {
                sectionDivider

                HStack(spacing: 6) {
                    KotoIcon(.shieldLock, size: 11, variant: .fill)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text("受全局紧急停止锁定（请在概览解除锁定）")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Button("前往概览") {
                        model.selectMindDrawerTab(.overview)
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .kotoPointerCursor()
                }
            } else if isConfirmingPanic {
                // Flat inline confirmation separated by 0.5pt hairline divider (no nested card)
                sectionDivider

                VStack(alignment: .leading, spacing: 6) {
                    Text(
                        isMachineIndividuallyLocked
                            ? "确认解除「\(item.name)」的单机紧急停止锁定？（恢复至上限内配置策略）"
                            : "确认对「\(item.name)」触发单机紧急停止？（锁回只读、作废该设备待审批派发请求并中断\(model.assistantDisplayName)活跃会话）"
                    )
                    .font(.system(size: 10.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)

                    HStack(spacing: 8) {
                        Button(isPanicBusy ? "处理中…" : (isMachineIndividuallyLocked ? "确认解除锁定" : "确认单机紧急停止")) {
                            if isMachineIndividuallyLocked {
                                model.clearMachinePanicStop(machineId: item.machineId)
                            } else {
                                model.triggerMachinePanicStop(machineId: item.machineId)
                            }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                .fill(isMachineIndividuallyLocked ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.statusDanger)
                        )
                        .disabled(!canToggleMachinePanic)
                        .kotoPointerCursor(canToggleMachinePanic)

                        Button("取消") {
                            model.confirmingPanicMachineId = nil
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .kotoPointerCursor()
                    }
                }
            }

            // Active Coding Session counts + quick @ / Pin / Panic actions
            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    KotoIcon(.messagesSquare, size: KotoDesignTokens.Icon.Size.xs)
                    Text("\(item.activeCodingSessionCount) 活跃会话")
                }
                .font(.system(size: 11))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                if item.runningSessionCount > 0 {
                    Text("\(item.runningSessionCount) 运行中")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusRunning)
                }

                if item.pendingDispatchProposalCount > 0 {
                    Text("\(item.pendingDispatchProposalCount) 待批派发")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                } else if item.pendingApprovalCount > 0 {
                    Text("\(item.pendingApprovalCount) 待审批")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }

                Spacer(minLength: 0)

                if !isGlobalPanicActive && !isConfirmingPanic {
                    Button(isMachineIndividuallyLocked ? "解除锁定" : "单机紧急停止") {
                        model.confirmingPanicMachineId = item.machineId
                        model.panicActionErrorMessage = nil
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(
                        canToggleMachinePanic
                            ? (isMachineIndividuallyLocked ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.statusDanger)
                            : KotoDesignTokens.Colors.textTertiary
                    )
                    .disabled(!canToggleMachinePanic)
                    .kotoPointerCursor(canToggleMachinePanic)
                    .help(
                        item.isLocal
                            ? "触发或解除本机紧急停止"
                            : "经 Hub 触发或解除该远程设备紧急停止"
                    )
                }

                Button("@引用") {
                    model.stageMindReference(uri: item.machineURI, label: item.name)
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(KotoDesignTokens.accentColor)
                .kotoPointerCursor()

                if model.store.isHubConnected {
                    Button("Pin") {
                        model.addMindSessionPin(uri: item.machineURI, label: item.name)
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .kotoPointerCursor()
                }
            }
        }
        .padding(11)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.cardSelected)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(
                    item.isPanicLocked
                        ? KotoDesignTokens.Colors.statusDanger.opacity(0.45)
                        : (isHighlighted ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.borderSubtle),
                    lineWidth: (isHighlighted || item.isPanicLocked) ? 1.0 : 0.5
                )
        )
    }

    private var sectionDivider: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderSubtle)
            .frame(height: 0.5)
    }
}
