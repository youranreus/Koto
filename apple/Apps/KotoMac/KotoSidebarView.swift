import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface Grok-style left navigation sidebar for KotoMac.
/// Features a 52pt top chrome bar with Search (`⌘K`) & New Session (`⌘N`) controls,
/// a centered Assistant hero tile, avatarless 2-line compact Coding Session rows (zero idle green dots),
/// a pinned bottom collapsible Completed drawer, a minimal bottom utility bar, and a 1pt trailing divider.
struct KotoSidebarView: View {
    @Bindable var model: KotoMacWorkbenchModel
    @State private var isBrandHovered = false

    var body: some View {
        let _ = KotoAssistantAvatarStore.shared.config

        VStack(alignment: .leading, spacing: 0) {
            topChromeBar

            assistantHeroTile
                .padding(.horizontal, 10)
                .padding(.bottom, 10)

            activeSessionList

            completedDrawer

            bottomUtilityBar
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(KotoDesignTokens.Colors.sidebarBackground)
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(KotoDesignTokens.Colors.borderQuaternary)
                .frame(width: KotoDesignTokens.hairlineWidth)
        }
    }

    // MARK: - 52pt Top Chrome Bar

    private var topChromeBar: some View {
        HStack(spacing: KotoDesignTokens.Spacing.xs) {
            Spacer(minLength: 72)

            KotoIconButton(
                .search,
                size: .lg,
                variant: .elevated,
                shape: .circle,
                accessibilityLabel: "搜索会话"
            ) {
                model.openSessionSearch()
            }
            .help("搜索会话（⌘K）")

            KotoIconButton(
                .plus,
                size: .lg,
                variant: .elevated,
                shape: .circle,
                isActive: !model.isMindViewActive && model.isComposingNewSession,
                accessibilityLabel: "新建会话"
            ) {
                model.beginNewSession()
            }
            .help("新建会话（⌘N）")
        }
        .padding(.horizontal, 12)
        .frame(height: 52)
    }

    // MARK: - Centered Grok-Style Assistant Hero Tile

    private var assistantHeroTile: some View {
        let anchor = model.mindAnchorPresentation
        let isSelected = model.isMindViewActive
        let avatarConfig = KotoAssistantAvatarStore.shared.config
        let tileShape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)

        let tile = ZStack(alignment: .topTrailing) {
            VStack(spacing: KotoDesignTokens.Spacing.xs) {
                KotoAssistantAvatarView(
                    displayName: model.assistantDisplayName,
                    config: avatarConfig,
                    size: KotoAssistantAvatarView.StandardSize.sidebarTile,
                    showStarBadge: false,
                    badgeCutoutColor: KotoDesignTokens.Colors.sidebarBackground
                )

                Text(model.assistantDisplayName)
                    .font(KotoDesignTokens.Typography.rowTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)

                if model.store.isGlobalPanicActive {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(KotoDesignTokens.Colors.statusDanger)
                            .frame(width: 6, height: 6)
                        Text("已紧急停止")
                            .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    }
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 10)
            .frame(width: 84)

            if anchor.showsDispatchProposalBadge {
                Text("\(anchor.pendingDispatchProposalCount)")
                    .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(KotoDesignTokens.Colors.textOnPrimary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1.5)
                    .background(
                        Capsule()
                            .fill(KotoDesignTokens.Colors.statusDanger)
                    )
                    .padding(4)
                    .help("待审批派发请求")
            }
        }
        .background(
            tileShape.fill(
                isSelected
                    ? KotoDesignTokens.Colors.fillActive
                    : (isBrandHovered ? KotoDesignTokens.Colors.fillHover : .clear)
            )
        )
        .contentShape(tileShape)
        .onTapGesture {
            model.selectMindView()
        }
        .onHover { hovering in
            isBrandHovered = hovering
        }
        .kotoPointerCursor()
        .help("切换到\(model.assistantDisplayName)（⌘1）")

        return HStack(spacing: 0) {
            Spacer(minLength: 0)
            tile
            Spacer(minLength: 0)
        }
    }

    // MARK: - Active Status-Grouped Session List

    private var activeSections: [KotoSessionSidebarSection] {
        model.sidebarSections.filter { $0.group != .completed }
    }

    private var completedSessions: [KotoCodingSession] {
        model.sidebarSections.first(where: { $0.group == .completed })?.sessions ?? []
    }

    private var activeSessionList: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 10) {
                if activeSections.isEmpty && completedSessions.isEmpty {
                    emptySidebarNotice
                } else if activeSections.isEmpty {
                    Text("当前无进行中的会话")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.vertical, 20)
                } else {
                    ForEach(activeSections) { section in
                        activeSectionBlock(section)
                    }
                }
            }
            .padding(.horizontal, 8)
            .padding(.top, 2)
            .padding(.bottom, 10)
        }
        .frame(maxHeight: .infinity)
    }

    private func activeSectionBlock(_ section: KotoSessionSidebarSection) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
                Text(section.group.title)
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(
                        section.group == .needsAttention
                            ? KotoDesignTokens.Colors.statusAttention
                            : KotoDesignTokens.Colors.textTertiary
                    )
                Spacer(minLength: 0)
                Text("\(section.sessions.count)")
                    .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .padding(.horizontal, 10)
            .padding(.top, 4)
            .padding(.bottom, 2)

            sessionRows(for: section.sessions)
        }
    }

    private func sessionRows(for sessions: [KotoCodingSession]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(sessions, id: \.sessionId) { session in
                let isSelected = !model.isMindViewActive && !model.isComposingNewSession && model.selectedSessionId == session.sessionId
                let projectName = model.store.projectsById[session.projectId]?.name ?? "未命名项目"
                let isLocal = model.store.isLocalMachine(session.machineId)
                    || (model.store.localMachineId == nil && model.store.machine == nil && !model.store.isHubConfigured)
                let sessionMachine = model.store.machinesById[session.machineId]
                let machineName = sessionMachine?.name ?? (isLocal ? (model.store.machine?.name ?? "本机") : session.machineId)
                let isMachineOnline = model.store.isSessionWritable(session.sessionId)
                let isSessionReadOnly = !isMachineOnline
                let isRenaming = model.renamingSidebarSessionId == session.sessionId
                let isBusy = model.inFlightLifecycleSessionIds.contains(session.sessionId)
                let canSettle = model.canSettle(session)
                let canHandoff = model.canHandoffSession(session)

                KotoSidebarSessionRow(
                    session: session,
                    projectName: projectName,
                    machineName: machineName,
                    isRemoteMachine: !isLocal,
                    isMachineOnline: isMachineOnline,
                    isSelected: isSelected,
                    isReadOnly: isSessionReadOnly,
                    canHandoff: canHandoff,
                    assistantDisplayName: model.assistantDisplayName,
                    isLifecycleBusy: isBusy,
                    canSettle: canSettle,
                    isRenaming: isRenaming,
                    renameText: $model.renameDraftTitle,
                    onSelect: {
                        model.selectSession(session.sessionId)
                    },
                    onSettle: {
                        model.settleSession(session)
                    },
                    onReopen: {
                        model.reopenSession(session.sessionId)
                    },
                    onBeginRename: {
                        model.beginSidebarRename(for: session)
                    },
                    onCommitRename: {
                        model.commitRename(forSessionId: session.sessionId)
                    },
                    onCancelRename: {
                        model.cancelRename()
                    },
                    onHandoff: {
                        model.presentHandoffSheet(forSessionId: session.sessionId)
                    },
                    onJumpToSourceMind: session.origin == .mind
                        ? { model.jumpToMindSession(fromCodingSession: session) }
                        : nil,
                    onCopyPath: {
                        model.copyToPasteboard(session.cwd)
                    },
                    onCopyBranch: { branch in
                        model.copyToPasteboard(branch)
                    },
                    onDelete: {
                        model.requestDeleteSession(session)
                    }
                )
            }
        }
    }

    private var emptySidebarNotice: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            Text("还没有会话")
                .font(KotoDesignTokens.Typography.rowTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Text("点击左下角「添加项目文件夹」，或点击上方「新建会话」开始。")
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, KotoDesignTokens.Spacing.md)
    }

    // MARK: - Pinned Bottom Collapsible Completed Drawer

    private var completedDrawer: some View {
        let sessions = completedSessions
        let isExpanded = model.isCompletedSectionExpanded

        return VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    model.isCompletedSectionExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    Text(KotoSessionSidebarGroup.completed.title)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Spacer(minLength: 0)
                    Text("\(sessions.count)")
                        .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    KotoIcon(
                        isExpanded ? .chevronDown : .chevronRight,
                        size: KotoDesignTokens.Icon.Size.xs
                    )
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()

            if isExpanded && !sessions.isEmpty {
                ScrollView(.vertical, showsIndicators: false) {
                    sessionRows(for: sessions)
                        .padding(.horizontal, 8)
                        .padding(.bottom, 6)
                }
                .frame(maxHeight: 160)
            }
        }
        .padding(.top, 2)
    }

    // MARK: - Minimal Bottom Utility Bar

    private var bottomUtilityBar: some View {
        let machineInfo = KotoMachineConnectionBadge.summary(
            for: model.store.connectionState,
            machineName: model.store.machine?.name
        )
        let isLocalOffline = !model.store.connectionState.isConnected

        return HStack(spacing: 4) {
            KotoIconButton(
                .folderPlus,
                size: .md,
                variant: .ghost,
                shape: .circle,
                accessibilityLabel: "添加项目文件夹"
            ) {
                model.presentRegisterProjectPicker()
            }
            .disabled(model.store.isLocalMachineReadOnly)
            .help(
                model.store.isLocalMachineReadOnly
                    ? "本机后台服务离线，暂不可添加项目文件夹"
                    : "添加项目文件夹"
            )

            Group {
                if isLocalOffline {
                    Text(machineInfo.title)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    + Text(" · 离线")
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                } else {
                    Text(machineInfo.title)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
            }
            .font(KotoDesignTokens.Typography.rowMeta)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 4)
            .help("\(machineInfo.title) · \(machineInfo.stateLabel)")

            Spacer(minLength: 0)

            KotoIconButton(
                .rotateCw,
                size: .md,
                variant: .ghost,
                shape: .circle,
                accessibilityLabel: "刷新"
            ) {
                model.refreshWorkbench()
            }
            .help(model.isMultiMachineActive ? "刷新本机与远程设备状态" : "刷新本机状态与会话列表")

            KotoIconButton(
                .settings,
                size: .md,
                variant: .ghost,
                shape: .circle,
                isActive: model.isSettingsPresented,
                accessibilityLabel: "设置"
            ) {
                model.toggleSettings()
            }
            .help("设置（⌘,）")
        }
        .padding(.horizontal, 10)
        .padding(.top, 2)
        .padding(.bottom, 8)
        .frame(height: 40)
    }
}

// MARK: - Avatarless 2-Line Compact Coding Session Row

private struct KotoSidebarSessionRow: View {
    let session: KotoCodingSession
    let projectName: String
    let machineName: String
    let isRemoteMachine: Bool
    let isMachineOnline: Bool
    let isSelected: Bool
    let isReadOnly: Bool
    let canHandoff: Bool
    let assistantDisplayName: String
    let isLifecycleBusy: Bool
    let canSettle: Bool
    let isRenaming: Bool
    @Binding var renameText: String
    let onSelect: () -> Void
    let onSettle: () -> Void
    let onReopen: () -> Void
    let onBeginRename: () -> Void
    let onCommitRename: () -> Void
    let onCancelRename: () -> Void
    let onHandoff: () -> Void
    let onJumpToSourceMind: (() -> Void)?
    let onCopyPath: () -> Void
    let onCopyBranch: (String) -> Void
    let onDelete: () -> Void

    @State private var isHovered = false

    private var isSettled: Bool {
        KotoSessionSidebarGrouper.isSettled(session.status)
    }

    private var showsQuickAction: Bool {
        isHovered && !isReadOnly && !isRenaming
    }

    var body: some View {
        let rowShape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)

        VStack(alignment: .leading, spacing: 3) {
            // Line 1: Session title (or inline rename) + relative timestamp / hover quick settle-reopen
            HStack(spacing: 6) {
                if isRenaming {
                    KotoInlineRenameField(
                        text: $renameText,
                        font: KotoDesignTokens.Typography.rowTitle,
                        horizontalPadding: 5,
                        onCommit: onCommitRename,
                        onCancel: onCancelRename
                    )
                } else {
                    Text(session.title.isEmpty ? "未命名会话" : session.title)
                        .font(KotoDesignTokens.Typography.rowTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }

                Spacer(minLength: 4)

                ZStack(alignment: .trailing) {
                    Text(KotoRelativeTimeFormatter.format(isoTimestamp: session.lastActivityAt))
                        .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size))
                        .monospacedDigit()
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                        .fixedSize()
                        .opacity(showsQuickAction ? 0 : 1)

                    if showsQuickAction {
                        quickLifecycleButton
                    }
                }
                .frame(height: 20, alignment: .trailing)
            }

            // Line 2: Project · Machine (· 离线 if remote offline) + optional origin/attention/running + muted Harness icon
            HStack(spacing: 5) {
                metadataText
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Spacer(minLength: 4)

                HStack(spacing: 5) {
                    originTag

                    attentionOrRunningIndicator

                    KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false, iconSize: 13)
                        .saturation(0)
                        .opacity(0.6)
                }
                .fixedSize()
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(
            rowShape.fill(rowBackgroundColor)
        )
        .contentShape(rowShape)
        .onTapGesture {
            guard !isRenaming else { return }
            onSelect()
        }
        .kotoPointerCursor(!isRenaming)
        .onHover { hovering in
            isHovered = hovering
        }
        .contextMenu {
            if isSettled {
                Button {
                    onReopen()
                } label: {
                    KotoIconLabel("重新打开", icon: .undo2)
                }
                .disabled(isReadOnly || isLifecycleBusy)
            } else {
                Button {
                    onSettle()
                } label: {
                    KotoIconLabel("标记完成", icon: .circleCheck)
                }
                .disabled(!canSettle || isLifecycleBusy)
            }

            Button {
                onBeginRename()
            } label: {
                KotoIconLabel("重命名", icon: .pencil)
            }
            .disabled(isReadOnly)

            Button {
                onHandoff()
            } label: {
                KotoIconLabel("交接会话…", icon: .arrowLeftRight)
            }
            .disabled(!canHandoff)

            if session.origin == .mind, let onJumpToSourceMind {
                Button {
                    onJumpToSourceMind()
                } label: {
                    KotoIconLabel("跳回源\(assistantDisplayName)会话", icon: .sparkles)
                }
            }

            Divider()

            Button {
                onCopyPath()
            } label: {
                KotoIconLabel("复制工作路径", icon: .copy)
            }

            if let branch = session.branch, !branch.isEmpty {
                Button {
                    onCopyBranch(branch)
                } label: {
                    KotoIconLabel("复制分支名（\(branch)）", icon: .gitBranch)
                }
            }

            Divider()

            Button(role: .destructive) {
                onDelete()
            } label: {
                KotoIconLabel("永久删除…", icon: .trash)
            }
            .disabled(isReadOnly)
        }
    }

    private var metadataText: Text {
        let base = Text("\(projectName) · \(machineName)")
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        if isRemoteMachine && !isMachineOnline {
            return base + Text(" · 离线").foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
        return base
    }

    @ViewBuilder
    private var originTag: some View {
        if session.origin == .mind, let onJumpToSourceMind {
            Button {
                onJumpToSourceMind()
            } label: {
                KotoSessionOriginBadge(origin: session.origin, assistantDisplayName: assistantDisplayName)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("跳回源\(assistantDisplayName)会话")
        } else {
            KotoSessionOriginBadge(origin: session.origin, assistantDisplayName: assistantDisplayName)
        }
    }

    /// Shows a semantic indicator ONLY for running, awaitingApproval/pending requests, failed, or interrupted.
    /// Idle and completed sessions show ZERO status dots.
    @ViewBuilder
    private var attentionOrRunningIndicator: some View {
        if session.status == .awaitingApproval || session.pendingRuntimeRequestCount > 0 {
            let count = session.pendingRuntimeRequestCount
            let label = count > 1 ? "待审批 \(count)" : "待审批"
            statusPill(label, color: KotoDesignTokens.Colors.statusAttention)
        } else if session.status == .failed {
            statusPill("失败", color: KotoDesignTokens.Colors.statusDanger)
        } else if session.status == .interrupted {
            statusPill("已中断", color: KotoDesignTokens.Colors.statusDanger)
        } else if session.status == .running {
            Circle()
                .fill(KotoDesignTokens.Colors.statusRunning)
                .frame(width: 6, height: 6)
                .help("运行中")
        }
    }

    private func statusPill(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(color)
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                    .fill(color.opacity(0.14))
            )
            .lineLimit(1)
            .fixedSize()
    }

    private var quickLifecycleButton: some View {
        let isActionEnabled = isSettled ? (!isReadOnly && !isLifecycleBusy) : (canSettle && !isLifecycleBusy)
        let icon: KotoIconName = isSettled ? .undo2 : .check
        let helpText: String
        if isSettled {
            helpText = "重新打开会话"
        } else if !canSettle {
            helpText = "运行中或待审批会话不可标记完成"
        } else {
            helpText = "标记完成"
        }

        return KotoIconButton(
            icon,
            size: .xs,
            variant: .ghost,
            shape: .circle,
            accessibilityLabel: helpText
        ) {
            if isSettled {
                onReopen()
            } else {
                onSettle()
            }
        }
        .disabled(!isActionEnabled)
        .help(helpText)
    }

    private var rowBackgroundColor: Color {
        if isSelected {
            return KotoDesignTokens.Colors.fillActive
        }
        if isHovered {
            return KotoDesignTokens.Colors.fillHover
        }
        return .clear
    }
}

/// Shared inline rename `TextField` used by both the sidebar session row and topbar title capsule.
struct KotoInlineRenameField: View {
    @Binding var text: String
    let font: Font
    var horizontalPadding: CGFloat = 6
    let onCommit: () -> Void
    let onCancel: () -> Void

    @FocusState private var isFocused: Bool
    @State private var didFinish = false

    var body: some View {
        TextField("输入会话标题", text: $text)
            .textFieldStyle(.plain)
            .font(font)
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            .focused($isFocused)
            .padding(.horizontal, horizontalPadding)
            .padding(.vertical, 2)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                    .fill(KotoDesignTokens.Colors.canvasBackground)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                    .strokeBorder(KotoDesignTokens.accentColor.opacity(0.75), lineWidth: KotoDesignTokens.hairlineWidth)
            )
            .onSubmit {
                finish(commit: true)
            }
            .onExitCommand {
                finish(commit: false)
            }
            .onAppear {
                didFinish = false
                isFocused = true
            }
            .onChange(of: isFocused) { wasFocused, nowFocused in
                if wasFocused && !nowFocused {
                    finish(commit: true)
                }
            }
    }

    private func finish(commit: Bool) {
        guard !didFinish else { return }
        didFinish = true
        if commit {
            onCommit()
        } else {
            onCancel()
        }
    }
}
