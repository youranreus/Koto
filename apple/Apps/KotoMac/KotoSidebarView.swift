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

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            brandStatusCard
                .padding(.horizontal, 12)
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

    // MARK: - Compact Koto Brand & Machine Status Card

    private var brandStatusCard: some View {
        let machineInfo = KotoMachineConnectionBadge.summary(
            for: model.store.connectionState,
            machineName: model.store.machine?.name
        )

        return HStack(spacing: 10) {
            kotoAvatarIcon

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text("Koto")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    if !model.store.projects.isEmpty {
                        Text("\(model.store.projects.count) Project")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }

                HStack(spacing: 5) {
                    Circle()
                        .fill(machineInfo.color)
                        .frame(width: 6.5, height: 6.5)

                    Text("\(machineInfo.title) · \(machineInfo.stateLabel)")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
            }

            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }

    private var kotoAvatarIcon: some View {
        Group {
            if let icon = NSApplication.shared.applicationIconImage {
                Image(nsImage: icon)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFill()
            } else {
                ZStack {
                    KotoDesignTokens.accentColor
                    Image(systemName: "sparkles")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.white)
                }
            }
        }
        .frame(width: 34, height: 34)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .shadow(color: Color.black.opacity(0.08), radius: 3, y: 1)
    }

    // MARK: - Single-Row Search + Icon-Only New Session Button (ade-search-row)

    private var searchAndNewSessionRow: some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                TextField("搜索会话 / Project…", text: $model.searchQuery)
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
                isActive: model.isComposingNewSession,
                helpText: "新建 Coding Session"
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
        let machineName = model.store.machine?.name ?? "本机 Machine"
        let isMachineOnline = model.store.connectionState.isConnected

        return VStack(alignment: .leading, spacing: 3) {
            ForEach(sessions, id: \.sessionId) { session in
                let isSelected = !model.isComposingNewSession && model.selectedSessionId == session.sessionId
                let projectName = model.store.projectsById[session.projectId]?.name ?? "未命名 Project"

                KotoSidebarSessionRow(
                    session: session,
                    projectName: projectName,
                    machineName: machineName,
                    isMachineOnline: isMachineOnline,
                    isSelected: isSelected
                ) {
                    model.selectSession(session.sessionId)
                }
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
                    ? "点击左下角登记一个本机 Project，或点右上角新建按钮开启对话。"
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
        HStack(spacing: 4) {
            KotoSidebarIconButton(
                systemImage: "folder.badge.plus",
                isDisabled: model.store.isReadOnly,
                helpText: model.store.isReadOnly
                    ? "本机 Machine 离线，暂不可登记 Project"
                    : "选择本机目录登记为 Project"
            ) {
                model.presentRegisterProjectPicker()
            }

            Spacer(minLength: 0)

            KotoSidebarIconButton(
                systemImage: "arrow.clockwise",
                helpText: "刷新本机 Machine 状态与会话列表"
            ) {
                model.refreshWorkbench()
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
    let isMachineOnline: Bool
    let isSelected: Bool
    let onSelect: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: onSelect) {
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
                }

                // Row 2: Status dot + session title
                HStack(spacing: 5) {
                    if let dotColor = titleStatusDotColor {
                        Circle()
                            .fill(dotColor)
                            .frame(width: 6.5, height: 6.5)
                    }

                    Text(session.title.isEmpty ? "未命名会话" : session.title)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                }

                // Row 3: Machine status dot + machine name + badges (left), Harness icon (right)
                HStack(spacing: 5) {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(isMachineOnline ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                            .frame(width: 5.5, height: 5.5)

                        Text(machineName)
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)

                        KotoSessionOriginBadge(origin: session.origin)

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
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .strokeBorder(
                        isSelected ? KotoDesignTokens.Colors.borderSubtle : Color.clear,
                        lineWidth: 1
                    )
            )
            .shadow(
                color: isSelected ? Color.black.opacity(0.04) : .clear,
                radius: 3,
                y: 1
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            isHovered = hovering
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
            return KotoDesignTokens.Colors.cardSelected
        }
        if isHovered {
            return KotoDesignTokens.Colors.surfaceHover
        }
        return .clear
    }
}
