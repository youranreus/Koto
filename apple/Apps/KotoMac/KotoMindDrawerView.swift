import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import UniformTypeIdentifiers

/// Right Mind drawer anchored beside the single-thread Mind canvas.
/// Uses a solid surface with 1pt hairline borders, shared KotoDesign controls,
/// and lightweight anthropomorphic assistant profile settings (model/API key/soul live in Global Settings).
struct KotoMindDrawerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    private let avatarStore = KotoAssistantAvatarStore.shared

    var body: some View {
        HStack(spacing: 0) {
            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSecondary)
                .frame(width: KotoDesignTokens.hairlineWidth)

            VStack(alignment: .leading, spacing: 0) {
                drawerHeader
                    .padding(.horizontal, 14)
                    .frame(height: 54)

                tabBar
                    .padding(.horizontal, 14)
                    .padding(.bottom, 10)

                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderTertiary)
                    .frame(height: KotoDesignTokens.hairlineWidth)

                Group {
                    switch model.selectedMindDrawerTab {
                    case .overview:
                        overviewTab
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

    // MARK: - Header & Segmented Tab Switcher

    private var drawerHeader: some View {
        let anchor = model.mindAnchorPresentation
        return HStack(spacing: 8) {
            KotoAssistantAvatarView(
                displayName: model.assistantDisplayName,
                config: avatarStore.config,
                size: KotoAssistantAvatarView.StandardSize.header
            )

            VStack(alignment: .leading, spacing: 1) {
                Text(model.assistantDisplayName)
                    .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                Text("Hub · \(anchor.hubStatusLabel)")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(anchor.hubStatusTint)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)

            KotoIconButton(
                .settings,
                size: .md,
                variant: .ghost,
                shape: .circle,
                accessibilityLabel: "打开\(model.assistantDisplayName)设置"
            ) {
                model.openSettings(tab: .assistant)
            }
            .help("在全局设置中管理模型、API Key 与人格")

            KotoIconButton(
                .rotateCw,
                size: .md,
                variant: .ghost,
                shape: .circle,
                accessibilityLabel: "刷新状态与任务看板"
            ) {
                model.refreshMindWorkbenchState()
            }
            .disabled(!model.store.isHubConnected)
            .help("刷新状态、设置与任务看板")

            KotoIconButton(
                .x,
                size: .md,
                variant: .ghost,
                shape: .circle,
                accessibilityLabel: "收起抽屉"
            ) {
                withAnimation(.easeInOut(duration: 0.18)) {
                    model.isMindDrawerOpen = false
                }
            }
            .help("收起抽屉")
        }
    }

    private var tabBar: some View {
        let options: [KotoSegmentedOption<KotoMindDrawerTab>] = KotoMindDrawerTab.allCases.map { tab in
            let suffix: String
            if tab == .overview && model.pendingDispatchProposalCount > 0 {
                suffix = " (\(model.pendingDispatchProposalCount))"
            } else if tab == .kanban && model.mindAnchorPresentation.reviewPendingTaskCount > 0 {
                suffix = " (\(model.mindAnchorPresentation.reviewPendingTaskCount))"
            } else {
                suffix = ""
            }
            return KotoSegmentedOption(value: tab, label: "\(tab.title)\(suffix)", icon: tab.icon)
        }

        return KotoSegmentedControl(
            selection: Binding(
                get: { model.selectedMindDrawerTab },
                set: { model.selectMindDrawerTab($0) }
            ),
            options: options,
            size: .sm
        )
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Tab 1: 概览

    private var overviewTab: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                assistantProfileCard

                sectionDivider

                globalPanicControlSection

                sectionDivider

                pendingDispatchProposalsSection

                sectionDivider

                sidecarStatusSection

                if let settings = model.store.mindSettings {
                    sectionDivider
                    managedConstraintsSection(settings)
                }
            }
            .padding(14)
        }
    }

    // MARK: - Anthropomorphic Basic Profile Card

    private var assistantProfileCard: some View {
        let canEditName = model.store.isHubConnected && !model.isSavingMindSettings
        let config = avatarStore.config

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("\(model.assistantDisplayName)资料")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                if model.isLoadingMindSettings {
                    ProgressView()
                        .controlSize(.mini)
                }
            }

            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 12) {
                    KotoAssistantAvatarView(
                        displayName: model.assistantDisplayName,
                        config: config,
                        size: KotoAssistantAvatarView.StandardSize.drawerPreview
                    )

                    VStack(alignment: .leading, spacing: 6) {
                        Text("\(model.assistantDisplayName)名称")
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        HStack(spacing: 6) {
                            KotoTextField(
                                "默认「助理」",
                                text: $model.mindSettingsDisplayNameDraft,
                                onSubmit: {
                                    if canEditName && model.hasUnsavedAssistantDisplayNameChange {
                                        model.saveAssistantDisplayName()
                                    }
                                }
                            )
                            .disabled(!canEditName)

                            Button(model.isSavingMindSettings ? "保存中…" : "保存") {
                                model.saveAssistantDisplayName()
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                            .disabled(!canEditName || !model.hasUnsavedAssistantDisplayNameChange)
                        }
                    }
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

                // 6 preset color swatches
                VStack(alignment: .leading, spacing: 6) {
                    Text("头像配色")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    HStack(spacing: 8) {
                        ForEach(KotoAssistantAvatarColorPreset.allCases, id: \.self) { preset in
                            let isSelected = config.colorPreset == preset
                            Button {
                                avatarStore.updateColorPreset(preset)
                            } label: {
                                ZStack {
                                    Circle()
                                        .fill(preset.backgroundColor)
                                        .frame(width: 24, height: 24)
                                    if isSelected {
                                        KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs)
                                            .foregroundStyle(preset.foregroundColor)
                                    }
                                }
                                .padding(2)
                                .overlay(
                                    Circle()
                                        .strokeBorder(
                                            isSelected ? KotoDesignTokens.Colors.borderPrimary : Color.clear,
                                            lineWidth: KotoDesignTokens.hairlineWidth
                                        )
                                )
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()
                            .help(preset.displayName)
                        }
                        Spacer(minLength: 0)
                    }
                }

                // Glyph / Initial picker
                VStack(alignment: .leading, spacing: 6) {
                    Text("头像样式")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    HStack(spacing: 6) {
                        ForEach(KotoAssistantAvatarGlyph.allCases, id: \.self) { glyph in
                            let isSelected = config.imagePath == nil && config.glyph == glyph
                            Button {
                                avatarStore.updateGlyph(glyph)
                            } label: {
                                Group {
                                    if let iconName = glyph.iconName {
                                        KotoIcon(iconName, size: KotoDesignTokens.Icon.Size.sm)
                                    } else {
                                        Text(KotoAssistantAvatarConfig.initialLetter(for: model.assistantDisplayName))
                                            .font(KotoDesignTokens.Typography.caption)
                                    }
                                }
                                .foregroundStyle(
                                    isSelected
                                        ? KotoDesignTokens.Colors.textPrimary
                                        : KotoDesignTokens.Colors.textSecondary
                                )
                                .frame(width: 30, height: 28)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(isSelected ? KotoDesignTokens.Colors.fillActive : KotoDesignTokens.Colors.fillTertiary)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .strokeBorder(
                                            isSelected ? KotoDesignTokens.Colors.borderPrimary : KotoDesignTokens.Colors.borderTertiary,
                                            lineWidth: KotoDesignTokens.hairlineWidth
                                        )
                                )
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()
                            .help(glyph.displayName)
                        }
                        Spacer(minLength: 0)
                    }
                }

                // Local image picker & reset
                HStack(spacing: 8) {
                    Button {
                        chooseAvatarImageFromPanel()
                    } label: {
                        HStack(spacing: 5) {
                            KotoIcon(.image, size: KotoDesignTokens.Icon.Size.xs)
                            Text("选择图片…")
                        }
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))

                    if config != .default {
                        Button("恢复默认") {
                            avatarStore.reset()
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .sm))
                    }

                    Spacer(minLength: 0)
                }

                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderTertiary)
                    .frame(height: KotoDesignTokens.hairlineWidth)

                Button {
                    model.openSettings(tab: .assistant)
                } label: {
                    HStack(spacing: 8) {
                        KotoIcon(.settings, size: KotoDesignTokens.Icon.Size.sm)
                            .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("模型与人格设置…")
                                .font(KotoDesignTokens.Typography.rowTitle)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            if let settings = model.store.mindSettings {
                                Text("\(settings.provider) · \(settings.model)")
                                    .font(KotoDesignTokens.Typography.monoCaption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 0)
                        KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.xs)
                            .foregroundStyle(KotoDesignTokens.Colors.iconTertiary)
                    }
                    .padding(.vertical, 2)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
            }
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderTertiary, lineWidth: KotoDesignTokens.hairlineWidth)
            )
        }
    }

    private func chooseAvatarImageFromPanel() {
        let panel = NSOpenPanel()
        panel.title = "选择\(model.assistantDisplayName)头像图片"
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        if panel.runModal() == .OK, let url = panel.url {
            avatarStore.updateImageURL(url)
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
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textOnPrimary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(KotoDesignTokens.Colors.statusDanger))
                }
            }

            if let errorMsg = model.panicActionErrorMessage, !errorMsg.isEmpty {
                Text(errorMsg)
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if isGlobalLocked {
                VStack(alignment: .leading, spacing: 8) {
                    Text("全局紧急停止已激活：所有设备的\(model.assistantDisplayName)派发已降级锁定为只读，待审批派发请求已作废，\(model.assistantDisplayName)发起的活跃会话已中断。")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)

                    if let reason = model.store.globalPanic?.reason ?? model.store.hubState?.panicReason,
                       !reason.isEmpty {
                        Text("原因：\(reason)")
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }

                    if model.isConfirmingGlobalPanicClear {
                        sectionDivider
                            .padding(.vertical, 2)

                        VStack(alignment: .leading, spacing: 8) {
                            Text("确认环境安全并解除全局锁定？（如单台设备存在独立本机锁定，仍需在对应设备单独解除）")
                                .font(KotoDesignTokens.Typography.rowMeta)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)

                            HStack(spacing: 8) {
                                Button(isBusy ? "解除中…" : "确认解除全局锁定") {
                                    model.clearGlobalPanicStop()
                                }
                                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                                .disabled(!isHubConnected || isBusy)

                                Button("取消") {
                                    model.isConfirmingGlobalPanicClear = false
                                }
                                .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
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
                            }
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .sm))
                        .disabled(!isHubConnected || isBusy)
                    }
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.08))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.35), lineWidth: KotoDesignTokens.hairlineWidth)
                )
            } else if model.isConfirmingGlobalPanicTrigger {
                VStack(alignment: .leading, spacing: 8) {
                    Text("确认触发全局紧急停止？将立即把全部在线设备锁定为只读、作废全部待审批派发请求，并中断所有\(model.assistantDisplayName)发起的活跃会话。")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)

                    KotoTextField(
                        "停止原因（可选，记入审计日志）",
                        text: $model.globalPanicReasonDraft
                    )
                    .disabled(isBusy)

                    HStack(spacing: 8) {
                        Button(isBusy ? "执行中…" : "确认全局紧急停止") {
                            model.triggerGlobalPanicStop()
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .danger, size: .sm))
                        .disabled(!isHubConnected || isBusy)

                        Button("取消") {
                            model.isConfirmingGlobalPanicTrigger = false
                            model.globalPanicReasonDraft = ""
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
                    }
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.07))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.35), lineWidth: KotoDesignTokens.hairlineWidth)
                )
            } else {
                HStack(spacing: 8) {
                    Text("一键暂停全部跨设备派发并中断\(model.assistantDisplayName)活跃会话")
                        .font(KotoDesignTokens.Typography.rowMeta)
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
                        }
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .dangerSoft, size: .sm))
                    .disabled(!isHubConnected || isBusy)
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
                    KotoIconButton(
                        .rotateCw,
                        size: .sm,
                        variant: .ghost,
                        shape: .circle,
                        accessibilityLabel: "刷新待审批派发列表"
                    ) {
                        Task {
                            _ = try? await model.store.refreshDispatchProposals(limit: 100)
                        }
                    }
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
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .padding(.top, 2)

                    ForEach(Array(recentResolved), id: \.proposalId) { proposal in
                        let statusInfo = KotoDispatchProposalPresentation.statusPresentation(for: proposal.status)
                        HStack(spacing: 6) {
                            Text(statusInfo.label)
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(statusInfo.tint)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(
                                    Capsule().fill(statusInfo.tint.opacity(0.12))
                                )

                            Text("\(proposal.targetProjectName) · \(KotoDispatchProposalPresentation.actionLabel(for: proposal.action))")
                                .font(KotoDesignTokens.Typography.rowMeta)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)

                            Spacer(minLength: 4)

                            if proposal.dispatchedSessionId != nil || proposal.targetSessionId != nil {
                                Button("查看会话") {
                                    model.jumpToCodingSession(fromProposal: proposal)
                                }
                                .buttonStyle(.plain)
                                .font(KotoDesignTokens.Typography.caption)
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
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)

                Spacer(minLength: 4)

                Text(countdown.text)
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .monospacedDigit()
                    .foregroundStyle(
                        countdown.isExpired || countdown.isUrgent
                            ? KotoDesignTokens.Colors.statusDanger
                            : KotoDesignTokens.Colors.statusAttention
                    )
            }

            Text("\(proposal.targetMachineName) · \(proposal.targetProjectName)\(proposal.workspace.branch.map { " (\($0))" } ?? "")")
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)

            Text(proposal.editedPrompt ?? proposal.prompt)
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .lineLimit(2)

            HStack(spacing: 8) {
                Button("在会话中审阅") {
                    model.jumpToDispatchProposalInMind(proposal)
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))

                Button(isSubmitting ? "处理中…" : "拒绝") {
                    model.rejectDispatchProposal(proposal)
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .sm))
                .disabled(!canReject)

                Spacer(minLength: 0)

                if !isOnline {
                    Text("目标离线")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                } else if isLocked {
                    Text("已紧急停止")
                        .font(KotoDesignTokens.Typography.caption)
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
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.35), lineWidth: KotoDesignTokens.hairlineWidth)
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
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(badge.tint)
                    }
                } else {
                    Text(model.store.isHubConnected ? "未上报" : "Hub 离线")
                        .font(KotoDesignTokens.Typography.rowMeta)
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
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                if let lastError = sidecar.lastError, !lastError.isEmpty {
                    Text(lastError)
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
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
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if !settings.managedLockedKeys.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(settings.managedLockedKeys, id: \.self) { key in
                        Text("• \(KotoMindSettingsPresentation.lockedKeyDescription(for: key))")
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .padding(.top, 2)
            }
        }
    }

    // MARK: - Tab 2: 设备状态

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
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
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
                            .font(KotoDesignTokens.Typography.rowTitle)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                        if item.isLocal {
                            Text("本机")
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(
                                    Capsule().fill(KotoDesignTokens.accentColor.opacity(0.12))
                                )
                        }
                        if item.isPanicLocked {
                            Text("已紧急停止")
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(
                                    Capsule().fill(KotoDesignTokens.Colors.statusDanger.opacity(0.14))
                                )
                        }
                    }
                    Text(item.platformArchLabel)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 0)

                Text(item.statusLabel)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(item.statusTint)
            }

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
            .font(KotoDesignTokens.Typography.rowMeta)

            if isGlobalPanicActive {
                sectionDivider

                HStack(spacing: 6) {
                    KotoIcon(.shieldLock, size: 11, variant: .fill)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text("受全局紧急停止锁定（请在概览解除锁定）")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Button("前往概览") {
                        model.selectMindDrawerTab(.overview)
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
                }
            } else if isConfirmingPanic {
                sectionDivider

                VStack(alignment: .leading, spacing: 6) {
                    Text(
                        isMachineIndividuallyLocked
                            ? "确认解除「\(item.name)」的单机紧急停止锁定？（恢复至上限内配置策略）"
                            : "确认对「\(item.name)」触发单机紧急停止？（锁回只读、作废该设备待审批派发请求并中断\(model.assistantDisplayName)活跃会话）"
                    )
                    .font(KotoDesignTokens.Typography.rowMeta)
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
                        .buttonStyle(
                            KotoCapsuleButtonStyle(
                                variant: isMachineIndividuallyLocked ? .accent : .danger,
                                size: .sm
                            )
                        )
                        .disabled(!canToggleMachinePanic)

                        Button("取消") {
                            model.confirmingPanicMachineId = nil
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
                    }
                }
            }

            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    KotoIcon(.messagesSquare, size: KotoDesignTokens.Icon.Size.xs)
                    Text("\(item.activeCodingSessionCount) 活跃会话")
                }
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                if item.runningSessionCount > 0 {
                    Text("\(item.runningSessionCount) 运行中")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusRunning)
                }

                if item.pendingDispatchProposalCount > 0 {
                    Text("\(item.pendingDispatchProposalCount) 待批派发")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                } else if item.pendingApprovalCount > 0 {
                    Text("\(item.pendingApprovalCount) 待审批")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }

                Spacer(minLength: 0)

                if !isGlobalPanicActive && !isConfirmingPanic {
                    Button(isMachineIndividuallyLocked ? "解除锁定" : "单机紧急停止") {
                        model.confirmingPanicMachineId = item.machineId
                        model.panicActionErrorMessage = nil
                    }
                    .buttonStyle(.plain)
                    .font(KotoDesignTokens.Typography.caption)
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
                .buttonStyle(.plain)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.accentColor)
                .kotoPointerCursor()

                if model.store.isHubConnected {
                    Button("固定") {
                        model.addMindSessionPin(uri: item.machineURI, label: item.name)
                    }
                    .buttonStyle(.plain)
                    .font(KotoDesignTokens.Typography.caption)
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
                        : (isHighlighted ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.borderSecondary),
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
        )
    }

    private var sectionDivider: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderTertiary)
            .frame(height: KotoDesignTokens.hairlineWidth)
    }
}
