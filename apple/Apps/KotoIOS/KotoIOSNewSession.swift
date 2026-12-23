import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

extension KotoIOSModel {
    func beginNewSession() {
        draftError = nil
        if newDraft.hasContent || newDraft.pendingID != nil || newCreationFailureMessage != nil {
            codingPath = [Self.newRoute]
        } else {
            newDraft.discard()
            newCreationFailureMessage = nil
            choosingTarget = true
        }
    }

    func readyAgents(_ machine: String) -> [KotoHarnessCatalogEntry] {
        store.harnessCatalogEntries(forMachineId: machine).filter { $0.enabled && $0.status == .ready }
    }

    var draftAgent: KotoHarnessCatalogEntry? {
        guard let target = newDraft.target else { return nil }
        return readyAgents(target.machine).first { $0.harnessId == target.harness }
    }

    func changeNewText(_ value: String) {
        if let split = KotoAttachmentComposerPolicy.extractLargeTextForAttachment(previous: newDraft.text, new: value) {
            let name = KotoAttachmentComposerPolicy.makePastedTextFilename()
            if addNewFile(Data(split.attachmentText.utf8), name, "text/plain", source: .pasteText) {
                if let file = newDraft.files.last {
                    newDraft.text = split.retainedDraftText + DraftAttachmentToken(id: file.id, filename: file.filename).markdown
                }
            }
        } else {
            newDraft.text = value
        }
    }

    @discardableResult
    func addNewFile(_ data: Data, _ name: String, _ mime: String, source: KotoAttachmentSource = .upload) -> Bool {
        guard codingPath == [Self.newRoute], activeCodingSessionId == nil, !creating, newDraft.pendingID == nil else { return false }
        return saveNewFile(data, name, mime, source: source)
    }

    private func saveNewFile(_ data: Data, _ name: String, _ mime: String, source: KotoAttachmentSource) -> Bool {
        if let error = KotoAttachmentComposerPolicy.validateAddition(currentCount: newDraft.files.count, byteSize: data.count) {
            draftError = error
            return false
        }
        do {
            try newDraft.add(data, filename: name, mime: mime, source: source)
            draftError = nil
            return true
        } catch {
            draftError = "无法保存附件，请检查手机存储空间"
            return false
        }
    }

    func sendFirstMessage() {
        guard !creating, newDraft.canSend(using: store) else { return }
        creating = true
        draftError = nil
        newCreationFailureMessage = nil
        Task {
            let result = await newDraft.send(using: store)
            creating = false
            handleCreation(result)
        }
    }

    func editFailedNewCreation() {
        newCreationFailureMessage = nil
        draftError = nil
        newDraft.clearRejection()
    }

    func returnPendingCreationToDraft() {
        newCreationFailureMessage = nil
        draftError = nil
        newDraft.returnPendingToDraft()
    }

    func checkPendingCreationResult() {
        guard !creating, !isReconcilingNewCreation, newDraft.pendingID != nil else { return }
        guard store.isHubConnected, let machine = newDraft.target?.machine,
              store.machinesById[machine]?.status == .online else {
            showFeedback("当前设备未连接，请恢复连接后再核对")
            return
        }
        isReconcilingNewCreation = true
        Task {
            defer { isReconcilingNewCreation = false }
            let result = await newDraft.confirm(using: store)
            if result == .pending {
                showFeedback(newDraft.rejection ?? "尚未收到确认结果，请稍后再核对")
            }
            handleCreation(result)
        }
    }

    func reconcileCreation() async {
        guard let action = newDraft.pendingID else { return }
        while !Task.isCancelled && newDraft.pendingID == action {
            if !creating, store.isHubConnected, let machine = newDraft.target?.machine,
               store.machinesById[machine]?.status == .online {
                let previous = newDraft.rejection
                let result = await newDraft.confirm(using: store)
                if result == .pending, let message = newDraft.rejection, previous != message,
                   codingPath != [Self.newRoute] {
                    showFeedback(message)
                }
                handleCreation(result)
                if result != .pending { return }
            }
            try? await Task.sleep(for: .seconds(newDraft.rejection == nil ? 2 : 60))
        }
    }

    private func handleCreation(_ result: NewCodingDraft.Result) {
        let visible = codingPath == [Self.newRoute] && activeCodingSessionId == nil
        switch result {
        case .pending: break
        case .deleted:
            newCreationFailureMessage = nil
            if visible { codingPath = [] }
            showFeedback(newDraft.rejection ?? "会话已删除")
        case .rejected:
            let message = newDraft.rejection ?? "未能新建会话，请检查项目和智能体后重试"
            if visible { newCreationFailureMessage = message } else { showFeedback(message) }
        case .accepted(let id), .retry(let id):
            newCreationFailureMessage = nil
            if visible {
                openCodingSession(id, refreshDirectoryIfMissing: true, inPlace: true)
            } else if case .retry = result {
                showFeedback("会话已创建，但消息未发送，请在会话中重试")
            }
            if case .retry = result {
                if store.sessionsById[id] == nil { Task { await store.refreshDirectoryNow(includingSessionId: id) } }
            }
        }
    }
}

struct NewCodingTargetSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss
    @State private var machine = ""
    @State private var project = ""
    @State private var agent: KotoHarnessId?
    @State private var modelID: String?
    @State private var thinking: String?
    @State private var mode = KotoRuntimeMode.approvalRequired
    @State private var loaded: String?
    @State private var failed = false
    @State private var confirmMove = false
    @State private var confirmDiscard = false

    private var store: KotoStore { model.store }
    private var draft: NewCodingDraft { model.newDraft }
    private var projects: [KotoProject] { store.projects(forMachineId: machine) }
    private var agents: [KotoHarnessCatalogEntry] { model.readyAgents(machine) }
    private var online: Bool { store.isHubConnected && store.machinesById[machine]?.status == .online }
    private var ready: Bool { online && loaded == machine && !store.isMachinePanicLocked(machine) }
    private var target: NewCodingDraft.Target? {
        guard ready, let agent, agents.contains(where: { $0.harnessId == agent }),
              projects.contains(where: { $0.projectId == project }) else { return nil }
        return .init(machine: machine, project: project, harness: agent)
    }

    private var modes: [KotoRuntimeMode] {
        guard let target else { return [] }
        return NewCodingDraft.allowedModes(for: target, using: store)
    }

    private var picker: KotoComposerModelPickerPresentation? {
        guard ready, let entry = agents.first(where: { $0.harnessId == agent }) else { return nil }
        return .buildForNewSession(catalogEntries: [entry], selectedHarnessId: entry.harnessId,
                                   selectedModelId: modelID, selectedThinkingLevel: thinking)
    }

    private var modelIsValid: Bool {
        guard let entry = agents.first(where: { $0.harnessId == agent }) else { return false }
        let selected = picker?.activeModelId
        return entry.models.isEmpty || entry.models.contains { $0.id == selected }
    }

    private var valid: Bool {
        !draft.importingPhoto && target != nil && modelIsValid && modes.contains(mode)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("设备", selection: Binding(get: { machine }, set: { id in
                        guard id != machine else { return }
                        loaded = nil
                        project = ""
                        agent = nil
                        machine = id
                    })) {
                        if !store.machines.contains(where: { $0.machineId == machine }) {
                            Text("请选择").tag(machine).disabled(true)
                        }
                        ForEach(store.machines, id: \.machineId) { device in
                            Text(device.name + (device.status == .online ? "" : "（离线）"))
                                .tag(device.machineId).disabled(device.status != .online)
                        }
                    }
                    .disabled(!store.isHubConnected || !store.machines.contains { $0.status == .online } ||
                              (store.machines.count == 1 && online))
                    Picker("项目", selection: $project) {
                        if !projects.contains(where: { $0.projectId == project }) {
                            Text("请选择").tag(project).disabled(true)
                        }
                        ForEach(projects, id: \.projectId) { Text($0.name).tag($0.projectId) }
                    }
                    .disabled(!ready || projects.isEmpty || (projects.count == 1 && projects.first?.projectId == project))
                    Picker("智能体", selection: Binding(
                        get: { agents.firstIndex { $0.harnessId == agent } ?? -1 },
                        set: { index in
                            guard agents.indices.contains(index) else { return }
                            selectAgent(agents[index].harnessId)
                        }
                    )) {
                        if !agents.contains(where: { $0.harnessId == agent }) {
                            Text("请选择").tag(-1).disabled(true)
                        }
                        ForEach(Array(agents.enumerated()), id: \.offset) { index, item in
                            Text(item.displayName).tag(index)
                        }
                    }
                    .disabled(!ready || agents.isEmpty || (agents.count == 1 && agents.first?.harnessId == agent))
                } footer: {
                    if !store.isHubConnected { Text("连接已断开") }
                    else if machine.isEmpty && !store.machines.contains(where: { $0.status == .online }) {
                        Text("暂无在线设备")
                    }
                    else if !machine.isEmpty && !online { Text("设备离线或已失效，请重新选择") }
                    else if failed { Button("加载失败，点按重试") { Task { await load() } } }
                    else if online && loaded == machine {
                        if store.isMachinePanicLocked(machine) { Text("紧急停止已生效") }
                        if projects.isEmpty { Text("该设备上还没有项目") }
                        if agents.isEmpty { Text("该设备上没有可用的智能体") }
                        if draft.hasContent && target == nil { Text("请重新选择有效的目标") }
                    }
                }
                settings
                if draft.hasContent {
                    Button("丢弃草稿", role: .destructive) { confirmDiscard = true }
                }
            }
            .navigationTitle("新建会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                SessionFormToolbar(
                    confirmLabel: "继续", canConfirm: valid,
                    isLoading: online && loaded != machine && !failed,
                    cancel: { dismiss() }
                ) {
                    if !draft.files.isEmpty && draft.target?.machine != machine { confirmMove = true }
                    else { apply() }
                }
            }
            .alert("将附件重新上传到所选设备？", isPresented: $confirmMove) {
                Button("取消", role: .cancel) {}
                Button("重新上传") { apply() }
            }
            .alert("丢弃草稿和附件？", isPresented: $confirmDiscard) {
                Button("取消", role: .cancel) {}
                Button("丢弃", role: .destructive) {
                    draft.discard()
                    dismiss()
                    model.codingPath = []
                }
            }
            .onAppear { chooseMachine() }
            .onChange(of: store.machines) { _, _ in if machine.isEmpty { chooseMachine() } }
            .task(id: online ? machine : "") { await load() }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder private var settings: some View {
        let models = ready ? agents.first { $0.harnessId == agent }?.models ?? [] : []
        let levels = picker?.availableThinkingLevels ?? []
        Section("模型与思考深度") {
            Picker("模型", selection: Binding(
                get: { picker?.activeModelId ?? "" },
                set: { modelID = $0; thinking = nil }
            )) {
                if models.isEmpty || !modelIsValid {
                    Text(models.isEmpty && picker != nil ? "默认模型" : "请选择")
                        .tag(picker?.activeModelId ?? "").disabled(true)
                }
                ForEach(models, id: \.id) { Text($0.name).tag($0.id) }
            }
            .disabled(picker == nil || models.isEmpty || (models.count == 1 && modelIsValid))
            Picker("思考深度", selection: Binding(
                get: { picker?.activeThinkingLevel ?? "" }, set: { thinking = $0 }
            )) {
                if picker?.activeThinkingLevel == nil {
                    Text(levels.isEmpty ? "不可用" : "默认").tag("").disabled(true)
                }
                ForEach(levels, id: \.value) { Text($0.label).tag($0.value) }
            }
            .disabled(levels.count <= 1)
        }
        Section("执行策略") {
            let options = modes
            SessionPermissionPicker(selection: $mode, options: options)
                .disabled(options.isEmpty || (options.count == 1 && options.contains(mode)))
        }
    }

    private func selectAgent(_ id: KotoHarnessId?) {
        agent = id
        let restoring = draft.target?.machine == machine && draft.target?.harness == id
        modelID = restoring ? draft.model : nil
        thinking = restoring ? draft.thinking : nil
        mode = restoring ? draft.mode : .approvalRequired
    }

    private func chooseMachine() {
        if let target = draft.target { machine = target.machine; return }
        let devices = store.machines.filter { $0.status == .online }
        machine = devices.first { $0.machineId == draft.lastMachine }?.machineId ??
            (devices.count == 1 ? devices[0].machineId : "")
    }

    private func load() async {
        let id = machine
        loaded = nil
        failed = false
        guard online else { return }
        await store.refreshDirectoryNow()
        guard !Task.isCancelled, id == machine, online else { return }
        do {
            _ = try await store.fetchHarnessCatalog(machineId: id)
            guard !Task.isCancelled, id == machine else { return }
            let choice = draft.suggestion(for: id, projects: projects.map(\.projectId), agents: agents.map(\.harnessId))
            project = choice.project ?? ""
            selectAgent(choice.harness)
            loaded = id
        } catch { if !Task.isCancelled && id == machine { failed = true } }
    }

    private func apply() {
        guard valid, let target, let picker else { return }
        draft.target = target
        draft.model = picker.activeModelId
        draft.thinking = picker.activeThinkingLevel
        draft.mode = mode
        model.draftError = nil
        dismiss()
        if model.codingPath.isEmpty { model.codingPath = [KotoIOSModel.newRoute] }
    }
}

struct NewCodingPage: View {
    @Bindable var model: KotoIOSModel
    @State private var focus = false
    @State private var selection = ComposerSelection()
    @State private var scrollControls = ConversationScrollControls()
    @State private var scrollToBottomToken = 0
    @State private var sentTimestampMs = Date().timeIntervalSince1970 * 1000
    @State private var confirmReturnUnknown = false
    @State private var retry = 0
    @State private var uploadFailed = false

    fileprivate enum TimelineRow: Identifiable, Equatable {
        enum DeliveryOutcome: Equatable {
            case sending
            case failed(String)
            case unknown(String)
        }

        case user(id: String, text: String, timestampMs: Double, attachments: [ReaderRow.Attachment], outcome: DeliveryOutcome)
        case working(id: String, startingLabel: String)

        var id: String {
            switch self {
            case .user(let id, _, _, _, _), .working(let id, _):
                return id
            }
        }
    }

    private struct RowContext: Hashable {
        let skills: Set<String>
        let canRetry: Bool
        let canCheckOutcome: Bool
        let isReconciling: Bool
    }

    private struct SkillSource: Equatable {
        let machine: String
        let harness: KotoHarnessId
        let cwd: String
        let online: Bool
    }

    private var skillSource: SkillSource? {
        guard let target = draft.target,
              let project = store.projectsById[target.project] else { return nil }
        return SkillSource(
            machine: target.machine,
            harness: target.harness,
            cwd: project.rootPath,
            online: store.isMachineWritable(target.machine)
        )
    }

    private var skillNames: Set<String> {
        guard let source = skillSource else { return [] }
        return Set(store.cachedHarnessSkills(
            machineId: source.machine, harnessId: source.harness, cwd: source.cwd
        ).map(\.name))
    }

    private var draft: NewCodingDraft { model.newDraft }
    private var store: KotoStore { model.store }
    private var isUnknownOutcome: Bool { !model.creating && draft.pendingID != nil }
    private var isExplicitFailure: Bool { !model.creating && draft.pendingID == nil && model.newCreationFailureMessage != nil }
    private var isComposerLocked: Bool { model.creating || isUnknownOutcome || isExplicitFailure }

    private var startingLabel: String {
        KotoHarnessDescriptor.formatStartingLabel(
            for: draft.target?.harness,
            catalogDisplayName: model.draftAgent?.displayName
        )
    }

    private var canCheckPendingOutcome: Bool {
        guard store.isHubConnected, let machine = draft.target?.machine else { return false }
        return store.machinesById[machine]?.status == .online && !model.isReconcilingNewCreation
    }

    private var subtitle: String {
        guard let target = draft.target else { return "请选择目标" }
        return [store.machinesById[target.machine]?.name ?? "设备已失效",
                store.projectsById[target.project]?.name ?? "项目已失效",
                model.draftAgent?.displayName ?? "智能体不可用"].joined(separator: " · ")
    }

    private struct UploadKey: Equatable {
        let machine: String?
        let files: [UUID]
        let retry: Int
    }

    private var onlineMachine: String? {
        guard let id = draft.target?.machine, !model.creating, draft.pendingID == nil, store.isHubConnected,
              store.machinesById[id]?.status == .online else { return nil }
        return id
    }

    private var timelineRows: [TimelineRow] {
        let attachments = draft.files.map { file in
            ReaderRow.Attachment(
                id: file.metadata?.attachmentId ?? file.id.uuidString,
                name: file.filename,
                kind: file.mime.hasPrefix("image/") ? "image" : "file"
            )
        }
        if model.creating {
            return [
                .user(id: "new-coding-user", text: draft.prompt, timestampMs: sentTimestampMs, attachments: attachments, outcome: .sending),
                .working(id: "new-coding-working", startingLabel: startingLabel),
            ]
        }
        if isUnknownOutcome {
            let message = draft.rejection ?? "连接中断或回执延迟，发送结果尚未确认。为避免重复发送，请先核对发送结果。"
            return [
                .user(id: "new-coding-user", text: draft.prompt, timestampMs: sentTimestampMs, attachments: attachments, outcome: .unknown(message)),
            ]
        }
        if isExplicitFailure, let message = model.newCreationFailureMessage {
            return [
                .user(id: "new-coding-user", text: draft.prompt, timestampMs: sentTimestampMs, attachments: attachments, outcome: .failed(message)),
            ]
        }
        return []
    }

    var body: some View {
        let rows = timelineRows
        let currentSkills = skillNames
        let rowContext = RowContext(
            skills: currentSkills,
            canRetry: draft.canSend(using: store),
            canCheckOutcome: canCheckPendingOutcome,
            isReconciling: model.isReconcilingNewCreation
        )
        ZStack(alignment: .top) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            GeometryReader { geometry in
                ConversationTimeline(
                    insets: geometry.safeAreaInsets,
                    horizontalInset: 16,
                    spacing: KotoDesignTokens.ADE.rowGap,
                    entries: rows,
                    bottomToken: scrollToBottomToken,
                    controls: scrollControls,
                    header: AnyView(EmptyView()),
                    footer: AnyView(EmptyView()),
                    rowContext: rowContext,
                    hasNativeFooter: { item in
                        guard case .user(_, _, _, _, let outcome) = item else { return false }
                        switch outcome {
                        case .failed, .unknown: return true
                        case .sending: return false
                        }
                    },
                    webRow: { item in
                        switch item {
                        case .user(let id, let text, let timestampMs, let attachments, _):
                            return ReaderRow(
                                id: id,
                                mode: .coding,
                                text: text,
                                user: true,
                                timestamp: timestampMs,
                                skills: currentSkills.sorted(),
                                attachments: attachments
                            )
                        case .working(let id, let label):
                            return ReaderRow(
                                id: id,
                                mode: .coding,
                                running: true,
                                startingLabel: label
                            )
                        }
                    },
                    row: { index, _ in
                        AnyView(nativeFooter(for: rows[index]))
                    }
                )
                .ignoresSafeArea(.all, edges: .vertical)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button { model.choosingTarget = true } label: {
                    VStack(spacing: 1) {
                        Text("新建会话").font(.subheadline.weight(.semibold))
                        Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.75)
                    }
                    .padding(.horizontal, 14).frame(minHeight: 44)
                    .kotoFloatingControlGlass(interactive: true)
                }
                .buttonStyle(.plain).disabled(isComposerLocked || draft.importingPhoto)
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .safeAreaBar(edge: .top, spacing: 0) {
            Color.clear.frame(height: 16)
                .background { ConversationEdgeBackdrop().padding(.top, -44) }
                .allowsHitTesting(false)
        }
        .scrollEdgeEffectHidden(false, for: .vertical)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 8) {
                if let feedback = model.transientFeedback {
                    HStack(spacing: 6) {
                        KotoIcon(.circleCheck, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.accentColor)
                        Text(feedback)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .kotoFloatingControlGlass(interactive: false)
                    .padding(.horizontal, 16)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
                Group {
                    if isComposerLocked {
                        disabledBlankComposer
                    } else {
                        composer
                    }
                }
                .padding(.horizontal, 19)
                .padding(.bottom, 6)
            }
            .padding(.top, 6)
        }
        .kotoConfirmReturnUnknownAlert(isPresented: $confirmReturnUnknown) {
            model.returnPendingCreationToDraft()
        }
        .onChange(of: model.creating) { _, isCreating in
            if isCreating {
                sentTimestampMs = Date().timeIntervalSince1970 * 1000
                scrollToBottomToken += 1
            }
        }
        .task(id: skillSource) {
            guard let source = skillSource, source.online else { return }
            _ = await store.fetchHarnessSkills(
                machineId: source.machine, harnessId: source.harness, cwd: source.cwd
            )
        }
        .task(id: onlineMachine) {
            if let id = onlineMachine { _ = try? await store.fetchHarnessCatalog(machineId: id) }
        }
        .task(id: UploadKey(machine: onlineMachine, files: draft.files.map(\.id), retry: retry)) {
            uploadFailed = false
            guard onlineMachine != nil else { return }
            do {
                while !Task.isCancelled {
                    try await draft.upload(using: store)
                    guard !draft.files.isEmpty, draft.pendingID == nil else { return }
                    guard let expiry = draft.nextExpiration, expiry > Date() else {
                        uploadFailed = true
                        return
                    }
                    try await Task.sleep(for: .seconds(expiry.timeIntervalSinceNow))
                }
            } catch { if !Task.isCancelled { uploadFailed = true } }
        }
    }

    @ViewBuilder
    private func nativeFooter(for item: TimelineRow) -> some View {
        if case .user(_, _, _, _, let outcome) = item {
            NewCodingBubbleFooter(
                outcome: outcome,
                canRetry: draft.canSend(using: store),
                canCheckOutcome: canCheckPendingOutcome,
                isReconciling: model.isReconcilingNewCreation,
                onRetry: { model.sendFirstMessage() },
                onEditFailed: { model.editFailedNewCreation() },
                onCheckOutcome: { model.checkPendingCreationResult() },
                onRequestReturnUnknown: { confirmReturnUnknown = true }
            )
        }
    }

    private var disabledBlankComposer: some View {
        HStack(alignment: .bottom, spacing: 2) {
            KotoIOSComposerIcon(.plus)
                .opacity(0.45)
            Text("发送消息")
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .center)
            KotoIOSComposerIcon(.arrowUp)
                .opacity(0.45)
        }
        .padding(3)
        .kotoFloatingComposerGlass(cornerRadius: 23)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice = draft.notice(using: store) ?? model.draftError {
                Text(notice).font(.footnote).foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            }
            if uploadFailed { Button("附件上传失败，点按重试") { retry += 1 }.font(.footnote) }
            HStack(alignment: .bottom, spacing: 2) {
                KotoIOSComposerInput(model: model, destination: .newCoding, focus: $focus, selection: selection,
                                     skills: skillNames, placeholder: "发送消息", readOnly: false,
                                     newUploadIDs: uploadFailed || onlineMachine == nil ? [] :
                                        Set(draft.files.compactMap { $0.metadata == nil ? $0.id : nil }))
                Button { model.sendFirstMessage() } label: { KotoIOSComposerIcon(.arrowUp) }
                    .accessibilityLabel("发送")
                    .disabled(!draft.canSend(using: store))
            }
            .padding(3)
            .kotoFloatingComposerGlass(cornerRadius: 23)
            .task {
                try? await Task.sleep(for: .milliseconds(350))
                if !Task.isCancelled && !isComposerLocked { selection.editor?.becomeFirstResponder() }
            }
        }
    }

}

private struct NewCodingBubbleFooter: View {
    @Environment(\.conversationBubbleWidth) private var width
    let outcome: NewCodingPage.TimelineRow.DeliveryOutcome
    let canRetry: Bool
    let canCheckOutcome: Bool
    let isReconciling: Bool
    let onRetry: () -> Void
    let onEditFailed: () -> Void
    let onCheckOutcome: () -> Void
    let onRequestReturnUnknown: () -> Void

    var body: some View {
        HStack {
            Spacer(minLength: 0)
            Group {
                switch outcome {
                case .failed(let message):
                    KotoIOSCodingDeliveryFooter(
                        mode: .failed(message: message),
                        canRetry: canRetry,
                        canCheckOutcome: canCheckOutcome,
                        isReconciling: isReconciling,
                        onRetry: onRetry,
                        onEditFailed: onEditFailed,
                        onCheckOutcome: onCheckOutcome,
                        onRequestReturnUnknown: onRequestReturnUnknown
                    )
                case .unknown(let message):
                    KotoIOSCodingDeliveryFooter(
                        mode: .unknown(message: message),
                        canRetry: canRetry,
                        canCheckOutcome: canCheckOutcome,
                        isReconciling: isReconciling,
                        onRetry: onRetry,
                        onEditFailed: onEditFailed,
                        onCheckOutcome: onCheckOutcome,
                        onRequestReturnUnknown: onRequestReturnUnknown
                    )
                case .sending:
                    EmptyView()
                }
            }
            .frame(width: width, alignment: .trailing)
        }
    }
}
