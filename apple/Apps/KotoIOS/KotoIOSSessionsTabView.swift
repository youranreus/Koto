import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import UIKit

extension KotoIOSModel {
    /// Commit the push immediately so an immediate back swipe can start.
    /// Interactive pop and transitions within a session remain system-driven.
    func openSessionFromList(_ id: String) {
        sessionTransition.begin()
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { openCodingSession(id) }
    }
}

struct KotoIOSSessionsTabView: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @AppStorage("pinnedCodingSessions") private var pins = Data()
    private var pinned: Set<String> { (try? JSONDecoder().decode(Set<String>.self, from: pins)) ?? [] }
    private func togglePin(_ id: String) {
        var ids = pinned
        if !ids.insert(id).inserted { ids.remove(id) }
        if let encoded = try? JSONEncoder().encode(ids) { pins = encoded }
    }

    @State private var renameTarget: KotoIOSSessionRowPresentation?
    @State private var deleteTarget: KotoIOSSessionRowPresentation?
    @State private var titleDraft = ""
    @State private var deletingIDs: Set<String> = []
    @State private var actionError: String?

    var body: some View {
        let sections = model.recovery?.list.sections ?? model.sessionsListPresentation.sections
        let pendingIDs = model.store.pendingSessionEditIDs.union(deletingIDs)
        let ids = pinned
        List {
            Group {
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
                        let rows = ids.isEmpty ? section.rows : section.rows.sorted { ids.contains($0.id) && !ids.contains($1.id) }
                        ForEach(rows) { row in
                            sessionRow(row, group: section.group, pending: pendingIDs.contains(row.id), isPinned: ids.contains(row.id))
                        }
                    }
                }
            }
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .contentMargins(.bottom, 32, for: .scrollContent)
        .transaction(value: model.recovery != nil) { transaction in
            transaction.animation = nil
            transaction.disablesAnimations = true
        }
        .alert("重命名会话", isPresented: presented($renameTarget), presenting: renameTarget) { row in
            TextField("会话标题", text: $titleDraft)
            Button("取消", role: .cancel) {}
            Button("保存") {
                perform(.rename(trimmedTitle), on: row)
            }
            .disabled(trimmedTitle.isEmpty || trimmedTitle == row.session.title)
        }
        .alert("永久删除会话？", isPresented: presented($deleteTarget), presenting: deleteTarget) { row in
            Button("取消", role: .cancel) {}
            Button("删除", role: .destructive) { perform(.delete, on: row) }
        } message: { row in
            Text("将从「\(row.machineName)」的「\(row.projectName)」中删除会话「\(row.session.title)」。此操作无法撤销，项目文件会保留。")
        }
        .alert("无法操作会话", isPresented: presented($actionError), presenting: actionError) { _ in
            Button("好", role: .cancel) {}
        } message: { message in Text(message) }
        .refreshable { await model.refreshSessionsTab() }
        .task(id: model.selectedTab == .sessions && model.store.isHubConnected && model.recovery == nil && model.codingPath.isEmpty) {
            guard model.selectedTab == .sessions, model.recovery == nil, model.codingPath.isEmpty else { return }
            // Keep overview hydration out of the interactive return transition.
            do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
            guard !Task.isCancelled, model.codingPath.isEmpty else { return }
            await model.hydrateVisibleSessionsOverview()
        }
    }

    private func sessionRow(_ row: KotoIOSSessionRowPresentation, group: KotoIOSSessionGroup, pending: Bool, isPinned: Bool) -> some View {
        let session = row.session
        let menu = row.menu(pending: pending)
        return Button {
            model.openSessionFromList(session.sessionId)
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        if isPinned { KotoIcon(.pin, size: 14).accessibilityLabel("已置顶") }
                        Text(session.title.isEmpty ? "会话" : session.title).font(.body.weight(.medium))
                    }
                    HStack(spacing: 6) {
                        KotoHarnessBadge(harnessId: session.harnessId, iconSize: 14)
                        if group == .needsAttention {
                            Text(model.store.sessionDetailsById[row.id]?.waitingLabel ?? "需要关注")
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                        }
                        Text(row.projectName + " · " + row.machineName + (row.isTargetMachineOnline ? "" : " · 离线"))
                    }.font(.footnote).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                if menu.pending {
                    ProgressView().controlSize(.small)
                } else if group == .working {
                    KotoIOSWorkingTime(turn: model.recovery == nil
                        ? model.store.sessionDetailsById[session.sessionId]?.activeTurn
                        : model.recovery?.turns[session.sessionId])
                        .task(id: session.activeTurnId) {
                            guard model.recovery == nil, model.selectedTab == .sessions, row.isTargetMachineOnline,
                                  model.store.sessionDetailsById[session.sessionId]?.activeTurn?.startedAt == nil else { return }
                            do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                            guard !Task.isCancelled, model.codingPath.isEmpty else { return }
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
                } else if model.recovery?.unread.contains(row.id) ?? model.store.hasUnreadReply(row.id) {
                    Circle().fill(KotoDesignTokens.Colors.accentFill).frame(width: 7, height: 7)
                        .accessibilityLabel("有未读回复")
                }
            }
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .leading) {
            Button { togglePin(row.id) } label: {
                KotoIconLabel(isPinned ? "取消置顶" : "置顶", icon: .pin)
            }.tint(KotoDesignTokens.accentColor)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if menu.writable && menu.idle && !menu.pending && model.recovery == nil {
                Button(role: .destructive) { deleteTarget = row } label: { KotoIconLabel("删除", icon: .trash) }
                Button { perform(menu.settled ? .reopen : .settle, on: row) } label: {
                    KotoIconLabel(menu.settled ? "重新打开" : "标记完成", icon: menu.settled ? .undo2 : .check)
                }.tint(KotoDesignTokens.accentColor)
            }
        }
        .contextMenu {
            let iconSize = KotoDesignTokens.Icon.Size.lg
            let settled = menu.settled
            let writable = menu.writable && model.recovery == nil
            Button {
                perform(settled ? .reopen : .settle, on: row)
            } label: {
                KotoIconLabel(settled ? "重新打开" : "标记为完成", icon: settled ? .undo2 : .check, size: iconSize)
            }
            .disabled(!writable || !menu.idle)
            Button {
                titleDraft = session.title
                renameTarget = row
            } label: {
                KotoIconLabel("重命名", icon: .pencil, size: iconSize)
            }
            .disabled(!writable)
            Button {
                UIPasteboard.general.string = session.title
                model.showFeedback("已复制标题")
            } label: {
                KotoIconLabel("复制标题", icon: .copy, size: iconSize)
            }
            .disabled(session.title.isEmpty)
            if let source = row.sourceMindSessionId {
                Button { model.jumpToSourceMindSession(source) } label: {
                    KotoIconLabel("查看来源会话", icon: .arrowUpRight, size: iconSize)
                }
            }
            Divider()
            Button(role: .destructive) { deleteTarget = row } label: {
                KotoIconLabel("删除会话", icon: .trash, size: iconSize)
            }
            .disabled(!writable || !menu.idle)
        }
        .id(menu)
    }

    private var trimmedTitle: String {
        titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func presented<T>(_ target: Binding<T?>) -> Binding<Bool> {
        Binding(get: { target.wrappedValue != nil }, set: { if !$0 { target.wrappedValue = nil } })
    }

    private enum SessionAction {
        case settle, reopen, rename(String), delete
    }

    private func perform(_ action: SessionAction, on row: KotoIOSSessionRowPresentation) {
        let id = row.id
        Task { @MainActor in
            guard !deletingIDs.contains(id), !model.store.pendingSessionEditIDs.contains(id) else { return }
            guard let current = model.sessionsListPresentation.sections.lazy.flatMap(\.rows)
                .first(where: { $0.id == id && $0.session.machineId == row.session.machineId }),
                current.canEdit else {
                actionError = "请确认会话仍在列表中，且来源设备在线并允许操作。"
                return
            }
            if case .rename = action {
                guard current.session.title == row.session.title else {
                    actionError = "会话标题已更改，请重新命名。"
                    return
                }
            } else if !current.isIdle || current.session.status != row.session.status ||
                        current.session.title != row.session.title {
                actionError = "会话状态或标题已更改，请重新确认。"
                return
            }
            do {
                switch action {
                case .settle:
                    try await model.store.settleSession(sessionId: id)
                    model.showFeedback("已标记为完成")
                case .reopen:
                    try await model.store.reopenSession(sessionId: id)
                    model.showFeedback("已重新打开会话")
                case .rename(let title):
                    try await model.store.renameSession(sessionId: id, title: title)
                    model.showFeedback("已重命名会话")
                case .delete:
                    deletingIDs.insert(id)
                    defer { deletingIDs.remove(id) }
                    try await model.store.deleteSession(sessionId: id, removeWorktree: false)
                    model.showFeedback("已删除会话")
                }
            } catch {
                actionError = "未能确认操作结果，请刷新列表后重试。"
            }
        }
    }
}

struct KotoIOSWorkingTime: View {
    let turn: KotoSessionTurn?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 5) {
            // Keep the spinner off the transaction that moves rows between groups.
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { tick in
                let phase = tick.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.2)
                KotoIcon(.circleDashed, size: 15)
                    .rotationEffect(.degrees(reduceMotion ? 0 : phase * 300))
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
