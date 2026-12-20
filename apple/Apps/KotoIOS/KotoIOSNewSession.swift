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

    var draftModes: [KotoRuntimeMode] {
        guard let target = newDraft.target, let agent = draftAgent else { return [] }
        let ceiling = KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: store.machinesById[target.machine]?.maxRuntimeMode,
            projectMax: store.projectsById[target.project]?.maxRuntimeMode
        )
        return KotoStrategyPolicy.allRuntimeModes.filter {
            KotoStrategyPolicy.isAllowed($0, ceiling: ceiling) &&
            KotoStrategyPolicy.supports($0, availableModes: agent.capabilities.availableModes)
        }
    }

    var draftNotice: String? {
        guard let target = newDraft.target else { return "点按标题选择设备和项目" }
        if newDraft.saveFailed { return "无法保存草稿，请检查手机存储空间" }
        if !store.isHubConnected { return "连接已断开，恢复后请手动发送" }
        guard let machine = store.machinesById[target.machine] else { return "设备已失效，点按标题重新选择" }
        if machine.status != .online { return "设备离线，点按标题可更换设备" }
        if store.isMachinePanicLocked(target.machine) { return "紧急停止已生效，暂时无法发送" }
        if store.projectsById[target.project]?.machineId != target.machine { return "项目已失效，点按标题重新选择" }
        guard let agent = draftAgent else { return "智能体不可用，点按标题重新选择" }
        if !draftModes.contains(newDraft.mode) { return "请重新选择执行权限" }
        if let id = newDraft.model, !agent.models.isEmpty, !agent.models.contains(where: { $0.id == id }) {
            return "请重新选择模型"
        }
        if let depth = newDraft.thinking, draftPicker?.activeThinkingLevel != depth { return "请重新选择思考深度" }
        return nil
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
        guard !creating, draftNotice == nil, newDraft.canSend(using: store) else { return }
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
                let result = await newDraft.confirm(using: store)
                handleCreation(result)
                if result != .pending { return }
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func handleCreation(_ result: NewCodingDraft.Result) {
        let visible = codingPath == [Self.newRoute] && activeCodingSessionId == nil
        switch result {
        case .pending: break
        case .rejected:
            let message = newDraft.rejection ?? "未能新建会话，请检查项目和智能体后重试"
            if visible { draftError = message } else { showFeedback(message) }
        case .accepted(let id), .retry(let id):
            if visible { openCodingSession(id, refreshDirectoryIfMissing: true, inPlace: true) }
            if case .retry = result {
                let message = "会话已创建，消息未发送，请在原会话中重试"
                if visible { codingInlineErrorMessage = message } else { showFeedback(message) }
                if activeCodingSessionId == id {
                    codingPendingAttachmentsBySessionId[id] = newDraft.retryFiles(for: id).compactMap(\.metadata)
                }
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
        online && loaded == machine && !store.isMachinePanicLocked(machine) &&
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
                    Text(model.creating ? "发送中…" : "正在确认发送结果").font(.footnote).foregroundStyle(.secondary)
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
                .buttonStyle(.plain).disabled(waiting)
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
            do { try await draft.upload(using: store) }
            catch { if !Task.isCancelled { uploadFailed = true } }
        }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice = model.draftNotice ?? model.draftError {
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
                    .disabled(model.draftNotice != nil || !draft.canSend(using: store))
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
                Menu {
                    ForEach(agent.models, id: \.id) { item in
                        Button(item.name) {
                            draft.model = item.id
                            draft.thinking = nil
                            model.matchDefaults()
                        }
                    }
                } label: { Text(picker.activeModelLabel) }
                .disabled(agent.models.isEmpty).accessibilityLabel("模型")
                if !picker.availableThinkingLevels.isEmpty {
                    Menu {
                        ForEach(picker.availableThinkingLevels, id: \.value) { level in
                            Button(level.label) { draft.thinking = level.value }
                        }
                    } label: { Text(picker.activeThinkingLabel ?? "思考深度") }
                    .accessibilityLabel("思考深度")
                }
            }
            Spacer()
            Menu {
                ForEach(Array(model.draftModes.enumerated()), id: \.offset) { _, mode in
                    Button(KotoStrategyPolicy.displayName(for: mode)) { draft.mode = mode }
                }
            } label: { Text(KotoStrategyPolicy.displayName(for: draft.mode)) }
            .accessibilityLabel("执行权限")
        }
        .font(.footnote).lineLimit(1).padding(.horizontal, 8)
    }
}
