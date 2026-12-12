import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface left navigation sidebar for KotoMac local ADE workbench.
/// Aligned to prototype/macos-layout: 268pt solid sidebar, generous top traffic-light breathing room,
/// compact Koto brand/status card, single-row search + new session button, rich 3-row session cards,
/// pinned bottom collapsible Completed drawer, and minimal bottom utility bar.
/// Strictly avoids Liquid Glass and horizontal content dividers per docs/spec/koto-v1.md §5.3.
struct KotoSidebarView: View {
    @Bindable var model: KotoMacWorkbenchModel
    @State private var isBrandHovered = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            mindHeroAnchorCard
                .padding(.horizontal, 10)
                .padding(.top, 38)
                .padding(.bottom, 8)

            searchAndNewSessionRow
                .padding(.horizontal, 10)
                .padding(.bottom, 6)

            activeSessionList

            completedDrawer

            bottomUtilityBar
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(KotoDesignTokens.Colors.sidebarBackground)
    }

    // MARK: - Prominent Mind Hero Anchor Card

    private var mindHeroAnchorCard: some View {
        let anchor = model.mindAnchorPresentation
        let isSelected = model.isMindViewActive

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                mindHeroIcon(isSelected: isSelected)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("Mind")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                        HStack(spacing: 4) {
                            Circle()
                                .fill(anchor.hubStatusTint)
                                .frame(width: 5.5, height: 5.5)
                            Text(anchor.hubStatusLabel)
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(anchor.hubStatusTint)
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1.5)
                        .background(
                            Capsule()
                                .fill(anchor.hubStatusTint.opacity(0.12))
                        )

                        Spacer(minLength: 0)

                        // Reserved M4 pending Dispatch Proposal badge slot (0 in M3)
                        if anchor.showsDispatchProposalBadge {
                            Text("\(anchor.pendingDispatchProposalCount)")
                                .font(.system(size: 10.5, weight: .bold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.statusDanger)
                                )
                                .help("待审批 Dispatch Proposal")
                        }
                    }

                    Text(anchor.subtitleText)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
            }

            if model.store.isGlobalPanicActive || anchor.reviewHintText != nil || anchor.sidecarNeedsAttention {
                HStack(spacing: 6) {
                    if model.store.isGlobalPanicActive {
                        HStack(spacing: 4) {
                            Image(systemName: "exclamationmark.octagon.fill")
                                .font(.system(size: 9.5, weight: .semibold))
                            Text("熔断锁定")
                                .font(.system(size: 10.5, weight: .semibold))
                        }
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2)
                        .background(
                            Capsule()
                                .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.12))
                        )
                    }

                    if let reviewHint = anchor.reviewHintText {
                        HStack(spacing: 4) {
                            Image(systemName: "checklist")
                                .font(.system(size: 9.5, weight: .semibold))
                            Text(reviewHint)
                                .font(.system(size: 10.5, weight: .semibold))
                        }
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2)
                        .background(
                            Capsule()
                                .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.12))
                        )
                    }

                    if anchor.sidecarNeedsAttention, let sidecarLabel = anchor.sidecarStatusLabel {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(KotoDesignTokens.Colors.statusAttention)
                                .frame(width: 5, height: 5)
                            Text("内核·\(sidecarLabel)")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(
                            Capsule()
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                    }

                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(
                    isSelected
                        ? KotoDesignTokens.Colors.cardSelected
                        : (isBrandHovered ? KotoDesignTokens.Colors.surfaceHover : KotoDesignTokens.Colors.surfaceSubtle.opacity(0.75))
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(
                    isSelected
                        ? KotoDesignTokens.accentColor.opacity(0.45)
                        : KotoDesignTokens.Colors.borderSubtle,
                    lineWidth: isSelected ? 1.0 : 0.5
                )
        )
        .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous))
        .onTapGesture {
            model.selectMindView()
        }
        .onHover { hovering in
            isBrandHovered = hovering
        }
        .kotoPointerCursor()
        .help("切入统一大脑 Mind 对话、Machine 态势与 Task 看板")
    }

    private func mindHeroIcon(isSelected: Bool) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(
                    isSelected
                        ? KotoDesignTokens.accentColor
                        : KotoDesignTokens.accentColor.opacity(0.14)
                )
            Image(systemName: "sparkles")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(isSelected ? .white : KotoDesignTokens.accentColor)
        }
        .frame(width: 34, height: 34)
    }

    // MARK: - Single-Row Search + Icon-Only New Session Button (ade-search-row)

    private var searchAndNewSessionRow: some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                TextField(
                    model.isMultiMachineActive ? "搜索会话 / Project / Machine / 分支…" : "搜索会话 / Project / 分支…",
                    text: $model.searchQuery
                )
                    .textFieldStyle(.plain)
                    .font(.system(size: 12))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                if !model.searchQuery.isEmpty {
                    Button {
                        model.searchQuery = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 11.5))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5.5)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
            )

            KotoSidebarIconButton(
                systemImage: "square.and.pencil",
                isActive: !model.isMindViewActive && model.isComposingNewSession,
                helpText: "新建对话"
            ) {
                model.beginNewSession()
            }
        }
    }

    // MARK: - Active Status-Grouped Session List

    private var activeSections: [KotoSessionSidebarSection] {
        model.sidebarSections.filter { $0.group != .completed }
    }

    private var completedSessions: [KotoCodingSession] {
        model.sidebarSections.first(where: { $0.group == .completed })?.sessions ?? []
    }

    private var isSearchActive: Bool {
        !model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var activeSessionList: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 10) {
                if activeSections.isEmpty && completedSessions.isEmpty {
                    emptySidebarNotice
                } else if activeSections.isEmpty {
                    Text(isSearchActive ? "活跃列表中无匹配会话" : "当前无进行中的 Coding Session")
                        .font(.system(size: 11.5))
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
            .padding(.top, 4)
            .padding(.bottom, 10)
        }
        .frame(maxHeight: .infinity)
    }

    private func activeSectionBlock(_ section: KotoSessionSidebarSection) -> some View {
        VStack(alignment: .leading, spacing: 3) {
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
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .padding(.horizontal, 6)
            .padding(.top, 4)
            .padding(.bottom, 2)

            sessionRows(for: section.sessions)
        }
    }

    private func sessionRows(for sessions: [KotoCodingSession]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(sessions, id: \.sessionId) { session in
                let isSelected = !model.isMindViewActive && !model.isComposingNewSession && model.selectedSessionId == session.sessionId
                let projectName = model.store.projectsById[session.projectId]?.name ?? "未命名 Project"
                let isLocal = model.store.isLocalMachine(session.machineId)
                    || (model.store.localMachineId == nil && model.store.machine == nil && !model.store.isHubConfigured)
                let sessionMachine = model.store.machinesById[session.machineId]
                let machineName = sessionMachine?.name ?? (isLocal ? (model.store.machine?.name ?? "本机 Machine") : session.machineId)
                let isMachineOnline = model.store.isSessionWritable(session.sessionId)
                let machineStatus: KotoMachineStatus = isLocal
                    ? (model.store.connectionState.isConnected ? (sessionMachine?.status ?? .online) : .offline)
                    : (model.store.isHubConnected ? (sessionMachine?.status ?? .offline) : .offline)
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
                    machineStatus: machineStatus,
                    isMachineOnline: isMachineOnline,
                    isSelected: isSelected,
                    isReadOnly: isSessionReadOnly,
                    canHandoff: canHandoff,
                    isMultiMachine: model.isMultiMachineActive,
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
            Text(model.searchQuery.isEmpty ? "尚无 Coding Session" : "没有匹配的 Coding Session")
                .font(KotoDesignTokens.Typography.rowTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Text(
                model.searchQuery.isEmpty
                    ? "点击左下角添加一个 Project，或点右上角新建按钮开启对话。"
                    : "尝试更换关键词或清空搜索。"
            )
            .font(KotoDesignTokens.Typography.rowMeta)
            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, KotoDesignTokens.Spacing.md)
    }

    // MARK: - Pinned Bottom Collapsible Completed Drawer

    private var completedDrawer: some View {
        let sessions = completedSessions
        let isExpanded = (isSearchActive && !sessions.isEmpty) || model.isCompletedSectionExpanded

        return VStack(alignment: .leading, spacing: 0) {
            Button {
                guard !isSearchActive else { return }
                withAnimation(.easeInOut(duration: 0.16)) {
                    model.isCompletedSectionExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    Text(KotoSessionSidebarGroup.completed.title)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Spacer(minLength: 0)
                    Text("\(sessions.count)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor(!isSearchActive)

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

        return HStack(spacing: 4) {
            KotoSidebarIconButton(
                systemImage: "folder.badge.plus",
                isDisabled: model.store.isLocalMachineReadOnly,
                helpText: model.store.isLocalMachineReadOnly
                    ? "本机 Machine 离线，暂不可添加本地 Project"
                    : "添加本地 Project"
            ) {
                model.presentRegisterProjectPicker()
            }

            HStack(spacing: 5) {
                Circle()
                    .fill(machineInfo.color)
                    .frame(width: 6, height: 6)
                Text(machineInfo.title)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 4)
            .help("\(machineInfo.title) · \(machineInfo.stateLabel)")

            Spacer(minLength: 0)

            KotoSidebarIconButton(
                systemImage: "arrow.clockwise",
                helpText: model.isMultiMachineActive ? "刷新本机与 Hub 多机状态" : "刷新本机 Machine 状态与会话列表"
            ) {
                model.refreshWorkbench()
            }

            KotoSidebarIconButton(
                systemImage: "gearshape",
                isActive: model.isSettingsPresented,
                helpText: "设置（⌘,）"
            ) {
                model.toggleSettings()
            }
        }
        .padding(.horizontal, 10)
        .padding(.top, 2)
        .padding(.bottom, 8)
        .frame(height: 36)
    }
}

// MARK: - Sidebar Icon Button

private struct KotoSidebarIconButton: View {
    let systemImage: String
    var isActive: Bool = false
    var isDisabled: Bool = false
    let helpText: String
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(foregroundColor)
                .frame(width: 28, height: 28)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(backgroundColor)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .kotoPointerCursor(!isDisabled)
        .help(helpText)
        .onHover { hovering in
            isHovered = hovering
        }
    }

    private var foregroundColor: Color {
        if isDisabled {
            return KotoDesignTokens.Colors.textTertiary.opacity(0.6)
        }
        if isActive {
            return KotoDesignTokens.accentColor
        }
        return isHovered ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary
    }

    private var backgroundColor: Color {
        if isDisabled {
            return .clear
        }
        if isActive {
            return KotoDesignTokens.Colors.surfaceSelected
        }
        return isHovered ? KotoDesignTokens.Colors.surfaceHover : .clear
    }
}

// MARK: - Rich 3-Row Session Card

private struct KotoSidebarSessionRow: View {
    let session: KotoCodingSession
    let projectName: String
    let machineName: String
    let isRemoteMachine: Bool
    let machineStatus: KotoMachineStatus
    let isMachineOnline: Bool
    let isSelected: Bool
    let isReadOnly: Bool
    let canHandoff: Bool
    let isMultiMachine: Bool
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
    @State private var isQuickActionHovered = false

    private var isSettled: Bool {
        KotoSessionSidebarGrouper.isSettled(session.status)
    }

    private var showsQuickAction: Bool {
        isHovered && !isReadOnly && !isRenaming
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            VStack(alignment: .leading, spacing: 4.5) {
                // Row 1: Project monogram + project name + subtle branch pill + relative timestamp
                HStack(spacing: 5) {
                    KotoProjectMonogram(
                        projectKey: session.projectId,
                        projectName: projectName,
                        size: 18
                    )

                    Text(projectName)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)

                    if let branch = session.branch, !branch.isEmpty {
                        Text(branch)
                            .font(.system(size: 10, weight: .regular, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .padding(.horizontal, 4.5)
                            .padding(.vertical, 1)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                    }

                    Spacer(minLength: 4)

                    Text(KotoRelativeTimeFormatter.format(isoTimestamp: session.lastActivityAt))
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                        .fixedSize()
                        .opacity(showsQuickAction ? 0 : 1)
                }

                // Row 2: Status dot + session title (or inline rename TextField)
                HStack(spacing: 5) {
                    if let dotColor = titleStatusDotColor {
                        Circle()
                            .fill(dotColor)
                            .frame(width: 6.5, height: 6.5)
                    }

                    if isRenaming {
                        KotoInlineRenameField(
                            text: $renameText,
                            font: .system(size: 12.5, weight: .semibold),
                            horizontalPadding: 5,
                            onCommit: onCommitRename,
                            onCancel: onCancelRename
                        )
                    } else {
                        Text(session.title.isEmpty ? "未命名会话" : session.title)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                    }
                }

                // Row 3: Machine status dot + machine badge + origin/attention badges (left), Harness icon (right)
                HStack(spacing: 5) {
                    HStack(spacing: 4) {
                        if isRemoteMachine {
                            let badge = KotoHubConnectionPresentation.machineStatusBadge(for: machineStatus)
                            HStack(spacing: 3.5) {
                                Circle()
                                    .fill(badge.tint)
                                    .frame(width: 5.5, height: 5.5)
                                Image(systemName: "server.rack")
                                    .font(.system(size: 8.5, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                Text(machineName)
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(
                                        isMachineOnline
                                            ? KotoDesignTokens.Colors.textSecondary
                                            : KotoDesignTokens.Colors.textTertiary
                                    )
                                    .lineLimit(1)
                                if !isMachineOnline {
                                    Text("离线")
                                        .font(.system(size: 9.5, weight: .medium))
                                        .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                                }
                            }
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                        } else {
                            Circle()
                                .fill(isMachineOnline ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                                .frame(width: 5.5, height: 5.5)

                            Text(machineName)
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                        }

                        if session.origin == .mind, let onJumpToSourceMind {
                            Button {
                                onJumpToSourceMind()
                            } label: {
                                KotoSessionOriginBadge(origin: session.origin)
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()
                            .help("点击跳回源 Mind Session")
                        } else {
                            KotoSessionOriginBadge(origin: session.origin)
                        }

                        if let attentionLabel = attentionBadgeLabel {
                            Text(attentionLabel.text)
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(attentionLabel.color)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                        .fill(attentionLabel.color.opacity(0.14))
                                )
                                .lineLimit(1)
                                .fixedSize()
                        }
                    }

                    Spacer(minLength: 4)

                    KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false)
                }
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .fill(rowBackgroundColor)
            )
            .contentShape(Rectangle())
            .onTapGesture {
                guard !isRenaming else { return }
                onSelect()
            }
            .kotoPointerCursor(!isRenaming)

            if showsQuickAction {
                quickLifecycleButton
                    .padding(.top, 5)
                    .padding(.trailing, 6)
            }
        }
        .onHover { hovering in
            isHovered = hovering
        }
        .contextMenu {
            if isSettled {
                Button {
                    onReopen()
                } label: {
                    Label("重新打开", systemImage: "arrow.uturn.backward.circle")
                }
                .disabled(isReadOnly || isLifecycleBusy)
            } else {
                Button {
                    onSettle()
                } label: {
                    Label("设为完成", systemImage: "checkmark.circle")
                }
                .disabled(!canSettle || isLifecycleBusy)
            }

            Button {
                onBeginRename()
            } label: {
                Label("重命名", systemImage: "pencil")
            }
            .disabled(isReadOnly)

            Button {
                onHandoff()
            } label: {
                Label(
                    isMultiMachine ? "Handoff（跨机 / 跨 Harness）…" : "跨 Harness Handoff…",
                    systemImage: "arrow.triangle.swap"
                )
            }
            .disabled(!canHandoff)

            if session.origin == .mind, let onJumpToSourceMind {
                Button {
                    onJumpToSourceMind()
                } label: {
                    Label("跳回源 Mind Session", systemImage: "sparkles")
                }
            }

            Divider()

            Button {
                onCopyPath()
            } label: {
                Label("复制工作路径", systemImage: "doc.on.doc")
            }

            if let branch = session.branch, !branch.isEmpty {
                Button {
                    onCopyBranch(branch)
                } label: {
                    Label("复制分支名（\(branch)）", systemImage: "arrow.triangle.branch")
                }
            }

            Divider()

            Button(role: .destructive) {
                onDelete()
            } label: {
                Label("永久删除…", systemImage: "trash")
            }
            .disabled(isReadOnly)
        }
    }

    private var quickLifecycleButton: some View {
        let isActionEnabled = isSettled ? (!isReadOnly && !isLifecycleBusy) : (canSettle && !isLifecycleBusy)
        let symbolName = isSettled ? "arrow.uturn.backward.circle" : "checkmark.circle"
        let helpText: String
        if isSettled {
            helpText = "重新打开会话"
        } else if !canSettle {
            helpText = "运行中或待审批会话不可设为完成"
        } else {
            helpText = "设为完成"
        }

        return Button {
            if isSettled {
                onReopen()
            } else {
                onSettle()
            }
        } label: {
            Image(systemName: symbolName)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(
                    !isActionEnabled
                        ? KotoDesignTokens.Colors.textTertiary.opacity(0.45)
                        : (isQuickActionHovered ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary)
                )
                .frame(width: 22, height: 22)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                        .fill(isQuickActionHovered && isActionEnabled ? KotoDesignTokens.Colors.surfaceSubtle : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isActionEnabled)
        .kotoPointerCursor(isActionEnabled)
        .help(helpText)
        .onHover { hovering in
            isQuickActionHovered = hovering
        }
    }

    private var titleStatusDotColor: Color? {
        let group = KotoSessionSidebarGrouper.group(for: session)
        switch group {
        case .needsAttention:
            return session.status == .failed
                ? KotoDesignTokens.Colors.statusDanger
                : KotoDesignTokens.Colors.statusAttention
        case .inProgress:
            return session.status == .running
                ? KotoDesignTokens.Colors.statusRunning
                : KotoDesignTokens.Colors.statusOnline
        case .completed:
            return nil
        }
    }

    private var attentionBadgeLabel: (text: String, color: Color)? {
        if session.status == .awaitingApproval || session.pendingRuntimeRequestCount > 0 {
            let count = session.pendingRuntimeRequestCount
            let text = count > 1 ? "待审批 \(count)" : "待审批"
            return (text, KotoDesignTokens.Colors.statusAttention)
        }
        switch session.status {
        case .failed:
            return ("失败", KotoDesignTokens.Colors.statusDanger)
        case .interrupted:
            return ("已中断", KotoDesignTokens.Colors.statusAttention)
        default:
            return nil
        }
    }

    private var rowBackgroundColor: Color {
        if isSelected {
            return KotoDesignTokens.Colors.surfaceSelected
        }
        if isHovered {
            return KotoDesignTokens.Colors.surfaceHover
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
                    .strokeBorder(KotoDesignTokens.accentColor.opacity(0.75), lineWidth: 1)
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
