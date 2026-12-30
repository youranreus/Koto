@preconcurrency import AVFoundation
import Charts
import KotoCore
import KotoDesign
import KotoProtocol
import PhotosUI
import SwiftUI
import UIKit

// MARK: - First-Launch Unpaired Onboarding View

struct KotoIOSOnboardingView: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    KotoIOSPairingFormSection(model: model)

                    HStack(alignment: .top, spacing: 8) {
                        KotoIcon(.twoFactor, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.accentColor)
                            .padding(.top, 2)
                        Text("凭证仅保存在本机钥匙串中，不会同步到 iCloud。你可以随时在 Hub 上撤销授权。")
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )
                }
                .padding(20)
            }
            .background(KotoDesignTokens.Colors.canvasBackground)
            .navigationTitle("配对 Hub")
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $model.isQRScannerPresented) {
                KotoIOSQRCodeScannerSheet(
                    onScanned: { code in
                        model.handleScannedQRCode(code)
                    },
                    onCancel: {
                        model.isQRScannerPresented = false
                    }
                )
            }
        }
    }
}

// MARK: - Shared Hub Pairing Form (URI / Manual / Paste / QR Scan)

struct KotoIOSPairingFormSection: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        VStack(spacing: 18) {
            KotoIcon(.network, size: 48)
                .padding(.top, 10)
            Text("连接你的自建 Hub")
            Picker("配对方式", selection: $model.pairingInputMode) {
                ForEach(KotoIOSPairingInputMode.allCases) { mode in
                    Text(mode.label).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .onChange(of: model.pairingInputMode) { model.pairingErrorMessage = nil }

            VStack(alignment: .leading, spacing: 12) {
                if model.pairingInputMode == .manual {
                    field("Hub 地址") {
                        TextField("https://hub.example.com", text: $model.pairingHubURLDraft)
                            .keyboardType(.URL)
                    }
                    Divider()
                    field("一次性配对码") {
                        SecureField("输入客户端配对码", text: $model.pairingCodeDraft)
                    }
                } else {
                    field("配对链接") {
                        TextField("粘贴客户端配对链接", text: $model.pairingURIDraft, axis: .vertical)
                            .lineLimit(1...4)
                    }
                    Button {
                        if let clip = UIPasteboard.general.string {
                            model.pairingURIDraft = clip.trimmingCharacters(in: .whitespacesAndNewlines)
                            model.pairingErrorMessage = nil
                        }
                    } label: {
                        KotoIconLabel("从剪贴板粘贴", icon: .clipboardPaste)
                    }
                }
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .padding(15)
            .background(KotoDesignTokens.Colors.bubbleAgent,
                        in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.settingsCard))

            if let error = model.pairingErrorMessage {
                Text(error).font(.footnote).foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            }

            VStack(spacing: 4) {
                Button { model.enrollHubFromCurrentDraft() } label: {
                    HStack {
                        if model.isEnrollingHub { ProgressView().tint(KotoDesignTokens.Colors.textOnPrimary) }
                        Text(model.isEnrollingHub ? "正在配对…" : "配对并连接 Hub")
                    }
                    .frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .primary, size: .lg))
                Button { model.isQRScannerPresented = true } label: {
                    KotoIconLabel("扫码配对", icon: .scanQr, size: 20)
                        .frame(maxWidth: .infinity, minHeight: 48)
                }
            }
        }
        .disabled(model.isEnrollingHub)
    }

    private func field(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.footnote).foregroundStyle(.secondary)
            content().font(.body)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Settings Sheet (Hub Connection, Lifecycle Diagnostics, Pairing & Unpair)

private struct SettingsSurface: ViewModifier {
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        content
            .scrollContentBackground(.hidden)
            .background(scheme == .dark ? KotoDesignTokens.Colors.canvasBackground : Color(uiColor: .systemGroupedBackground))
    }
}

private struct SheetCloseButton: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Button { dismiss() } label: { KotoIcon(.x, size: 20) }
            .accessibilityLabel("关闭")
    }
}

struct KotoIOSSettingsSheet: View {
    @Bindable var model: KotoIOSModel
    @State private var pairingCommand: String?
    @State private var changingBinding = false
    @State private var cachedBytes: Int?
    @State private var confirmClearCache = false
    @State private var removingBinding: String?
    @State private var selectedPhoto: PhotosPickerItem?
    @FocusState private var editingName: Bool
    @State private var assistantNameDraft: String = ""
    @State private var showPanic = false
    @AppStorage("iosAppearance") private var appearance = IOSAppearance.system

    private static let version: String = {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "开发版"
        guard let url = Bundle.main.url(forResource: "KotoRevision", withExtension: "txt"),
              let revision = try? String(contentsOf: url, encoding: .utf8), !revision.isEmpty else { return version }
        return version + " · " + revision
    }()

    private var hubSummary: KotoHubConnectionSummary {
        KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)
    }

    private func setting(_ icon: KotoIconName, _ title: String, _ detail: String? = nil, avatar: String? = nil) -> some View {
        HStack(spacing: 12) {
            AssistantAvatar(source: avatar, size: 20, revision: avatar == nil ? nil : model.store.mindBinding?.avatarRevision, usePortrait: avatar != nil) { KotoIcon(icon, size: 20) }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
            }
        }
        .padding(.vertical, 4)
    }

    var body: some View {
        NavigationStack(path: $model.settingsPath) {
            List {
                Section {
                    NavigationLink(value: SettingsPage.assistant) {
                        setting(.messages, model.assistantDisplayName, avatar: model.store.mindBinding?.avatar)
                    }
                }
                Section {
                    NavigationLink(value: SettingsPage.hub) {
                        setting(.network, "Hub 连接", model.hubHostLabel + " · " + hubSummary.label)
                    }
                    NavigationLink(value: SettingsPage.harnesses) {
                        setting(.zap, "智能体", "查看各设备智能体与登录状态")
                    }
                    NavigationLink(value: SettingsPage.appearance) {
                        setting(.circle, "外观")
                    }
                    NavigationLink(value: SettingsPage.notifications) {
                        setting(.bellDot, "推送通知")
                    }
                }
                Section {
                    Button(role: .destructive) { showPanic = true } label: {
                        setting(.octagonAlert, "紧急停止")
                    }
                } footer: {
                    Button {
                        UIPasteboard.general.string = Self.version
                        model.showFeedback("已复制")
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Koto").font(.subheadline.weight(.medium))
                            HStack(spacing: 6) {
                                Text(Self.version)
                                KotoIcon(.copy, size: 14)
                            }
                        }
                        .frame(minHeight: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("复制版本信息")
                }
            }
            .contentMargins(.top, 18, for: .scrollContent)
            .listSectionSpacing(24)
            .modifier(SettingsSurface())
            .navigationDestination(for: SettingsPage.self) { page in
                switch page {
                case .hub: hubDetail
                case .pairing: replacement
                case .notifications: notifications
                case .assistant: assistantSettings
                case .harnesses: harnessStatusSettings
                case .diagnostics: diagnostics
                case .appearance:
                    List {
                        Picker("外观", selection: $appearance) {
                            ForEach(IOSAppearance.allCases, id: \.self) { option in
                                Text(option.label).tag(option)
                            }
                        }
                        .pickerStyle(.menu)
                    }
                    .modifier(SettingsSurface())
                    .navigationTitle("外观")
                }
            }
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    SheetCloseButton()
                }
            }
            .onAppear {
                assistantNameDraft = model.store.mindBinding?.displayName ?? ""
            }
            .onChange(of: model.store.mindBinding?.displayName) { _, newValue in
                assistantNameDraft = newValue ?? ""
            }
        }
        .overlay(alignment: .top) { KotoTopFeedback(model: model) }
        .sheet(isPresented: $showPanic) { KotoIOSPanicStopSheet(model: model) }
        .preferredColorScheme(appearance.scheme)
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(model.isChangingHub)
        .presentationContentInteraction(.scrolls)
        .onChange(of: model.settingsPath) { old, new in
            if old.last == .pairing, new.last != .pairing { model.clearPairingInput() }
        }
    }

    private var assistantSettings: some View {
        List {
            if let status = model.store.mindBinding {
                assistantProfile(status)
                if let id = status.bindingId {
                    deviceSettings(status.grants ?? [], bindingId: id)
                    if status.capabilities.contains("context") || status.capabilities.contains("dispatch") {
                        Section {
                            Toggle("允许其他可信渠道使用工具", isOn: Binding(
                                get: { status.trustedChannels == true },
                                set: { value in
                                    performPairingAction {
                                        try await model.store.updateMindAccess(.init(bindingId: id, trustedChannels: value))
                                    }
                                }
                            ))
                            .disabled(bindingBusy)
                        } header: {
                            Text("其他设置")
                        } footer: {
                            Text("仅允许已核验来源的请求，仍按设备和项目授权执行")
                        }
                    }
                }

                Section("连接管理") {
                    if status.bindingId != nil {
                        DisclosureGroup("诊断信息") {
                            if let adapter = status.adapter {
                                LabeledContent("智能体类型", value: adapter)
                            }
                            if let last = status.lastConnectedAt {
                                LabeledContent("上次连接", value: last).monospacedDigit()
                            }
                            Text("在智能体所在环境运行 koto-pa doctor 诊断连接").textSelection(.enabled)
                        }
                    }
                    Text("在智能体所在环境运行一次性配对命令")
                    if status.bindingId != nil {
                        Text("更换后将开始新会话，沿用已有的设备和项目授权")
                    }
                    Button(status.bindingId == nil ? "生成命令" : "更换智能体") {
                        performPairingAction { pairingCommand = try await model.store.mindPairingCommand() }
                    }
                    .disabled(bindingBusy)
                    if let pairingCommand {
                        Text(pairingCommand).font(.body.monospaced()).textSelection(.enabled)
                        Button("复制") {
                            UIPasteboard.general.string = pairingCommand
                            model.showFeedback("已复制配对命令")
                        }
                    }
                }

                if let id = status.bindingId {
                    Section {
                        Button("解除配对", role: .destructive) { removingBinding = id }
                            .disabled(bindingBusy)
                            .confirmationDialog("现有授权将失效，已启动的开发会话继续运行", isPresented: Binding(
                                get: { removingBinding != nil },
                                set: { if !$0 { removingBinding = nil } }
                            ), titleVisibility: .visible, presenting: removingBinding) { bindingId in
                                Button("确认解除", role: .destructive) {
                                    performPairingAction { try await model.store.disconnectMind(bindingId: bindingId) }
                                }
                            }
                    }
                }
            } else {
                Text(model.store.isHubConnected ? "正在读取连接状态…" : "请先连接 Hub")
            }
        }
        .onChange(of: model.store.mindBinding?.bindingId) { _, _ in
            pairingCommand = nil
            removingBinding = nil
        }
        .modifier(SettingsSurface())
        .overlay { KotoFloatingMenuOverlay() }
        .coordinateSpace(name: KotoFloatingMenuCoordinateSpace.name)
        .navigationTitle(model.assistantDisplayName)
    }

    private var bindingBusy: Bool {
        !model.store.isHubConnected || changingBinding || model.isSavingAssistantName
    }

    private func assistantProfile(_ status: KotoMindBindingStatus) -> some View {
        Section("基础信息") {
            HStack {
                AssistantAvatar(source: status.avatar, size: 54, revision: status.avatarRevision) {
                    AssistantRobot()
                }
                Spacer()
                if let id = status.bindingId {
                    PhotosPicker("更换头像", selection: $selectedPhoto, matching: .images)
                        .buttonStyle(.borderless)
                        .onChange(of: selectedPhoto) { _, item in
                            guard let item else { return }
                            selectedPhoto = nil
                            performPairingAction {
                                guard let data = try? await item.loadTransferable(type: Data.self),
                                      let avatar = Self.avatarURL(data) else {
                                    model.showFeedback("无法读取照片，请换一张重试")
                                    return
                                }
                                try await model.store.updateMindAccess(.init(avatar: .string(avatar), bindingId: id))
                            }
                        }
                    if status.avatar != nil {
                        Button("恢复默认") {
                            performPairingAction {
                                try await model.store.updateMindAccess(.init(avatar: .null, bindingId: id))
                            }
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            .disabled(bindingBusy)
            LabeledContent("名称") {
                TextField(KotoStore.defaultAssistantDisplayName, text: $assistantNameDraft)
                    .multilineTextAlignment(.trailing)
                    .focused($editingName)
                    .onSubmit { editingName = false }
                    .onChange(of: editingName) { _, editing in
                        if !editing, assistantNameDraft != status.displayName, status.bindingId != nil {
                            model.updateAssistantDisplayName(assistantNameDraft)
                        }
                    }
                    .disabled(status.bindingId == nil || bindingBusy)
            }
            LabeledContent("连接状态", value: !model.store.isHubConnected ? "Hub 离线" :
                status.status == "online" ? "在线" : status.status == "offline" ? "离线" : "未接入")
            if status.bindingId != nil {
                DisclosureGroup("支持功能") {
                    Text((["基础对话"] + status.capabilities.compactMap { Self.capabilityNames[$0] }).joined(separator: "、"))
                }
            }
        }
    }

    private static func avatarURL(_ data: Data) -> String? {
        guard let image = UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 512, height: 512)) else { return nil }
        let side: CGFloat = 256
        let scale = side / min(image.size.width, image.size.height)
        let width = image.size.width * scale
        let height = image.size.height * scale
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format)
        let square = renderer.image { _ in
            image.draw(in: CGRect(x: (side - width) / 2, y: (side - height) / 2, width: width, height: height))
        }
        for quality: CGFloat in [0.9, 0.75, 0.5] {
            if let jpeg = square.jpegData(compressionQuality: quality), jpeg.count <= 64 * 1024 {
                return "data:image/jpeg;base64," + jpeg.base64EncodedString()
            }
        }
        return nil
    }

    private func deviceSettings(_ grants: [KotoMindGrant], bindingId: String) -> some View {
        let projects = Dictionary(grouping: grants.filter { $0.projectId != nil }, by: \.machineId)
        return Section("设备与项目") {
            if grants.isEmpty { Text("暂无已连接的设备") }
            ForEach(grants.filter { $0.projectId == nil }, id: \.machineId) { machine in
                let children = projects[machine.machineId] ?? []
                let status = model.store.machinesById[machine.machineId]?.status ?? .offline
                let label = KotoHubConnectionPresentation.machineStatusBadge(for: status).label
                DisclosureGroup {
                    Toggle("允许访问", isOn: Binding(
                        get: { machine.enabled },
                        set: { value in
                            performPairingAction {
                                try await model.store.updateMindAccess(.init(bindingId: bindingId, machineId: machine.machineId, enabled: value))
                            }
                        }
                    ))
                    .disabled(bindingBusy)
                    grantSettings(machine).disabled(bindingBusy || status == .offline)
                    if children.isEmpty {
                        Text("该设备上还没有项目").foregroundStyle(.secondary)
                    }
                    ForEach(children, id: \.grantKey) { project in
                        grantSettings(project).disabled(bindingBusy || status == .offline)
                    }
                } label: {
                    VStack(alignment: .leading) {
                        Text(machine.name)
                        Text("\(label) · \(children.count) 个项目 · \(machine.effectiveAccess)")
                            .monospacedDigit().font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func grantSettings(_ grant: KotoMindGrant) -> some View {
        let project = grant.projectId.flatMap { model.store.projectsById[$0] }
        let levels: [KotoAuthorizationLevel] = [.contextOnly, .readOnly, .approveRequired, .autoDispatch]
        let modes: [KotoRuntimeMode] = [.approvalRequired, .autoAcceptEdits, .auto, .fullAccess]
        return VStack(alignment: .leading) {
            if grant.projectId != nil { Text("项目 · \(grant.name)") }
            Text("有效权限 · \(grant.effectiveAccess)").font(.footnote).foregroundStyle(.secondary)
            LabeledContent("授权等级") {
                KotoSelect(selection: Binding(get: { levels.firstIndex(of: project?.authorizationLevel ?? grant.authorizationLevel) ?? 0 },
                    set: { index in savePolicy(grant, level: levels[index]) }),
                    options: Array(levels.indices), label: { KotoSecurityCeilingPresentation.displayName(for: levels[$0]) })
            }
            LabeledContent("执行上限") {
                KotoSelect(selection: Binding(get: { modes.firstIndex(of: project?.mindMaxRuntimeMode ?? grant.mindMaxRuntimeMode) ?? 0 },
                    set: { index in savePolicy(grant, mode: modes[index]) }),
                    options: Array(modes.indices), label: { KotoStrategyPolicy.displayName(for: modes[$0]) })
            }
        }
    }

    private func savePolicy(_ grant: KotoMindGrant, level: KotoAuthorizationLevel? = nil, mode: KotoRuntimeMode? = nil) {
        performPairingAction {
            if let projectId = grant.projectId {
                try await model.store.updateProjectPolicy(projectId: projectId, authorizationLevel: level, mindMaxRuntimeMode: mode)
            } else {
                try await model.store.updateMachinePolicy(machineId: grant.machineId, authorizationLevel: level, mindMaxRuntimeMode: mode)
            }
            try await model.store.refreshMindBinding()
        }
    }

    private static let capabilityNames = [
        "streaming": "流式回复", "interrupt": "中断回复", "questions": "补充提问",
        "kanban": "任务看板", "context": "跨设备上下文", "dispatch": "派发任务"
    ]

    private func performPairingAction(_ action: @escaping @MainActor () async throws -> Void) {
        guard !changingBinding else { return }
        changingBinding = true
        Task {
            defer { changingBinding = false }
            do { try await action() }
            catch { model.showFeedback("操作未完成，请检查 Hub 连接后重试") }
        }
    }

    private var harnessStatusSettings: some View {
        List {
            if model.store.machines.isEmpty {
                Section {
                    Text("暂未连接到任何设备")
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
            } else {
                ForEach(model.store.machines, id: \.machineId) { machine in
                    let rawEntries = model.store.harnessCatalogEntries(forMachineId: machine.machineId)
                    let visibleEntries = KotoHarnessSettingsPresentation.orderedEntries(from: rawEntries)
                        .filter { $0.harnessId != .acp }
                    Section {
                        if rawEntries.isEmpty {
                            Text(machine.status == .online ? "正在读取设备智能体目录…" : "设备离线，暂无已缓存的智能体状态")
                                .font(.footnote)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        } else {
                            ForEach(Array(visibleEntries.enumerated()), id: \.offset) { _, entry in
                                let probe = KotoHarnessProbePresentation.make(
                                    harnessId: entry.harnessId,
                                    status: entry.status,
                                    installHint: entry.installHint,
                                    isProbing: false
                                )
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 8) {
                                        KotoHarnessBadge(harnessId: entry.harnessId, showsLabel: false, iconSize: 18)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(entry.displayName)
                                                .font(.system(size: 14.5, weight: .semibold))
                                            Text(KotoHarnessSettingsPresentation.transportSubtitle(for: entry.harnessId))
                                                .font(.caption)
                                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                        }
                                        Spacer()
                                        Text(entry.enabled ? probe.label : "已停用")
                                            .font(.system(size: 12, weight: .semibold))
                                            .foregroundStyle(entry.enabled ? probe.tint : KotoDesignTokens.Colors.textTertiary)
                                    }

                                    if let authText = KotoHarnessSettingsPresentation.authStatusText(for: entry),
                                       entry.status == .ready {
                                        Text(authText)
                                            .font(.caption)
                                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    }

                                    if !entry.models.isEmpty {
                                        Text("可用模型：\(entry.models.count) 个")
                                            .font(.caption)
                                            .monospacedDigit()
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }

                                    if let guidance = KotoHarnessSettingsPresentation.readOnlyAuthGuidance(
                                        for: entry,
                                        machineName: machine.name
                                    ) {
                                        Text(guidance)
                                            .font(.caption)
                                            .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                    }
                                }
                                .padding(.vertical, 4)
                            }
                        }
                    } header: {
                        Text(machine.name + (machine.status == .online ? "" : "（离线）"))
                    }
                }
            }
        }
        .modifier(SettingsSurface())
        .navigationTitle("智能体")
        .task {
            for machine in model.store.machines where machine.status == .online {
                _ = try? await model.store.fetchHarnessCatalog(machineId: machine.machineId)
            }
        }
    }

    private var notifications: some View {
        List {
            Section {
                Toggle(
                    isOn: Binding(
                        get: { model.apnsCoordinator.notificationsEnabled },
                        set: { model.setPushNotificationsEnabled($0) }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("设备通知")
                        Text("审批、提问、失败与回复完成提醒")
                            .font(.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
                .disabled(!model.store.isHubConfigured)

                Toggle(
                    isOn: Binding(
                        get: { model.apnsCoordinator.onlyWhenNeeded },
                        set: { model.setOnlyWhenNeededEnabled($0) }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("仅在需要我时通知")
                        Text("仅审批、提问与失败，单轮回复完成保持安静")
                            .font(.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
                .disabled(
                    !model.store.isHubConfigured
                        || !model.apnsCoordinator.notificationsEnabled
                )

                Toggle(
                    isOn: Binding(
                        get: { model.apnsCoordinator.liveActivitiesEnabled },
                        set: { model.setLiveActivitiesEnabled($0) }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("灵动岛实时更新")
                        Text("在锁屏和灵动岛实时展示进行中的会话与待审批项")
                            .font(.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
                .disabled(!model.store.isHubConfigured)
            } header: {
                Text("通知偏好")
            }

            Section {
                HStack {
                    Text("系统通知权限")
                    Spacer()
                    Text(model.apnsCoordinator.authorizationStatus.displayLabel)
                        .foregroundStyle(
                            model.apnsCoordinator.authorizationStatus.isGranted
                                ? KotoDesignTokens.Colors.statusOnline
                                : KotoDesignTokens.Colors.textSecondary
                        )
                }

                HStack {
                    Text("灵动岛系统权限")
                    Spacer()
                    Text(model.apnsCoordinator.areLiveActivitiesSupportedBySystem ? "已开启" : "未开启或不可用")
                        .foregroundStyle(
                            model.apnsCoordinator.areLiveActivitiesSupportedBySystem
                                ? KotoDesignTokens.Colors.statusOnline
                                : KotoDesignTokens.Colors.textSecondary
                        )
                }

                HStack {
                    Text("推送注册状态")
                    Spacer()
                    Text(model.apnsCoordinator.registrationStatus.displayLabel)
                        .font(.system(size: 12.5))
                        .foregroundStyle(apnsRegistrationTint)
                        .multilineTextAlignment(.trailing)
                }

                if model.store.isHubConfigured && model.apnsCoordinator.notificationsEnabled {
                    if model.apnsCoordinator.authorizationStatus == .notDetermined {
                        Button {
                            model.requestPushNotificationPermission()
                        } label: {
                            KotoIconLabel("申请通知权限", icon: .bellDot, size: KotoDesignTokens.Icon.Size.sm)
                        }
                    } else if model.apnsCoordinator.authorizationStatus == .denied {
                        Button {
                            model.openSystemNotificationSettings()
                        } label: {
                            KotoIconLabel("前往系统设置开启通知", icon: .settings, size: KotoDesignTokens.Icon.Size.sm)
                        }
                    }
                } else if model.store.isHubConfigured
                    && model.apnsCoordinator.liveActivitiesEnabled
                    && !model.apnsCoordinator.areLiveActivitiesSupportedBySystem {
                    Button {
                        model.openSystemNotificationSettings()
                    } label: {
                        KotoIconLabel("前往系统设置开启灵动岛", icon: .settings, size: KotoDesignTokens.Icon.Size.sm)
                    }
                }
            } header: {
                Text("权限与状态")
            } footer: {
                Text("锁屏审批通知仅提供「打开审阅」与「拒绝」，批准操作必须解锁进入应用确认；回复完成与失败通知不显示正文内容。未开启权限或 Hub 未配置推送证书时自动降级，不影响端内实时审批与会话同步。")
                    .font(.system(size: 11.5))
            }
        }
        .modifier(SettingsSurface())
        .navigationTitle("推送通知")
    }

    private var diagnostics: some View {
        List {
            Section("连接详情") {
                if let netPath = model.lifecycleController.networkPath {
                    HStack {
                        Text("当前网络")
                        Spacer()
                        Text(netPath.interfaceDisplayLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
                HStack {
                    Text("同步进度")
                    Spacer()
                    Text("已同步至第 \(model.store.lastHubSeq) 条")
                        .font(.system(size: 12.5))
                        .monospacedDigit()
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                HStack {
                    Text("后台连接策略")
                    Spacer()
                    Text("切后台后短时保活 · 回前台或切网自动重连")
                        .font(.system(size: 12))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                if model.store.isHubConfigured {
                    Button {
                        model.lifecycleController.triggerManualReconnect()
                    } label: {
                        KotoIconLabel("立即重连并同步", icon: .sync, size: KotoDesignTokens.Icon.Size.sm)
                    }
                }
            }
            if !model.machinePostureItems.isEmpty {
                Section("设备 (\(model.machinePostureItems.count))") {
                    ForEach(model.machinePostureItems) { machine in
                        HStack {
                            Circle()
                                .fill(machine.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : machine.statusTint)
                                .frame(width: 8, height: 8)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(machine.name)
                                    .font(.system(size: 14, weight: .medium))
                                Text("\(machine.platformArchLabel) · 上限 \(machine.localCeilingLabel)")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            }
                            Spacer()
                            Text(machine.isPanicLocked ? "已紧急停止" : machine.statusLabel)
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(machine.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : machine.statusTint)
                        }
                    }
                }
            }
        }
        .modifier(SettingsSurface())
        .navigationTitle("连接详情")
    }

    private var hubDetail: some View {
        List {
            if let credential = model.store.hubCredential {
                Section {
                    LinkPanel(model: model)
                        .id([model.store.hubCredential?.deviceId, model.store.mindBinding?.bindingId])
                    HStack {
                        setting(.network, URL(string: credential.hubUrl)?.host ?? "Hub")
                        Spacer()
                        ConnectionBadge(label: hubSummary.label, tint: hubSummary.tint)
                    }
                    HStack {
                        connectionValue("Hub 地址", credential.hubUrl)
                        Spacer()
                        Button {
                            UIPasteboard.general.string = credential.hubUrl
                            model.showFeedback("已复制")
                        } label: {
                            KotoIcon(.copy, size: 20)
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("复制地址")
                    }
                    connectionValue("设备 ID", credential.deviceId)
                }
                Section {
                    if let cachedBytes {
                        LabeledContent("消息与附件缓存", value: ByteCountFormatter.string(fromByteCount: Int64(cachedBytes), countStyle: .file))
                        Button("清理消息与附件缓存", role: .destructive) { confirmClearCache = true }
                            .disabled(cachedBytes == 0)
                            .confirmationDialog("清理后，离线时可能无法查看历史消息和附件。草稿和待发消息会保留。", isPresented: $confirmClearCache, titleVisibility: .visible) {
                                Button("清理缓存", role: .destructive) {
                                    Task {
                                        do {
                                            try await model.store.clearCachedContent()
                                            self.cachedBytes = try await model.store.cachedContentBytes()
                                        } catch { model.showFeedback("未能清理缓存，请重试") }
                                    }
                                }
                            }
                    }
                }
                Section {
                    NavigationLink(value: SettingsPage.pairing) { setting(.link, "重新配对") }
                    Button(role: .destructive) { model.isConfirmingUnpair = true } label: {
                        if model.isUnpairingHub {
                            ProgressView("正在解除配对…")
                        } else {
                            setting(.unlink, "解除配对")
                        }
                    }
                } footer: {
                    Text("配对码仅可使用一次。更换 Hub 或重新配对时，请使用新的配对码。")
                }
            }
            NavigationLink("连接详情", value: SettingsPage.diagnostics)
        }
        .contentMargins(.top, 18, for: .scrollContent)
        .listSectionSpacing(24)
        .modifier(SettingsSurface())
        .disabled(model.isChangingHub)
        .navigationBarBackButtonHidden(model.isUnpairingHub)
        .navigationTitle("Hub 连接")
        .task { cachedBytes = try? await model.store.cachedContentBytes() }
        .navigationBarTitleDisplayMode(.inline)
        .alert("解除 Hub 配对", isPresented: $model.isConfirmingUnpair) {
            Button("取消", role: .cancel) {}
            Button("确认解除", role: .destructive) {
                model.unpairHub()
            }
        } message: {
            Text("将断开与 \(model.hubHostLabel) 的连接，删除本机钥匙串中的凭证并清空本地缓存。")
        }
    }

    private func connectionValue(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
            Text(value).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
        }
        .padding(.vertical, 4)
    }

    private var replacement: some View {
        ScrollView {
            if let target = model.pendingReplacement, let current = model.store.hubCredential {
                VStack(spacing: 20) {
                    LabeledContent("当前地址", value: current.hubUrl)
                    LabeledContent("新地址", value: target.hubURL.absoluteString)
                    Text("配对成功后，本机将改用新凭证连接。")
                    Button { model.confirmReplacement() } label: {
                        Text("确认替换并配对").frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .primary, size: .lg))
                    Button("取消", role: .cancel) { model.settingsPath = [.hub] }
                }
            } else {
                KotoIOSPairingFormSection(model: model)
            }
        }
        .contentMargins(19, for: .scrollContent)
        .modifier(SettingsSurface())
        .navigationTitle(model.pendingReplacement == nil ? "重新配对" : "确认更换 Hub")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(model.isEnrollingHub)

        .sheet(isPresented: $model.isQRScannerPresented) {
            KotoIOSQRCodeScannerSheet(
                onScanned: { code in
                    model.handleScannedQRCode(code)
                },
                onCancel: {
                    model.isQRScannerPresented = false
                }
            )
        }
    }

    private var apnsRegistrationTint: Color {
        switch model.apnsCoordinator.registrationStatus {
        case .registered(let apnsEnabledOnHub, _, _):
            return apnsEnabledOnHub ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusAttention
        case .registering:
            return KotoDesignTokens.accentColor
        case .permissionDenied, .degraded:
            return KotoDesignTokens.Colors.statusAttention
        case .unpaired, .disabledByUser, .permissionNotDetermined:
            return KotoDesignTokens.Colors.textSecondary
        }
    }
}

// MARK: - Panic Stop Emergency Kill-Switch Sheet

struct KotoIOSPanicStopSheet: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 8) {
                            KotoIcon(.shieldAlert, size: KotoDesignTokens.Icon.Size.lg, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
                            Text(model.store.isGlobalPanicActive ? "全局紧急停止已激活" : "全局紧急停止")
                                .font(.headline)
                        }

                        Text("触发后立即将所有已连接设备锁回只读、作废全部待审批派发请求，并中断所有由\(model.assistantDisplayName)发起的活跃会话。")
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        if !model.store.isGlobalPanicActive {
                            Picker("停止原因（可选）", selection: $model.globalPanicReason) {
                                ForEach(KotoIOSModel.StopReason.allCases, id: \.self) { reason in
                                    Text(reason.rawValue).tag(reason)
                                }
                            }
                            .pickerStyle(.menu)
                            .disabled(!model.store.isHubConnected || model.isMutatingGlobalPanic)

                            if model.globalPanicReason == .custom {
                                TextField("输入停止原因", text: $model.globalPanicReasonDraft, axis: .vertical)
                                    .lineLimit(1...4)
                                    .disabled(!model.store.isHubConnected || model.isMutatingGlobalPanic)
                            }

                            Button(role: .destructive) {
                                model.triggerGlobalPanicStop()
                            } label: {
                                HStack {
                                    if model.isMutatingGlobalPanic { ProgressView().tint(.white) }
                                    Text("立即触发全局紧急停止")
                                        .fontWeight(.semibold)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(KotoDesignTokens.Colors.statusDanger)
                            .disabled(!model.store.isHubConnected || model.isMutatingGlobalPanic)
                        } else {
                            Button {
                                model.clearGlobalPanicStop()
                            } label: {
                                HStack {
                                    if model.isMutatingGlobalPanic { ProgressView() }
                                    Text("解除全局紧急停止锁定")
                                        .fontWeight(.semibold)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(KotoDesignTokens.accentColor)
                            .disabled(!model.store.isHubConnected || model.isMutatingGlobalPanic)
                        }

                        if let error = model.panicActionErrorMessage, !error.isEmpty {
                            Text(error)
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        }
                    }
                    .padding(.vertical, 6)
                }

                if !model.machinePostureItems.isEmpty {
                    Section("单机紧急停止") {
                        ForEach(model.machinePostureItems) { machine in
                            let isBusy = model.inFlightPanicMachineIds.contains(machine.machineId)
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(machine.name)
                                        .font(.system(size: 14, weight: .semibold))
                                    Text(machine.isPanicLocked ? "已紧急停止" : machine.statusLabel)
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(machine.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textSecondary)
                                }
                                Spacer()
                                if machine.isPanicLocked {
                                    Button("解除锁定") {
                                        model.clearMachinePanicStop(machineId: machine.machineId)
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(!model.store.isHubConnected || isBusy || model.store.isGlobalPanicActive)
                                } else {
                                    Button("紧急停止", role: .destructive) {
                                        model.triggerMachinePanicStop(machineId: machine.machineId)
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(!model.store.isHubConnected || isBusy)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("紧急停止")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    SheetCloseButton()
                }
            }
        }
    }
}

// MARK: - QR Code Scanner Sheet (Proper Camera Permission & Simulator Fallback)

struct KotoIOSQRCodeScannerSheet: View {
    let onScanned: (String) -> Void
    let onCancel: () -> Void

    @State private var authorizationStatus: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var isRequestingPermission: Bool = false

    private var hasCameraHardware: Bool {
        AVCaptureDevice.default(for: .video) != nil
    }

    var body: some View {
        NavigationStack {
            Group {
                if !hasCameraHardware {
                    cameraStatusPlaceholder(
                        icon: .cameraOff,
                        title: "当前设备无可用相机",
                        message: "在 iOS 模拟器或无相机环境中，请返回使用「从剪贴板粘贴」或「手动输入」完成 Hub 配对。",
                        actionTitle: nil,
                        action: nil
                    )
                } else {
                    switch authorizationStatus {
                    case .authorized:
                        KotoIOSCameraQRPreview(onScanned: onScanned)
                            .ignoresSafeArea(edges: .bottom)

                    case .notDetermined:
                        VStack(spacing: 14) {
                            if isRequestingPermission {
                                ProgressView()
                                    .controlSize(.large)
                                Text("正在请求相机权限…")
                                    .font(KotoDesignTokens.Typography.bodyCompact)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            } else {
                                cameraStatusPlaceholder(
                                    icon: .scan,
                                    title: "需要相机权限以扫描二维码",
                                    message: "授权后仅用于识别自建 Hub 签发的 koto://enroll 配对二维码。",
                                    actionTitle: "允许使用相机",
                                    action: {
                                        Task { await requestCameraAccessIfNeeded() }
                                    }
                                )
                            }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(KotoDesignTokens.Colors.canvasBackground)

                    case .denied:
                        cameraStatusPlaceholder(
                            icon: .camera,
                            title: "未开启相机权限",
                            message: "请在系统「设置 → Koto → 相机」中开启权限后再扫码，或返回使用「从剪贴板粘贴」/「手动输入」完成配对。",
                            actionTitle: "前往系统设置开启权限",
                            action: openAppSettings
                        )

                    case .restricted:
                        cameraStatusPlaceholder(
                            icon: .shieldLock,
                            title: "相机访问受系统限制",
                            message: "当前设备受家长控制或设备管理策略限制，无法调用相机。请返回使用「从剪贴板粘贴」或「手动输入」完成配对。",
                            actionTitle: nil,
                            action: nil
                        )

                    @unknown default:
                        cameraStatusPlaceholder(
                            icon: .cameraOff,
                            title: "无法访问相机",
                            message: "请返回使用「从剪贴板粘贴」或「手动输入」完成 Hub 配对。",
                            actionTitle: nil,
                            action: nil
                        )
                    }
                }
            }
            .navigationTitle("扫描配对二维码")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { onCancel() }
                }
            }
            .task {
                await requestCameraAccessIfNeeded()
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
                authorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
            }
        }
    }

    @MainActor
    private func requestCameraAccessIfNeeded() async {
        let current = AVCaptureDevice.authorizationStatus(for: .video)
        authorizationStatus = current
        guard hasCameraHardware, current == .notDetermined, !isRequestingPermission else { return }
        isRequestingPermission = true
        defer { isRequestingPermission = false }
        let granted = await AVCaptureDevice.requestAccess(for: .video)
        authorizationStatus = granted ? .authorized : AVCaptureDevice.authorizationStatus(for: .video)
    }

    private func openAppSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    private func cameraStatusPlaceholder(
        icon: KotoIconName,
        title: String,
        message: String,
        actionTitle: String?,
        action: (() -> Void)?
    ) -> some View {
        VStack(spacing: 14) {
            KotoIcon(icon, size: KotoDesignTokens.Icon.Size.hero, color: KotoDesignTokens.Colors.textTertiary)
            Text(title)
                .font(.headline)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text(message)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(.borderedProminent)
                    .tint(KotoDesignTokens.accentColor)
                    .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }
}

private struct KotoIOSCameraQRPreview: UIViewControllerRepresentable {
    let onScanned: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let vc = QRScannerViewController()
        vc.onScanned = onScanned
        return vc
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {}

    final class QRScannerViewController: UIViewController {
        var onScanned: ((String) -> Void)?
        private let captureSession = AVCaptureSession()
        private var previewLayer: AVCaptureVideoPreviewLayer?
        private let delegateProxy = MetadataDelegateProxy()
        private var hasDelivered = false

        private final class MetadataDelegateProxy: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
            var onCode: (@Sendable (String) -> Void)?

            func metadataOutput(
                _ output: AVCaptureMetadataOutput,
                didOutput metadataObjects: [AVMetadataObject],
                from connection: AVCaptureConnection
            ) {
                guard let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                      let value = readable.stringValue,
                      !value.isEmpty else {
                    return
                }
                onCode?(value)
            }
        }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black

            guard let videoDevice = AVCaptureDevice.default(for: .video),
                  let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
                  captureSession.canAddInput(videoInput) else {
                return
            }
            captureSession.addInput(videoInput)

            let metadataOutput = AVCaptureMetadataOutput()
            guard captureSession.canAddOutput(metadataOutput) else { return }
            captureSession.addOutput(metadataOutput)

            delegateProxy.onCode = { [weak self] value in
                Task { @MainActor [weak self] in
                    self?.handleDetectedCode(value)
                }
            }
            metadataOutput.setMetadataObjectsDelegate(delegateProxy, queue: .main)
            metadataOutput.metadataObjectTypes = [.qr]

            let layer = AVCaptureVideoPreviewLayer(session: captureSession)
            layer.videoGravity = .resizeAspectFill
            layer.frame = view.bounds
            view.layer.addSublayer(layer)
            self.previewLayer = layer
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            previewLayer?.frame = view.bounds
        }

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            let session = captureSession
            DispatchQueue.global(qos: .userInitiated).async {
                if !session.isRunning {
                    session.startRunning()
                }
            }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            let session = captureSession
            DispatchQueue.global(qos: .userInitiated).async {
                if session.isRunning {
                    session.stopRunning()
                }
            }
        }

        private func handleDetectedCode(_ value: String) {
            guard !hasDelivered else { return }
            hasDelivered = true
            let session = captureSession
            DispatchQueue.global(qos: .userInitiated).async {
                session.stopRunning()
            }
            onScanned?(value)
        }
    }
}

private struct HubConnectionDiagram: View {
    let report: HubLinkReport?
    let reachable: Bool
    @Binding var selected: String?
    let machines: [KotoMindMachinePostureItem]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let online = KotoDesignTokens.Colors.statusOnline
    private let border = KotoDesignTokens.Colors.borderSecondary

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            VStack(spacing: 0) {
                HStack(spacing: 6) {
                    KotoIcon(.serverRack, size: 18, color: KotoDesignTokens.accentColor)
                    Text("Hub").font(.subheadline.bold())
                }
                .foregroundStyle(KotoDesignTokens.accentColor)
                .padding(.horizontal, 14).frame(height: 40)
                .background(KotoDesignTokens.Colors.surfaceElevated, in: Capsule())
                .overlay(Capsule().strokeBorder(border))
                beams.frame(height: 64)
                HStack(alignment: .top, spacing: 0) {
                    ForEach(machines, id: \.machineId) { machine in
                        let active = reachable && machine.status == .online
                        let tint = active ? online : KotoDesignTokens.Colors.textTertiary
                        VStack(spacing: 5) {
                            KotoIcon(machine.deviceIcon, size: 20, color: tint)
                                .frame(width: 40, height: 40)
                                .background(KotoDesignTokens.Colors.surfaceElevated, in: Circle())
                                .overlay(Circle().strokeBorder(active ? online : border))
                            Text(machine.name).font(.caption).foregroundStyle(active ? Color.primary : tint)
                            Text(reachable ? machine.statusLabel : "暂时无法访问").font(.caption2).foregroundStyle(tint)
                            Button(linkLatency(report?.machines[machine.machineId])) {
                                selected = machine.machineId
                            }.font(.caption2).buttonStyle(.borderless)
                        }
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                    }
                }
            }
            .containerRelativeFrame(.horizontal) { width, _ in max(width, CGFloat(machines.count) * 96) }
            .padding(.vertical, 16)
        }
        .background(KotoDesignTokens.Colors.fillQuaternary)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var beams: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || !reachable || !machines.contains { $0.status == .online })) { timeline in
            Canvas { context, size in
                let phase = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3) / 3
                let start = CGPoint(x: size.width / 2, y: 0)
                for (index, machine) in machines.enumerated() {
                    let end = CGPoint(x: size.width * (CGFloat(index) + 0.5) / CGFloat(machines.count), y: size.height)
                    var path = Path()
                    path.move(to: start)
                    path.addCurve(to: end, control1: CGPoint(x: start.x, y: 36), control2: CGPoint(x: end.x, y: 28))
                    let active = reachable && machine.status == .online
                    context.stroke(path, with: .color(active ? online.opacity(0.38) : border), lineWidth: 1.5)
                    guard active else { continue }
                    let head = phase * 1.2
                    let beam = reduceMotion ? path : path.trimmedPath(from: max(0, head - 0.2), to: min(1, head))
                    context.stroke(beam, with: .linearGradient(Gradient(colors: [KotoDesignTokens.accentColor, online]),
                        startPoint: start, endPoint: end), style: StrokeStyle(lineWidth: reduceMotion ? 1.5 : 3, lineCap: .round))
                }
            }
        }
        .accessibilityHidden(true)
    }
}


private extension KotoMindGrant {
    var effectiveAccess: String {
        guard enabled else { return "仅上下文" }
        let level = KotoSecurityCeilingPresentation.displayName(for: authorizationLevel)
        guard authorizationLevel == .autoDispatch || authorizationLevel == .approveRequired else { return level }
        return level + " · " + KotoStrategyPolicy.displayName(for: mindMaxRuntimeMode)
    }

    var grantKey: [String] { [machineId, projectId ?? ""] }
}

private func linkDate(_ at: Int) -> Date { Date(timeIntervalSince1970: Double(at) / 1000) }

private func milliseconds(_ ms: Double) -> String {
    ms.formatted(.number.precision(.fractionLength(0...1))) + " 毫秒"
}

private func linkLatency(_ data: LinkDiagnostics?) -> String {
    guard let sample = data?.latest else { return "暂无数据" }
    let stale = Date.now.timeIntervalSince(linkDate(sample.at)) >= 60 || data?.disconnectedAt != nil
    return (stale ? "上次 " : "") + milliseconds(sample.ms)
}

private struct LinkPanel: View {
    let model: KotoIOSModel
    @Environment(\.scenePhase) private var phase
    @State private var local: LinkDiagnostics?
    @State private var report: HubLinkReport?
    @State private var refreshFailed = false
    @State private var selected: String?

    var body: some View {
        let connected = model.store.isHubConnected
        let remote = report
        let machines = model.machinePostureItems
        Group {
            if !connected {
                Text(report == nil ? "Hub 已断开" : "Hub 已断开，显示上次数据")
            } else if refreshFailed {
                Text(report == nil ? "无法读取连接详情，正在重试" : "刷新失败，显示上次数据")
            } else if report == nil {
                Text("正在读取连接详情")
            }
            if !machines.isEmpty {
                HubConnectionDiagram(report: remote, reachable: connected, selected: $selected, machines: machines)
                    .listRowSeparator(.hidden)
            }
            row("本机 → Hub", "local", local)
            ForEach(machines, id: \.machineId) { machine in
                row("Hub → " + machine.name, machine.machineId, remote?.machines[machine.machineId])
            }
            if model.store.mindBinding?.bindingId != nil {
                row("Hub → " + model.assistantDisplayName, "mind", remote?.mind)
            }
            if let local {
                let links = machines.compactMap { remote?.machines[$0.machineId] }
                let data = export(local, links, model.store.mindBinding?.bindingId == nil ? nil : remote?.mind)
                if let data { ShareLink("导出脱敏日志", item: String(decoding: data, as: UTF8.self)) }
            }
        }
        .task(id: "\(phase)-\(connected)-\(model.store.hubCredential?.deviceId ?? "")") {
            guard phase == .active else { return }
            while !Task.isCancelled {
                let sample = await model.store.localLink()
                guard !Task.isCancelled else { return }
                local = sample
                let next = await model.store.remoteLinks()
                guard !Task.isCancelled else { return }
                refreshFailed = next == nil
                if let next { report = next }
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            }
        }
    }

    private func export(_ local: LinkDiagnostics, _ links: [LinkDiagnostics], _ mind: LinkDiagnostics?) -> Data? {
        var report = ["client-hub": local]
        report["hub-assistant"] = mind
        for (index, link) in links.enumerated() {
            report["hub-device-\(index + 1)"] = link
        }
        return try? JSONEncoder().encode(report)
    }

    private func row(_ title: String, _ id: String, _ data: LinkDiagnostics?) -> some View {
        DisclosureGroup(isExpanded: Binding(get: { selected == id }, set: { selected = $0 ? id : nil })) {
            if let data {
                if let request = data.request {
                    LabeledContent("最近请求", value: linkDate(request.at).formatted())
                    LabeledContent("实际往返", value: milliseconds(request.totalMs))
                    if let hub = request.hubMs { LabeledContent("Hub 转发等待", value: milliseconds(hub)) }
                    if let machine = request.machineMs { LabeledContent("设备处理", value: milliseconds(machine)) }
                    if let sample = local?.latest {
                        LabeledContent("本机到 Hub", value: milliseconds(sample.ms) + " · " + linkDate(sample.at).formatted())
                    }
                }
                LinkDetail(data: data)
            } else {
                Text(report != nil ? "暂无数据" : !model.store.isHubConnected ? "Hub 已断开" : refreshFailed ? "读取失败" : "正在读取")
            }
        } label: {
            LabeledContent(title, value: data == nil && report == nil ? "—" : linkLatency(data))
        }.monospacedDigit()
    }
}

private struct LinkDetail: View {
    let data: LinkDiagnostics

    var body: some View {
        let quality: String = switch data.quality {
        case .excellent: "优秀"
        case .good: "良好"
        case .fair: "一般"
        case .poor: "较差"
        case nil: "暂无数据"
        }
        LabeledContent("连接质量", value: data.disconnectedAt == nil ? quality : "已断开")
        if let sample = data.latest { LabeledContent("采样时间", value: linkDate(sample.at).formatted()) }
        if let at = data.lastCommunicationAt { LabeledContent("最后通信", value: linkDate(at).formatted()) }
        if let at = data.connectedAt {
            let until = data.disconnectedAt.map(linkDate) ?? Date.now
            LabeledContent("连接时长", value: Duration.seconds(max(0, until.timeIntervalSince(linkDate(at)))).formatted())
        }
        if let average = data.averageMs, let peak = data.peakMs {
            LabeledContent("近一分钟平均 / 最高", value: milliseconds(average) + " / " + milliseconds(peak))
            Chart(data.samples, id: \.at) { item in
                LineMark(x: .value("时间", linkDate(item.at)), y: .value("毫秒", item.ms))
            }.frame(height: 100)
        }
        LabeledContent("近一分钟超时", value: "\(data.timeouts) 次")
        LabeledContent("近一小时重连", value: "\(data.reconnects1h) 次")
        LabeledContent("近 24 小时中断", value: "\(data.disconnects24h) 次")
        if let event = data.events.last(where: { $0.kind == .disconnected }) {
            LabeledContent("上次中断", value: linkDate(event.at).formatted())
            LabeledContent("中断原因", value: event.reason == .heartbeat_timeout ? "心跳超时" : "未知")
        }
        if let ms = data.events.last(where: { $0.kind == .recovered })?.durationMs {
            LabeledContent("上次恢复用时", value: "\(ms) 毫秒")
        }
    }
}
