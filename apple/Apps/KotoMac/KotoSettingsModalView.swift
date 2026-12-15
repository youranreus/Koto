import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Grok Bot-inspired enlarged centered solid settings modal for KotoMac (Issue #65).
/// - Proportional sizing (~940×730 on wide desktop windows), 216pt left nav without top title.
/// - 52pt sticky right header with strictly center-aligned 32×32 circular ghost `KotoIconButton` controls.
/// - 5-tab IA: 通用 / 助理 / 智能体 / 项目 / Hub 与多机.
/// - 24pt grouped cards, 60pt min-height rows, 16pt inset 1pt dividers, unified shared `KotoDesign` controls.
struct KotoSettingsModalView: View {
    static let minimumWidth: CGFloat = 1000
    @Bindable var model: KotoMacWorkbenchModel

    @State private var savingSecurityCeiling = false
    @State private var expandedModelListHarnessKeys: Set<String> = []
    @State private var expandedNotReadyCliHarnessKeys: Set<String> = []
    @State private var cliPathDraftsByHarnessKey: [String: String] = [:]
    @State private var cliArgsDraftsByHarnessKey: [String: String] = [:]
    @State private var savingCliArgsHarnessKeys: Set<String> = []
    @State private var editingProjectId: String?
    @State private var projectSetupCommandDraft: String = ""
    @State private var confirmingRemoveProjectId: String?
    @FocusState private var isMindApiKeyFocused: Bool
    @FocusState private var isMindSoulFocused: Bool

    var body: some View {
        GeometryReader { proxy in
            let modalWidth = max(Self.minimumWidth, min(1080, proxy.size.width - 48))
            let idealHeight = min(780, max(620, proxy.size.height * 0.72))
            let modalHeight = max(620, min(idealHeight, proxy.size.height - 64))

            ZStack {
                KotoDesignTokens.Colors.modalScrim
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture {
                        model.closeSettings()
                    }

                HStack(spacing: 0) {
                    leftNavigationPane
                        .frame(width: 216)

                    Rectangle()
                        .fill(KotoDesignTokens.Colors.borderSecondary)
                        .frame(width: KotoDesignTokens.hairlineWidth)

                    rightContentPane
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .frame(width: modalWidth, height: modalHeight)
                .background(KotoDesignTokens.Colors.modalBackground)
                .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.modal, style: .continuous))
                .kotoElevation(.modal, cornerRadius: KotoDesignTokens.Radius.modal)
                .overlay(alignment: .bottom) {
                    if let feedback = model.settingsFeedbackMessage {
                        KotoFeedbackToastPill(message: feedback)
                            .padding(.bottom, 18)
                            .transition(.opacity)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .modifier(
            KotoModalEscapeDismissModifier(isActive: model.isSettingsPresented) {
                model.closeSettings()
            }
        )
        .onAppear {
            syncHarnessDraftsFromCatalog()
            syncAssistantSettingsIfNeeded()
        }
        .onChange(of: model.store.harnessCatalog?.updatedAt) { _, _ in
            syncHarnessDraftsFromCatalog()
        }
        .onChange(of: model.selectedSettingsTab) { _, newTab in
            if newTab == .assistant {
                syncAssistantSettingsIfNeeded()
            }
        }
    }

    // MARK: - Left Navigation Sidebar (216pt, No Top Header Title)

    private var leftNavigationPane: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(KotoSettingsTab.allCases) { tab in
                SettingsNavTabButton(
                    tab: tab,
                    isSelected: model.selectedSettingsTab == tab
                ) {
                    model.selectedSettingsTab = tab
                    model.settingsErrorMessage = nil
                }
            }

            Spacer(minLength: 0)
        }
        .padding(12)
        .frame(maxHeight: .infinity, alignment: .topLeading)
        .background(KotoDesignTokens.Colors.modalNavBackground)
    }

    // MARK: - Right Content Pane (Floating 52pt Top Bar + 52pt Top Gradient Fade + Scrollable Content)

    private var rightContentPane: some View {
        ZStack(alignment: .top) {
            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 22) {
                    if let errorMessage = model.settingsErrorMessage {
                        KotoInlineErrorBanner(message: errorMessage) {
                            model.settingsErrorMessage = nil
                        }
                    }

                    Text(model.selectedSettingsTab.title)
                        .font(KotoDesignTokens.Typography.settingsTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    switch model.selectedSettingsTab {
                    case .general:
                        generalTabContent
                    case .assistant:
                        assistantTabContent
                    case .harness:
                        harnessTabContent
                    case .project:
                        projectTabContent
                    case .hub:
                        hubTabContent
                    }
                }
                .padding(.horizontal, 32)
                .padding(.top, 52)
                .padding(.bottom, 32)
            }

            ZStack(alignment: .top) {
                LinearGradient(
                    stops: [
                        .init(color: KotoDesignTokens.Colors.modalBackground, location: 0.0),
                        .init(color: KotoDesignTokens.Colors.modalBackground.opacity(0.92), location: 0.52),
                        .init(color: KotoDesignTokens.Colors.modalBackground.opacity(0.0), location: 1.0),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 52)
                .allowsHitTesting(false)

                rightStickyTopBar
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var rightStickyTopBar: some View {
        HStack(alignment: .center, spacing: 8) {
            Spacer(minLength: 0)

            switch model.selectedSettingsTab {
            case .harness:
                KotoIconButton(
                    .rotateCw,
                    size: .lg,
                    variant: .ghost,
                    shape: .circle,
                    isLoading: model.isRefreshingAllHarnesses,
                    accessibilityLabel: "刷新全部智能体"
                ) {
                    model.refreshAllHarnesses()
                }
                .disabled(model.store.isLocalMachineReadOnly || model.isRefreshingAllHarnesses)
                .help("刷新全部智能体")

            case .assistant:
                if model.store.isHubConnected {
                    KotoIconButton(
                        .rotateCw,
                        size: .lg,
                        variant: .ghost,
                        shape: .circle,
                        isLoading: model.isLoadingMindSettings,
                        accessibilityLabel: "刷新助理配置"
                    ) {
                        model.loadMindSettings(forceSyncDraft: true)
                    }
                    .disabled(model.isLoadingMindSettings)
                    .help("刷新助理配置")
                }

            case .hub:
                if model.store.isHubConfigured {
                    KotoIconButton(
                        .rotateCw,
                        size: .lg,
                        variant: .ghost,
                        shape: .circle,
                        accessibilityLabel: "刷新 Hub 状态"
                    ) {
                        model.reconnectHubFromSettings()
                    }
                    .help("刷新 Hub 与已连接设备状态")
                }

            case .project:
                if !model.store.projects.isEmpty {
                    Button {
                        model.presentRegisterProjectPicker(allowsMultipleSelection: true)
                    } label: {
                        HStack(spacing: 5) {
                            KotoIcon(.folderPlus, size: KotoDesignTokens.Icon.Size.sm)
                            Text("添加项目")
                        }
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .compact))
                    .disabled(model.store.isLocalMachineReadOnly)
                    .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
                }

            case .general:
                EmptyView()
            }

            KotoIconButton(
                .x,
                size: .lg,
                variant: .ghost,
                shape: .circle,
                accessibilityLabel: "关闭设置"
            ) {
                model.closeSettings()
            }
            .help("关闭设置（Esc）")
        }
        .padding(.horizontal, 16)
        .frame(height: 52)
    }

    // MARK: - Tab 1: 通用 (.general)

    private var generalTabContent: some View {
        VStack(alignment: .leading, spacing: 22) {
            settingsSection("本机偏好") {
                KotoSettingsCard {
                    VStack(alignment: .leading, spacing: 0) {
                        settingsRow(
                            title: "默认外部编辑器",
                            subtitle: "与项目信息中的「在编辑器中打开」共享同一偏好"
                        ) {
                            SettingsExternalEditorSelect(
                                selection: model.defaultExternalEditor,
                                editors: model.availableExternalEditors
                            ) { editor in
                                model.setDefaultExternalEditor(editor)
                            }
                            .fixedSize()
                        }

                        settingsInsetDivider

                        settingsRow(title: "网页浏览器", subtitle: "用于打开会话与终端中的网页链接") {
                            KotoBrowserPreference()
                        }

                        settingsInsetDivider

                        settingsRow(
                            title: "初始化引导",
                            subtitle: "重新配置本机智能体或添加项目文件夹"
                        ) {
                            Button("重新打开") {
                                model.reopenOnboardingFromSettings()
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                            .kotoPointerCursor()
                        }
                    }
                }
            }

            settingsSection("本机后台服务") {
                localMachineServiceSettingsCard
            }
        }
        .alert("确认重置本机数据？", isPresented: $model.isResetLocalMachineDataConfirmPresented) {
            Button("取消", role: .cancel) {}
            Button("停止服务并清空数据", role: .destructive) {
                model.resetLocalMachineData()
            }
        } message: {
            Text("该操作将停止本机后台服务并删除 \(model.localMachineSnapshot.userdataDirectoryPath) 中的本地数据库、配置与 Hub 配对凭证，且不可恢复。")
        }
    }

    private var localMachineServiceSettingsCard: some View {
        let snapshot = model.localMachineSnapshot

        return KotoSettingsCard {
            VStack(alignment: .leading, spacing: 0) {
                // Row 1: Enable / Disable Local Machine service
                HStack(alignment: .center, spacing: 16) {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 8) {
                            Text("启用本机后台服务")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                            statusCapsule(
                                text: localMachineStatusBadgeText(snapshot.state),
                                tint: localMachineStatusBadgeColor(snapshot.state)
                            )
                        }
                        Text(localMachineStatusSubtitle(snapshot.state))
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    Spacer(minLength: 12)

                    Toggle(
                        "",
                        isOn: Binding(
                            get: { snapshot.preferenceEnabled },
                            set: { model.setLocalMachineEnabled($0) }
                        )
                    )
                    .toggleStyle(.switch)
                    .controlSize(.regular)
                    .labelsHidden()
                    .disabled(model.isUpdatingLocalMachineService)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(minHeight: 60)

                // Contextual action row
                if snapshot.state.isExternalCLI
                    || snapshot.state == .requiresApproval
                    || (snapshot.state.isLocalMachineAvailable && model.store.isHubConnected) {
                    settingsInsetDivider

                    HStack(spacing: 8) {
                        if snapshot.state.isExternalCLI && snapshot.hasEmbeddedPayload {
                            Button("切换为应用托管") {
                                model.takeOverExternalCLILocalMachine()
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .compact))
                            .disabled(model.isUpdatingLocalMachineService)
                            .kotoPointerCursor(!model.isUpdatingLocalMachineService)
                        }

                        if snapshot.state == .requiresApproval {
                            Button("打开系统设置") {
                                model.openSystemSettingsLoginItems()
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .compact))
                            .kotoPointerCursor()
                        }

                        if snapshot.state.isLocalMachineAvailable && model.store.isHubConnected {
                            Button(model.isEnrollingLocalMachine ? "正在配对本机…" : "配对当前 Hub") {
                                model.enrollLocalMachineWithActiveHub()
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                            .disabled(model.isEnrollingLocalMachine)
                            .kotoPointerCursor(!model.isEnrollingLocalMachine)
                        }

                        Spacer(minLength: 0)

                        Button("刷新状态") {
                            model.refreshLocalMachineServiceStatus()
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .compact))
                        .kotoPointerCursor()
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: 54)
                }

                // Optional CLI symlink row
                if snapshot.hasEmbeddedPayload {
                    settingsInsetDivider

                    settingsRow(
                        title: "命令行工具软链",
                        subtitle: snapshot.cliSymlinkPath,
                        subtitleMonospaced: true
                    ) {
                        Button(snapshot.cliSymlinkInstalled ? "移除软链" : "安装软链") {
                            model.toggleCLISymlink()
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                        .kotoPointerCursor()
                    }
                }

                settingsInsetDivider

                // Menu bar status icon toggle
                settingsRow(
                    title: "菜单栏状态图标",
                    subtitle: "默认关闭，退出 Koto 后本机后台服务仍会在后台运行"
                ) {
                    Toggle(
                        "",
                        isOn: Binding(
                            get: { model.showMenuBarStatusItem },
                            set: { model.setShowMenuBarStatusItem($0) }
                        )
                    )
                    .toggleStyle(.switch)
                    .controlSize(.regular)
                    .labelsHidden()
                }

                settingsInsetDivider

                // Reset local machine data
                settingsRow(
                    title: "重置本机数据",
                    subtitle: "关闭服务或卸载应用默认保留本地数据，仅在此处可手动清空"
                ) {
                    Button("重置数据…") {
                        model.isResetLocalMachineDataConfirmPresented = true
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .dangerSoft, size: .compact))
                    .disabled(model.isUpdatingLocalMachineService)
                    .kotoPointerCursor(!model.isUpdatingLocalMachineService)
                }
            }
        }
    }

    private func localMachineStatusBadgeText(_ state: LocalMachineServiceState) -> String {
        switch state {
        case .appManagedRunning(let version):
            return version.map { "应用内置托管 · v\($0)" } ?? "应用内置托管"
        case .externalCLI(let version, _):
            return version.map { "外部命令行托管 · v\($0)" } ?? "外部命令行托管"
        case .appManagedStarting:
            return "启动中"
        case .requiresApproval:
            return "需系统批准"
        case .needsMoveToApplications:
            return "需移入应用程序"
        case .disabled:
            return "仅远程模式"
        case .unavailableInDevelopmentBuild:
            return "开发回退模式"
        case .draining(let turns):
            return "排空中（\(turns) 回合）"
        case .error:
            return "异常"
        }
    }

    private func localMachineStatusBadgeColor(_ state: LocalMachineServiceState) -> Color {
        switch state {
        case .appManagedRunning, .externalCLI:
            return KotoDesignTokens.Colors.statusOnline
        case .appManagedStarting, .requiresApproval, .needsMoveToApplications, .draining:
            return KotoDesignTokens.Colors.statusAttention
        case .disabled, .unavailableInDevelopmentBuild:
            return KotoDesignTokens.Colors.textTertiary
        case .error:
            return KotoDesignTokens.Colors.statusDanger
        }
    }

    private func localMachineStatusSubtitle(_ state: LocalMachineServiceState) -> String {
        switch state {
        case .appManagedRunning:
            return "由系统后台常驻托管，退出 Koto 后继续保持本机与 iOS、\(model.assistantDisplayName)联通"
        case .externalCLI(_, let path):
            return path.map { "已复用外部运行的命令行服务（\($0)）" } ?? "已复用外部运行的命令行服务"
        case .appManagedStarting:
            return "正在启动本机后台服务，请稍候"
        case .requiresApproval:
            return "请在「系统设置 → 通用 → 登录项与扩展」中允许 Koto 后台运行"
        case .needsMoveToApplications(let path):
            return "请将 Koto 从 \(path) 移入「应用程序」后再启用托管"
        case .disabled:
            return "本机不运行后台服务，仅作为远程客户端访问自建 Hub 上的其他设备"
        case .unavailableInDevelopmentBuild:
            return "当前为开发构建模式，请在终端手动启动本机后台服务或使用正式安装包"
        case .draining:
            return "正在等待活跃会话回合安全收尾，最长 60 秒"
        case .error(let msg):
            return msg
        }
    }

    // MARK: - Tab 2: 助理 (.assistant)

    private var assistantTabContent: some View {
        let settings = model.store.mindSettings
        let canEdit = model.store.isHubConnected && !model.isSavingMindSettings
        let effortOptions = KotoMindSettingsPresentation.reasoningEffortOptions.map {
            KotoSegmentedOption(value: $0.value, label: $0.label)
        }
        let editedProviderKeyStatus = settings.map {
            KotoMindSettingsPresentation.apiKeyStatus(
                forProviderDraft: model.mindSettingsProviderDraft,
                in: $0
            )
        }

        return VStack(alignment: .leading, spacing: 22) {
            if !model.store.isHubConnected && settings == nil {
                KotoSettingsCard {
                    VStack(spacing: 12) {
                        KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.xl, color: KotoDesignTokens.Colors.iconSecondary)
                        Text("连接 Hub 以配置\(model.assistantDisplayName)")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        Text("模型服务商、默认模型、API Key 与人格原则由自建 Hub 统一托管，配对后即可在此编辑")
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 420)
                        Button("前往 Hub 与多机") {
                            model.selectedSettingsTab = .hub
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .md))
                        .kotoPointerCursor()
                        .padding(.top, 4)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 36)
                    .padding(.horizontal, 24)
                }
            } else {
                settingsSection("模型与推理") {
                    KotoSettingsCard {
                        VStack(alignment: .leading, spacing: 0) {
                            // Row 1: Provider (editable KotoTextField + quick provider KotoSelect popover)
                            settingsRow(
                                title: "模型服务商",
                                subtitle: "输入服务商标识或从常用预设快速填入"
                            ) {
                                HStack(spacing: 8) {
                                    KotoTextField(
                                        "例如：anthropic / openai / openrouter",
                                        text: $model.mindSettingsProviderDraft
                                    )
                                    .frame(width: 220)
                                    .disabled(!canEdit)

                                    SettingsProviderPresetSelect(
                                        selectedProvider: model.mindSettingsProviderDraft,
                                        providers: KotoMindSettingsPresentation.commonProviders
                                    ) { provider in
                                        model.mindSettingsProviderDraft = provider
                                    }
                                    .fixedSize()
                                    .disabled(!canEdit)
                                }
                            }

                            settingsInsetDivider

                            // Row 2: Model
                            settingsRow(
                                title: "模型",
                                subtitle: "指定\(model.assistantDisplayName)对话与规划使用的模型名称"
                            ) {
                                KotoTextField(
                                    "例如：claude-sonnet-4-6 / gpt-5.4",
                                    text: $model.mindSettingsModelDraft,
                                    monospaced: true
                                )
                                .frame(width: 306)
                                .disabled(!canEdit)
                            }

                            settingsInsetDivider

                            // Row 3: Reasoning Effort
                            settingsRow(
                                title: "思考深度",
                                subtitle: "平衡回答速度与复杂任务规划深度"
                            ) {
                                KotoSegmentedControl(
                                    selection: $model.mindSettingsEffortDraft,
                                    options: effortOptions,
                                    size: .md
                                )
                                .disabled(!canEdit)
                            }

                            settingsInsetDivider

                            // Row 4: API Key
                            settingsRow(
                                title: "API Key",
                                subtitle: editedProviderKeyStatus?.summaryText ?? "留空保持当前配置不变，输入新 Key 即覆盖",
                                subtitleColor: editedProviderKeyStatus?.configured == true
                                    ? KotoDesignTokens.Colors.statusOnline
                                    : KotoDesignTokens.Colors.textSecondary,
                                subtitleMonospaced: editedProviderKeyStatus != nil
                            ) {
                                HStack(spacing: 8) {
                                    SecureField("输入新 API Key 覆盖", text: $model.mindSettingsApiKeyDraft)
                                        .focused($isMindApiKeyFocused)
                                        .kotoInputFieldStyle(isFocused: isMindApiKeyFocused, monospaced: true)
                                        .frame(width: editedProviderKeyStatus?.configured == true ? 236 : 306)
                                        .disabled(!canEdit)

                                    if editedProviderKeyStatus?.configured == true {
                                        Button("清除") {
                                            model.clearMindApiKey()
                                        }
                                        .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                                        .disabled(!canEdit)
                                        .kotoPointerCursor(canEdit)
                                    }
                                }
                            }
                        }
                    }
                }

                settingsSection("人格与长期原则") {
                    KotoSettingsCard {
                        VStack(alignment: .leading, spacing: 14) {
                            Text("定义\(model.assistantDisplayName)的沟通风格、工作习惯与跨设备协作原则")
                                .font(.system(size: 13))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                            let editorShape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            TextEditor(text: $model.mindSettingsSoulDraft)
                                .focused($isMindSoulFocused)
                                .font(KotoDesignTokens.Typography.monoCode)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .scrollContentBackground(.hidden)
                                .padding(10)
                                .frame(minHeight: 180)
                                .background(editorShape.fill(KotoDesignTokens.Colors.canvasBackground))
                                .overlay(
                                    editorShape.strokeBorder(
                                        isMindSoulFocused
                                            ? KotoDesignTokens.Colors.borderPrimary
                                            : KotoDesignTokens.Colors.borderSecondary,
                                        lineWidth: KotoDesignTokens.hairlineWidth
                                    )
                                )
                                .disabled(!canEdit)

                            if let errorMessage = model.mindSettingsErrorMessage {
                                Text(errorMessage)
                                    .font(.system(size: 13))
                                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                            } else if let feedback = model.mindSettingsFeedbackMessage {
                                Text(feedback)
                                    .font(.system(size: 13))
                                    .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                            }

                            HStack(spacing: 10) {
                                if !model.store.isHubConnected {
                                    Text("当前 Hub 离线，连接后可保存修改")
                                        .font(.system(size: 13))
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                }

                                Spacer(minLength: 0)

                                if let settings {
                                    Button("还原") {
                                        model.applyMindSettingsToDrafts(settings)
                                    }
                                    .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .md))
                                    .disabled(!canEdit || !model.hasUnsavedMindSettingsChanges)
                                    .kotoPointerCursor(canEdit && model.hasUnsavedMindSettingsChanges)
                                }

                                Button(model.isSavingMindSettings ? "保存中…" : "保存配置") {
                                    model.saveMindSettings()
                                }
                                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .md))
                                .disabled(!canEdit || !model.hasUnsavedMindSettingsChanges)
                                .kotoPointerCursor(canEdit && model.hasUnsavedMindSettingsChanges)
                            }
                        }
                        .padding(16)
                    }
                }
            }
        }
    }

    // MARK: - Tab 3: 智能体 (.harness) — T3-Style Per-Provider Configuration in Grok Cards

    private var harnessTabContent: some View {
        VStack(alignment: .leading, spacing: 22) {
            ForEach(model.orderedHarnessEntries, id: \.kotoStableKey) { entry in
                harnessCard(entry)
            }
        }
    }

    private func harnessCard(_ entry: KotoHarnessCatalogEntry) -> some View {
        let key = KotoHarnessSettingsPresentation.key(for: entry.harnessId)
        let isProbing = model.isProbingHarness(entry.harnessId)
        let isUpdating = model.isUpdatingHarnessConfig(entry.harnessId) || savingCliArgsHarnessKeys.contains(key)
        let probeInfo = KotoHarnessProbePresentation.make(
            harnessId: entry.harnessId,
            status: entry.status,
            installHint: entry.installHint,
            isProbing: isProbing
        )
        let isModelListExpanded = expandedModelListHarnessKeys.contains(key)
        let isNotReadyCliExpanded = expandedNotReadyCliHarnessKeys.contains(key)
        let isToggleEnabled = Binding(
            get: { entry.enabled },
            set: { newValue in
                model.setHarnessEnabled(entry.harnessId, enabled: newValue)
            }
        )
        let isControlDisabled = model.store.isLocalMachineReadOnly || !entry.enabled || isUpdating

        return KotoSettingsCard {
            VStack(alignment: .leading, spacing: 0) {
                // Header row: 30pt icon box + name (14pt semibold) + status pill + refresh KotoIconButton + regular switch
                HStack(alignment: .center, spacing: 12) {
                    KotoHarnessIconBox(harnessId: entry.harnessId, size: 30, iconSize: 17)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 8) {
                            Text(entry.displayName)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                            KotoHarnessProbeStatusPill(
                                presentation: probeInfo,
                                isProbing: isProbing
                            )
                        }

                        Text(harnessSubtitleLine(for: entry))
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 12)

                    KotoIconButton(
                        .rotateCw,
                        size: .lg,
                        variant: .ghost,
                        shape: .circle,
                        isLoading: isProbing,
                        accessibilityLabel: "刷新 \(entry.displayName) 状态"
                    ) {
                        model.refreshSingleHarness(entry.harnessId)
                    }
                    .disabled(model.store.isLocalMachineReadOnly || isProbing)
                    .help("刷新 \(entry.displayName) 状态")

                    Toggle("", isOn: isToggleEnabled)
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.regular)
                        .disabled(model.store.isLocalMachineReadOnly || isUpdating)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(minHeight: 60)

                if entry.status == .ready {
                    settingsInsetDivider
                    harnessModelRow(entry, isDisabled: isControlDisabled)

                    settingsInsetDivider
                    harnessThinkingRow(entry, isDisabled: isControlDisabled)

                    settingsInsetDivider
                    harnessCliPathRow(entry, key: key, isDisabled: model.store.isLocalMachineReadOnly || isUpdating || isProbing)

                    settingsInsetDivider
                    harnessCliArgsRow(entry, key: key, isDisabled: model.store.isLocalMachineReadOnly || isUpdating || isProbing)

                    if !entry.models.isEmpty {
                        settingsInsetDivider
                        harnessModelsDisclosureRow(entry, key: key, isExpanded: isModelListExpanded)
                    }
                } else {
                    if probeInfo.showsCommandHelper, let command = probeInfo.recommendedCommand {
                        settingsInsetDivider
                        KotoHarnessCommandHelperBar(
                            command: command,
                            copyActionTitle: probeInfo.helperActionTitle,
                            onCopy: { model.copyCommandToPasteboard(command) },
                            onOpenTerminal: { model.openCommandInTerminal(command) }
                        )
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                    }

                    settingsInsetDivider
                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) {
                            if isNotReadyCliExpanded {
                                expandedNotReadyCliHarnessKeys.remove(key)
                            } else {
                                expandedNotReadyCliHarnessKeys.insert(key)
                                if cliPathDraftsByHarnessKey[key] == nil {
                                    cliPathDraftsByHarnessKey[key] = entry.cliPath ?? ""
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 8) {
                            KotoIcon(
                                isNotReadyCliExpanded ? .chevronDown : .chevronRight,
                                size: KotoDesignTokens.Icon.Size.xs,
                                color: KotoDesignTokens.Colors.iconSecondary
                            )
                            Text("高级：自定义 CLI 路径")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            Spacer(minLength: 8)
                            Text(entry.cliPath ?? entry.resolvedCliPath ?? "自动查找 PATH")
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        .padding(.horizontal, 16)
                        .frame(minHeight: 48)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()

                    if isNotReadyCliExpanded {
                        settingsInsetDivider
                        harnessCliPathRow(entry, key: key, isDisabled: model.store.isLocalMachineReadOnly || isUpdating || isProbing)
                    }
                }
            }
        }
    }

    private func harnessModelRow(_ entry: KotoHarnessCatalogEntry, isDisabled: Bool) -> some View {
        let effectiveId = KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)
        let modelIds = entry.models.map(\.id)
        let selectionBinding = Binding<String>(
            get: { effectiveId ?? "" },
            set: { newModelId in
                guard !newModelId.isEmpty, newModelId != effectiveId else { return }
                model.setHarnessDefaultModel(entry: entry, modelId: newModelId)
            }
        )

        return settingsRow(
            title: "默认模型",
            subtitle: entry.models.isEmpty
                ? "当前暂无可用模型"
                : "新建会话时优先选用，共 \(entry.models.count) 个可用模型"
        ) {
            KotoSelect(
                selection: selectionBinding,
                options: modelIds,
                label: { modelId in
                    entry.models.first(where: { $0.id == modelId })?.name ?? modelId
                },
                placeholder: "暂无可用模型",
                popoverMinWidth: 220,
                alignment: .trailing
            )
            .fixedSize()
            .disabled(isDisabled || entry.models.isEmpty)
        }
    }

    private func harnessThinkingRow(_ entry: KotoHarnessCatalogEntry, isDisabled: Bool) -> some View {
        let levels = KotoHarnessModelSelectionPolicy.supportedThinkingLevels(for: entry)
        let effectiveLevel = KotoHarnessModelSelectionPolicy.effectiveThinkingLevel(for: entry)
        let levelValues = levels.map(\.value)
        let selectionBinding = Binding<String>(
            get: { effectiveLevel ?? "" },
            set: { newLevel in
                guard !newLevel.isEmpty, newLevel != effectiveLevel else { return }
                model.setHarnessDefaultThinkingLevel(entry.harnessId, thinkingLevel: newLevel)
            }
        )

        return settingsRow(
            title: "默认思考深度",
            subtitle: levels.isEmpty
                ? "当前所选模型不提供思考深度档位"
                : "随所选模型自动匹配支持的档位"
        ) {
            KotoSelect(
                selection: selectionBinding,
                options: levelValues,
                label: { value in
                    levels.first(where: { $0.value == value })?.label ?? value
                },
                placeholder: "不支持",
                popoverMinWidth: 160,
                alignment: .trailing
            )
            .fixedSize()
            .disabled(isDisabled || levels.isEmpty)
        }
    }

    private func harnessCliPathRow(_ entry: KotoHarnessCatalogEntry, key: String, isDisabled: Bool) -> some View {
        let binding = Binding(
            get: { cliPathDraftsByHarnessKey[key] ?? entry.cliPath ?? "" },
            set: { cliPathDraftsByHarnessKey[key] = $0 }
        )

        return settingsRow(
            title: "CLI 路径",
            subtitle: entry.resolvedCliPath ?? "留空按本机 PATH 自动查找",
            subtitleMonospaced: entry.resolvedCliPath != nil
        ) {
            HStack(spacing: 8) {
                KotoTextField(
                    entry.resolvedCliPath ?? "自动查找 PATH",
                    text: binding,
                    monospaced: true
                ) {
                    Task {
                        _ = await model.saveHarnessCliPath(entry.harnessId, cliPath: binding.wrappedValue)
                    }
                }
                .frame(width: 180)
                .disabled(isDisabled)

                Button("保存") {
                    Task {
                        _ = await model.saveHarnessCliPath(entry.harnessId, cliPath: binding.wrappedValue)
                    }
                }
                .fixedSize(horizontal: true, vertical: false)
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .compact))
                .disabled(isDisabled)
                .kotoPointerCursor(!isDisabled)

                if let existingPath = entry.cliPath, !existingPath.isEmpty {
                    Button("清除") {
                        Task {
                            let ok = await model.saveHarnessCliPath(entry.harnessId, cliPath: "")
                            if ok {
                                cliPathDraftsByHarnessKey[key] = ""
                            }
                        }
                    }
                    .fixedSize(horizontal: true, vertical: false)
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .compact))
                    .disabled(isDisabled)
                    .kotoPointerCursor(!isDisabled)
                }
            }
        }
    }

    private func harnessCliArgsRow(_ entry: KotoHarnessCatalogEntry, key: String, isDisabled: Bool) -> some View {
        let currentJoined = (entry.cliArgs ?? []).joined(separator: " ")
        let binding = Binding(
            get: { cliArgsDraftsByHarnessKey[key] ?? currentJoined },
            set: { cliArgsDraftsByHarnessKey[key] = $0 }
        )

        return settingsRow(
            title: "启动参数",
            subtitle: "附加给该智能体 CLI 的额外参数，以空格分隔"
        ) {
            HStack(spacing: 8) {
                KotoTextField(
                    "留空使用默认参数",
                    text: binding,
                    monospaced: true
                ) {
                    Task {
                        await saveHarnessCliArgs(entry, key: key, rawInput: binding.wrappedValue)
                    }
                }
                .frame(width: 180)
                .disabled(isDisabled)

                Button("保存") {
                    Task {
                        await saveHarnessCliArgs(entry, key: key, rawInput: binding.wrappedValue)
                    }
                }
                .fixedSize(horizontal: true, vertical: false)
                .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                .disabled(isDisabled)
                .kotoPointerCursor(!isDisabled)

                if !(entry.cliArgs ?? []).isEmpty {
                    Button("清除") {
                        Task {
                            await saveHarnessCliArgs(entry, key: key, rawInput: "")
                        }
                    }
                    .fixedSize(horizontal: true, vertical: false)
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .compact))
                    .disabled(isDisabled)
                    .kotoPointerCursor(!isDisabled)
                }
            }
        }
    }

    private func harnessModelsDisclosureRow(
        _ entry: KotoHarnessCatalogEntry,
        key: String,
        isExpanded: Bool
    ) -> some View {
        let effectiveModelId = KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)

        return VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    if isExpanded {
                        expandedModelListHarnessKeys.remove(key)
                    } else {
                        expandedModelListHarnessKeys.insert(key)
                    }
                }
            } label: {
                HStack(spacing: 8) {
                    KotoIcon(
                        isExpanded ? .chevronDown : .chevronRight,
                        size: KotoDesignTokens.Icon.Size.xs,
                        color: KotoDesignTokens.Colors.iconSecondary
                    )
                    Text("可用模型列表")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    Spacer(minLength: 8)

                    Text("\(entry.models.count) 个（只读）")
                        .font(.system(size: 13))
                        .monospacedDigit()
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                .padding(.horizontal, 16)
                .frame(minHeight: 54)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()

            if isExpanded {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(entry.models, id: \.id) { modelInfo in
                        let isDefault = modelInfo.id == effectiveModelId
                        HStack(spacing: 8) {
                            Text(modelInfo.name)
                                .font(.system(size: 13, weight: isDefault ? .semibold : .regular))
                                .foregroundStyle(
                                    isDefault
                                        ? KotoDesignTokens.accentColor
                                        : KotoDesignTokens.Colors.textPrimary
                                )
                                .lineLimit(1)

                            if isDefault {
                                statusCapsule(text: "默认", tint: KotoDesignTokens.accentColor)
                            }

                            Spacer(minLength: 8)

                            if !modelInfo.supportedThinkingLevels.isEmpty {
                                Text(modelInfo.supportedThinkingLevels.map(\.label).joined(separator: " / "))
                                    .font(KotoDesignTokens.Typography.monoCaption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    .lineLimit(1)
                            } else {
                                Text("无思考档位")
                                    .font(KotoDesignTokens.Typography.caption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.canvasBackground)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderTertiary, lineWidth: KotoDesignTokens.hairlineWidth)
                        )
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 14)
            }
        }
    }

    private func harnessSubtitleLine(for entry: KotoHarnessCatalogEntry) -> String {
        var parts: [String] = []
        if let version = entry.version, !version.isEmpty {
            parts.append(version)
        }
        if let msg = entry.statusMessage, !msg.isEmpty {
            parts.append(msg)
        } else if entry.status == .ready {
            parts.append("\(entry.models.count) 个可用模型")
        }
        if let probedAt = entry.probedAt, !probedAt.isEmpty {
            parts.append(KotoRelativeTimeFormatter.format(isoTimestamp: probedAt))
        }
        return parts.isEmpty ? "等待配置" : parts.joined(separator: " · ")
    }

    private func saveHarnessCliArgs(_ entry: KotoHarnessCatalogEntry, key: String, rawInput: String) async {
        guard !model.store.isLocalMachineReadOnly else {
            model.settingsErrorMessage = "本机后台服务离线，无法保存启动参数"
            return
        }
        guard !savingCliArgsHarnessKeys.contains(key) else { return }
        savingCliArgsHarnessKeys.insert(key)
        model.settingsErrorMessage = nil
        defer { savingCliArgsHarnessKeys.remove(key) }

        let parsedArgs = rawInput
            .split(whereSeparator: { $0.isWhitespace })
            .map(String.init)
        do {
            let patch = KotoHarnessConfigPatch(harnessId: entry.harnessId, cliArgs: parsedArgs)
            _ = try await model.store.updateMachineConfig(harnesses: [patch])
            _ = try? await model.store.refreshHarnessCatalog(harnessIds: [entry.harnessId])
            cliArgsDraftsByHarnessKey[key] = parsedArgs.joined(separator: " ")
            model.showSettingsFeedback(
                parsedArgs.isEmpty
                    ? "已清除 \(entry.displayName) 启动参数"
                    : "已保存 \(entry.displayName) 启动参数"
            )
        } catch {
            model.settingsErrorMessage = "保存启动参数失败"
        }
    }

    // MARK: - Tab 4: 项目 (.project)

    private var projectTabContent: some View {
        VStack(alignment: .leading, spacing: 22) {
            if model.store.projects.isEmpty {
                KotoSettingsCard {
                    VStack(spacing: 12) {
                        KotoIcon(.folderPlus, size: KotoDesignTokens.Icon.Size.xl, color: KotoDesignTokens.Colors.iconSecondary)
                        Text("尚未添加任何项目")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        Text("Koto 仅管理你主动添加的项目，不会自动扫描磁盘")
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .multilineTextAlignment(.center)
                        Button("添加项目文件夹…") {
                            model.presentRegisterProjectPicker(allowsMultipleSelection: true)
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .md))
                        .disabled(model.store.isLocalMachineReadOnly)
                        .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
                        .padding(.top, 4)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 36)
                    .padding(.horizontal, 24)
                }
            } else {
                ForEach(model.store.projects, id: \.projectId) { project in
                    projectCard(project)
                }
            }
        }
    }

    private func projectCard(_ project: KotoProject) -> some View {
        let isEditing = editingProjectId == project.projectId
        let isConfirmingRemove = confirmingRemoveProjectId == project.projectId
        let isBusy = model.inFlightProjectMutationIds.contains(project.projectId)

        let isProjectWritable = model.store.isProjectWritable(project.projectId)
        let projectMachine = model.store.machinesById[project.machineId]
        let isRemoteProject = !model.store.isLocalMachine(project.machineId) && model.isMultiMachineActive

        return KotoSettingsCard {
            VStack(alignment: .leading, spacing: 0) {
                // Header row
                HStack(alignment: .center, spacing: 12) {
                    KotoProjectMonogram(
                        projectKey: project.projectId,
                        projectName: project.name,
                        size: 30
                    )

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 8) {
                            Text(project.name)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)

                            if isRemoteProject {
                                let badge = KotoHubConnectionPresentation.machineStatusBadge(
                                    for: model.store.isHubConnected ? (projectMachine?.status ?? .offline) : .offline
                                )
                                HStack(spacing: 4) {
                                    Circle()
                                        .fill(badge.tint)
                                        .frame(width: 5.5, height: 5.5)
                                    Text(projectMachine?.name ?? project.machineId)
                                        .font(KotoDesignTokens.Typography.caption)
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(KotoDesignTokens.Colors.fillSecondary))
                            }

                            if let branch = project.defaultBranch, !branch.isEmpty {
                                Text(branch)
                                    .font(KotoDesignTokens.Typography.monoCaption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 2)
                                    .background(Capsule().fill(KotoDesignTokens.Colors.fillSecondary))
                            }
                        }

                        Text(project.rootPath)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }

                    Spacer(minLength: 12)

                    if isConfirmingRemove {
                        HStack(spacing: 8) {
                            Button("取消") {
                                confirmingRemoveProjectId = nil
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .compact))
                            .kotoPointerCursor()

                            Button("确认移除") {
                                confirmingRemoveProjectId = nil
                                if editingProjectId == project.projectId {
                                    editingProjectId = nil
                                }
                                model.removeRegisteredProject(projectId: project.projectId)
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .danger, size: .compact))
                            .disabled(!isProjectWritable || isBusy)
                            .kotoPointerCursor(isProjectWritable && !isBusy)
                        }
                    } else {
                        HStack(spacing: 8) {
                            Button(isEditing ? "收起" : "初始化脚本") {
                                withAnimation(.easeInOut(duration: 0.16)) {
                                    if isEditing {
                                        editingProjectId = nil
                                    } else {
                                        editingProjectId = project.projectId
                                        projectSetupCommandDraft = project.worktreeSetupCommand ?? ""
                                        confirmingRemoveProjectId = nil
                                    }
                                }
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                            .kotoPointerCursor()

                            KotoIconButton(
                                .trash,
                                size: .lg,
                                variant: .ghost,
                                shape: .circle,
                                accessibilityLabel: "移除项目"
                            ) {
                                confirmingRemoveProjectId = project.projectId
                            }
                            .disabled(!isProjectWritable || isBusy)
                            .help("移除项目（仅从列表移除，不删除本地文件）")
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(minHeight: 60)

                if isEditing {
                    settingsInsetDivider
                    VStack(alignment: .leading, spacing: 10) {
                        Text("新建受管 Worktree 后自动执行的初始化脚本，留空则清除")
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        HStack(spacing: 8) {
                            KotoTextField(
                                "例如：pnpm install --frozen-lockfile",
                                text: $projectSetupCommandDraft,
                                monospaced: true
                            ) {
                                saveProjectCommand(projectId: project.projectId)
                            }
                            .disabled(!isProjectWritable || isBusy)

                            Button("保存") {
                                saveProjectCommand(projectId: project.projectId)
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .compact))
                            .disabled(!isProjectWritable || isBusy)
                            .kotoPointerCursor(isProjectWritable && !isBusy)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                } else if let setupCmd = project.worktreeSetupCommand, !setupCmd.isEmpty {
                    settingsInsetDivider
                    settingsRow(
                        title: "Worktree 初始化脚本",
                        subtitle: setupCmd,
                        subtitleMonospaced: true
                    ) {
                        EmptyView()
                    }
                }

                settingsInsetDivider
                projectPolicySection(project: project, machine: projectMachine)
            }
        }
    }

    private func projectPolicySection(
        project: KotoProject,
        machine: KotoMachineState?
    ) -> some View {
        let isPanicLocked = model.store.isMachinePanicLocked(project.machineId)
        let isPolicyBusy = model.inFlightPolicyProjectIds.contains(project.projectId)
        let canMutate = model.store.canMutatePolicy(forMachineId: project.machineId) && !isPanicLocked && !isPolicyBusy

        let machineEffectiveAuth: KotoAuthorizationLevel = machine.map {
            KotoDispatchPolicyPresentation.effectiveMachineAuthorizationLevel(for: $0, isPanicLocked: isPanicLocked)
        } ?? .readOnly
        let allowedProjectAuths = KotoDispatchPolicyPresentation.allowedAuthorizationLevels(ceiling: machineEffectiveAuth)
        let effectiveProjectAuth = KotoDispatchPolicyPresentation.effectiveProjectAuthorizationLevel(
            project: project,
            machine: machine,
            isPanicLocked: isPanicLocked
        )

        let machineEffectiveMindMode: KotoRuntimeMode = machine.map {
            KotoDispatchPolicyPresentation.effectiveMachineMindMaxRuntimeMode(for: $0)
        } ?? .approvalRequired
        let mindModeCeiling = project.maxRuntimeMode.map {
            KotoStrategyPolicy.clamped(machineEffectiveMindMode, ceiling: $0)
        } ?? machineEffectiveMindMode
        let allowedMindModes = KotoDispatchPolicyPresentation.allowedRuntimeModes(ceiling: mindModeCeiling)
        let effectiveProjectMindMode = KotoDispatchPolicyPresentation.effectiveProjectMindMaxRuntimeMode(
            project: project,
            machine: machine
        )

        let mainWorkspaceBinding = Binding<Bool>(
            get: { project.allowMainWorkspaceDispatch == true },
            set: { newValue in
                model.updateProjectAuthorizationPolicy(
                    projectId: project.projectId,
                    allowMainWorkspaceDispatch: newValue
                )
            }
        )

        let policySubtitle: String = {
            if isPanicLocked { return "当前设备已紧急停止，派发策略已锁定" }
            if !model.store.canMutatePolicy(forMachineId: project.machineId) { return "所属设备当前离线，策略暂为只读" }
            return "受所属设备授权上限约束"
        }()

        return VStack(alignment: .leading, spacing: 0) {
            settingsRow(
                title: "\(model.assistantDisplayName)跨设备授权",
                subtitle: policySubtitle
            ) {
                HStack(spacing: 8) {
                    if isPolicyBusy {
                        ProgressView()
                            .controlSize(.small)
                    }

                    KotoSelect(
                        selection: Binding<SettingsAuthLevelOption>(
                            get: { SettingsAuthLevelOption(effectiveProjectAuth) },
                            set: { option in
                                guard option.level != effectiveProjectAuth else { return }
                                model.updateProjectAuthorizationPolicy(
                                    projectId: project.projectId,
                                    authorizationLevel: option.level
                                )
                            }
                        ),
                        options: allowedProjectAuths.map(SettingsAuthLevelOption.init),
                        label: { KotoDispatchPolicyPresentation.shortLabel(for: $0.level) },
                        popoverMinWidth: 180,
                        alignment: .trailing
                    )
                    .fixedSize()
                    .disabled(!canMutate)

                    KotoSelect(
                        selection: Binding<SettingsRuntimeModeOption>(
                            get: { SettingsRuntimeModeOption(effectiveProjectMindMode) },
                            set: { option in
                                guard option.mode != effectiveProjectMindMode else { return }
                                model.updateProjectAuthorizationPolicy(
                                    projectId: project.projectId,
                                    mindMaxRuntimeMode: option.mode
                                )
                            }
                        ),
                        options: allowedMindModes.map(SettingsRuntimeModeOption.init),
                        label: { KotoStrategyPolicy.displayName(for: $0.mode) },
                        popoverMinWidth: 180,
                        alignment: .trailing
                    )
                    .fixedSize()
                    .disabled(!canMutate)
                }
            }

            settingsInsetDivider

            settingsRow(
                title: "主工作区直写",
                subtitle: "关闭时自动派发默认在受管 Worktree 中执行，开启后允许直接在主工作区修改"
            ) {
                Toggle("", isOn: mainWorkspaceBinding)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.regular)
                    .disabled(!canMutate)
            }
        }
    }

    private func saveProjectCommand(projectId: String) {
        let draft = projectSetupCommandDraft
        Task {
            let ok = await model.updateProjectWorktreeSetupCommand(
                projectId: projectId,
                command: draft
            )
            if ok && editingProjectId == projectId {
                editingProjectId = nil
            }
        }
    }

    // MARK: - Tab 5: Hub 与多机 (.hub)

    private var hubTabContent: some View {
        VStack(alignment: .leading, spacing: 22) {
            if model.store.isHubConfigured {
                hubPairedStatusCard
                hubConnectedMachinesSection
                hubIssueMachineEnrollSection
            } else {
                hubUnpairedEnrollSection
            }

            localSecurityCeilingSection
        }
    }

    private var hubUnpairedEnrollSection: some View {
        let modeOptions = HubPairingInputMode.allCases.map {
            KotoSegmentedOption(value: $0, label: $0.label)
        }
        let modeBinding = Binding<HubPairingInputMode>(
            get: { model.hubPairingMode },
            set: { newMode in
                model.hubPairingMode = newMode
                model.settingsErrorMessage = nil
            }
        )

        return settingsSection("连接自建 Koto Hub") {
            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    // Header row + mode segmented control
                    HStack(alignment: .center, spacing: 12) {
                        KotoIcon(.network, size: KotoDesignTokens.Icon.Size.base, color: KotoDesignTokens.accentColor)
                            .frame(width: 34, height: 34)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.accentColor.opacity(0.12))
                            )

                        VStack(alignment: .leading, spacing: 3) {
                            Text("尚未配对 Hub")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("在自建服务器签发一次性配对链接或配对码后，即可连接多台设备与\(model.assistantDisplayName)")
                                .font(.system(size: 13))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        Spacer(minLength: 12)

                        KotoSegmentedControl(
                            selection: modeBinding,
                            options: modeOptions,
                            size: .md
                        )
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .frame(minHeight: 68)

                    settingsInsetDivider

                    VStack(alignment: .leading, spacing: 14) {
                        if model.hubPairingMode == .uri {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("配对链接")
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                KotoTextField(
                                    "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=...&role=client",
                                    text: $model.hubEnrollURIInput,
                                    monospaced: true
                                ) {
                                    model.enrollHubFromSettings()
                                }
                            }
                        } else {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Hub 地址")
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                KotoTextField(
                                    "https://hub.example.com",
                                    text: $model.hubManualURLInput,
                                    monospaced: true
                                )
                            }

                            VStack(alignment: .leading, spacing: 6) {
                                Text("一次性客户端配对码")
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                KotoTextField(
                                    "粘贴 10 分钟内有效的一次性配对码",
                                    text: $model.hubManualCodeInput,
                                    monospaced: true
                                ) {
                                    model.enrollHubFromSettings()
                                }
                            }
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            Text("本设备名称")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            KotoTextField("MacBook Pro", text: $model.hubDeviceNameInput)
                        }

                        HStack(spacing: 12) {
                            Button {
                                model.enrollHubFromSettings()
                            } label: {
                                HStack(spacing: 6) {
                                    if model.isEnrollingHub {
                                        ProgressView()
                                            .controlSize(.mini)
                                            .tint(KotoDesignTokens.Colors.textOnPrimary)
                                    }
                                    Text(model.isEnrollingHub ? "正在配对…" : "配对并连接 Hub")
                                }
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .md))
                            .disabled(model.isEnrollingHub)
                            .kotoPointerCursor(!model.isEnrollingHub)

                            Text("凭证仅保存于本机钥匙串，不经 iCloud 同步")
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        .padding(.top, 2)
                    }
                    .padding(16)
                }
            }
        }
    }

    private var hubPairedStatusCard: some View {
        let summary = KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)
        let credential = model.store.hubCredential

        return settingsSection("Hub 连接状态") {
            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .center, spacing: 12) {
                        Circle()
                            .fill(summary.tint)
                            .frame(width: 9, height: 9)

                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 8) {
                                Text("自建 Hub")
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                                statusCapsule(text: summary.label, tint: summary.tint)
                            }

                            Text(credential?.hubUrl ?? summary.detail ?? "—")
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.middle)

                            if let detail = summary.detail, detail != credential?.hubUrl {
                                Text(detail)
                                    .font(.system(size: 13))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    .lineLimit(2)
                            }
                        }

                        Spacer(minLength: 12)

                        if !summary.isConnected {
                            Button("重连") {
                                model.reconnectHubFromSettings()
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                            .kotoPointerCursor()
                        }

                        Button("解除配对") {
                            model.isConfirmingHubUnpair = true
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .dangerSoft, size: .compact))
                        .disabled(model.isUnpairingHub)
                        .kotoPointerCursor(!model.isUnpairingHub)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: 60)

                    if let credential {
                        settingsInsetDivider
                        HStack(spacing: 14) {
                            Text("设备标识：\(credential.deviceId)")
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer(minLength: 8)
                            if let hubState = model.store.hubState {
                                Text("在线设备：\(hubState.connectedMachineCount) · 在线客户端：\(hubState.connectedClientCount)")
                                    .font(.system(size: 13))
                                    .monospacedDigit()
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                    }

                    if model.isConfirmingHubUnpair {
                        settingsInsetDivider
                        HStack(spacing: 12) {
                            KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.sm, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
                            Text("确认解除与 Hub 的配对？本机钥匙串凭证与远程缓存将被清除，本机工作台不受影响")
                                .font(.system(size: 13))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            Button("取消") {
                                model.isConfirmingHubUnpair = false
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .compact))
                            .kotoPointerCursor()

                            Button(model.isUnpairingHub ? "解除中…" : "确认解除") {
                                model.unpairHubFromSettings()
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .danger, size: .compact))
                            .disabled(model.isUnpairingHub)
                            .kotoPointerCursor(!model.isUnpairingHub)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(KotoDesignTokens.Colors.statusDangerTint)
                    }
                }
            }
        }
    }

    private var hubConnectedMachinesSection: some View {
        let machines = model.store.machines

        return settingsSection("已连接设备（\(machines.count)）") {
            KotoSettingsCard {
                if machines.isEmpty {
                    Text("暂未发现已连接的设备，可使用下方功能签发一次性设备配对码接入新设备")
                        .font(.system(size: 13))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .padding(16)
                        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(machines.enumerated()), id: \.element.machineId) { index, machine in
                            if index > 0 {
                                settingsInsetDivider
                            }
                            hubMachineRow(machine)
                        }
                    }
                }
            }
        }
    }

    private func hubMachineRow(_ machine: KotoMachineState) -> some View {
        let isLocal = model.store.isLocalMachine(machine.machineId)
        let effectiveStatus: KotoMachineStatus = isLocal
            ? (model.store.connectionState.isConnected ? machine.status : .offline)
            : (model.store.isHubConnected ? machine.status : .offline)
        let badge = KotoHubConnectionPresentation.machineStatusBadge(for: effectiveStatus)
        let projectCount = model.store.projects(forMachineId: machine.machineId).count
        let sessionCount = model.store.sessions(forMachineId: machine.machineId).count
        let isPanicLocked = model.store.isMachinePanicLocked(machine.machineId)

        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                KotoIcon(
                    isLocal ? .laptop : .serverRack,
                    size: KotoDesignTokens.Icon.Size.base,
                    color: KotoDesignTokens.Colors.iconSecondary
                )
                .frame(width: 30, height: 30)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.fillSecondary)
                )

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(machine.name)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)

                        if isLocal {
                            statusCapsule(text: "本机", tint: KotoDesignTokens.accentColor)
                        }

                        if isPanicLocked {
                            statusCapsule(text: "已紧急停止", tint: KotoDesignTokens.Colors.statusDanger)
                        }
                    }

                    Text("\(machine.platform)/\(machine.arch) · \(projectCount) 个项目 · \(sessionCount) 条会话")
                        .font(.system(size: 13))
                        .monospacedDigit()
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 12)

                HStack(spacing: 5) {
                    Circle()
                        .fill(badge.tint)
                        .frame(width: 6, height: 6)
                    Text(badge.label)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(badge.tint)
                }
                .padding(.horizontal, 9)
                .padding(.vertical, 3)
                .background(Capsule().fill(badge.tint.opacity(0.14)))
            }

            machinePolicyControlsRow(for: machine)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }

    private func machinePolicyControlsRow(for machine: KotoMachineState) -> some View {
        let isPanicLocked = model.store.isMachinePanicLocked(machine.machineId)
        let isBusy = model.inFlightPolicyMachineIds.contains(machine.machineId)
        let canMutate = model.store.canMutatePolicy(forMachineId: machine.machineId) && !isPanicLocked && !isBusy
        let allowedAuths = KotoDispatchPolicyPresentation.allowedAuthorizationLevels(ceiling: machine.localCeiling)
        let effectiveAuth = KotoDispatchPolicyPresentation.effectiveMachineAuthorizationLevel(
            for: machine,
            isPanicLocked: isPanicLocked
        )
        let allowedMindModes = KotoDispatchPolicyPresentation.allowedRuntimeModes(ceiling: machine.mindMaxRuntimeMode)
        let effectiveMindMode = KotoDispatchPolicyPresentation.effectiveMachineMindMaxRuntimeMode(for: machine)

        return HStack(alignment: .center, spacing: 14) {
            HStack(spacing: 5) {
                KotoIcon(.lock, size: KotoDesignTokens.Icon.Size.xs)
                Text("上限：\(KotoDispatchPolicyPresentation.shortLabel(for: machine.localCeiling)) / \(KotoStrategyPolicy.displayName(for: machine.mindMaxRuntimeMode))")
                    .font(.system(size: 12))
            }
            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            Spacer(minLength: 8)

            if isBusy {
                ProgressView()
                    .controlSize(.small)
            }

            HStack(spacing: 6) {
                Text("生效授权")
                    .font(.system(size: 13))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                KotoSelect(
                    selection: Binding<SettingsAuthLevelOption>(
                        get: { SettingsAuthLevelOption(effectiveAuth) },
                        set: { option in
                            guard option.level != effectiveAuth else { return }
                            model.updateMachineAuthorizationPolicy(
                                machineId: machine.machineId,
                                authorizationLevel: option.level
                            )
                        }
                    ),
                    options: allowedAuths.map(SettingsAuthLevelOption.init),
                    label: { KotoDispatchPolicyPresentation.shortLabel(for: $0.level) },
                    popoverMinWidth: 180,
                    alignment: .trailing
                )
                .fixedSize()
                .disabled(!canMutate)
            }

            HStack(spacing: 6) {
                Text("\(model.assistantDisplayName)权限")
                    .font(.system(size: 13))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                KotoSelect(
                    selection: Binding<SettingsRuntimeModeOption>(
                        get: { SettingsRuntimeModeOption(effectiveMindMode) },
                        set: { option in
                            guard option.mode != effectiveMindMode else { return }
                            model.updateMachineAuthorizationPolicy(
                                machineId: machine.machineId,
                                mindMaxRuntimeMode: option.mode
                            )
                        }
                    ),
                    options: allowedMindModes.map(SettingsRuntimeModeOption.init),
                    label: { KotoStrategyPolicy.displayName(for: $0.mode) },
                    popoverMinWidth: 180,
                    alignment: .trailing
                )
                .fixedSize()
                .disabled(!canMutate)
            }
        }
    }

    private var hubIssueMachineEnrollSection: some View {
        settingsSection("接入新设备") {
            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("为另一台电脑或云服务器签发 10 分钟内有效的一次性设备配对码")
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)

                        HStack(spacing: 10) {
                            KotoTextField(
                                "设备备注（可选，例如：云主机 / 公司 Mac）",
                                text: $model.machineEnrollLabelInput
                            )
                            .disabled(!model.store.isHubConnected || model.isIssuingMachineEnrollCode)

                            Button {
                                model.issueMachineEnrollCodeFromSettings()
                            } label: {
                                HStack(spacing: 6) {
                                    if model.isIssuingMachineEnrollCode {
                                        ProgressView()
                                            .controlSize(.mini)
                                            .tint(KotoDesignTokens.Colors.textOnPrimary)
                                    } else {
                                        KotoIcon(.qrCode, size: KotoDesignTokens.Icon.Size.sm)
                                    }
                                    Text(model.isIssuingMachineEnrollCode ? "签发中…" : "签发配对码")
                                }
                            }
                            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .compact))
                            .disabled(!model.store.isHubConnected || model.isIssuingMachineEnrollCode)
                            .kotoPointerCursor(model.store.isHubConnected && !model.isIssuingMachineEnrollCode)
                        }
                    }
                    .padding(16)

                    if let issued = model.issuedMachineEnrollResult {
                        settingsInsetDivider
                        issuedMachineEnrollCard(issued)
                    }
                }
            }
        }
    }

    private func issuedMachineEnrollCard(_ issued: KotoHubEnrollIssueMachineResult) -> some View {
        let command = KotoMachineEnrollCommandFormatter.command(for: issued.enrollUri)
        let qrImage = KotoQRCodeRenderer.renderCGImage(from: issued.enrollUri, scale: 6.0)

        return HStack(alignment: .top, spacing: 16) {
            if let qrImage {
                Image(decorative: qrImage, scale: 1.0)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 124, height: 124)
                    .padding(8)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(Color.white)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
                    )
            }

            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Text("一次性设备配对凭证")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    if let label = issued.label, !label.isEmpty {
                        statusCapsule(text: label, tint: KotoDesignTokens.Colors.textSecondary)
                    }

                    Spacer(minLength: 4)

                    Text("有效期 \(issued.ttlSeconds / 60) 分钟")
                        .font(.system(size: 12, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }

                VStack(alignment: .leading, spacing: 5) {
                    Text("在目标电脑或服务器终端运行")
                        .font(.system(size: 12))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    Text(command)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .textSelection(.enabled)
                        .lineLimit(3)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.canvasBackground)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
                        )
                }

                HStack(spacing: 8) {
                    Button {
                        model.copyCommandToPasteboard(command)
                    } label: {
                        HStack(spacing: 5) {
                            KotoIcon(.copy, size: KotoDesignTokens.Icon.Size.xs)
                            Text("复制配对命令")
                        }
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                    .kotoPointerCursor()

                    Button("复制配对链接") {
                        model.copyToPasteboard(issued.enrollUri)
                        model.showSettingsFeedback("已复制配对链接")
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .compact))
                    .kotoPointerCursor()
                }
            }
        }
        .padding(16)
    }

    @ViewBuilder
    private func securityCeilingControl(_ row: KotoSecurityCeilingRow) -> some View {
        if let config = model.store.machineConfig, model.store.isLocalMachineConnected {
            if row.key == "allowRemoteTerminal" {
                Toggle(row.title, isOn: Binding(
                    get: { model.store.machineConfig?.allowRemoteTerminal ?? false },
                    set: { saveSecurityCeiling(allowRemoteTerminal: $0) }
                ))
                .labelsHidden()
                .toggleStyle(.switch)
                .controlSize(.regular)
                .disabled(savingSecurityCeiling)
            } else if row.key == "localCeiling" {
                let levels: [KotoAuthorizationLevel] = [.contextOnly, .readOnly, .approveRequired, .autoDispatch]
                KotoSelect(
                    selection: Binding<SettingsAuthLevelOption>(
                        get: { SettingsAuthLevelOption(config.localCeiling) },
                        set: { option in
                            guard option.level != config.localCeiling else { return }
                            saveSecurityCeiling(localCeiling: option.level)
                        }
                    ),
                    options: levels.map(SettingsAuthLevelOption.init),
                    label: { KotoSecurityCeilingPresentation.displayName(for: $0.level) },
                    popoverMinWidth: 180,
                    alignment: .trailing
                )
                .fixedSize()
                .disabled(savingSecurityCeiling)
            } else {
                let isGeneral = row.key == "maxRuntimeMode"
                let currentMode = isGeneral ? config.maxRuntimeMode : config.mindMaxRuntimeMode
                KotoSelect(
                    selection: Binding<SettingsRuntimeModeOption>(
                        get: { SettingsRuntimeModeOption(currentMode) },
                        set: { option in
                            guard option.mode != currentMode else { return }
                            saveSecurityCeiling(
                                maxRuntimeMode: isGeneral ? option.mode : nil,
                                mindMaxRuntimeMode: isGeneral ? nil : option.mode
                            )
                        }
                    ),
                    options: KotoStrategyPolicy.allRuntimeModes.map(SettingsRuntimeModeOption.init),
                    label: { KotoStrategyPolicy.displayName(for: $0.mode) },
                    popoverMinWidth: 180,
                    alignment: .trailing
                )
                .fixedSize()
                .disabled(savingSecurityCeiling)
            }
        } else {
            Text(row.displayValue)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
    }

    private func saveSecurityCeiling(
        localCeiling: KotoAuthorizationLevel? = nil,
        maxRuntimeMode: KotoRuntimeMode? = nil,
        mindMaxRuntimeMode: KotoRuntimeMode? = nil,
        allowRemoteTerminal: Bool? = nil
    ) {
        guard !savingSecurityCeiling else { return }
        savingSecurityCeiling = true
        Task {
            defer { savingSecurityCeiling = false }
            do {
                _ = try await model.store.updateMachineConfig(
                    localCeiling: localCeiling, maxRuntimeMode: maxRuntimeMode,
                    mindMaxRuntimeMode: mindMaxRuntimeMode, allowRemoteTerminal: allowRemoteTerminal
                )
                model.showSettingsFeedback("本机安全设置已生效")
            } catch {
                model.showSettingsFeedback("无法保存本机安全设置，请检查本机后台服务后重试")
            }
        }
    }

    private var localSecurityCeilingSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("本机安全上限")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

            }
            .padding(.leading, 16)

            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(model.securityCeilingRows.enumerated()), id: \.element.id) { index, row in
                        if index > 0 {
                            settingsInsetDivider
                        }
                        HStack(spacing: 12) {
                            Text(row.title)
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Spacer(minLength: 8)
                            securityCeilingControl(row)
                        }
                        .padding(.horizontal, 16)
                        .frame(minHeight: 54)
                    }

                    settingsInsetDivider

                    settingsRow(
                        title: "本机配置文件",
                        subtitle: model.localConfigFileURL.path,
                        subtitleMonospaced: true
                    ) {
                        Button {
                            model.openLocalConfigJSON()
                        } label: {
                            HStack(spacing: 5) {
                                KotoIcon(.fileText, size: KotoDesignTokens.Icon.Size.xs)
                                Text("打开配置文件")
                            }
                        }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                        .kotoPointerCursor()
                    }
                }
            }
        }
    }

    // MARK: - Layout & Formatting Helpers

    private func settingsSection<Content: View>(
        _ title: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.leading, 16)

            content()
        }
    }

    private func settingsRow<Trailing: View>(
        title: String,
        subtitle: String,
        subtitleColor: Color = KotoDesignTokens.Colors.textSecondary,
        subtitleMonospaced: Bool = false,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                Text(subtitle)
                    .font(subtitleMonospaced ? KotoDesignTokens.Typography.monoCaption : .system(size: 13))
                    .foregroundStyle(subtitleColor)
                    .lineLimit(2)
                    .truncationMode(subtitleMonospaced ? .middle : .tail)
            }

            Spacer(minLength: 12)

            trailing()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 60)
    }

    private var settingsInsetDivider: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderTertiary)
            .frame(height: KotoDesignTokens.hairlineWidth)
            .padding(.horizontal, 16)
    }

    private func statusCapsule(text: String, tint: Color) -> some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Capsule().fill(tint.opacity(0.14)))
    }

    private func syncHarnessDraftsFromCatalog() {
        for entry in model.orderedHarnessEntries {
            let key = KotoHarnessSettingsPresentation.key(for: entry.harnessId)
            cliPathDraftsByHarnessKey[key] = entry.cliPath ?? ""
            cliArgsDraftsByHarnessKey[key] = (entry.cliArgs ?? []).joined(separator: " ")
        }
    }

    private func syncAssistantSettingsIfNeeded() {
        if model.store.isHubConnected && !model.hasLoadedMindSettingsDraft {
            model.loadMindSettings(forceSyncDraft: true)
        }
    }
}

// MARK: - Shared Settings & Onboarding UI Components

extension KotoHarnessCatalogEntry {
    var kotoStableKey: String {
        KotoHarnessSettingsPresentation.key(for: harnessId)
    }
}

struct KotoInlineErrorBanner: View {
    let message: String
    var onDismiss: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 8) {
            KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.sm, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(.system(size: 13))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .lineLimit(2)
            Spacer(minLength: 4)
            if let onDismiss {
                KotoIconButton(.x, size: .sm, variant: .ghost, shape: .circle, accessibilityLabel: "关闭提示", action: onDismiss)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.statusDangerTint)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.28), lineWidth: KotoDesignTokens.hairlineWidth)
        )
    }
}

struct KotoFeedbackToastPill: View {
    let message: String

    var body: some View {
        HStack(spacing: 6) {
            KotoIcon(.circleCheck, size: KotoDesignTokens.Icon.Size.sm, variant: .fill, color: KotoDesignTokens.Colors.statusOnline)
            Text(message)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(
            Capsule()
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            Capsule()
                .strokeBorder(KotoDesignTokens.Colors.shadowRing, lineWidth: KotoDesignTokens.hairlineWidth)
        )
        .shadow(
            color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.popoverKey),
            radius: 4,
            x: 0,
            y: 4
        )
        .shadow(
            color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.popoverAmbient),
            radius: 14,
            x: 0,
            y: 10
        )
    }
}

struct KotoSettingsCard<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .background(KotoDesignTokens.Colors.modalCardBackground)
            .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.settingsCard, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.settingsCard, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
            )
    }
}

struct KotoPlainRefreshIconButton: View {
    let isRefreshing: Bool
    var isDisabled: Bool = false
    let helpText: String
    let action: () -> Void

    var body: some View {
        KotoIconButton(
            .rotateCw,
            size: .lg,
            variant: .ghost,
            shape: .circle,
            isLoading: isRefreshing,
            accessibilityLabel: helpText,
            action: action
        )
        .disabled(isDisabled)
        .help(helpText)
    }
}

struct KotoHarnessIconBox: View {
    let harnessId: KotoHarnessId
    var size: CGFloat = 30
    var iconSize: CGFloat = 17

    var body: some View {
        KotoHarnessBadge(harnessId: harnessId, showsLabel: false, iconSize: iconSize)
            .frame(width: size, height: size)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.fillSecondary)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderTertiary, lineWidth: KotoDesignTokens.hairlineWidth)
            )
    }
}

struct KotoHarnessProbeStatusPill: View {
    let presentation: KotoHarnessProbePresentation
    let isProbing: Bool

    var body: some View {
        HStack(spacing: 4) {
            if isProbing {
                ProgressView()
                    .controlSize(.mini)
                    .scaleEffect(0.72)
            } else {
                Circle()
                    .fill(presentation.tint)
                    .frame(width: 5.5, height: 5.5)
            }
            Text(presentation.label)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(presentation.tint)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2.5)
        .background(
            Capsule().fill(presentation.tint.opacity(0.14))
        )
    }
}

struct KotoHarnessCommandHelperBar: View {
    let command: String
    let copyActionTitle: String
    let onCopy: () -> Void
    let onOpenTerminal: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Text(command)
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
                .textSelection(.enabled)

            Spacer(minLength: 8)

            Button(action: onCopy) {
                HStack(spacing: 5) {
                    KotoIcon(.copy, size: KotoDesignTokens.Icon.Size.xs)
                    Text(copyActionTitle)
                }
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
            .kotoPointerCursor()

            Button(action: onOpenTerminal) {
                HStack(spacing: 5) {
                    KotoIcon(.terminal, size: KotoDesignTokens.Icon.Size.xs)
                    Text("在终端中打开")
                }
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .compact))
            .kotoPointerCursor()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.canvasBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
        )
    }
}

private struct SettingsAuthLevelOption: Hashable {
    let rawKey: String
    let level: KotoAuthorizationLevel

    init(_ level: KotoAuthorizationLevel) {
        self.rawKey = KotoDispatchPolicyPresentation.rawLabel(for: level)
        self.level = level
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.rawKey == rhs.rawKey
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(rawKey)
    }
}

private struct SettingsRuntimeModeOption: Hashable {
    let rawKey: String
    let mode: KotoRuntimeMode

    init(_ mode: KotoRuntimeMode) {
        self.mode = mode
        switch mode {
        case .approvalRequired: self.rawKey = "approval-required"
        case .autoAcceptEdits: self.rawKey = "auto-accept-edits"
        case .auto: self.rawKey = "auto"
        case .fullAccess: self.rawKey = "full-access"
        case .unknown(let raw): self.rawKey = "unknown:\(raw)"
        }
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.rawKey == rhs.rawKey
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(rawKey)
    }
}

private struct SettingsExternalEditorSelect: View {
    let selection: KotoExternalEditorId
    let editors: [KotoExternalEditorId]
    var minWidth: CGFloat? = nil
    let onSelect: (KotoExternalEditorId) -> Void

    @State private var isPresented = false
    @State private var isHovered = false
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)

        Button {
            isPresented.toggle()
        } label: {
            HStack(spacing: KotoDesignTokens.Spacing.xs) {
                KotoExternalEditorIcon(editor: selection, size: KotoDesignTokens.Icon.Size.sm)
                    .frame(width: KotoDesignTokens.Icon.Size.sm, height: KotoDesignTokens.Icon.Size.sm)

                Text(selection.displayName)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)

                KotoIcon(.chevronDown, size: KotoSelectTriggerStyle.standard.trailingIconSize)
                    .foregroundStyle(KotoDesignTokens.Colors.iconTertiary)
            }
            .padding(.vertical, 5)
            .padding(.horizontal, 10)
            .frame(minWidth: minWidth, minHeight: KotoSelectTriggerStyle.standard.minHeight, alignment: .leading)
            .background {
                ZStack {
                    shape.fill(KotoDesignTokens.Colors.surfaceElevated)
                    if isHovered && isEnabled {
                        shape.fill(KotoDesignTokens.Colors.fillHover)
                    }
                }
            }
            .overlay(
                shape.strokeBorder(
                    isPresented
                        ? KotoDesignTokens.Colors.borderPrimary
                        : KotoDesignTokens.Colors.borderSecondary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
            )
            .opacity(isEnabled ? 1.0 : 0.5)
            .contentShape(shape)
            .kotoPointerCursor(isEnabled)
            .animation(.easeOut(duration: 0.12), value: isHovered)
            .onHover { hovering in
                isHovered = hovering
            }
        }
        .buttonStyle(.plain)
        .kotoFloatingMenu(isPresented: $isPresented, edge: .bottom, alignment: .trailing) {
            KotoMenuPopoverSurface(minWidth: 180) {
                ForEach(editors) { editor in
                    SettingsExternalEditorPopoverRow(
                        editor: editor,
                        isSelected: editor == selection
                    ) {
                        onSelect(editor)
                        isPresented = false
                    }
                }
            }
        }
    }
}

private struct SettingsExternalEditorPopoverRow: View {
    let editor: KotoExternalEditorId
    let isSelected: Bool
    let action: () -> Void

    @State private var isHovered = false
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)

        Button(action: action) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                KotoExternalEditorIcon(editor: editor, size: KotoDesignTokens.Icon.Size.sm)
                    .frame(width: KotoDesignTokens.Icon.Size.sm, height: KotoDesignTokens.Icon.Size.sm)

                Text(editor.displayName)
                    .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .regular))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Spacer(minLength: KotoDesignTokens.Spacing.sm)

                if isSelected {
                    KotoIcon(.check, size: KotoDesignTokens.Icon.Size.sm)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(minHeight: 32, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                if isHovered && isEnabled {
                    shape.fill(KotoDesignTokens.Colors.fillHover)
                }
            }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .opacity(isEnabled ? 1.0 : 0.45)
        .kotoPointerCursor()
        .animation(.easeOut(duration: 0.1), value: isHovered)
        .onHover { hovering in
            isHovered = hovering
        }
    }
}

private struct SettingsProviderPresetSelect: View {
    let selectedProvider: String
    let providers: [String]
    var minWidth: CGFloat? = nil
    let onSelect: (String) -> Void

    @State private var isPresented = false

    var body: some View {
        Button {
            isPresented.toggle()
        } label: {
            KotoSelectTrigger(
                "预设",
                isActive: isPresented,
                minWidth: minWidth
            )
        }
        .buttonStyle(.plain)
        .kotoFloatingMenu(isPresented: $isPresented, edge: .bottom, alignment: .trailing) {
            KotoMenuPopoverSurface(minWidth: 180) {
                ForEach(providers, id: \.self) { provider in
                    KotoMenuPopoverRow(
                        provider,
                        isSelected: selectedProvider == provider
                    ) {
                        onSelect(provider)
                        isPresented = false
                    }
                }
            }
        }
    }
}

private struct SettingsNavTabButton: View {
    let tab: KotoSettingsTab
    let isSelected: Bool
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                KotoIcon(
                    tab.icon,
                    size: 18,
                    color: isSelected
                        ? KotoDesignTokens.Colors.iconPrimary
                        : KotoDesignTokens.Colors.iconSecondary
                )
                .frame(width: 18, height: 18, alignment: .center)

                Text(tab.title)
                    .font(.system(size: 14, weight: isSelected ? .medium : .regular))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)

                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .frame(height: 36)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(backgroundColor)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .onHover { hovering in
            isHovered = hovering
        }
    }

    private var backgroundColor: Color {
        if isSelected {
            return KotoDesignTokens.Colors.fillActive
        }
        if isHovered {
            return KotoDesignTokens.Colors.fillHover
        }
        return .clear
    }
}

/// Captures `Esc` on the active window to dismiss the Settings modal cleanly.
private struct KotoModalEscapeDismissModifier: ViewModifier {
    private static let escapeKeyCode: UInt16 = 53

    let isActive: Bool
    let onEscape: @MainActor () -> Void

    @State private var monitorToken: Any?

    func body(content: Content) -> some View {
        content
            .onAppear { updateMonitor(active: isActive) }
            .onChange(of: isActive) { _, active in updateMonitor(active: active) }
            .onDisappear { removeMonitor() }
    }

    @MainActor
    private func updateMonitor(active: Bool) {
        if active {
            guard monitorToken == nil else { return }
            let handler = onEscape
            monitorToken = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                guard event.keyCode == Self.escapeKeyCode,
                      event.modifierFlags.intersection(.deviceIndependentFlagsMask).isEmpty else {
                    return event
                }
                // Do not steal Escape from modal system panels (e.g. NSOpenPanel) or active IME
                if event.window is NSPanel {
                    return event
                }
                if let textView = event.window?.firstResponder as? NSTextView, textView.hasMarkedText() {
                    return event
                }
                MainActor.assumeIsolated {
                    if KotoFloatingMenuHost.shared.isMenuPresented {
                        KotoFloatingMenuHost.shared.dismissActive()
                    } else {
                        handler()
                    }
                }
                return nil
            }
        } else {
            removeMonitor()
        }
    }

    @MainActor
    private func removeMonitor() {
        if let token = monitorToken {
            NSEvent.removeMonitor(token)
            monitorToken = nil
        }
    }
}
