import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Multi-machine `会话` (`多机实时监看`) tab for `KotoIOS` (docs/spec/koto-v1.md §5.2 / §5.3 & Issue #57).
///
/// - Top horizontal Machine filter bar (`全部` + each Machine with online/offline/panic dot).
/// - Sections organized by `需要关注` -> `进行中` -> collapsible `已完成` (**Settled**).
/// - Each row displays live streaming summary, tappable `Mind 派发` origin badge (jumping back to source Mind Session),
///   **Harness** badge, and compact Diff `+add / -del` stats.
/// - Offline target Machines remain readable with clear read-only indicators.
/// - Strictly solid opaque content surfaces (§5.3).
struct KotoIOSSessionsTabView: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        let presentation = model.sessionsListPresentation
        let hydrationKey = SessionsOverviewHydrationKey(
            isHubConnected: model.store.isHubConnected,
            selectedMachineFilterId: model.selectedMachineFilterId,
            isSettledSectionExpanded: model.isSettledSectionExpanded,
            sessionRevisions: presentation.sections
                .filter { !$0.group.isCollapsibleByDefault || model.isSettledSectionExpanded }
                .flatMap(\.rows)
                .prefix(12)
                .map { SessionOverviewRevision(sessionId: $0.session.sessionId, sessionSeq: $0.session.sessionSeq) }
        )

        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if !presentation.machineFilters.isEmpty {
                    machineFilterStrip(presentation.machineFilters)
                }

                if presentation.sections.isEmpty {
                    emptyStateCard(totalCount: presentation.totalSessionCount)
                } else {
                    ForEach(presentation.sections) { section in
                        sessionSectionView(section)
                    }
                }
            }
            .padding(.top, model.topChromeContentInset)
            .padding(.horizontal, 16)
            .padding(.bottom, 20)
        }
        .task(id: hydrationKey) {
            await model.hydrateVisibleSessionsOverview()
        }
        .refreshable {
            await model.refreshSessionsTab()
        }
    }

    // MARK: - Top Machine Filter Chips

    private func machineFilterStrip(_ filters: [KotoIOSMachineFilterItem]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(filters) { item in
                    let isSelected = (model.selectedMachineFilterId == item.machineId)
                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) {
                            model.selectedMachineFilterId = item.machineId
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if item.machineId != nil {
                                Circle()
                                    .fill(machineDotColor(item))
                                    .frame(width: 7, height: 7)
                            }
                            Text(item.title)
                                .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                                .foregroundStyle(
                                    isSelected
                                        ? KotoDesignTokens.accentColor
                                        : KotoDesignTokens.Colors.textPrimary
                                )
                                .lineLimit(1)

                            if item.machineId != nil && !item.isOnline {
                                Text("离线")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                            }

                            Text("\(item.sessionCount)")
                                .font(.system(size: 11, weight: .semibold, design: .rounded))
                                .foregroundStyle(
                                    isSelected
                                        ? KotoDesignTokens.accentColor
                                        : KotoDesignTokens.Colors.textTertiary
                                )

                            if item.attentionCount > 0 {
                                Circle()
                                    .fill(KotoDesignTokens.Colors.statusAttention)
                                    .frame(width: 6, height: 6)
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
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
                                    isSelected
                                        ? KotoDesignTokens.accentColor.opacity(0.45)
                                        : KotoDesignTokens.Colors.borderSubtle,
                                    lineWidth: isSelected ? 0.8 : 0.5
                                )
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 2)
        }
    }

    private func machineDotColor(_ item: KotoIOSMachineFilterItem) -> Color {
        if item.isPanicLocked {
            return KotoDesignTokens.Colors.statusDanger
        }
        return item.isOnline ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline
    }

    // MARK: - Grouped Sections (`需要关注` / `进行中` / Collapsible `已完成`)

    private func sessionSectionView(_ section: KotoIOSSessionsSectionPresentation) -> some View {
        let isCollapsible = section.group.isCollapsibleByDefault
        let isExpanded = !isCollapsible || model.isSettledSectionExpanded

        return VStack(alignment: .leading, spacing: 8) {
            if isCollapsible {
                Button {
                    withAnimation(.easeInOut(duration: 0.18)) {
                        model.isSettledSectionExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text("\(section.group.title) (\(section.rows.count))")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        Spacer()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } else {
                HStack(spacing: 6) {
                    if section.group == .needsAttention {
                        Circle()
                            .fill(KotoDesignTokens.Colors.statusAttention)
                            .frame(width: 6, height: 6)
                    }
                    Text("\(section.group.title) (\(section.rows.count))")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(
                            section.group == .needsAttention
                                ? KotoDesignTokens.Colors.statusAttention
                                : KotoDesignTokens.Colors.textTertiary
                        )
                    Spacer()
                }
            }

            if isExpanded {
                LazyVStack(spacing: 0) {
                    ForEach(Array(section.rows.enumerated()), id: \.element.id) { idx, row in
                        sessionRowView(row)
                        if idx < section.rows.count - 1 {
                            Divider()
                                .overlay(KotoDesignTokens.Colors.borderSubtle)
                                .padding(.leading, 14)
                        }
                    }
                }
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                        .strokeBorder(
                            section.group == .needsAttention
                                ? KotoDesignTokens.Colors.statusAttention.opacity(0.35)
                                : KotoDesignTokens.Colors.borderSubtle,
                            lineWidth: section.group == .needsAttention ? 0.75 : 0.5
                        )
                )
            }
        }
    }

    private func sessionRowView(_ row: KotoIOSSessionRowPresentation) -> some View {
        let session = row.session
        let isHighlighted = (model.highlightedSessionId == session.sessionId)
        let relativeTime = KotoRelativeTimeFormatter.format(isoTimestamp: session.lastActivityAt)

        return VStack(alignment: .leading, spacing: 7) {
            // Row 1: Harness icon + Title + Relative time + Status badge
            HStack(spacing: 8) {
                KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false, iconSize: 16)

                Text(session.title.isEmpty ? "未命名会话" : session.title)
                    .font(.system(size: 14.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)

                Spacer(minLength: 6)

                if !relativeTime.isEmpty {
                    Text(relativeTime)
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                KotoSessionStatusBadge(
                    status: session.status,
                    pendingRuntimeRequestCount: session.pendingRuntimeRequestCount,
                    compact: false
                )
            }

            // Row 2: Live streaming summary / status snippet
            if let liveSummary = row.liveSummary, !liveSummary.isEmpty {
                HStack(spacing: 5) {
                    if session.status == .running {
                        Image(systemName: "waveform")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                    }
                    Text(liveSummary)
                        .font(.system(size: 12.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                }
            }

            // Row 3: Project · Machine (online/offline) + Mind origin badge + Diff stats
            HStack(spacing: 6) {
                HStack(spacing: 4) {
                    Circle()
                        .fill(
                            row.isTargetMachinePanicLocked
                                ? KotoDesignTokens.Colors.statusDanger
                                : (row.isTargetMachineOnline ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                        )
                        .frame(width: 5.5, height: 5.5)
                    Text("\(row.projectName) · \(row.machineName)")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                    if !row.isTargetMachineOnline {
                        Text("只读")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                    }
                }

                Spacer(minLength: 4)

                if let diffStats = row.diffStats, diffStats.hasChanges {
                    HStack(spacing: 3) {
                        Text("+\(diffStats.additions)")
                            .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                        Text("-\(diffStats.deletions)")
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        if diffStats.fileCount > 0 {
                            Text("(\(diffStats.fileCount))")
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    }
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                }

                if session.origin == .mind, let sourceMindId = row.sourceMindSessionId {
                    Button {
                        model.jumpToSourceMindSession(sourceMindId)
                    } label: {
                        HStack(spacing: 2) {
                            KotoSessionOriginBadge(origin: .mind)
                            Image(systemName: "arrow.up.right")
                                .font(.system(size: 8.5, weight: .bold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("跳转回源 Mind Session")
                } else {
                    KotoSessionOriginBadge(origin: session.origin)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(isHighlighted ? KotoDesignTokens.accentColor.opacity(0.06) : Color.clear)
        .contentShape(Rectangle())
        .onTapGesture {
            model.openCodingSession(session.sessionId)
        }
    }

    // MARK: - Empty State

    private func emptyStateCard(totalCount: Int) -> some View {
        VStack(spacing: 8) {
            Image(systemName: "laptopcomputer.and.iphone")
                .font(.system(size: 28))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            Text(totalCount == 0 ? "暂无跨机 Coding Session" : "当前筛选条件下暂无会话")
                .font(.system(size: 14.5, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text(
                totalCount == 0
                    ? "在已接入 Hub 的 Machine 上创建会话，或通过 Mind 跨机派发后，此处将实时同步进度与审批状态。"
                    : "切换上方 Machine 筛选器查看全部设备的 Coding Session。"
            )
            .font(KotoDesignTokens.Typography.bodyCompact)
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .multilineTextAlignment(.center)

            if model.selectedMachineFilterId != nil {
                Button("显示全部 Machine") {
                    model.selectedMachineFilterId = nil
                }
                .font(.system(size: 13, weight: .semibold))
                .buttonStyle(.bordered)
                .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 36)
        .padding(.horizontal, 20)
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

private struct SessionOverviewRevision: Hashable {
    let sessionId: String
    let sessionSeq: Int
}

private struct SessionsOverviewHydrationKey: Hashable {
    let isHubConnected: Bool
    let selectedMachineFilterId: String?
    let isSettledSectionExpanded: Bool
    let sessionRevisions: [SessionOverviewRevision]
}
