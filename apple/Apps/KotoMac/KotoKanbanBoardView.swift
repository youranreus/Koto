import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

// MARK: - Compact Kanban Section Inside Right Mind Drawer

struct KotoKanbanDrawerSectionView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        let board = model.kanbanBoardPresentation

        VStack(alignment: .leading, spacing: 10) {
            // Action header
            HStack(spacing: 6) {
                Button {
                    model.isCreatingKanbanTask = true
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.plus, size: KotoDesignTokens.Icon.Size.xs)
                        Text("新建任务")
                    }
                    .font(.system(size: 11.5, weight: .semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .controlSize(.small)
                .disabled(!model.store.isHubConnected)
                .kotoPointerCursor(model.store.isHubConnected)

                Spacer(minLength: 0)

                Button {
                    model.expandKanbanFullscreen()
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.maximize, size: KotoDesignTokens.Icon.Size.xs)
                        Text("展开全屏三栏看板")
                    }
                    .font(.system(size: 11.5, weight: .medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .kotoPointerCursor()
            }

            // Search + includeDone filter
            HStack(spacing: 6) {
                HStack(spacing: 5) {
                    KotoIcon(.search, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.textTertiary)
                    TextField("筛选任务…", text: $model.kanbanSearchQuery)
                        .textFieldStyle(.plain)
                        .font(.system(size: 11.5))
                    if !model.kanbanSearchQuery.isEmpty {
                        Button {
                            model.kanbanSearchQuery = ""
                        } label: {
                            KotoIcon(.circleX, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.textTertiary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )

                Toggle("含已完成", isOn: $model.kanbanIncludeDone)
                    .toggleStyle(.checkbox)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

            if let errorMessage = model.kanbanErrorMessage {
                Text(errorMessage)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            }

            if board.totalVisibleCount == 0 {
                VStack(spacing: 6) {
                    Text(model.store.kanbanTasks.isEmpty ? "还没有任务" : "没有匹配的任务")
                        .font(KotoDesignTokens.Typography.rowTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Text("\(model.assistantDisplayName)的自主研究与个人待办将汇聚在这里。")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 28)
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(board.columns) { column in
                            if !column.tasks.isEmpty {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 6) {
                                        Circle()
                                            .fill(column.kind.accentColor)
                                            .frame(width: 6, height: 6)
                                        Text(column.kind.title)
                                            .font(KotoDesignTokens.Typography.sectionLabel)
                                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                        Spacer(minLength: 0)
                                        Text("\(column.tasks.count)")
                                            .font(.system(size: 11, weight: .medium))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }

                                    VStack(alignment: .leading, spacing: 6) {
                                        ForEach(column.tasks, id: \.taskId) { task in
                                            KotoKanbanTaskTile(
                                                model: model,
                                                task: task,
                                                isCompact: true
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .padding(.bottom, 16)
                }
            }
        }
        .modifier(KotoKanbanSheetsModifier(model: model))
    }
}

// MARK: - Fullscreen 3-Column Task Kanban Board

struct KotoKanbanFullscreenBoardView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        let board = model.kanbanBoardPresentation

        VStack(alignment: .leading, spacing: 0) {
            // Calm solid header bar
            HStack(spacing: 12) {
                HStack(spacing: 8) {
                    KotoIcon(.layoutTemplate, size: KotoDesignTokens.Icon.Size.base, color: KotoDesignTokens.accentColor)
                    Text("任务看板")
                        .font(KotoDesignTokens.Typography.pageTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                }

                HStack(spacing: 6) {
                    summaryPill(label: "待办", count: board.todoCount, tint: KotoDesignTokens.Colors.textSecondary)
                    summaryPill(label: "进行中", count: board.inProgressCount, tint: KotoDesignTokens.Colors.statusRunning)
                    summaryPill(label: "待复查", count: board.reviewCount, tint: KotoDesignTokens.Colors.statusAttention)
                    summaryPill(label: "已完成", count: board.doneCount, tint: KotoDesignTokens.Colors.statusOnline)
                }

                Spacer(minLength: 8)

                HStack(spacing: 6) {
                    KotoIcon(.search, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.textTertiary)
                    TextField("搜索任务标题、标签…", text: $model.kanbanSearchQuery)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                        .frame(width: 170)
                    if !model.kanbanSearchQuery.isEmpty {
                        Button {
                            model.kanbanSearchQuery = ""
                        } label: {
                            KotoIcon(.circleX, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.textTertiary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )

                Toggle("含已完成", isOn: $model.kanbanIncludeDone)
                    .toggleStyle(.checkbox)
                    .font(.system(size: 12))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                Button {
                    model.refreshKanbanBoard()
                } label: {
                    KotoIcon(.rotateCw, size: KotoDesignTokens.Icon.Size.xs)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(!model.store.isHubConnected)
                .kotoPointerCursor(model.store.isHubConnected)
                .help("刷新看板")

                Button {
                    model.isCreatingKanbanTask = true
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.plus, size: KotoDesignTokens.Icon.Size.xs)
                        Text("新建任务")
                    }
                    .font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .controlSize(.small)
                .disabled(!model.store.isHubConnected)
                .kotoPointerCursor(model.store.isHubConnected)

                Button {
                    model.collapseKanbanFullscreen()
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.minimize, size: KotoDesignTokens.Icon.Size.xs)
                        Text("收起至抽屉")
                    }
                    .font(.system(size: 12, weight: .medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .kotoPointerCursor()
            }
            .padding(.horizontal, 24)
            .padding(.top, 28)
            .padding(.bottom, 14)

            if let errorMessage = model.kanbanErrorMessage {
                HStack(spacing: 8) {
                    KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
                    Text(errorMessage)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Spacer(minLength: 0)
                    Button("关闭") {
                        model.kanbanErrorMessage = nil
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 10)
            }

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle)
                .frame(height: 0.5)

            // Three balanced solid columns
            HStack(alignment: .top, spacing: 16) {
                ForEach(board.columns) { column in
                    fullscreenColumn(column)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
        .background(KotoDesignTokens.Colors.canvasBackground)
        .modifier(KotoKanbanSheetsModifier(model: model))
    }

    private func fullscreenColumn(_ column: KotoKanbanBoardColumnGroup) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Circle()
                    .fill(column.kind.accentColor)
                    .frame(width: 7, height: 7)
                Text(column.kind.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text("\(column.tasks.count)")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(
                        Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 4)

            ScrollView(.vertical, showsIndicators: false) {
                if column.tasks.isEmpty {
                    Text("此列暂无任务")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.vertical, 32)
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(column.tasks, id: \.taskId) { task in
                            KotoKanbanTaskTile(
                                model: model,
                                task: task,
                                isCompact: false
                            )
                        }
                    }
                    .padding(.bottom, 12)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.sidebarBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
        )
    }

    private func summaryPill(label: String, count: Int, tint: Color) -> some View {
        HStack(spacing: 4) {
            Text(label)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Text("\(count)")
                .fontWeight(.semibold)
                .foregroundStyle(tint)
        }
        .font(.system(size: 11))
        .padding(.horizontal, 7)
        .padding(.vertical, 2.5)
        .background(
            Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }
}

// MARK: - Task Tile (Shared Between Drawer & Fullscreen 3-Column Board)

private struct KotoKanbanTaskTile: View {
    @Bindable var model: KotoMacWorkbenchModel
    let task: KotoKanbanTask
    let isCompact: Bool

    @State private var isHovered = false

    private var isBusy: Bool {
        model.inFlightKanbanTaskIds.contains(task.taskId)
    }

    private var isFocused: Bool {
        model.focusedKanbanTaskId == task.taskId
    }

    var body: some View {
        let statusTint = KotoKanbanTaskStatusPresentation.tint(for: task.status)
        let statusLabel = KotoKanbanTaskStatusPresentation.label(for: task.status)
        let priorityTint = KotoKanbanTaskStatusPresentation.priorityTint(for: task.priority)
        let priorityLabel = KotoKanbanTaskStatusPresentation.priorityLabel(for: task.priority)

        VStack(alignment: .leading, spacing: 7) {
            // Top row: quick complete toggle + title + status menu
            HStack(alignment: .top, spacing: 6) {
                Button {
                    let targetStatus: KotoKanbanTaskStatus = task.status == .done ? .todo : .done
                    model.transitionKanbanTask(task.taskId, to: targetStatus)
                } label: {
                    KotoIcon(
                        task.status == .done ? .circleCheck : .circle,
                        size: KotoDesignTokens.Icon.Size.sm,
                        variant: task.status == .done ? .fill : .outline,
                        color: task.status == .done
                            ? KotoDesignTokens.Colors.statusOnline
                            : KotoDesignTokens.Colors.textTertiary
                    )
                }
                .buttonStyle(.plain)
                .disabled(!model.store.isHubConnected || isBusy)
                .kotoPointerCursor(model.store.isHubConnected && !isBusy)
                .help(task.status == .done ? "标回待办" : "标记完成")

                Text(task.title)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(
                        task.status == .done
                            ? KotoDesignTokens.Colors.textSecondary
                            : KotoDesignTokens.Colors.textPrimary
                    )
                    .strikethrough(task.status == .done)
                    .lineLimit(isCompact ? 2 : 3)
                    .frame(maxWidth: .infinity, alignment: .leading)

                if isBusy {
                    ProgressView()
                        .controlSize(.mini)
                }
            }

            if !task.description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(task.description)
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(isCompact ? 2 : 3)
            }

            // Metadata pills: status, priority, scheduled due time, labels
            KotoFlowLayout(horizontalSpacing: 5, verticalSpacing: 4) {
                Text(statusLabel)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(statusTint)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(
                        Capsule().fill(statusTint.opacity(0.12))
                    )

                if task.priority != .normal {
                    Text(priorityLabel)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(priorityTint)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(
                            Capsule().fill(priorityTint.opacity(0.12))
                        )
                }

                if let scheduledSummary = KotoKanbanTaskStatusPresentation.formatScheduledSummary(isoTimestamp: task.scheduledUntil) {
                    HStack(spacing: 3) {
                        KotoIcon(.clock, size: 10)
                        Text(scheduledSummary)
                    }
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.statusHandoffText)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(
                        Capsule().fill(KotoDesignTokens.Colors.statusHandoffTint)
                    )
                }

                ForEach(task.labels.prefix(3), id: \.self) { label in
                    Text(label)
                        .font(.system(size: 10))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .padding(.horizontal, 5.5)
                        .padding(.vertical, 2)
                        .background(
                            Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                }
            }

            // Bottom action bar: comments/links count, status transition menu, schedule, and one-click 转入 Mind 对话
            HStack(spacing: 6) {
                if !task.comments.isEmpty {
                    HStack(spacing: 3) {
                        KotoIcon(.messageSquareText, size: 10)
                        Text("\(task.comments.count)")
                            .font(.system(size: 10.5))
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                if !task.linkedMindSessionIds.isEmpty {
                    HStack(spacing: 3) {
                        KotoIcon(.sparkles, size: 10)
                        Text("\(task.linkedMindSessionIds.count)")
                            .font(.system(size: 10.5))
                    }
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .help("已关联 \(task.linkedMindSessionIds.count) 条\(model.assistantDisplayName)会话")
                }

                Spacer(minLength: 4)

                Menu {
                    ForEach(Array(KotoKanbanTaskStatusPresentation.coreTransitionStatuses.enumerated()), id: \.offset) { _, targetStatus in
                        Button {
                            model.transitionKanbanTask(task.taskId, to: targetStatus)
                        } label: {
                            let labelTitle = KotoKanbanTaskStatusPresentation.label(for: targetStatus)
                            if task.status == targetStatus {
                                KotoIconLabel(labelTitle, icon: .check, size: KotoDesignTokens.Icon.Size.xs)
                            } else {
                                Text(labelTitle)
                            }
                        }
                    }

                    Divider()

                    Button {
                        model.schedulingKanbanTaskId = task.taskId
                    } label: {
                        KotoIconLabel("定时挂起…", icon: .clockCheck, size: KotoDesignTokens.Icon.Size.xs)
                    }

                    if task.scheduledUntil != nil {
                        Button {
                            model.clearKanbanTaskSchedule(taskId: task.taskId)
                        } label: {
                            KotoIconLabel("取消挂起", icon: .history, size: KotoDesignTokens.Icon.Size.xs)
                        }
                    }

                    Divider()

                    Button {
                        model.editingKanbanTaskId = task.taskId
                    } label: {
                        KotoIconLabel("编辑 / 评论…", icon: .pencil, size: KotoDesignTokens.Icon.Size.xs)
                    }

                    Button(role: .destructive) {
                        model.pendingKanbanTaskDeletion = task
                    } label: {
                        KotoIconLabel("删除任务…", icon: .trash, size: KotoDesignTokens.Icon.Size.xs)
                    }
                } label: {
                    KotoIcon(.moreHorizontal, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 22, height: 22)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .disabled(!model.store.isHubConnected || isBusy)
                .kotoPointerCursor(model.store.isHubConnected && !isBusy)
                .help("状态流转、定时挂起与编辑")

                Button {
                    model.openMindSessionForKanbanTask(task)
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.sparkles, size: 10)
                        Text("转入\(model.assistantDisplayName)会话")
                            .font(.system(size: 11, weight: .medium))
                    }
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3.5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                            .fill(KotoDesignTokens.accentColor.opacity(0.1))
                    )
                }
                .buttonStyle(.plain)
                .disabled(!model.store.isHubConnected || isBusy)
                .kotoPointerCursor(model.store.isHubConnected && !isBusy)
                .help("新建或切入关联\(model.assistantDisplayName)会话并引用此任务")
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(isHovered ? KotoDesignTokens.Colors.surfaceHover : KotoDesignTokens.Colors.cardSelected)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(
                    isFocused
                        ? KotoDesignTokens.accentColor.opacity(0.7)
                        : KotoDesignTokens.Colors.borderSubtle,
                    lineWidth: isFocused ? 1.25 : 0.5
                )
        )
        .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))
        .onTapGesture {
            model.focusedKanbanTaskId = task.taskId
            model.editingKanbanTaskId = task.taskId
        }
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor()
    }
}

// MARK: - Kanban Sheets Modifier (Create / Detail+Edit+Comments / Schedule / Delete)

private enum KanbanPostDetailDismissAction {
    case schedule(taskId: String)
    case delete(KotoKanbanTask)
}

private struct KotoKanbanSheetsModifier: ViewModifier {
    @Bindable var model: KotoMacWorkbenchModel
    @State private var pendingPostDetailDismissAction: KanbanPostDetailDismissAction?

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $model.isCreatingKanbanTask) {
                KotoKanbanTaskCreateSheet(model: model)
            }
            .sheet(
                item: Binding(
                    get: { model.editingKanbanTask.map(KanbanTaskSheetItem.init) },
                    set: { if $0 == nil { model.editingKanbanTaskId = nil } }
                ),
                onDismiss: {
                    guard let action = pendingPostDetailDismissAction else { return }
                    pendingPostDetailDismissAction = nil
                    switch action {
                    case .schedule(let taskId):
                        model.schedulingKanbanTaskId = taskId
                    case .delete(let task):
                        model.pendingKanbanTaskDeletion = task
                    }
                }
            ) { item in
                KotoKanbanTaskDetailSheet(
                    model: model,
                    task: item.task,
                    onRequestSchedule: { taskId in
                        pendingPostDetailDismissAction = .schedule(taskId: taskId)
                    },
                    onRequestDelete: { task in
                        pendingPostDetailDismissAction = .delete(task)
                    }
                )
            }
            .sheet(
                item: Binding(
                    get: { model.schedulingKanbanTask.map(KanbanTaskSheetItem.init) },
                    set: { if $0 == nil { model.schedulingKanbanTaskId = nil } }
                )
            ) { item in
                KotoKanbanTaskScheduleSheet(model: model, task: item.task)
            }
            .alert(
                "删除任务",
                isPresented: Binding(
                    get: { model.pendingKanbanTaskDeletion != nil },
                    set: { if !$0 { model.pendingKanbanTaskDeletion = nil } }
                ),
                presenting: model.pendingKanbanTaskDeletion
            ) { _ in
                Button("取消", role: .cancel) {
                    model.pendingKanbanTaskDeletion = nil
                }
                Button("删除", role: .destructive) {
                    model.confirmDeleteKanbanTask()
                }
            } message: { task in
                Text("确定要删除任务「\(task.title)」吗？此操作无法撤销。")
            }
    }
}

private struct KanbanTaskSheetItem: Identifiable {
    let task: KotoKanbanTask
    var id: String { task.taskId }
}

// MARK: - Create Task Sheet

private struct KotoKanbanTaskCreateSheet: View {
    @Bindable var model: KotoMacWorkbenchModel
    @Environment(\.dismiss) private var dismiss

    @State private var title: String = ""
    @State private var description: String = ""
    @State private var status: KotoKanbanTaskStatus = .todo
    @State private var priority: KotoKanbanTaskPriority = .normal
    @State private var labelsInput: String = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("新建任务")
                .font(KotoDesignTokens.Typography.pageTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

            VStack(alignment: .leading, spacing: 5) {
                Text("标题")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                TextField("输入任务标题…", text: $title)
                    .textFieldStyle(.roundedBorder)
            }

            VStack(alignment: .leading, spacing: 5) {
                Text("描述")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                TextEditor(text: $description)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .frame(height: 96)
                    .padding(6)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                    )
            }

            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("状态列")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Menu {
                        ForEach(Array(KotoKanbanTaskStatusPresentation.coreTransitionStatuses.enumerated()), id: \.offset) { _, s in
                            Button {
                                status = s
                            } label: {
                                let labelTitle = KotoKanbanTaskStatusPresentation.label(for: s)
                                if status == s {
                                    KotoIconLabel(labelTitle, icon: .check, size: KotoDesignTokens.Icon.Size.xs)
                                } else {
                                    Text(labelTitle)
                                }
                            }
                        }
                    } label: {
                        Text(KotoKanbanTaskStatusPresentation.label(for: status))
                    }
                    .frame(minWidth: 110, alignment: .leading)
                }

                VStack(alignment: .leading, spacing: 5) {
                    Text("优先级")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Menu {
                        ForEach(Array(KotoKanbanTaskStatusPresentation.allPriorities.enumerated()), id: \.offset) { _, p in
                            Button {
                                priority = p
                            } label: {
                                let labelTitle = KotoKanbanTaskStatusPresentation.priorityLabel(for: p)
                                if priority == p {
                                    KotoIconLabel(labelTitle, icon: .check, size: KotoDesignTokens.Icon.Size.xs)
                                } else {
                                    Text(labelTitle)
                                }
                            }
                        }
                    } label: {
                        Text(KotoKanbanTaskStatusPresentation.priorityLabel(for: priority))
                    }
                    .frame(minWidth: 100, alignment: .leading)
                }
            }

            VStack(alignment: .leading, spacing: 5) {
                Text("标签（逗号分隔，可选）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                TextField("例如：research, sqlite, review", text: $labelsInput)
                    .textFieldStyle(.roundedBorder)
            }

            HStack {
                Spacer(minLength: 0)
                Button("取消", role: .cancel) {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)

                Button {
                    let labels = labelsInput
                        .split(separator: ",")
                        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .filter { !$0.isEmpty }
                    Task {
                        let ok = await model.createKanbanTask(
                            title: title,
                            description: description,
                            status: status,
                            priority: priority,
                            labels: labels
                        )
                        if ok { dismiss() }
                    }
                } label: {
                    Text(model.isMutatingKanbanTask ? "创建中…" : "创建任务")
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .keyboardShortcut(.defaultAction)
                .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isMutatingKanbanTask)
            }
        }
        .padding(20)
        .frame(width: 440)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }
}

// MARK: - Task Detail / Edit / Comments Sheet

private struct KotoKanbanTaskDetailSheet: View {
    @Bindable var model: KotoMacWorkbenchModel
    let task: KotoKanbanTask
    let onRequestSchedule: (String) -> Void
    let onRequestDelete: (KotoKanbanTask) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var title: String
    @State private var description: String
    @State private var status: KotoKanbanTaskStatus
    @State private var priority: KotoKanbanTaskPriority
    @State private var labelsInput: String
    @State private var newCommentBody: String = ""

    init(
        model: KotoMacWorkbenchModel,
        task: KotoKanbanTask,
        onRequestSchedule: @escaping (String) -> Void,
        onRequestDelete: @escaping (KotoKanbanTask) -> Void
    ) {
        self.model = model
        self.task = task
        self.onRequestSchedule = onRequestSchedule
        self.onRequestDelete = onRequestDelete
        _title = State(initialValue: task.title)
        _description = State(initialValue: task.description)
        _status = State(initialValue: task.status)
        _priority = State(initialValue: task.priority)
        _labelsInput = State(initialValue: task.labels.joined(separator: ", "))
    }

    private var liveTask: KotoKanbanTask {
        model.store.kanbanTasksById[task.taskId] ?? task
    }

    var body: some View {
        let current = liveTask
        let isBusy = model.inFlightKanbanTaskIds.contains(current.taskId)

        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("任务详情")
                        .font(KotoDesignTokens.Typography.pageTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text(current.uri)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .textSelection(.enabled)
                }

                Spacer(minLength: 0)

                Button {
                    model.openMindSessionForKanbanTask(current)
                    dismiss()
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.xs)
                        Text("转入\(model.assistantDisplayName)会话")
                    }
                    .font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .disabled(!model.store.isHubConnected || isBusy)
                .kotoPointerCursor(model.store.isHubConnected && !isBusy)
            }

            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("标题")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        TextField("任务标题", text: $title)
                            .textFieldStyle(.roundedBorder)
                    }

                    VStack(alignment: .leading, spacing: 5) {
                        Text("描述")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        TextEditor(text: $description)
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .frame(height: 92)
                            .padding(6)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                    }

                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 5) {
                            Text("状态")
                                .font(KotoDesignTokens.Typography.sectionLabel)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            Menu {
                                ForEach(Array(KotoKanbanTaskStatusPresentation.coreTransitionStatuses.enumerated()), id: \.offset) { _, s in
                                    Button {
                                        status = s
                                    } label: {
                                        let labelTitle = KotoKanbanTaskStatusPresentation.label(for: s)
                                        if status == s {
                                            KotoIconLabel(labelTitle, icon: .check, size: KotoDesignTokens.Icon.Size.xs)
                                        } else {
                                            Text(labelTitle)
                                        }
                                    }
                                }
                            } label: {
                                Text(KotoKanbanTaskStatusPresentation.label(for: status))
                            }
                            .frame(minWidth: 105, alignment: .leading)
                        }

                        VStack(alignment: .leading, spacing: 5) {
                            Text("优先级")
                                .font(KotoDesignTokens.Typography.sectionLabel)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            Menu {
                                ForEach(Array(KotoKanbanTaskStatusPresentation.allPriorities.enumerated()), id: \.offset) { _, p in
                                    Button {
                                        priority = p
                                    } label: {
                                        let labelTitle = KotoKanbanTaskStatusPresentation.priorityLabel(for: p)
                                        if priority == p {
                                            KotoIconLabel(labelTitle, icon: .check, size: KotoDesignTokens.Icon.Size.xs)
                                        } else {
                                            Text(labelTitle)
                                        }
                                    }
                                }
                            } label: {
                                Text(KotoKanbanTaskStatusPresentation.priorityLabel(for: priority))
                            }
                            .frame(minWidth: 90, alignment: .leading)
                        }

                        Spacer(minLength: 0)

                        VStack(alignment: .trailing, spacing: 4) {
                            Text("定时挂起")
                                .font(KotoDesignTokens.Typography.sectionLabel)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            HStack(spacing: 6) {
                                Button {
                                    onRequestSchedule(current.taskId)
                                    dismiss()
                                } label: {
                                    HStack(spacing: 4) {
                                        KotoIcon(.clock, size: KotoDesignTokens.Icon.Size.xs)
                                        Text(KotoKanbanTaskStatusPresentation.formatScheduledSummary(isoTimestamp: current.scheduledUntil) ?? "设置定时")
                                    }
                                    .font(.system(size: 11.5))
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)

                                if current.scheduledUntil != nil {
                                    Button("清除") {
                                        model.clearKanbanTaskSchedule(taskId: current.taskId)
                                    }
                                    .buttonStyle(.borderless)
                                    .font(.system(size: 11))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 5) {
                        Text("标签（逗号分隔）")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        TextField("标签…", text: $labelsInput)
                            .textFieldStyle(.roundedBorder)
                    }

                    Rectangle()
                        .fill(KotoDesignTokens.Colors.borderSubtle)
                        .frame(height: 0.5)

                    // Comments section
                    VStack(alignment: .leading, spacing: 8) {
                        Text("评论与进展（\(current.comments.count)）")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        if current.comments.isEmpty {
                            Text("尚无评论。")
                                .font(KotoDesignTokens.Typography.rowMeta)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        } else {
                            ForEach(current.comments, id: \.commentId) { comment in
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(comment.author)
                                            .font(.system(size: 11, weight: .semibold))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                        Text(KotoRelativeTimeFormatter.format(isoTimestamp: comment.createdAt))
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }
                                    Text(comment.body)
                                        .font(KotoDesignTokens.Typography.bodyCompact)
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                        .textSelection(.enabled)
                                }
                                .padding(8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                                )
                            }
                        }

                        HStack(spacing: 6) {
                            TextField("补充进展或复查意见…", text: $newCommentBody)
                                .textFieldStyle(.roundedBorder)
                                .font(.system(size: 12))
                            Button("发送") {
                                let bodyText = newCommentBody
                                Task {
                                    if await model.addKanbanTaskComment(taskId: current.taskId, body: bodyText) {
                                        newCommentBody = ""
                                    }
                                }
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(
                                !model.store.isHubConnected
                                    || newCommentBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                    || isBusy
                            )
                        }
                    }
                }
            }

            HStack {
                Button(role: .destructive) {
                    onRequestDelete(current)
                    dismiss()
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.trash, size: KotoDesignTokens.Icon.Size.xs)
                        Text("删除")
                    }
                }
                .disabled(!model.store.isHubConnected || isBusy)

                Spacer(minLength: 0)

                Button("关闭", role: .cancel) {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)

                Button {
                    let labels = labelsInput
                        .split(separator: ",")
                        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .filter { !$0.isEmpty }
                    Task {
                        let ok = await model.updateKanbanTaskDetails(
                            taskId: current.taskId,
                            title: title,
                            description: description,
                            status: status,
                            priority: priority,
                            labels: labels
                        )
                        if ok { dismiss() }
                    }
                } label: {
                    Text(isBusy ? "保存中…" : "保存修改")
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .disabled(!model.store.isHubConnected || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isBusy)
            }
        }
        .padding(20)
        .frame(width: 520, height: 560)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }
}

// MARK: - Schedule / Snooze Task Sheet (ISO-8601 `until`)

private struct KotoKanbanTaskScheduleSheet: View {
    @Bindable var model: KotoMacWorkbenchModel
    let task: KotoKanbanTask
    @Environment(\.dismiss) private var dismiss

    @State private var untilDate: Date
    @State private var reason: String

    init(model: KotoMacWorkbenchModel, task: KotoKanbanTask) {
        self.model = model
        self.task = task
        let existingDate = KotoKanbanTaskStatusPresentation.parseISO8601(task.scheduledUntil)
        _untilDate = State(initialValue: existingDate ?? Date().addingTimeInterval(3600))
        _reason = State(initialValue: task.scheduleReason ?? "")
    }

    var body: some View {
        let isBusy = model.inFlightKanbanTaskIds.contains(task.taskId)
        let minimumSelectableDate = min(Date(), untilDate)

        VStack(alignment: .leading, spacing: 14) {
            Text("定时挂起任务")
                .font(KotoDesignTokens.Typography.pageTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

            Text("「\(task.title)」将在到期后自动唤醒并流转回待办列。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

            HStack(spacing: 6) {
                quickPresetButton("1 小时后") {
                    untilDate = Date().addingTimeInterval(3600)
                }
                quickPresetButton("3 小时后") {
                    untilDate = Date().addingTimeInterval(3 * 3600)
                }
                quickPresetButton("明天 09:00") {
                    let cal = Calendar.current
                    if let tomorrow = cal.date(byAdding: .day, value: 1, to: Date()),
                       let target = cal.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) {
                        untilDate = target
                    }
                }
            }

            DatePicker(
                "唤醒时间",
                selection: $untilDate,
                in: minimumSelectableDate...,
                displayedComponents: [.date, .hourAndMinute]
            )
            .datePickerStyle(.field)

            VStack(alignment: .leading, spacing: 5) {
                Text("挂起原因（可选）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                TextField("例如：等待明早发布窗口复查", text: $reason)
                    .textFieldStyle(.roundedBorder)
            }

            Text("ISO-8601: \(KotoKanbanTaskStatusPresentation.formatISO8601Until(untilDate))")
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            HStack {
                Spacer(minLength: 0)
                Button("取消", role: .cancel) {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)

                Button {
                    Task {
                        let ok = await model.scheduleKanbanTask(
                            taskId: task.taskId,
                            until: untilDate,
                            reason: reason
                        )
                        if ok { dismiss() }
                    }
                } label: {
                    Text(isBusy ? "提交中…" : "确认定时挂起")
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .keyboardShortcut(.defaultAction)
                .disabled(!model.store.isHubConnected || isBusy)
            }
        }
        .padding(20)
        .frame(width: 400)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }

    private func quickPresetButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }
}
