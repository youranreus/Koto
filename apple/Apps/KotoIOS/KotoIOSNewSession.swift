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
            if let machine = newDraft.lastMachine, !store.isMachinePanicLocked(machine) {
                let agents = readyAgents(machine)
                let suggestion = newDraft.suggestion(for: machine, projects: store.projects(forMachineId: machine).map(\.projectId),
                                                     agents: agents.map(\.harnessId))
                if let project = suggestion.project, let harness = suggestion.harness,
                   let entry = agents.first(where: { $0.harnessId == harness }) {
                    let target = NewCodingDraft.Target(machine: machine, project: project, harness: harness)
                    let modes = NewCodingDraft.allowedModes(for: target, using: store)
                    if let mode = modes.first {
                        newDraft.target = target
                        let last = mainSessions.filter { $0.machineId == machine && $0.projectId == project && $0.harnessId == harness }
                            .max { $0.lastActivityAt < $1.lastActivityAt }
                        if let name = last?.model, entry.models.contains(where: { $0.id == name }) { newDraft.model = name }
                        newDraft.mode = mode
                        codingPath = [Self.newRoute]
                        return
                    }
                }
            }
            choosingTarget = true
        }
    }

    func readyAgents(_ machine: String) -> [KotoHarnessCatalogEntry] {
        KotoHarnessSettingsPresentation.orderedEntries(
            from: store.harnessCatalogEntries(forMachineId: machine)
        ).filter { $0.harnessId != .acp && $0.enabled && $0.status == .ready }
    }

    func unauthenticatedAgents(_ machine: String) -> [KotoHarnessCatalogEntry] {
        KotoHarnessSettingsPresentation.orderedEntries(
            from: store.harnessCatalogEntries(forMachineId: machine)
        ).filter { $0.harnessId != .acp && $0.enabled && $0.status == .notAuthenticated }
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
        let actionId = UUID().uuidString
        lastCodingSendID = KotoStore.actionEntryId(actionId)
        activeNewCreationActionId = actionId
        creating = true
        draftError = nil
        newCreationFailureMessage = nil
        Task {
            let result = await newDraft.send(using: store, clientActionId: actionId)
            creating = false
            handleCreation(result)
        }
    }

    func editFailedNewCreation() {
        newCreationFailureMessage = nil
        draftError = nil
        activeNewCreationActionId = nil
        newDraft.clearRejection()
    }

    func returnPendingCreationToDraft() {
        newCreationFailureMessage = nil
        draftError = nil
        activeNewCreationActionId = nil
        newDraft.returnPendingToDraft()
    }

    func checkPendingCreationResult() {
        guard !creating, !isReconcilingNewCreation, newDraft.pendingID != nil else { return }
        guard store.isHubConnected, let machine = newDraft.target?.machine,
              store.machinesById[machine]?.status == .online else {
            return
        }
        isReconcilingNewCreation = true
        Task {
            defer { isReconcilingNewCreation = false }
            let result = await newDraft.confirm(using: store)
            handleCreation(result)
        }
    }

    func reconcileCreation() async {
        guard let action = newDraft.pendingID else { return }
        while !Task.isCancelled && newDraft.pendingID == action {
            if !creating, lifecycleController.scenePhase == .active, !waitingForHub, let machine = newDraft.target?.machine,
               store.machinesById[machine]?.status == .online {
                guard !isReconcilingNewCreation else {
                    try? await Task.sleep(for: .seconds(2))
                    continue
                }
                isReconcilingNewCreation = true
                let result = await newDraft.confirm(using: store)
                isReconcilingNewCreation = false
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
            activeNewCreationActionId = nil
            newCreationFailureMessage = nil
            if visible { codingPath = [] }
            showFeedback(newDraft.rejection ?? "会话已删除")
        case .rejected:
            activeNewCreationActionId = nil
            let message = newDraft.rejection ?? "未能新建会话，请检查项目和智能体后重试"
            if visible { newCreationFailureMessage = message } else { showFeedback(message) }
        case .accepted(let id), .retry(let id):
            activeNewCreationActionId = nil
            newCreationFailureMessage = nil
            if case .accepted = result {
                let sessionTitle = store.sessionsById[id]?.title ?? ""
                let projectName = store.sessionsById[id].flatMap { store.projectsById[$0.projectId]?.name }
                    ?? newDraft.target.flatMap { store.projectsById[$0.project]?.name }
                Task {
                    await apnsCoordinator.armLiveActivityForLocalWork(
                        title: sessionTitle,
                        projectName: projectName,
                        sessionId: id
                    )
                }
            }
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
    @State private var editedWindows: [String: String] = [:]
    @State private var contextWindow: String?
    @State private var fastMode = false
    @State private var mode = KotoRuntimeMode.approvalRequired
    @State private var loaded: String?
    @State private var failed = false
    @State private var confirmMove = false
    @State private var confirmDiscard = false

    private var store: KotoStore { model.store }
    private var draft: NewCodingDraft { model.newDraft }
    private var projects: [KotoProject] { store.projects(forMachineId: machine) }
    private var agents: [KotoHarnessCatalogEntry] { model.readyAgents(machine) }
    private var unauthenticatedAgents: [KotoHarnessCatalogEntry] { model.unauthenticatedAgents(machine) }
    private var selectedAgentEntry: KotoHarnessCatalogEntry? {
        agents.first { $0.harnessId == agent }
    }
    private var effectiveCeiling: KotoRuntimeMode {
        KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: store.machinesById[machine]?.maxRuntimeMode,
            projectMax: store.projectsById[project]?.maxRuntimeMode
        )
    }
    private var online: Bool { store.isHubConnected && store.machinesById[machine]?.status == .online }
    private var ready: Bool { loaded == machine && !store.isMachinePanicLocked(machine) }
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
                                .tag(device.machineId)
                        }
                    }
                    .disabled(store.machines.count < 2 && !machine.isEmpty)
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
                    if !online && ready { Text("离线时使用已保存的项目和智能体，恢复连接后会再次检查") }
                    else if !store.isHubConnected { Text("连接已断开") }
                    else if machine.isEmpty && !store.machines.contains(where: { $0.status == .online }) {
                        Text("暂无在线设备")
                    }
                    else if !machine.isEmpty && !online { Text("设备离线或已失效，请重新选择") }
                    else if failed { Button("加载失败，点按重试") { Task { await load() } } }
                    else if online && loaded == machine {
                        if store.isMachinePanicLocked(machine) { Text("紧急停止已生效") }
                        if projects.isEmpty { Text("该设备上还没有项目") }
                        if agents.isEmpty { Text("该设备上没有可用的智能体") }
                        ForEach(Array(unauthenticatedAgents.enumerated()), id: \.offset) { _, entry in
                            if let guidance = KotoHarnessSettingsPresentation.readOnlyAuthGuidance(
                                for: entry,
                                machineName: store.machinesById[machine]?.name
                            ) {
                                Text("\(entry.displayName) 未登录：\(guidance)")
                            }
                        }
                        if draft.hasContent && target == nil { Text("请重新选择有效的目标") }
                    }
                }
                settings
                if draft.hasContent {
                    Button("丢弃草稿", role: .destructive) { confirmDiscard = true }
                }
            }
            .contentMargins(.top, 10, for: .scrollContent)
            .navigationTitle(model.codingPath.isEmpty ? "新建会话" : "会话设置")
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
            .onChange(of: project) { _, _ in convergeModeForCurrentSelection() }
            .task(id: machine + (online ? "-online" : "-offline")) { await load() }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder private var settings: some View {
        let models = ready ? agents.first { $0.harnessId == agent }?.models ?? [] : []
        let levels = picker?.availableThinkingLevels ?? []
        let info = models.first { $0.id == picker?.activeModelId }
        Section("模型与思考深度") {
            Picker("模型", selection: Binding(
                get: { picker?.activeModelId ?? "" },
                set: { id in
                    if let previous = picker?.activeModelId { editedWindows[previous] = contextWindow }
                    modelID = id
                    contextWindow = editedWindows[id]
                    thinking = nil
                    if models.first(where: { $0.id == id })?.supportsFastMode != true { fastMode = false }
                }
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
                ForEach(levels, id: \.value) { level in
                    Text(level.label).tag(level.value)
                        .disabled(info?.allowsWindow(contextWindow ?? info?.preferredContextWindow, effort: level.value, fast: fastMode) == false)
                }
            }
            .disabled(levels.count <= 1)
            if let info {
                ContextWindowPicker(info: info, selection: $contextWindow,
                                    effort: picker?.activeThinkingLevel, fast: fastMode)
            }
            if picker?.supportsFastMode == true {
                Toggle("快速模式", isOn: $fastMode)
                    .disabled(info?.allowsWindow(contextWindow ?? info?.preferredContextWindow, effort: picker?.activeThinkingLevel, fast: !fastMode) == false)
            }
        }
        Section {
            let options = modes
            SessionPermissionPicker(
                selection: $mode,
                options: options,
                harnessId: agent,
                capabilities: selectedAgentEntry?.capabilities
            )
            .disabled(options.isEmpty || (options.count == 1 && options.contains(mode)))
        } header: {
            Text("执行策略")
        } footer: {
            if let target, modes.isEmpty {
                let minMode = KotoStrategyPolicy.minimumSupportedRuntimeMode(
                    for: target.harness,
                    capabilities: selectedAgentEntry?.capabilities
                ) ?? .auto
                Text(
                    KotoHarnessSettingsPresentation.ceilingTooLowMessage(
                        for: target.harness,
                        displayName: selectedAgentEntry?.displayName,
                        minimumMode: minMode
                    )
                )
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            } else if target != nil, modes.contains(mode) {
                let ceilingName = KotoStrategyPolicy.displayName(for: effectiveCeiling)
                Text("\(KotoStrategyPolicy.shortDescription(for: mode)) · 上限：\(ceilingName)")
            }
        }
    }

    private func selectAgent(_ id: KotoHarnessId?) {
        editedWindows.removeAll()
        agent = id
        let restoring = draft.target?.machine == machine && draft.target?.harness == id
        modelID = restoring ? draft.model : nil
        thinking = restoring ? draft.thinking : nil
        contextWindow = restoring ? draft.contextWindow : nil
        fastMode = restoring && draft.fastMode
        let preferred = restoring ? draft.mode : .approvalRequired
        let entry = agents.first { $0.harnessId == id }
        if let resolved = KotoStrategyPolicy.defaultRuntimeMode(
            for: id,
            capabilities: entry?.capabilities,
            ceiling: effectiveCeiling,
            preferred: preferred
        ) {
            mode = resolved
        } else {
            mode = preferred
        }
    }

    private func convergeModeForCurrentSelection() {
        guard let id = agent else { return }
        let entry = agents.first { $0.harnessId == id }
        if let resolved = KotoStrategyPolicy.defaultRuntimeMode(
            for: id,
            capabilities: entry?.capabilities,
            ceiling: effectiveCeiling,
            preferred: mode
        ) {
            mode = resolved
        }
    }

    private func chooseMachine() {
        if let target = draft.target { machine = target.machine; return }
        let devices = store.machines
        machine = devices.first { $0.machineId == draft.lastMachine }?.machineId ??
            (devices.count == 1 ? devices[0].machineId : "")
    }

    private func load() async {
        let id = machine
        loaded = nil
        failed = false
        guard online else {
            let choice = draft.suggestion(for: id, projects: projects.map(\.projectId), agents: agents.map(\.harnessId))
            project = choice.project ?? ""
            selectAgent(choice.harness)
            loaded = id
            return
        }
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
        draft.contextWindow = contextWindow
        if picker.supportsFastMode { draft.fastMode = fastMode }
        draft.mode = mode
        model.draftError = nil
        dismiss()
        if model.codingPath.isEmpty { model.codingPath = [KotoIOSModel.newRoute] }
    }
}

enum NewCodingTimelineProjection {
    @MainActor
    static func build(
        model: KotoIOSModel,
        sentTimestampISO: String
    ) -> (
        segments: [KotoADETimelineSegment],
        workingContextByTurnId: [String: KotoCodingWorkingStateContext],
        activeWorkingContext: KotoCodingWorkingStateContext
    ) {
        let draft = model.newDraft
        let isUnknownOutcome = !model.creating && draft.pendingID != nil
        let isExplicitFailure = !model.creating && draft.pendingID == nil && model.newCreationFailureMessage != nil
        guard model.creating || isUnknownOutcome || isExplicitFailure else {
            return ([], [:], .idle)
        }
        let actionId = draft.pendingID ?? model.activeNewCreationActionId ?? "new-coding"
        let userEntryId = KotoStore.actionEntryId(actionId)
        let attachments = draft.files.compactMap(\.metadata)

        if model.creating || isUnknownOutcome {
            let userEntry = TranscriptEntry(
                id: userEntryId,
                seq: nil,
                turnId: nil,
                timestamp: sentTimestampISO,
                kind: .userMessage(
                    text: draft.prompt,
                    attachments: attachments,
                    clientActionId: actionId,
                    deliveryState: .pending
                )
            )
            let syntheticDetail = SessionDetailState(
                sessionId: KotoIOSModel.newRoute,
                transcript: [userEntry]
            )
            let segments = KotoTimelinePresentation.build(from: syntheticDetail, session: nil).adeSegments
            let startingLabel = KotoHarnessDescriptor.formatStartingLabel(
                for: draft.target?.harness,
                catalogDisplayName: model.draftAgent?.displayName
            )
            let ctx = KotoCodingWorkingStateContext(
                startingLabel: startingLabel,
                isStopping: false,
                isReconnecting: false,
                pendingApprovalTitle: nil,
                pendingQuestionTitle: nil
            )
            var workingByTurn: [String: KotoCodingWorkingStateContext] = [:]
            for segment in segments {
                if case .assistantTurn(let turn) = segment, turn.isRunning {
                    workingByTurn[turn.id] = ctx
                }
            }
            return (segments, workingByTurn, ctx)
        }

        let failureError = KotoError(
            code: .internalError,
            message: model.newCreationFailureMessage ?? "未能新建会话，请检查项目和智能体后重试",
            retryable: true
        )
        let failedEntry = TranscriptEntry(
            id: userEntryId,
            seq: nil,
            turnId: nil,
            timestamp: sentTimestampISO,
            kind: .userMessage(
                text: draft.prompt,
                attachments: attachments,
                clientActionId: actionId,
                deliveryState: .failed(failureError)
            )
        )
        return ([.userMessage(failedEntry)], [:], .idle)
    }
}

struct NewCodingHeaderTitle: View {
    @Bindable var model: KotoIOSModel

    private var draft: NewCodingDraft { model.newDraft }
    private var store: KotoStore { model.store }
    private var isLocked: Bool {
        model.creating || draft.pendingID != nil || model.newCreationFailureMessage != nil
    }

    private var subtitle: String {
        guard let target = draft.target else { return "请选择目标" }
        return [store.machinesById[target.machine]?.name ?? "设备已失效",
                store.projectsById[target.project]?.name ?? "项目已失效",
                model.draftAgent?.displayName ?? "智能体不可用"].joined(separator: " · ")
    }

    var body: some View {
        Button { model.choosingTarget = true } label: {
            VStack(spacing: 1) {
                Text("新建会话 · " + KotoStrategyPolicy.displayName(for: draft.mode)).font(.subheadline.weight(.semibold))
                Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.75)
            }
            .padding(.horizontal, 14).frame(minHeight: 44)
            .kotoFloatingControlGlass(interactive: true)
        }
        .buttonStyle(.plain)
        .disabled(isLocked || draft.importingPhoto)
    }
}

struct NewCodingComposerInset: View {
    @Bindable var model: KotoIOSModel
    let skills: Set<String>
    let onDidStartCreating: () -> Void

    @State private var focus = false
    @State private var selection = ComposerSelection()
    @State private var retry = 0
    @State private var uploadFailed = false

    private var draft: NewCodingDraft { model.newDraft }
    private var store: KotoStore { model.store }
    private var isComposerLocked: Bool {
        model.creating || draft.pendingID != nil || model.newCreationFailureMessage != nil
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

    var body: some View {
        VStack(spacing: 8) {
            Group {
                if draft.waitingForConnection {
                    TimelineView(.periodic(from: .now, by: 1)) { tick in
                        HStack {
                            if draft.requiresConfirmation(at: tick.date) {
                                Button("确认发送") { draft.confirmWaiting() }
                            } else {
                                Text("等待发送")
                            }
                            Spacer()
                            Button("取消发送") { model.returnPendingCreationToDraft() }
                        }
                    }
                } else if isComposerLocked {
                    disabledBlankComposer
                } else {
                    composer
                }
            }
            .padding(.horizontal, 19)
            .padding(.bottom, 6)
        }
        .padding(.top, 6)
        .onChange(of: model.creating) { _, isCreating in
            if isCreating { onDidStartCreating() }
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
                    for file in draft.files {
                        guard let url = draft.previewURL(file), let metadata = file.metadata,
                              let image = await LocalImagePreview.thumbnail(url) else { continue }
                        model.codingFlights.cacheThumbnail(image, for: metadata.attachmentId)
                    }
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

    private var disabledBlankComposer: some View {
        HStack(alignment: .bottom, spacing: 2) {
            Text("发送消息")
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .padding(.leading, 14)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
            KotoIOSComposerIcon(.arrowUp)
                .opacity(0.45)
        }
        .padding(3)
        .kotoFloatingComposerGlass(cornerRadius: 23)
        .background { ConversationFlightLayer(flights: model.codingFlights) }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice = draft.notice(using: store) ?? model.draftError {
                Text(notice).font(.footnote).foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            }
            if uploadFailed { Button("附件上传失败，点按重试") { retry += 1 }.font(.footnote) }
            KotoIOSComposerInput(
                model: model, destination: .newCoding, focus: $focus, selection: selection,
                skills: skills, placeholder: "发送消息", readOnly: false,
                newUploadIDs: uploadFailed || onlineMachine == nil ? [] :
                    Set(draft.files.compactMap { $0.metadata == nil ? $0.id : nil })
            ) {
                Button {
                    onDidStartCreating()
                    model.sendFirstMessage()
                } label: { KotoIOSComposerIcon(.arrowUp) }
                    .accessibilityLabel("发送")
                    .disabled(!draft.canSend(using: store))
            }
            .overlay(alignment: .top) {
                if let target = draft.target, let project = store.projectsById[target.project] {
                    SessionCommandOverlay(model: model, machine: target.machine, harness: target.harness,
                                          cwd: project.rootPath, session: nil, selection: selection)
                        .id(target.project + KotoHarnessSettingsPresentation.key(for: target.harness))
                }
            }
        }
    }
}
