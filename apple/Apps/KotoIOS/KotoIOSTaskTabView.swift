import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Full iOS 26 Task Board tab (`全部 / 待复查 / 自主研究 / 个人待办 / 已完成`).
/// Content list strictly remains crisp solid surfaces (§5.3), supporting one-tap complete/reopen
/// and one-tap handoff into Mind with `koto://kanban/<taskId>` chip pre-attached.
struct KotoIOSTaskTabView: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        let board = model.taskBoardPresentation

        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                // Search + Add bar
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        TextField("搜索 Task 标题、标签或状态…", text: $model.taskSearchQuery)
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        if !model.taskSearchQuery.isEmpty {
                            Button {
                                model.taskSearchQuery = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.system(size: 13))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )

                    Button {
                        model.isCreateTaskSheetPresented = true
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(width: 36, height: 36)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                    .fill(
                                        model.store.isHubConnected
                                            ? KotoDesignTokens.accentColor
                                            : KotoDesignTokens.Colors.textTertiary.opacity(0.45)
                                    )
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(!model.store.isHubConnected)
                    .accessibilityLabel("新建 Task")
                }

                // 5 status filter chips: 全部 / 待复查 / 自主研究 / 个人待办 / 已完成
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(KotoIOSTaskFilter.allCases) { filter in
                            let isSelected = (model.selectedTaskFilter == filter)
                            let count = board.count(for: filter)
                            Button {
                                withAnimation(.easeInOut(duration: 0.16)) {
                                    model.selectedTaskFilter = filter
                                }
                            } label: {
                                HStack(spacing: 5) {
                                    Text(filter.title)
                                        .font(.system(size: 13, weight: isSelected ? .semibold : .medium))
                                    if count > 0 {
                                        Text("\(count)")
                                            .font(.system(size: 11, weight: .semibold, design: .rounded))
                                            .padding(.horizontal, 5)
                                            .padding(.vertical, 1)
                                            .background(
                                                Capsule()
                                                    .fill(
                                                        isSelected
                                                            ? Color.white.opacity(0.22)
                                                            : KotoDesignTokens.Colors.surfaceSubtle
                                                    )
                                            )
                                    }
                                }
                                .foregroundStyle(
                                    isSelected ? .white : KotoDesignTokens.Colors.textPrimary
                                )
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(
                                    Capsule()
                                        .fill(
                                            isSelected
                                                ? KotoDesignTokens.accentColor
                                                : KotoDesignTokens.Colors.surfaceElevated
                                        )
                                )
                                .overlay(
                                    Capsule()
                                        .strokeBorder(
                                            isSelected ? Color.clear : KotoDesignTokens.Colors.borderSubtle,
                                            lineWidth: 0.5
                                        )
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                if let error = model.taskInlineErrorMessage, !error.isEmpty {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        Text(error)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        Spacer()
                        Button {
                            model.taskInlineErrorMessage = nil
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )
                }

                // Task list (solid opaque rows separated by hairline dividers, zero card-in-card nesting)
                if board.filteredTasks.isEmpty {
                    emptyStateView
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(Array(board.filteredTasks.enumerated()), id: \.element.taskId) { index, task in
                            taskRow(task)
                            if index < board.filteredTasks.count - 1 {
                                Divider()
                                    .overlay(KotoDesignTokens.Colors.borderSubtle)
                                    .padding(.leading, 44)
                            }
                        }
                    }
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
            .padding(.top, model.topChromeContentInset)
            .padding(.horizontal, 16)
            .padding(.bottom, 20)
        }
        .refreshable {
            model.refreshKanbanBoard()
        }
        .sheet(isPresented: $model.isCreateTaskSheetPresented) {
            KotoIOSTaskEditorSheet(
                existingTask: nil,
                onSave: { title, desc, status, priority, labels in
                    model.createTask(
                        title: title,
                        description: desc,
                        status: status,
                        priority: priority,
                        labels: labels
                    )
                }
            )
        }
        .sheet(
            isPresented: Binding(
                get: { model.selectedTaskForDetail != nil },
                set: { if !$0 { model.selectedTaskIdForDetail = nil } }
            )
        ) {
            if let task = model.selectedTaskForDetail {
                KotoIOSTaskDetailSheet(model: model, task: task)
            }
        }
    }

    private func taskRow(_ task: KotoKanbanTask) -> some View {
        let isDone = KotoIOSTaskFilter.isCompleted(task)
        let isBusy = model.inFlightTaskIds.contains(task.taskId)
        let statusTint = KotoKanbanTaskStatusPresentation.tint(for: task.status)
        let statusLabel = KotoKanbanTaskStatusPresentation.label(for: task.status)
        let priorityTint = KotoKanbanTaskStatusPresentation.priorityTint(for: task.priority)

        return HStack(alignment: .top, spacing: 10) {
            // One-tap mark done / restore button
            Button {
                model.toggleTaskCompletion(task)
            } label: {
                Group {
                    if isBusy {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 20, weight: .medium))
                            .foregroundStyle(
                                isDone
                                    ? KotoDesignTokens.Colors.statusOnline
                                    : (model.store.isHubConnected ? KotoDesignTokens.Colors.textTertiary : KotoDesignTokens.Colors.borderSubtle)
                            )
                    }
                }
                .frame(width: 26, height: 26)
                .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(!model.store.isHubConnected || isBusy)
            .accessibilityLabel(isDone ? "恢复为待办" : "标记为已完成")

            // Main content (tap opens detail sheet)
            Button {
                model.selectedTaskIdForDetail = task.taskId
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    Text(task.title)
                        .font(.system(size: 14.5, weight: .medium))
                        .foregroundStyle(
                            isDone ? KotoDesignTokens.Colors.textTertiary : KotoDesignTokens.Colors.textPrimary
                        )
                        .strikethrough(isDone, color: KotoDesignTokens.Colors.textTertiary)
                        .multilineTextAlignment(.leading)

                    if !task.description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text(task.description)
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }

                    HStack(spacing: 6) {
                        Text(statusLabel)
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(statusTint)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(statusTint.opacity(0.13)))

                        if task.priority == .urgent || task.priority == .high {
                            Text(KotoKanbanTaskStatusPresentation.priorityLabel(for: task.priority))
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(priorityTint)
                        }

                        if let scheduledText = KotoKanbanTaskStatusPresentation.formatScheduledSummary(isoTimestamp: task.scheduledUntil) {
                            HStack(spacing: 2) {
                                Image(systemName: "clock")
                                    .font(.system(size: 9.5))
                                Text(scheduledText)
                                    .font(.system(size: 10.5))
                            }
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }

                        ForEach(task.labels.prefix(2), id: \.self) { label in
                            Text("#\(label)")
                                .font(.system(size: 10.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            // One-tap "转入 Mind 追问" button carrying koto://kanban/<taskId>
            Button {
                model.handOffTaskToMind(task)
            } label: {
                VStack(spacing: 2) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 13, weight: .semibold))
                    Text("追问")
                        .font(.system(size: 10, weight: .semibold))
                }
                .foregroundStyle(KotoDesignTokens.accentColor)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.accentColor.opacity(0.11))
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("携带 koto://kanban/\(task.taskId) 转入 Mind 追问")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 11)
    }

    private var emptyStateView: some View {
        VStack(spacing: 8) {
            Image(systemName: "checklist")
                .font(.system(size: 28, weight: .regular))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            Text("当前筛选下暂无 Task")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text("点击右上角 + 创建待办，或在 Mind 对话中让个人大脑自动记录研究任务。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .padding(.horizontal, 24)
    }
}

// MARK: - Task Detail Sheet

struct KotoIOSTaskDetailSheet: View {
    @Bindable var model: KotoIOSModel
    let task: KotoKanbanTask
    @Environment(\.dismiss) private var dismiss
    @State private var commentDraft: String = ""

    var body: some View {
        let isDone = KotoIOSTaskFilter.isCompleted(task)
        NavigationStack {
            List {
                Section("基本信息") {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(task.title)
                            .font(.headline)
                        Text(KotoURIFormatter.kanban(taskId: task.taskId))
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        if !task.description.isEmpty {
                            Text(task.description)
                                .font(KotoDesignTokens.Typography.body)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .padding(.top, 4)
                        }
                    }
                    .padding(.vertical, 4)

                    HStack {
                        Text("状态")
                        Spacer()
                        Menu {
                            ForEach(Array(KotoKanbanTaskStatusPresentation.coreTransitionStatuses.enumerated()), id: \.offset) { _, status in
                                Button {
                                    model.transitionTask(task, to: status)
                                } label: {
                                    HStack {
                                        Text(KotoKanbanTaskStatusPresentation.label(for: status))
                                        if status == task.status {
                                            Image(systemName: "checkmark")
                                        }
                                    }
                                }
                            }
                        } label: {
                            Text(KotoKanbanTaskStatusPresentation.label(for: task.status))
                                .fontWeight(.semibold)
                                .foregroundStyle(KotoKanbanTaskStatusPresentation.tint(for: task.status))
                        }
                        .disabled(!model.store.isHubConnected)
                    }

                    HStack {
                        Text("优先级")
                        Spacer()
                        Text(KotoKanbanTaskStatusPresentation.priorityLabel(for: task.priority))
                            .foregroundStyle(KotoKanbanTaskStatusPresentation.priorityTint(for: task.priority))
                    }
                }

                Section("快捷操作") {
                    Button {
                        dismiss()
                        model.handOffTaskToMind(task)
                    } label: {
                        Label("携带 koto://kanban/\(task.taskId) 转入 Mind 追问", systemImage: "sparkles")
                            .foregroundStyle(KotoDesignTokens.accentColor)
                    }

                    Button {
                        model.toggleTaskCompletion(task)
                    } label: {
                        Label(
                            isDone ? "恢复为个人待办" : "一键标记已完成",
                            systemImage: isDone ? "arrow.uturn.backward.circle" : "checkmark.circle"
                        )
                    }
                    .disabled(!model.store.isHubConnected)

                    Button {
                        model.editingTask = task
                    } label: {
                        Label("编辑 Task", systemImage: "pencil")
                    }
                    .disabled(!model.store.isHubConnected)

                    Button(role: .destructive) {
                        model.pendingTaskDeletion = task
                    } label: {
                        Label("删除 Task", systemImage: "trash")
                    }
                    .disabled(!model.store.isHubConnected)
                }

                Section("评论 (\(task.comments.count))") {
                    if task.comments.isEmpty {
                        Text("暂无评论")
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    } else {
                        ForEach(task.comments, id: \.commentId) { comment in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(comment.body)
                                    .font(KotoDesignTokens.Typography.bodyCompact)
                                Text(comment.createdAt)
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            }
                            .padding(.vertical, 2)
                        }
                    }

                    HStack(spacing: 8) {
                        TextField("添加评论…", text: $commentDraft)
                            .disabled(!model.store.isHubConnected)
                        Button("发送") {
                            let body = commentDraft
                            commentDraft = ""
                            model.addComment(to: task.taskId, body: body)
                        }
                        .disabled(!model.store.isHubConnected || commentDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
            .navigationTitle("Task 详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
            }
            .sheet(item: $model.editingTask) { editing in
                KotoIOSTaskEditorSheet(
                    existingTask: editing,
                    onSave: { title, desc, status, priority, labels in
                        model.updateTask(
                            taskId: editing.taskId,
                            title: title,
                            description: desc,
                            status: status,
                            priority: priority,
                            labels: labels
                        )
                    }
                )
            }
            .alert(
                "删除 Task",
                isPresented: Binding(
                    get: { model.pendingTaskDeletion != nil },
                    set: { if !$0 { model.pendingTaskDeletion = nil } }
                ),
                presenting: model.pendingTaskDeletion
            ) { _ in
                Button("取消", role: .cancel) {
                    model.pendingTaskDeletion = nil
                }
                Button("删除", role: .destructive) {
                    model.confirmDeleteTask()
                }
            } message: { target in
                Text("确定永久删除 Task「\(target.title)」？")
            }
        }
    }
}

// MARK: - Task Create / Edit Sheet

struct KotoIOSTaskEditorSheet: View {
    let existingTask: KotoKanbanTask?
    let onSave: (String, String, KotoKanbanTaskStatus, KotoKanbanTaskPriority, [String]) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var description: String
    @State private var status: KotoKanbanTaskStatus
    @State private var priority: KotoKanbanTaskPriority
    @State private var labelsDraft: String

    init(
        existingTask: KotoKanbanTask?,
        onSave: @escaping (String, String, KotoKanbanTaskStatus, KotoKanbanTaskPriority, [String]) -> Void
    ) {
        self.existingTask = existingTask
        self.onSave = onSave
        self._title = State(initialValue: existingTask?.title ?? "")
        self._description = State(initialValue: existingTask?.description ?? "")
        self._status = State(initialValue: existingTask?.status ?? .todo)
        self._priority = State(initialValue: existingTask?.priority ?? .normal)
        self._labelsDraft = State(initialValue: existingTask?.labels.joined(separator: ", ") ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("内容") {
                    TextField("标题", text: $title)
                    TextField("说明（可选）", text: $description, axis: .vertical)
                        .lineLimit(3...6)
                }

                Section("状态与优先级") {
                    Picker(
                        "状态",
                        selection: Binding(
                            get: {
                                KotoKanbanTaskStatusPresentation.coreTransitionStatuses.firstIndex(of: status) ?? 0
                            },
                            set: { idx in
                                let statuses = KotoKanbanTaskStatusPresentation.coreTransitionStatuses
                                if statuses.indices.contains(idx) {
                                    status = statuses[idx]
                                }
                            }
                        )
                    ) {
                        ForEach(Array(KotoKanbanTaskStatusPresentation.coreTransitionStatuses.enumerated()), id: \.offset) { index, candidate in
                            Text(KotoKanbanTaskStatusPresentation.label(for: candidate)).tag(index)
                        }
                    }

                    Picker(
                        "优先级",
                        selection: Binding(
                            get: {
                                KotoKanbanTaskStatusPresentation.allPriorities.firstIndex(of: priority) ?? 1
                            },
                            set: { idx in
                                let priorities = KotoKanbanTaskStatusPresentation.allPriorities
                                if priorities.indices.contains(idx) {
                                    priority = priorities[idx]
                                }
                            }
                        )
                    ) {
                        ForEach(Array(KotoKanbanTaskStatusPresentation.allPriorities.enumerated()), id: \.offset) { index, candidate in
                            Text(KotoKanbanTaskStatusPresentation.priorityLabel(for: candidate)).tag(index)
                        }
                    }

                    TextField("标签（逗号分隔，例如 research, ios）", text: $labelsDraft)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
            }
            .navigationTitle(existingTask == nil ? "新建 Task" : "编辑 Task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("保存") {
                        let parsedLabels = labelsDraft
                            .split(separator: ",")
                            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { !$0.isEmpty }
                        onSave(title, description, status, priority, parsedLabels)
                        dismiss()
                    }
                    .fontWeight(.semibold)
                    .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

extension KotoKanbanTask: @retroactive Identifiable {
    public var id: String { taskId }
}
