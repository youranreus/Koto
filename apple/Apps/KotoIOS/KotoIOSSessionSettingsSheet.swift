import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

extension KotoHarnessModelInfo {
    func allowsWindow(_ value: String?, effort: String?, fast: Bool) -> Bool {
        let option = contextWindows?.first { $0.value == (value ?? "default") }
        return option?.combinations?.contains {
            ($0.fast == nil || $0.fast == fast) &&
            ($0.effort == nil || $0.effort == (effort ?? defaultThinkingLevel))
        } ?? true
    }
}

struct ContextWindowPicker: View {
    let info: KotoHarnessModelInfo
    @Binding var selection: String?
    let effort: String?
    let fast: Bool

    var body: some View {
        if let options = info.contextWindows, options.count > 1 {
            Picker("上下文长度", selection: Binding(
                get: { selection ?? info.preferredContextWindow ?? "default" },
                set: { selection = $0 }
            )) {
                ForEach(options, id: \.value) { option in
                    Text(option.isDefault ? "默认 · \(option.label)" : option.label)
                        .tag(option.value)
                        .disabled(!info.allowsWindow(option.value, effort: effort, fast: fast))
                }
                Text("较长的上下文可能增加用量").disabled(true)
            }
        }
    }
}

struct SessionFormToolbar: ToolbarContent {
    let confirmLabel: String
    let canConfirm: Bool
    var isLoading = false
    let cancel: () -> Void
    let confirm: () -> Void

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button(action: cancel) {
                KotoIcon(.x, size: KotoDesignTokens.Icon.Size.xl)
            }
            .accessibilityLabel("取消")
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button(action: confirm) {
                if isLoading {
                    ProgressView()
                        .controlSize(.small)
                        .tint(.white)
                        .frame(width: KotoDesignTokens.Icon.Size.xl, height: KotoDesignTokens.Icon.Size.xl)
                } else {
                    KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xl, color: .white)
                }
            }
            .buttonStyle(.glassProminent)
            .buttonBorderShape(.circle)
            .tint(canConfirm ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary)
            .disabled(!canConfirm || isLoading)
            .accessibilityLabel(isLoading ? "正在加载" : confirmLabel)
        }
    }
}

struct SessionPermissionPicker: View {
    @Binding var selection: KotoRuntimeMode
    let options: [KotoRuntimeMode]
    var availableModes: [String]? = nil
    var harnessId: KotoHarnessId? = nil
    var capabilities: KotoHarnessCapabilities? = nil

    var body: some View {
        Picker("执行权限", selection: Binding(
            get: { options.firstIndex(of: selection) ?? -1 },
            set: { if options.indices.contains($0) { selection = options[$0] } }
        )) {
            if !options.contains(selection) { Text("请选择").tag(-1).disabled(true) }
            ForEach(Array(options.enumerated()), id: \.offset) { index, mode in
                let supported = KotoStrategyPolicy.supports(
                    mode,
                    harnessId: harnessId,
                    capabilities: capabilities,
                    availableModes: availableModes
                )
                KotoIconLabel(
                    KotoStrategyPolicy.displayName(for: mode) + (supported ? "" : "（当前版本不支持）"),
                    icon: KotoStrategyPolicy.icon(for: mode),
                    size: KotoDesignTokens.Icon.Size.lg
                )
                .tag(index)
                .disabled(!supported)
            }
        }
    }
}

/// Native iOS 26 「会话设置」 Sheet opened by tapping the **Harness icon `▾`** inside
/// `KotoIOSCodingSessionDetailView` (Issue #13, Issue #57, ADR-0004).
///
/// - Top bar: `×` / 「会话设置」 / `✓`
/// - Strictly obeys `1 Coding Session ↔ 1 Harness` (Harness is displayed read-only; switching Harness uses Handoff).
/// - Supports switching Model, `Thinking Level`, `RuntimeMode` (capped by `maxRuntimeMode`),.
/// - Hosts 「交回 Mind 接管」 and 「发起 Handoff」 actions cleanly at the bottom.
struct KotoIOSSessionSettingsSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    @State private var editedWindows: [String: String] = [:]
    @State private var contextWindow: String?
    @State private var fastMode = false
    @State private var selectedModelId: String = ""
    @State private var selectedThinkingLevel: String = ""
    @State private var selectedRuntimeMode: KotoRuntimeMode = .approvalRequired
    @State private var didInitialize = false
    @State private var hasUserModifiedModel = false
    @State private var hasUserModifiedThinking = false

    private var session: KotoCodingSession? {
        model.activeCodingSession
    }

    private var pickerPresentation: KotoComposerModelPickerPresentation? {
        model.activeSessionModelPickerPresentation
    }

    private var availableModels: [KotoHarnessModelInfo] {
        pickerPresentation?.groups.first?.models ?? []
    }

    private var windowModel: KotoHarnessModelInfo? {
        availableModels.first { $0.id == selectedModelId }
    }

    private var supportsFastMode: Bool {
        availableModels.first { $0.id == selectedModelId }?.supportsFastMode == true
    }

    private var availableThinkingLevels: [KotoHarnessThinkingOption] {
        if let matched = availableModels.first(where: { $0.id == selectedModelId }),
           selectedModelId != session?.model {
            return matched.supportedThinkingLevels
        }
        return pickerPresentation?.availableThinkingLevels ?? []
    }

    private var catalogEntry: KotoHarnessCatalogEntry? {
        guard let session else { return nil }
        return model.store.harnessCatalogEntries(forMachineId: session.machineId)
            .first { $0.harnessId == session.harnessId }
    }

    private var effectiveCapabilities: KotoHarnessCapabilities? {
        guard let session else { return nil }
        if session.capabilities.supportedRuntimeModes != nil
            || session.capabilities.canSwitchRuntimeMode != nil
            || session.capabilities.availableModes != nil {
            return session.capabilities
        }
        return catalogEntry?.capabilities ?? session.capabilities
    }

    private var availableModes: [String]? {
        effectiveCapabilities?.availableModes
    }

    private var canSwitchRuntimeMode: Bool {
        guard let session else { return false }
        return KotoStrategyPolicy.canSwitchRuntimeMode(
            for: session.harnessId,
            capabilities: effectiveCapabilities
        )
    }

    private var supportedSelection: Bool {
        guard let session else { return false }
        return KotoStrategyPolicy.supports(
            selectedRuntimeMode,
            harnessId: session.harnessId,
            capabilities: effectiveCapabilities,
            availableModes: availableModes
        )
    }

    private var allowedRuntimeModes: [KotoRuntimeMode] {
        guard let session else { return [] }
        let ceiling = model.activeSessionEffectiveMaxRuntimeMode
        var modes = KotoStrategyPolicy.allowedRuntimeModes(
            for: session.harnessId,
            capabilities: effectiveCapabilities,
            ceiling: ceiling
        )
        if !canSwitchRuntimeMode, !modes.contains(selectedRuntimeMode) {
            modes.append(selectedRuntimeMode)
        }
        return modes
    }

    private var isReadOnly: Bool {
        !model.isActiveCodingSessionWritable
    }

    var body: some View {
        NavigationStack {
            Form {
                if let session {
                    // Bound Harness identity (1 Coding Session ↔ 1 Harness)
                    Section {
                        HStack(spacing: 10) {
                            KotoHarnessBadge(harnessId: session.harnessId, showsLabel: true, iconSize: KotoDesignTokens.Icon.Size.lg)
                            Spacer()
                            Text("单会话固定绑定")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        if let entry = catalogEntry,
                           entry.harnessId == .cursor,
                           let authText = KotoHarnessSettingsPresentation.authStatusText(for: entry) {
                            HStack {
                                Text("认证状态")
                                Spacer()
                                Text(authText)
                                    .foregroundStyle(
                                        entry.status == .ready
                                            ? KotoDesignTokens.Colors.textSecondary
                                            : KotoDesignTokens.Colors.statusAttention
                                    )
                            }
                        }
                    } header: {
                        Text("智能体")
                    } footer: {
                        if let entry = catalogEntry,
                           let guidance = KotoHarnessSettingsPresentation.readOnlyAuthGuidance(
                               for: entry,
                               machineName: model.store.machinesById[session.machineId]?.name
                           ) {
                            Text(guidance)
                        } else {
                            Text("每条会话固定绑定一个智能体；如需切换智能体或设备，请使用下方「交接会话」。")
                        }
                    }

                    // Model & Thinking Level within bound Harness
                    Section("模型与思考深度") {
                        if availableModels.isEmpty {
                            HStack {
                                Text("当前模型")
                                Spacer()
                                Text(selectedModelId.isEmpty ? "默认模型" : selectedModelId)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            }
                        } else {
                            let modelBinding = Binding<String>(
                                get: { selectedModelId },
                                set: { newModelId in
                                    hasUserModifiedModel = true
                                    editedWindows[selectedModelId] = contextWindow
                                    selectedModelId = newModelId
                                    contextWindow = editedWindows[newModelId] ?? windowModel?.preferredContextWindow ?? "default"
                                    if !supportsFastMode { fastMode = false }
                                    syncThinkingSelection(forModelId: newModelId)
                                }
                            )
                            Picker("模型", selection: modelBinding) {
                                ForEach(availableModels, id: \.id) { info in
                                    Text(info.name).tag(info.id)
                                }
                            }
                            .disabled(isReadOnly)
                        }

                        if !availableThinkingLevels.isEmpty {
                            let thinkingBinding = Binding<String>(
                                get: { selectedThinkingLevel },
                                set: { newLevel in
                                    hasUserModifiedThinking = true
                                    selectedThinkingLevel = newLevel
                                }
                            )
                            Picker("思考深度", selection: thinkingBinding) {
                                ForEach(availableThinkingLevels, id: \.value) { opt in
                                    Text(opt.label).tag(opt.value)
                                        .disabled(windowModel?.allowsWindow(contextWindow, effort: opt.value, fast: fastMode) == false)
                                }
                            }
                            .disabled(isReadOnly)
                        }
                        if let info = windowModel {
                            ContextWindowPicker(info: info, selection: $contextWindow,
                                                effort: selectedThinkingLevel, fast: fastMode)
                                .disabled(isReadOnly)
                        }
                        if supportsFastMode {
                            Toggle("快速模式", isOn: $fastMode)
                                .disabled(isReadOnly || windowModel?.allowsWindow(contextWindow, effort: selectedThinkingLevel, fast: !fastMode) == false)
                        }
                    }

                    // Execution permission
                    Section {
                        SessionPermissionPicker(
                            selection: $selectedRuntimeMode,
                            options: allowedRuntimeModes,
                            availableModes: availableModes,
                            harnessId: session.harnessId,
                            capabilities: effectiveCapabilities
                        )
                        .disabled(isReadOnly || !canSwitchRuntimeMode)

                    } header: {
                        Text("执行策略")
                    } footer: {
                        let ceilingName = KotoStrategyPolicy.displayName(for: model.activeSessionEffectiveMaxRuntimeMode)
                        if !canSwitchRuntimeMode {
                            Text(KotoHarnessSettingsPresentation.runtimeModeLockedReason(for: session.harnessId))
                        } else if isReadOnly {
                            Text("目标设备当前离线，策略与模型设置暂不可修改（上限：\(ceilingName)）。")
                        } else {
                            Text("\(KotoStrategyPolicy.shortDescription(for: selectedRuntimeMode)) · 上限：\(ceilingName)")
                        }
                    }

                    // Cross-boundary actions: Hand back to Mind / Handoff
                    Section("交接与接管") {
                        Button {
                            model.handBackCodingSessionToMind(session)
                        } label: {
                            HStack(spacing: 10) {
                                KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.lg, color: KotoDesignTokens.accentColor)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("交回\(model.assistantDisplayName)")
                                        .font(.system(size: 14.5, weight: .semibold))
                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                    Text(
                                        session.sourceMindSessionId != nil
                                            ? "返回源\(model.assistantDisplayName)会话并携带本会话引用"
                                            : "切回\(model.assistantDisplayName)会话并携带本会话引用"
                                    )
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                            }
                        }

                        Button {
                            model.openHandoffSheet()
                        } label: {
                            HStack(spacing: 10) {
                                KotoIcon(.arrowLeftRight, size: KotoDesignTokens.Icon.Size.lg, color: KotoDesignTokens.Colors.statusAttention)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("交接会话")
                                        .font(.system(size: 14.5, weight: .semibold))
                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                    Text("生成交接摘要，在同一设备切换智能体或跨设备继续")
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                            }
                        }
                        .disabled(!model.store.isHubConnected)
                    }
                }
            }
            .navigationTitle("会话设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                SessionFormToolbar(
                    confirmLabel: "应用会话设置",
                    canConfirm: !isReadOnly && (supportedSelection || !canSwitchRuntimeMode) && session != nil,
                    cancel: { dismiss() },
                    confirm: { commitSettings() }
                )
            }
            .onAppear {
                initializeFromActiveSession()
            }
            .onChange(of: availableModels.map(\.id)) { _, _ in
                syncCatalogDefaultsIfNeeded()
            }
            .onChange(of: availableThinkingLevels.map(\.value)) { _, _ in
                syncCatalogDefaultsIfNeeded()
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func initializeFromActiveSession() {
        guard !didInitialize, let session else { return }
        didInitialize = true
        contextWindow = session.contextWindow ?? "default"
        fastMode = session.fastMode == true
        let pres = pickerPresentation
        selectedModelId = pres?.activeModelId ?? session.model ?? availableModels.first?.id ?? ""
        selectedThinkingLevel = pres?.activeThinkingLevel ?? session.thinkingLevel ?? availableThinkingLevels.first?.value ?? ""
        if canSwitchRuntimeMode {
            selectedRuntimeMode = KotoStrategyPolicy.clamped(
                session.runtimeMode,
                ceiling: model.activeSessionEffectiveMaxRuntimeMode
            )
        } else {
            selectedRuntimeMode = session.runtimeMode
        }
    }

    /// Syncs `selectedModelId` and `selectedThinkingLevel` when the remote Harness catalog finishes
    /// loading asynchronously after the sheet appears, without overwriting user selections.
    private func syncCatalogDefaultsIfNeeded() {
        guard didInitialize, let session else { return }
        let pres = pickerPresentation

        if !hasUserModifiedModel && !availableModels.isEmpty {
            let currentMatchesCatalog = availableModels.contains(where: { $0.id == selectedModelId })
            if selectedModelId.isEmpty || !currentMatchesCatalog {
                let candidateModel = pres?.activeModelId ?? session.model ?? availableModels.first?.id ?? ""
                if availableModels.contains(where: { $0.id == candidateModel }) {
                    selectedModelId = candidateModel
                } else if let firstModelId = availableModels.first?.id {
                    selectedModelId = firstModelId
                }
            }
        }

        if !hasUserModifiedThinking && !availableThinkingLevels.isEmpty {
            let levels = availableThinkingLevels
            let currentMatchesLevels = levels.contains(where: { $0.value == selectedThinkingLevel })
            if selectedThinkingLevel.isEmpty || !currentMatchesLevels {
                let matchedModel = availableModels.first(where: { $0.id == selectedModelId })
                let candidateThinking = pres?.activeThinkingLevel
                    ?? session.thinkingLevel
                    ?? matchedModel?.defaultThinkingLevel
                    ?? levels.first?.value
                    ?? ""
                if levels.contains(where: { $0.value == candidateThinking }) {
                    selectedThinkingLevel = candidateThinking
                } else if let fallback = matchedModel?.defaultThinkingLevel ?? levels.first?.value {
                    selectedThinkingLevel = fallback
                }
            }
        }
    }

    private func syncThinkingSelection(forModelId modelId: String) {
        guard let matched = availableModels.first(where: { $0.id == modelId }) else { return }
        let levels = matched.supportedThinkingLevels
        if levels.isEmpty {
            selectedThinkingLevel = ""
            hasUserModifiedThinking = false
        } else if !levels.contains(where: { $0.value == selectedThinkingLevel }) {
            selectedThinkingLevel = matched.defaultThinkingLevel ?? levels.first?.value ?? ""
            hasUserModifiedThinking = false
        }
    }

    private func commitSettings() {
        let modelValue = selectedModelId.trimmingCharacters(in: .whitespacesAndNewlines)
        let thinkingValue = selectedThinkingLevel.trimmingCharacters(in: .whitespacesAndNewlines)
        model.applySessionSettings(
            model: modelValue.isEmpty ? nil : modelValue,
            thinkingLevel: thinkingValue.isEmpty ? nil : thinkingValue,
            contextWindow: windowModel?.contextWindows == nil ? nil : contextWindow,
            fastMode: supportsFastMode ? fastMode : nil,
            runtimeMode: canSwitchRuntimeMode ? selectedRuntimeMode : nil,
            interactionMode: .default
        ) {
            dismiss()
        }
    }
}

// MARK: - Compact iOS Handoff Sheet

struct KotoIOSHandoffSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    @State private var selectedTargetProjectId: String = ""
    @State private var selectedTargetHarnessId: KotoHarnessId = .codex
    @State private var useMainWorkspace: Bool = false
    @State private var worktreeBranchDraft: String = ""
    @State private var noteDraft: String = ""
    @State private var didInitialize = false

    private var sourceSession: KotoCodingSession? {
        model.activeCodingSession
    }

    private var recommendations: [HandoffTargetProjectRecommendation] {
        guard let sourceSession else { return [] }
        return model.store.recommendedHandoffTargetProjects(for: sourceSession)
    }

    private var selectedProject: KotoProject? {
        recommendations.first(where: { $0.project.projectId == selectedTargetProjectId })?.project
            ?? model.store.projectsById[selectedTargetProjectId]
    }

    private var isTargetWritable: Bool {
        guard let selectedProject else { return false }
        return model.store.isMachineWritable(selectedProject.machineId)
    }

    private let supportedHarnesses: [KotoHarnessId] = [.antigravity, .codex, .claude, .cursor]

    private var targetHarnessEntry: KotoHarnessCatalogEntry? {
        guard let selectedProject else { return nil }
        return model.store.harnessEntry(for: selectedTargetHarnessId, machineId: selectedProject.machineId)
    }

    private var targetCeiling: KotoRuntimeMode? {
        guard let selectedProject else { return nil }
        return KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: model.store.machinesById[selectedProject.machineId]?.maxRuntimeMode,
            projectMax: selectedProject.maxRuntimeMode
        )
    }

    private var targetCeilingBlockMessage: String? {
        guard let targetCeiling else { return nil }
        let allowed = KotoStrategyPolicy.allowedRuntimeModes(
            for: selectedTargetHarnessId,
            capabilities: targetHarnessEntry?.capabilities,
            ceiling: targetCeiling
        )
        guard allowed.isEmpty else { return nil }
        let minMode = KotoStrategyPolicy.minimumSupportedRuntimeMode(
            for: selectedTargetHarnessId,
            capabilities: targetHarnessEntry?.capabilities
        ) ?? .auto
        return KotoHarnessSettingsPresentation.ceilingTooLowMessage(
            for: selectedTargetHarnessId,
            displayName: targetHarnessEntry?.displayName,
            minimumMode: minMode
        )
    }

    private var targetAuthGuidanceMessage: String? {
        guard let selectedProject, let entry = targetHarnessEntry else { return nil }
        return KotoHarnessSettingsPresentation.readOnlyAuthGuidance(
            for: entry,
            machineName: model.store.machinesById[selectedProject.machineId]?.name
        )
    }

    var body: some View {
        NavigationStack {
            Form {
                if let sourceSession {
                    Section("源会话") {
                        HStack(spacing: 8) {
                            KotoHarnessBadge(harnessId: sourceSession.harnessId, showsLabel: true, iconSize: 16)
                            Spacer()
                            Text(model.activeCodingSubtitle)
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                        }

                        if model.isLoadingHandoffPreview {
                            HStack(spacing: 8) {
                                ProgressView().controlSize(.small)
                                Text("正在检查源工作区未提交/未推送状态…")
                                    .font(.system(size: 12))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            }
                        } else if let preview = model.handoffPreview, !preview.warnings.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                ForEach(preview.warnings, id: \.self) { warning in
                                    HStack(alignment: .top, spacing: 6) {
                                        KotoIcon(.triangleAlert, size: 11, variant: .fill, color: KotoDesignTokens.Colors.statusAttention)
                                            .padding(.top, 2)
                                        Text(warning)
                                            .font(.system(size: 12))
                                            .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                    }
                                }
                            }
                        }
                    }

                    Section("目标设备与项目") {
                        if recommendations.isEmpty {
                            Text("暂无可用目标项目")
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        } else {
                            Picker("目标项目", selection: $selectedTargetProjectId) {
                                ForEach(recommendations) { rec in
                                    let machineLabel = rec.machine?.name ?? rec.project.machineId
                                    let statusSuffix = rec.isTargetOnline ? "" : "（离线）"
                                    let repoSuffix = rec.isSameRepoIdentity ? " · 同仓" : ""
                                    Text("\(rec.project.name) · \(machineLabel)\(repoSuffix)\(statusSuffix)")
                                        .tag(rec.project.projectId)
                                }
                            }
                        }

                        let harnessIndexBinding = Binding<Int>(
                            get: {
                                supportedHarnesses.firstIndex(of: selectedTargetHarnessId) ?? 0
                            },
                            set: { idx in
                                if supportedHarnesses.indices.contains(idx) {
                                    selectedTargetHarnessId = supportedHarnesses[idx]
                                }
                            }
                        )
                        Picker("目标智能体", selection: harnessIndexBinding) {
                            ForEach(Array(supportedHarnesses.enumerated()), id: \.offset) { idx, harnessId in
                                Text(KotoHarnessDescriptor.descriptor(for: harnessId).displayName)
                                    .tag(idx)
                            }
                        }

                        if let blockMessage = targetCeilingBlockMessage {
                            Text(blockMessage)
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        } else if let guidance = targetAuthGuidanceMessage {
                            Text(guidance)
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                        }
                    }

                    Section("工作区模式") {
                        Toggle("在主工作区直接续接（默认创建受管 Worktree）", isOn: $useMainWorkspace)
                        if !useMainWorkspace {
                            TextField("Worktree 分支名（留空自动生成）", text: $worktreeBranchDraft)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                    }

                    Section("交接补充说明（可选）") {
                        TextField("补充交接上下文或下一步目标…", text: $noteDraft, axis: .vertical)
                            .lineLimit(2...5)
                    }

                    if let errorMsg = model.handoffErrorMessage, !errorMsg.isEmpty {
                        Section {
                            Text(errorMsg)
                                .font(.system(size: 12.5))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        }
                    }
                }
            }
            .navigationTitle("交接会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismiss()
                    } label: {
                        KotoIcon(.x, size: KotoDesignTokens.Icon.Size.sm)
                    }
                }

                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        guard let selectedProject else { return }
                        model.executeHandoff(
                            targetProject: selectedProject,
                            targetHarnessId: selectedTargetHarnessId,
                            useMainWorkspace: useMainWorkspace,
                            worktreeBranch: worktreeBranchDraft,
                            note: noteDraft
                        )
                    } label: {
                        if model.isExecutingHandoff {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("生成摘要并交接")
                                .font(.system(size: 14, weight: .semibold))
                        }
                    }
                    .disabled(
                        !isTargetWritable
                            || model.isExecutingHandoff
                            || selectedProject == nil
                            || targetCeilingBlockMessage != nil
                            || targetHarnessEntry?.status == .notAuthenticated
                    )
                }
            }
            .onAppear {
                initializeDefaults()
            }
            .task(id: selectedProject?.machineId ?? "") {
                if let machineId = selectedProject?.machineId,
                   !machineId.isEmpty,
                   model.store.isMachineWritable(machineId),
                   model.store.harnessCatalog(forMachineId: machineId) == nil {
                    _ = try? await model.store.fetchHarnessCatalog(machineId: machineId)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func initializeDefaults() {
        guard !didInitialize, let sourceSession else { return }
        didInitialize = true
        if let firstOnline = recommendations.first(where: { $0.isTargetOnline }) {
            selectedTargetProjectId = firstOnline.project.projectId
        } else if let first = recommendations.first {
            selectedTargetProjectId = first.project.projectId
        } else {
            selectedTargetProjectId = sourceSession.projectId
        }

        // Default to another Harness on same-machine handoff, or same Harness on cross-machine handoff
        if let selectedProject, selectedProject.machineId != sourceSession.machineId {
            selectedTargetHarnessId = sourceSession.harnessId
        } else {
            selectedTargetHarnessId = supportedHarnesses.first(where: { $0 != sourceSession.harnessId }) ?? .codex
        }
    }
}
