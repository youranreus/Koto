import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface left navigation sidebar for KotoMac local ADE workbench.
/// Strictly avoids Liquid Glass and horizontal content dividers per docs/spec/koto-v1.md §5.3.
struct KotoSidebarView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            machineHeader
            searchField
            primaryActions
            sessionList
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
        .padding(.top, KotoDesignTokens.Spacing.md)
        .padding(.bottom, KotoDesignTokens.Spacing.md)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(KotoDesignTokens.Colors.sidebarBackground)
    }

    private var machineHeader: some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            KotoMachineConnectionBadge(
                connectionState: model.store.connectionState,
                machineName: model.store.machine?.name
            )
            Spacer(minLength: 0)
            if !model.store.projects.isEmpty {
                Text("\(model.store.projects.count) Project")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
        }
    }

    private var searchField: some View {
        HStack(spacing: KotoDesignTokens.Spacing.xs) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            TextField("搜索 Coding Session 或 Project…", text: $model.searchQuery)
                .textFieldStyle(.plain)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

            if !model.searchQuery.isEmpty {
                Button {
                    model.searchQuery = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
    }

    private var primaryActions: some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Button {
                model.beginNewSession()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text("新建会话")
                        .font(KotoDesignTokens.Typography.rowTitle)
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 7)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.accentColor)
                )
            }
            .buttonStyle(.plain)

            Button {
                model.presentRegisterProjectPicker()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "folder.badge.plus")
                        .font(.system(size: 12, weight: .medium))
                    Text("登记 Project")
                        .font(KotoDesignTokens.Typography.caption)
                }
                .foregroundStyle(
                    model.store.isReadOnly
                        ? KotoDesignTokens.Colors.textTertiary
                        : KotoDesignTokens.Colors.textPrimary
                )
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
            }
            .buttonStyle(.plain)
            .disabled(model.store.isReadOnly)
            .help(model.store.isReadOnly ? "本机 Machine 离线，暂不可登记 Project" : "选择本机目录登记为 Project")
        }
    }

    private var sessionList: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                let sections = model.sidebarSections
                if sections.isEmpty {
                    emptySidebarNotice
                } else {
                    ForEach(sections) { section in
                        sectionBlock(section)
                    }
                }
            }
            .padding(.top, KotoDesignTokens.Spacing.xxs)
            .padding(.bottom, KotoDesignTokens.Spacing.md)
        }
    }

    private var isSearchActive: Bool {
        !model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    @ViewBuilder
    private func sectionBlock(_ section: KotoSessionSidebarSection) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            if section.group == .completed {
                let isExpanded = isSearchActive || model.isCompletedSectionExpanded
                Button {
                    guard !isSearchActive else { return }
                    withAnimation(.easeInOut(duration: 0.18)) {
                        model.isCompletedSectionExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 9.5, weight: .semibold))
                        Text(section.group.title)
                            .font(KotoDesignTokens.Typography.sectionLabel)
                        Text("\(section.sessions.count)")
                            .font(KotoDesignTokens.Typography.rowMeta)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if isExpanded {
                    sessionRows(for: section.sessions)
                }
            } else {
                HStack(spacing: 5) {
                    Text(section.group.title)
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(
                            section.group == .needsAttention
                                ? KotoDesignTokens.Colors.statusAttention
                                : KotoDesignTokens.Colors.textTertiary
                        )
                    Text("\(section.sessions.count)")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 6)

                sessionRows(for: section.sessions)
            }
        }
    }

    private func sessionRows(for sessions: [KotoCodingSession]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(sessions, id: \.sessionId) { session in
                let isSelected = !model.isComposingNewSession && model.selectedSessionId == session.sessionId
                let projectName = model.store.projectsById[session.projectId]?.name ?? "未命名 Project"

                KotoSidebarSessionRow(
                    session: session,
                    projectName: projectName,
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
                    ? "登记一个本机 Project 后，即可开启 Antigravity 对话。"
                    : "尝试更换关键词或清空搜索。"
            )
            .font(KotoDesignTokens.Typography.rowMeta)
            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, KotoDesignTokens.Spacing.md)
    }
}

private struct KotoSidebarSessionRow: View {
    let session: KotoCodingSession
    let projectName: String
    let isSelected: Bool
    let onSelect: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: onSelect) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    KotoSessionStatusBadge(
                        status: session.status,
                        pendingRuntimeRequestCount: session.pendingRuntimeRequestCount,
                        compact: true
                    )
                    Text(session.title.isEmpty ? "未命名会话" : session.title)
                        .font(KotoDesignTokens.Typography.rowTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false)
                }

                HStack(spacing: 6) {
                    Text(projectName)
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)

                    KotoSessionOriginBadge(origin: session.origin)

                    Spacer(minLength: 0)

                    Text(KotoRelativeTimeFormatter.format(isoTimestamp: session.lastActivityAt))
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(rowBackgroundColor)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            isHovered = hovering
        }
    }

    private var rowBackgroundColor: Color {
        if isSelected {
            return KotoDesignTokens.Colors.surfaceSelected
        }
        if isHovered {
            return KotoDesignTokens.Colors.surfaceSubtle
        }
        return .clear
    }
}
