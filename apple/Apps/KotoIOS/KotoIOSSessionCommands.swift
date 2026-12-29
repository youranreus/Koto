import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import UIKit

struct SessionCommandOverlay: View {
    let model: KotoIOSModel
    let machine: String
    let harness: KotoHarnessId
    let cwd: String
    let session: KotoCodingSession?
    let selection: ComposerSelection

    @State private var menu: KotoSessionModelMenu?
    @State private var slashQuery = ""
    @State private var info: Info?
    @State private var requesting = false
    private enum Info { case context, usage }

    private var modelMenu: KotoSessionModelMenu {
        let draft = model.newDraft
        if let session {
            let picker = KotoComposerModelPickerPresentation.buildForExistingSession(
                session: session, catalogEntries: model.store.harnessCatalogEntries(forMachineId: machine))
            return .init(picker: picker, fast: session.fastMode == true)
        }
        let picker = KotoComposerModelPickerPresentation.buildForNewSession(
            catalogEntries: model.readyAgents(machine), selectedHarnessId: harness,
            selectedModelId: draft.model, selectedThinkingLevel: draft.thinking)
        return .init(picker: picker, fast: draft.fastMode)
    }

    private var busy: Bool {
        guard let session else { return false }
        if requesting || model.isActiveCodingTurnRunning || session.status == .awaitingApproval || session.activeTurnId != nil ||
            session.pendingRuntimeRequestCount > 0 || session.queuedTurnCount > 0 { return true }
        guard let detail = model.store.sessionDetailsById[session.sessionId] else { return false }
        for entry in detail.transcript.reversed() {
            if case .contextCompaction(let payload) = entry.kind { return payload.status == .running }
        }
        return false
    }

    private var commands: KotoSessionCommands {
        let entry = model.store.harnessEntry(for: harness, machineId: machine)
        let supportsUsage = [.codex, .claude, .cursor, .antigravity].contains(harness)
            && entry?.enabled == true && entry?.status == .ready && entry?.account?.authType != "apiKey"
        let options = modelMenu
        return .init(compact: session?.capabilities.compactContext == true, busy: busy,
                     context: session != nil, usage: supportsUsage,
                     model: !options.rows.isEmpty, fast: options.fast)
    }

    var body: some View {
        if let trigger = selection.trigger, session != nil || trigger.kind != .file {
            ProjectCompletions(model: model, machine: machine, harness: harness, cwd: cwd,
                               trigger: trigger, selection: selection, commands: commands, run: run)
                .onAppear { info = nil; menu = nil }
        } else if let binding = Binding($menu) {
            SessionModelChoices(menu: binding, close: closeMenu, returnToCommands: {
                closeMenu()
                _ = selection.insertAtCaret("/" + slashQuery)
            }, apply: apply)
                .alignmentGuide(.top) { $0[.bottom] + 6 }
        } else if let info {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(info == .context ? "上下文用量" : "订阅用量").font(.headline)
                    Spacer()
                    Button("关闭") { self.info = nil }
                }
                if info == .context {
                    if let usage = KotoSessionTelemetryPresentation.build(
                        capabilities: session?.capabilities, detail: model.activeCodingSessionDetail
                    ).contextUsage {
                        Text(usage.summaryText)
                        if let fraction = usage.usedFraction { ProgressView(value: fraction) }
                    } else {
                        Text("暂时没有上下文用量数据").foregroundStyle(.secondary)
                    }
                } else {
                    let entry = model.store.harnessEntry(for: harness, machineId: machine)
                    let account = entry?.account
                    SubscriptionUsagePanel(store: model.store, machine: machine, harness: harness,
                                           sessionId: session?.sessionId, running: session?.activeTurnId != nil || model.isActiveCodingTurnRunning)
                        .id([machine, KotoHarnessSettingsPresentation.key(for: harness),
                             entry?.resolvedCliPath, entry?.detectedHomeDir, account?.email,
                             account?.plan, account?.organization, account?.authType])
                }
            }
            .monospacedDigit()
            .padding()
            .kotoInfoPopoverSurface()
            .fixedSize(horizontal: false, vertical: true)
            .alignmentGuide(.top) { $0[.bottom] + 6 }
        }
    }

    private func run(_ action: KotoSessionCommands.Action, query: String) {
        switch action {
        case .context: info = .context
        case .usage: info = .usage
        case .model:
            slashQuery = query
            menu = modelMenu
        case .fast(let value): apply(.fast(value))
        case .compact:
            guard let session, !busy else { return }
            requesting = true
            Task {
                defer { requesting = false }
                let accepted = try? await model.store.compactContext(session: session)
                if accepted != true, model.activeCodingSessionId == session.sessionId {
                    model.codingInlineErrorMessage = "暂时无法压缩上下文，请稍后重试"
                }
            }
        }
    }

    private func closeMenu() {
        menu = nil
        selection.editor?.becomeFirstResponder()
    }

    private func apply(_ action: KotoSessionModelMenu.Action) {
        defer { closeMenu() }
        let draft = model.newDraft
        var modelID: String?
        var depth: String?
        var fast: Bool?
        switch action {
        case .model(let agent, let id, let enabled):
            if session == nil {
                guard var target = draft.target, !draft.importingPhoto else { return }
                target.harness = agent
                draft.target = target
                let modes = NewCodingDraft.allowedModes(for: target, using: model.store)
                if !modes.contains(draft.mode), let first = modes.first { draft.mode = first }
                if draft.model != id { draft.thinking = nil }
                draft.model = id
                draft.fastMode = enabled
                return
            }
            guard session?.harnessId == agent else { return }
            modelID = id
            fast = enabled
        case .thinking(let value):
            if session == nil { draft.thinking = value; return }
            depth = value
        case .fast(let enabled):
            if session == nil { draft.fastMode = enabled; return }
            fast = enabled
        case .showThinking, .showFast: return
        }
        guard let session, model.activeCodingSessionId == session.sessionId else { return }
        let save = model.store.stageStrategy(sessionId: session.sessionId, model: modelID,
                                             thinkingLevel: depth, fastMode: fast)
        Task {
            do { try await save.value }
            catch {
                if model.activeCodingSessionId == session.sessionId {
                    model.codingInlineErrorMessage = "会话设置未保存，请重试"
                }
            }
        }
    }
}

private struct SubscriptionUsagePanel: View {
    let store: KotoStore
    let machine: String
    let harness: KotoHarnessId
    let sessionId: String?
    let running: Bool
    @State private var showProgress = false
    @State private var usage: KotoSubscriptionUsage?
    @State private var failed = false
    private enum Read { case normal, nativeUpdate, retry }
    @State private var read = Read.normal
    @State private var refresh = 0

    private func reload(_ reason: Read) {
        read = reason
        refresh += 1
    }

    private var quota: KotoSessionQuotaTelemetry? {
        guard let sessionId else { return nil }
        return store.sessionDetailsById[sessionId]?.latestTelemetry?.quota
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if failed {
                Button("读取失败，点按重试") { failed = false; reload(.retry) }
            }
            if let usage {
                if usage.windows.isEmpty { Text("当前账号没有可用的订阅用量数据") }
                else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(usage.windows, id: \.id) { window in windowRow(window) }
                        }
                    }
                    .frame(height: min(230, CGFloat(usage.windows.count) * 78))
                    .scrollBounceBehavior(.basedOnSize)
                }
            } else if !failed && showProgress { ProgressView() }
        }
        .onChange(of: quota) { reload(.nativeUpdate) }
        .onChange(of: running) { if !running { reload(.normal) } }
        .task(id: refresh) {
            showProgress = false
            let progress = Task { @MainActor in
                try await Task.sleep(for: .milliseconds(200))
                showProgress = true
            }
            let result = try? await store.subscriptionUsage(
                machine: machine, harness: harness, force: read == .retry,
                cacheOnly: read == .nativeUpdate && usage != nil
            )
            progress.cancel()
            guard !Task.isCancelled else { return }
            showProgress = false
            failed = result == nil || result?.status == "failed"
            if !failed || result?.windows.isEmpty == false { usage = result }
        }
    }

    private func windowRow(_ window: KotoSubscriptionWindow) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(period(window))
                Spacer()
                Text("已用 \(window.usedPercent.formatted(.number.precision(.fractionLength(0...1))))%")
            }
            ProgressView(value: window.usedPercent, total: 100)
            Group {
                if let raw = window.resetsAt,
                   let time = try? Date(raw, strategy: .iso8601.time(includingFractionalSeconds: raw.contains("."))) {
                    Text("\(time.formatted(date: .abbreviated, time: .shortened)) 重置")
                } else { Text("暂无重置时间") }
            }
            .font(.caption).foregroundStyle(.secondary)
        }
    }

    private func period(_ window: KotoSubscriptionWindow) -> String {
        var parts = [window.group].compactMap { $0 }
        if let minutes = window.windowDurationMins, minutes > 0 {
            if minutes == 10080 { parts.append("每周") }
            else { parts.append(minutes % 60 == 0 ? "\(minutes / 60) 小时" : "\(minutes) 分钟") }
        }
        return parts.isEmpty ? "当前周期" : parts.joined(separator: " · ")
    }
}

private struct SessionModelChoices: View {
    @Binding var menu: KotoSessionModelMenu
    let close: () -> Void
    let returnToCommands: () -> Void
    let apply: (KotoSessionModelMenu.Action) -> Void

    var body: some View {
        let rows = menu.rows
        let highlight = menu.highlighted?.id
        VStack(spacing: 6) {
            HStack {
                Button("返回", action: back)
                ModelSearch(text: $menu.query, placeholder: "搜索" + menu.title, key: handle)
                    .frame(height: 40)
                Button("关闭", action: close)
            }
            if rows.isEmpty {
                Text("没有匹配项").foregroundStyle(.secondary).padding()
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(rows) { row in
                                Button { choose(row) } label: {
                                    HStack {
                                        Text(row.title)
                                        Spacer()
                                        Text(row.detail).foregroundStyle(.secondary)
                                        if row.action == .showFast || row.action == .showThinking {
                                            KotoIcon(.chevronRight)
                                        } else if row.selected { KotoIcon(.check) }
                                    }
                                    .padding(.horizontal, 10)
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .background(row.id == highlight ? KotoDesignTokens.Colors.fillHover : .clear,
                                            in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous))
                                .id(row.id)
                            }
                        }
                    }
                    .frame(height: min(200, CGFloat(rows.count) * 44))
                    .onChange(of: highlight, initial: true) {
                        if let highlight { proxy.scrollTo(highlight, anchor: .center) }
                    }
                }
            }
        }
        .padding(8)
        .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.settingsCard)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func choose(_ row: KotoSessionModelMenu.Row) {
        switch row.action {
        case .showFast, .showThinking: menu.enter(row)
        default: apply(row.action)
        }
    }

    private func back() {
        if !menu.back() { returnToCommands() }
    }

    private func handle(_ code: UIKeyboardHIDUsage) -> Bool {
        switch code {
        case .keyboardDownArrow: menu.move(1)
        case .keyboardUpArrow: menu.move(-1)
        case .keyboardEscape: back()
        case .keyboardLeftArrow, .keyboardDeleteOrBackspace:
            guard menu.query.isEmpty else { return false }
            back()
        case .keyboardRightArrow:
            guard let row = menu.highlighted, row.action == .showFast || row.action == .showThinking else { return false }
            menu.enter(row)
        case .keyboardReturnOrEnter, .keypadEnter:
            if let row = menu.highlighted { choose(row) }
        default: return false
        }
        return true
    }
}

// Keep marked text in UIKit. Neither the search string nor its edits touch the draft.
private struct ModelSearch: UIViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let key: (UIKeyboardHIDUsage) -> Bool

    final class Field: UITextField, UITextFieldDelegate {
        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            if markedTextRange == nil { _ = key?(.keyboardReturnOrEnter) }
            return false
        }

        var key: ((UIKeyboardHIDUsage) -> Bool)?
        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            if markedTextRange == nil, let code = presses.first?.key?.keyCode, key?(code) == true { return }
            super.pressesBegan(presses, with: event)
        }

        override func deleteBackward() {
            if markedTextRange == nil, !hasText, key?(.keyboardDeleteOrBackspace) == true { return }
            super.deleteBackward()
        }
    }

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.clearButtonMode = .whileEditing
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.addAction(UIAction { [weak field] _ in
            if let field, field.markedTextRange == nil { text = field.text ?? "" }
        }, for: .editingChanged)
        field.delegate = field
        Task { @MainActor [weak field] in field?.becomeFirstResponder() }
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        field.key = key
        field.placeholder = placeholder
        if field.markedTextRange == nil && field.text != text { field.text = text }
    }
}
