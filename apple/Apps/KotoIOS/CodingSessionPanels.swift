import Charts
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

extension SessionDetailState {
    var liveSpeed: KotoGenerationSpeed? {
        guard let speed = generationSpeed, speed.turnId == activeTurn?.turnId,
              generationFinal != true, !isStale, pendingRuntimeRequests.isEmpty,
              let date = generationUpdatedAt.flatMap(KotoADETimestampFormatter.parseISO8601),
              Date().timeIntervalSince(date) < 4 else { return nil }
        return speed
    }

    var contextFraction: Double? {
        guard let usage = latestTelemetry?.tokenUsage, let used = usage.contextTokens,
              let limit = usage.modelContextWindow, used >= 0, limit > 0 else { return nil }
        return min(1, Double(used) / Double(limit))
    }

    var waitingLabel: String? {
        guard let request = pendingRuntimeRequests.first else { return nil }
        return request.questionGroup == nil ? "等待审批" : "等待回复"
    }
}

struct ChildSessionRows: View {
    let children: [KotoSubagentSummary]
    let openChild: (KotoSubagentSummary) -> Void

    var body: some View {
        ForEach(children) { child in
            Button { openChild(child) } label: {
                HStack {
                    Text(child.title)
                    Spacer()
                    if child.status == "running" { Text("运行中").font(.caption).foregroundStyle(.secondary) }
                    KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.base).foregroundStyle(.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

struct CodingSessionInfo: View {
    let model: KotoIOSModel
    let session: KotoCodingSession
    let children: [KotoSubagentSummary]
    let openChild: (KotoSubagentSummary) -> Void
    @State private var windows: [KotoSubscriptionWindow] = []
    @State private var settings = false
    @State private var expandedSpeed = false
    @State private var expandedContext = false
    @State private var detent = PresentationDetent.medium
    private var detail: SessionDetailState? { model.store.sessionDetailsById[session.sessionId] }

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(session.title).font(.headline)
                    HStack {
                        KotoHarnessBadge(harnessId: session.harnessId, iconSize: 16)
                        if let name = session.model { Text(name).lineLimit(1) }
                        Spacer()
                        if let waiting = detail?.waitingLabel { Text(waiting) }
                        else if model.isActiveCodingTurnRunning { KotoIOSWorkingTime(turn: detail?.activeTurn) }
                        else {
                            switch session.status {
                            case .settled, .archived: Text("已完成")
                            case .failed: Text("执行失败")
                            case .interrupted: Text("已停止")
                            case .awaitingApproval: Text("等待审批")
                            default: Text("空闲")
                            }
                        }
                    }.font(.footnote).foregroundStyle(.secondary)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 16) { speed; context }
                    VStack(alignment: .leading, spacing: 12) { speed; context }
                }.buttonStyle(.plain)
                if expandedSpeed, let value = detail?.generationSpeed {
                    LabeledContent("本轮平均速率", value: average(value))
                    LabeledContent("输出量", value: value.outputTokens.formatted() + " Token")
                    LabeledContent("生成耗时", value: seconds(value.generationMs))
                    if let first = value.ttftMs { LabeledContent("首次输出", value: seconds(first)) }
                    if value.estimated { Text("生成统计为估算值").font(.footnote) }
                }
                if expandedContext {
                    if let usage = detail?.latestTelemetry?.tokenUsage {
                        if let used = usage.contextTokens {
                            LabeledContent(usage.estimatedContext == true ? "已用（估算）" : "已用", value: used.formatted())
                        }
                        if let limit = usage.modelContextWindow { LabeledContent("有效窗口", value: limit.formatted()) }
                    }
                    ForEach(compactions, id: \.itemId) { item in
                        VStack(alignment: .leading) {
                            Text("上下文压缩 · " + KotoRelativeTimeFormatter.format(isoTimestamp: item.updatedAt, now: Date()))
                            if let before = item.beforeTokens, let after = item.afterTokens {
                                Text("\(before) → \(after) Token").font(.caption)
                            } else if let error = item.errorMessage { Text(error).font(.caption) }
                        }
                    }
                }
            }
            if let steps = detail?.latestPlan?.steps, !steps.isEmpty {
                Section("任务进度") {
                    let done = steps.filter { $0.status == .completed }.count
                    ProgressView(value: Double(done), total: Double(steps.count)) {
                        Text(steps.first { $0.status == .inProgress }?.step ?? "任务进度")
                    } currentValueLabel: { Text("\(done)/\(steps.count)") }
                    DisclosureGroup("全部步骤") {
                        ForEach(steps.enumerated(), id: \.offset) { _, step in
                            HStack {
                                KotoIcon(step.status == .completed ? .circleCheck : .circleDashed)
                                Text(step.step).bold(step.status == .inProgress)
                            }
                        }
                    }
                }
            }
            if !children.isEmpty {
                Section("子会话") {
                    ChildSessionRows(children: children, openChild: openChild)
                }
            }
            if !windows.isEmpty {
                Section("订阅用量") {
                    ForEach(windows, id: \.id) { window in
                        VStack(alignment: .leading) {
                            let name = window.group ?? window.windowDurationMins.map(subscriptionPeriod) ?? "已用额度"
                            ProgressView(value: min(max(window.usedPercent, 0), 100), total: 100) {
                                Text(name)
                            } currentValueLabel: { Text("\(Int(window.usedPercent.rounded()))%") }
                            if let date = window.resetsAt.flatMap(KotoADETimestampFormatter.parseISO8601) {
                                Text("重置时间 \(date.formatted())").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            Section("项目") {
                LabeledContent("项目", value: model.activeCodingProject?.name ?? session.projectId)
                if let branch = session.branch { LabeledContent("分支", value: branch) }
                LabeledContent("工作目录", value: session.cwd).textSelection(.enabled)
                if let path = session.worktreePath { LabeledContent("Worktree", value: path) }
            }
            Button("模型设置") { settings = true }
        }
        .contentMargins(.top, 16, for: .scrollContent)
        .sheet(isPresented: $settings) { KotoIOSSessionSettingsSheet(model: model, modelOnly: true) }
        .presentationDetents([.medium, .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .task(id: session.sessionId) {
            windows = []
            let usage = try? await model.store.subscriptionUsage(machine: session.machineId, harness: session.harnessId)
            if !Task.isCancelled { windows = usage?.windows ?? [] }
        }
    }

    private var compactions: [KotoSessionContextCompactionPayload] {
        detail?.transcript.compactMap { entry in
            if case .contextCompaction(let item) = entry.kind { return item }
            return nil
        } ?? []
    }

    private func subscriptionPeriod(_ minutes: Int) -> String {
        guard minutes >= 60 else { return "不足 1 小时" }
        let hours = minutes / 60
        let days = hours / 24
        let remainder = hours % 24
        if days == 0 { return "\(hours) 小时" }
        if remainder == 0 { return "\(days) 天" }
        return "\(days) 天 \(remainder) 小时"
    }

    private func seconds(_ ms: Double) -> String {
        (ms / 1000).formatted(.number.precision(.fractionLength(1))) + " 秒"
    }

    private func average(_ value: KotoGenerationSpeed) -> String {
        guard value.generationMs > 0 else { return "—" }
        return (Double(value.outputTokens) * 1000 / value.generationMs).formatted(.number.precision(.fractionLength(1))) + " Token/秒"
    }

    private var speed: some View {
        Button {
            expandedSpeed.toggle()
            if expandedSpeed { detent = .large }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let live = detail?.liveSpeed
                    Text(live == nil ? "本轮平均速率" : "生成速率").font(.caption).foregroundStyle(.secondary)
                    Text(live.map { "\(Int($0.tps.rounded())) Token/秒" } ?? detail?.generationSpeed.map(average) ?? "—")
                        .font(.headline.monospacedDigit()).contentTransition(.identity)
                }
                if let values = detail?.generationSamples, values.count > 1 {
                    Chart(Array(values.enumerated()), id: \.offset) { index, value in
                        LineMark(x: .value("采样", index), y: .value("生成速率", value))
                            .foregroundStyle(.primary)
                    }.chartXAxis(.hidden).chartYAxis(.hidden).frame(height: 28)
                }
            }.frame(minWidth: 116, maxWidth: .infinity, alignment: .leading)
        }
    }

    private var context: some View {
        Button {
            expandedContext.toggle()
            if expandedContext { detent = .large }
        } label: {
            HStack {
                if let fraction = detail?.contextFraction {
                    ZStack {
                        Circle().stroke(.secondary.opacity(0.15), lineWidth: 5)
                        Circle().trim(from: 0, to: fraction).stroke(fraction >= 0.95 ? Color.red : fraction >= 0.85 ? .orange : .primary,
                                                                  style: StrokeStyle(lineWidth: 5, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                        Text(fraction.formatted(.percent.precision(.fractionLength(0)))).font(.caption.bold())
                    }.frame(width: 54, height: 54)
                }
                VStack(alignment: .leading) {
                    Text("上下文").font(.caption).foregroundStyle(.secondary)
                    if let usage = detail?.latestTelemetry?.tokenUsage, let count = usage.contextTokens {
                        let limit = usage.modelContextWindow.map { " / " + $0.formatted(.number.notation(.compactName)) } ?? ""
                        Text((usage.estimatedContext == true ? "约 " : "") + count.formatted(.number.notation(.compactName)) + limit)
                            .font(.subheadline.monospacedDigit())
                    } else { Text("—") }
                }
            }.frame(minWidth: 120, maxWidth: .infinity)
        }
    }
}

struct SessionDirectory: View {
    let model: KotoIOSModel
    let session: KotoCodingSession
    let path: String
    let transition: Namespace.ID
    let open: (String) -> Void
    @State private var query = ""
    @State private var matches: [KotoProjectFileSearchEntry]?
    private var browser: KotoSessionBrowser? { model.store.sessionFilePanes[session.sessionId]?.browser }

    var body: some View {
        List {
            if !query.isEmpty {
                if let matches {
                    if matches.isEmpty { ContentUnavailableView.search(text: query) }
                    ForEach(matches, id: \.relativePath) { match in
                        row(match.relativePath, directory: match.isDirectory == true, label: match.relativePath)
                    }
                } else { ProgressView() }
            } else if browser?.failures[path] != nil {
                Button("无法读取目录，点按重试") { Task { await load(refresh: true) } }
            } else if let entries = browser?.directories[path] {
                if entries.isEmpty { Text("空文件夹").foregroundStyle(.secondary) }
                ForEach(entries, id: \.name) { entry in
                    row(path == "." ? entry.name : path + "/" + entry.name, directory: entry.directory, label: entry.name)
                }
            } else { ProgressView() }
        }
        .listStyle(.plain)
        .navigationTitle(path == "." ? "浏览文件" : (path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "搜索项目文件")
        .task(id: path) { await load(refresh: false) }
        .refreshable { await load(refresh: true) }
        .task(id: query) {
            matches = nil
            guard !query.isEmpty else { return }
            do { try await Task.sleep(for: .milliseconds(220)) } catch { return }
            let result = await model.store.searchProjectFiles(machineId: session.machineId, cwd: session.cwd, query: query)
            if !Task.isCancelled { matches = result }
        }
    }

    @ViewBuilder private func row(_ target: String, directory: Bool, label: String) -> some View {
        if directory {
            NavigationLink {
                SessionDirectory(model: model, session: session, path: target, transition: transition, open: open)
            } label: { KotoIconLabel(label, icon: .folder) }
        } else {
            Button { open(target) } label: {
                HStack { KotoFileIcon(path: target); Text(label).foregroundStyle(.primary) }
            }.matchedTransitionSource(id: target, in: transition)
        }
    }

    private func load(refresh: Bool) async {
        let id = session.sessionId
        model.store.revealWorkbench(sessionID: id)
        if browser?.expanded.contains(path) == false {
            model.store.toggleSessionDirectory(path, sessionID: id)
        }
        await model.store.loadSessionDirectory(path, sessionID: id, refresh: refresh)
    }
}

struct SideChatList: View {
    let model: KotoIOSModel
    let parent: KotoCodingSession
    let open: (String) -> Void
    @State private var draft = ""
    @State private var draftID = UUID().uuidString
    @State private var busy = false
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("输入第一条消息", text: $draft, axis: .vertical)
                        .lineLimit(1...6)
                        .disabled(busy)
                        .onChange(of: draft) { draftID = UUID().uuidString; failed = false }
                    Button("发送并新建侧聊") { Task { await create() } }
                        .disabled(busy || !model.isActiveCodingSessionWritable || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    if busy { ProgressView() }
                    if failed { Text("未能确认侧聊是否已创建，请检查列表或重试。") }
                } footer: {
                    Text("侧聊继承当前会话的上下文，并与主会话共用工作目录。")
                }
                ForEach(model.store.sessions.filter { $0.sideChat?.parentSessionId == parent.sessionId }, id: \.sessionId) { session in
                    Button { open(session.sessionId) } label: {
                        HStack {
                            Text(session.title.isEmpty ? "侧聊" : session.title)
                            Spacer()
                            if session.status == .running { Text("运行中").font(.caption) }
                            KotoIcon(.chevronRight, size: 14)
                        }
                    }.disabled(busy)
                }
            }
            .contentMargins(.top, 10, for: .scrollContent)
            .navigationTitle("侧聊")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button { dismiss() } label: { KotoIcon(.x) }.accessibilityLabel("关闭").disabled(busy)
            }
        }.interactiveDismissDisabled(busy)
    }

    private func create() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await model.store.createSession(
                projectId: parent.projectId,
                sideChat: .init(parentSessionId: parent.sessionId, draftId: draftID),
                prompt: draft, clientActionId: draftID
            )
            guard parent.sessionId == model.activeCodingSessionId,
                  result.sideChat?.parentSessionId == parent.sessionId else { return }
            open(result.sessionId)
        } catch { failed = true }
    }
}

struct QueuedCodingMessages: View {
    let model: KotoIOSModel
    let turns: [KotoSessionTurn]
    @State private var removing: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 4) {
                ForEach(turns, id: \.turnId) { turn in
                    HStack {
                        KotoIcon(.clock, size: 16)
                        Text(turn.prompt).lineLimit(1)
                        Spacer()
                        Menu {
                            Button("退回编辑") { remove(turn, edit: true) }
                            Button("取消排队", role: .destructive) { remove(turn, edit: false) }
                        } label: {
                            KotoIcon(.moreHorizontal).frame(width: 44, height: 44)
                        }.accessibilityLabel("排队消息操作")
                        .disabled(removing != nil || !model.isActiveCodingSessionWritable)
                    }
                }
            }.font(.subheadline).padding(.horizontal, 12)
        }.frame(height: CGFloat(min(turns.count, 3)) * 48)
    }

    private func remove(_ turn: KotoSessionTurn, edit: Bool) {
        guard removing == nil, turn.sessionId == model.activeCodingSessionId else { return }
        removing = turn.turnId
        Task {
            defer { removing = nil }
            do {
                let result = try await model.store.cancelTurn(sessionId: turn.sessionId, turnId: turn.turnId, queuedOnly: true)
                guard result.cancelled, result.turnId == turn.turnId else {
                    model.showFeedback("消息已不在队列中")
                    return
                }
                if edit {
                    let files = turn.attachments ?? []
                    var text = turn.prompt
                    for file in files {
                        let id = model.draftIDs[file.attachmentId] ?? UUID()
                        model.draftIDs[file.attachmentId] = id
                        text = text.replacingOccurrences(of: "(koto-attachment://file/\(file.attachmentId))",
                                                         with: "(koto-attachment://draft/\(id.uuidString))")
                    }
                    model.store.appendComposerFeedback(text, sessionID: turn.sessionId)
                    model.restoreTags(in: turn.sessionId, attachments: files)
                    let existing = model.codingPendingAttachmentsBySessionId[turn.sessionId] ?? []
                    model.codingPendingAttachmentsBySessionId[turn.sessionId] = existing + files.filter { file in
                        !existing.contains(where: { $0.attachmentId == file.attachmentId })
                    }
                }
            } catch { model.showFeedback("无法取消排队，请检查消息状态") }
        }
    }
}
