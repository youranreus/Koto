import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

extension KotoIOSModel {
    func beginNewSession() {
        draftError = nil
        if newDraft.hasContent || newDraft.pendingID != nil {
            codingPath = [Self.newRoute]
        } else {
            newDraft.discard()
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

    var draftPicker: KotoComposerModelPickerPresentation? {
        guard let agent = draftAgent else { return nil }
        return .buildForNewSession(catalogEntries: [agent], selectedHarnessId: agent.harnessId,
                                   selectedModelId: newDraft.model, selectedThinkingLevel: newDraft.thinking)
    }

    func matchDefaults() {
        guard let picker = draftPicker else { return }
        newDraft.model = picker.activeModelId
        newDraft.thinking = picker.activeThinkingLevel
    }

    func changeNewText(_ value: String) {
        if let split = KotoAttachmentComposerPolicy.extractLargeTextForAttachment(previous: newDraft.text, new: value) {
            let name = KotoAttachmentComposerPolicy.makePastedTextFilename()
            if addNewFile(Data(split.attachmentText.utf8), name, "text/plain", source: .pasteText) {
                newDraft.text = split.retainedDraftText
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

    func importPhoto(_ token: UUID, data: Data?) {
        guard newDraft.endPhotoImport(token) else { return }
        guard let data else {
            draftError = "无法读取照片，请重新选择"
            return
        }
        _ = saveNewFile(data, "photo.jpg", "image/jpeg", source: .upload)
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
        Task {
            let result = await newDraft.send(using: store)
            creating = false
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
            if visible { codingPath = [] }
            showFeedback(newDraft.rejection ?? "会话已删除")
        case .rejected:
            let message = newDraft.rejection ?? "未能新建会话，请检查项目和智能体后重试"
            if visible { draftError = message } else { showFeedback(message) }
        case .accepted(let id), .retry(let id):
            if visible { openCodingSession(id, refreshDirectoryIfMissing: true, inPlace: true) }
            if case .retry = result {
                let message = "会话已创建，消息未发送，请在原会话中重试"
                if visible { codingInlineErrorMessage = message } else { showFeedback(message) }
                restoreRetryAttachments(for: id)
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
    @State private var loaded: String?
    @State private var failed = false
    @State private var confirmMove = false
    @State private var confirmDiscard = false

    private var store: KotoStore { model.store }
    private var draft: NewCodingDraft { model.newDraft }
    private var projects: [KotoProject] { store.projects(forMachineId: machine) }
    private var agents: [KotoHarnessCatalogEntry] { model.readyAgents(machine) }
    private var online: Bool { store.isHubConnected && store.machinesById[machine]?.status == .online }
    private var valid: Bool {
        !draft.importingPhoto && online && loaded == machine && !store.isMachinePanicLocked(machine) &&
        projects.contains { $0.projectId == project } && agents.contains { $0.harnessId == agent }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Menu {
                        ForEach(store.machines, id: \.machineId) { device in
                            Button(device.name + (device.status == .online ? "" : "（离线）")) {
                                if machine != device.machineId {
                                    loaded = nil
                                    project = ""
                                    agent = nil
                                    machine = device.machineId
                                }
                            }
                            .disabled(device.status != .online || !store.isHubConnected)
                        }
                    } label: { LabeledContent("设备", value: store.machinesById[machine]?.name ?? "请选择") }
                    Menu {
                        ForEach(projects, id: \.projectId) { item in
                            Button(item.name) { project = item.projectId }
                        }
                    } label: { LabeledContent("项目", value: projects.first { $0.projectId == project }?.name ?? "请选择") }
                    .disabled(!online || loaded != machine || projects.isEmpty)
                    Menu {
                        ForEach(Array(agents.enumerated()), id: \.offset) { _, item in
                            Button(item.displayName) { agent = item.harnessId }
                        }
                    } label: { LabeledContent("智能体", value: agents.first { $0.harnessId == agent }?.displayName ?? "请选择") }
                    .disabled(!online || loaded != machine || agents.isEmpty)
                } footer: {
                    if !store.isHubConnected { Text("连接已断开") }
                    else if machine.isEmpty && !store.machines.contains(where: { $0.status == .online }) {
                        Text("暂无在线设备")
                    }
                    else if !machine.isEmpty && !online { Text("设备离线或已失效，请重新选择") }
                    else if failed { Button("加载失败，点按重试") { Task { await load() } } }
                    else if online && loaded != machine { ProgressView() }
                    else if online {
                        if store.isMachinePanicLocked(machine) { Text("紧急停止已生效") }
                        if projects.isEmpty { Text("该设备上还没有项目") }
                        if agents.isEmpty { Text("该设备上没有可用的智能体") }
                        if draft.hasContent && !valid { Text("请重新选择有效的目标") }
                    }
                }
                Button("继续") {
                    if !draft.files.isEmpty && draft.target?.machine != machine { confirmMove = true }
                    else { apply() }
                }
                .disabled(!valid)
                if draft.hasContent {
                    Button("丢弃草稿", role: .destructive) { confirmDiscard = true }
                }
            }
            .navigationTitle("新建会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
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
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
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
            agent = choice.harness
            loaded = id
        } catch { if !Task.isCancelled && id == machine { failed = true } }
    }

    private func apply() {
        guard valid, let agent else { return }
        draft.target = .init(machine: machine, project: project, harness: agent)
        model.matchDefaults()
        model.draftError = nil
        dismiss()
        if model.codingPath.isEmpty { model.codingPath = [KotoIOSModel.newRoute] }
    }
}

struct NewCodingPage: View {
    @Bindable var model: KotoIOSModel
    @State private var focus = false
    @State private var selection = ComposerSelection()
    @State private var retry = 0
    @State private var uploadFailed = false

    private var draft: NewCodingDraft { model.newDraft }
    private var store: KotoStore { model.store }
    private var waiting: Bool { model.creating || draft.pendingID != nil }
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
        guard let id = draft.target?.machine, !waiting, store.isHubConnected,
              store.machinesById[id]?.status == .online else { return nil }
        return id
    }

    var body: some View {
        ScrollView {
            if waiting {
                VStack(alignment: .trailing, spacing: 10) {
                    VStack(alignment: .leading) {
                        ForEach(draft.files) { file in Text(file.filename).font(.footnote) }
                        Text(draft.prompt)
                    }
                    .padding(12)
                    .background(KotoDesignTokens.Colors.surfaceSubtle, in: RoundedRectangle(cornerRadius: 18))
                    Text(model.creating ? "发送中…" : draft.rejection ?? "正在确认发送结果").font(.footnote).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding()
            }
        }
        .background(KotoDesignTokens.Colors.canvasBackground)
        .navigationBarTitleDisplayMode(.inline)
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
                .buttonStyle(.plain).disabled(waiting || draft.importingPhoto)
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .safeAreaInset(edge: .bottom) {
            if !waiting { composer.padding(.horizontal, 12).padding(.bottom, 6) }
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

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice = draft.notice(using: store) ?? model.draftError {
                Text(notice).font(.footnote).foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            }
            if uploadFailed { Button("附件上传失败，点按重试") { retry += 1 }.font(.footnote) }
            if !draft.files.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(draft.files) { file in
                            Button { draft.remove(file) } label: {
                                HStack {
                                    if file.metadata == nil && onlineMachine != nil && !uploadFailed { ProgressView().controlSize(.mini) }
                                    Text(file.filename).lineLimit(1)
                                    KotoIcon(.x, size: 12)
                                }
                            }.buttonStyle(.bordered).font(.caption)
                        }
                    }
                }
            }
            settings
            HStack(alignment: .bottom, spacing: 2) {
                KotoIOSComposerInput(model: model, destination: .newCoding, focus: $focus, selection: selection,
                                     skills: nil, placeholder: "发送消息", readOnly: false)
                Button { model.sendFirstMessage() } label: { KotoIOSComposerIcon(.arrowUp) }
                    .accessibilityLabel("发送")
                    .disabled(!draft.canSend(using: store))
            }
            .padding(3)
            .kotoFloatingComposerGlass(cornerRadius: 23)
            .task {
                try? await Task.sleep(for: .milliseconds(350))
                if !Task.isCancelled { selection.editor?.becomeFirstResponder() }
            }
        }
    }

    private var settings: some View {
        HStack {
            if let agent = model.draftAgent, let picker = model.draftPicker {
                if agent.models.isEmpty {
                    Text(picker.activeModelLabel)
                } else {
                    Picker("模型", selection: Binding(
                        get: { draft.model ?? "" },
                        set: { draft.model = $0; draft.thinking = nil; model.matchDefaults() }
                    )) {
                        if !agent.models.contains(where: { $0.id == draft.model }) {
                            Text("请选择模型").tag(draft.model ?? "").disabled(true)
                        }
                        ForEach(agent.models, id: \.id) { Text($0.name).tag($0.id) }
                    }
                }
                if !picker.availableThinkingLevels.isEmpty {
                    Picker("思考深度", selection: Binding(
                        get: { draft.thinking ?? "" }, set: { draft.thinking = $0 }
                    )) {
                        if !picker.availableThinkingLevels.contains(where: { $0.value == draft.thinking }) {
                            Text("思考深度").tag(draft.thinking ?? "").disabled(true)
                        }
                        ForEach(picker.availableThinkingLevels, id: \.value) { Text($0.label).tag($0.value) }
                    }
                }
            }
            Spacer()
            let modes = draft.allowedModes(using: store)
            Picker("执行权限", selection: Binding(
                get: { modes.firstIndex(of: draft.mode) ?? -1 },
                set: { if modes.indices.contains($0) { draft.mode = modes[$0] } }
            )) {
                if !modes.contains(draft.mode) { Text("执行权限").tag(-1).disabled(true) }
                ForEach(Array(modes.enumerated()), id: \.offset) { index, mode in
                    Text(KotoStrategyPolicy.displayName(for: mode)).tag(index)
                }
            }
        }
        .pickerStyle(.menu).labelsHidden()
        .font(.footnote).lineLimit(1).padding(.horizontal, 8)
    }
}
