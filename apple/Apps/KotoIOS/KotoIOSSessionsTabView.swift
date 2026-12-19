import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

struct KotoIOSSessionsTabView: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let sections = model.sessionsListPresentation.sections
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if sections.isEmpty {
                    Text("还没有会话")
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                }
                ForEach(sections) { section in
                    let collapsible = section.group.isCollapsibleByDefault
                    let expanded = !collapsible || model.isSettledSectionExpanded
                    HStack(spacing: 5) {
                        Text(section.group.title)
                        if collapsible {
                            KotoIcon(.chevronRight, size: 13)
                                .rotationEffect(.degrees(expanded ? 90 : 0))
                        }
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                    .accessibilityAddTraits(collapsible ? .isButton : .isHeader)
                    .onTapGesture {
                        if collapsible {
                            withAnimation(KotoMotion.quick(reduceMotion: reduceMotion)) {
                                model.isSettledSectionExpanded.toggle()
                            }
                        }
                    }
                    .padding(.top, 10)
                    if expanded {
                        ForEach(section.rows) { row in
                            sessionRow(row, group: section.group)
                        }
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
        }
        .refreshable { await model.refreshSessionsTab() }
        .task(id: model.selectedTab == .sessions && model.store.isHubConnected && model.codingPath.isEmpty) {
            guard model.selectedTab == .sessions, model.codingPath.isEmpty else { return }
            await model.hydrateVisibleSessionsOverview()
        }
    }

    private func sessionRow(_ row: KotoIOSSessionRowPresentation, group: KotoIOSSessionGroup) -> some View {
        let session = row.session
        return Button {
            model.openCodingSession(session.sessionId)
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(session.title.isEmpty ? "会话" : session.title)
                        .font(.body.weight(.medium))
                    Text(row.projectName + " · " + row.machineName + (row.isTargetMachineOnline ? "" : " · 离线"))
                        .font(.footnote)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                if group == .working {
                    KotoIOSWorkingTime(turn: model.store.sessionDetailsById[session.sessionId]?.activeTurn)
                        .task(id: session.activeTurnId) {
                            guard model.selectedTab == .sessions, row.isTargetMachineOnline,
                                  model.store.sessionDetailsById[session.sessionId]?.activeTurn?.startedAt == nil else { return }
                            await model.store.hydrateActiveSessionOverviews(sessionIds: [session.sessionId])
                        }
                } else {
                    TimelineView(.periodic(from: .now, by: 60)) { tick in
                        Text(KotoRelativeTimeFormatter.format(isoTimestamp: session.lastActivityAt, now: tick.date))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                if group == .needsAttention {
                    Circle().fill(KotoDesignTokens.Colors.statusAttention).frame(width: 7, height: 7)
                }
                KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false, iconSize: 16)
            }
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            if let source = row.sourceMindSessionId {
                Button { model.jumpToSourceMindSession(source) } label: {
                    KotoIconLabel("查看来源会话", icon: .arrowUpRight)
                }
            }
        }
    }
}

struct KotoIOSWorkingTime: View {
    let turn: KotoSessionTurn?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var rotating = false

    var body: some View {
        HStack(spacing: 5) {
            KotoIcon(.circleDashed, size: 15)
                .rotationEffect(.degrees(rotating && !reduceMotion ? 360 : 0))
                .onAppear {
                    withAnimation(.linear(duration: 1.2).repeatForever(autoreverses: false)) { rotating = true }
                }
            if let start = turn?.startedAt.flatMap(KotoADETimestampFormatter.parseISO8601) {
                Text(start, style: .timer).fixedSize()
            } else {
                Text("工作中")
            }
        }
        .font(.caption.monospacedDigit())
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
    }
}
