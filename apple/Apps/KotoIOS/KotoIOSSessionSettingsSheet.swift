import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Native iOS 26 「会话设置」 Sheet opened by tapping the **Harness icon `▾`** inside
/// `KotoIOSCodingSessionDetailView` (Issue #13, Issue #57, ADR-0004).
///
/// - Top bar: `×` / 「会话设置」 / `✓`
/// - Strictly obeys `1 Coding Session ↔ 1 Harness` (Harness is displayed read-only; switching Harness uses Handoff).
/// - Supports switching Model, `Thinking Level`, `RuntimeMode` (capped by `maxRuntimeMode`), and `InteractionMode`.
/// - Hosts 「交回 Mind 接管」 and 「发起 Handoff」 actions cleanly at the bottom.
struct KotoIOSSessionSettingsSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    @State private var selectedModelId: String = ""
    @State private var selectedThinkingLevel: String = ""
    @State private var selectedRuntimeMode: KotoRuntimeMode = .approvalRequired
    @State private var selectedInteractionMode: KotoInteractionMode = .`default`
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

    private var availableThinkingLevels: [KotoHarnessThinkingOption] {
        if let matched = availableModels.first(where: { $0.id == selectedModelId }),
           !matched.supportedThinkingLevels.isEmpty {
            return matched.supportedThinkingLevels
        }
        return pickerPresentation?.availableThinkingLevels ?? []
    }

    private var allowedRuntimeModes: [KotoRuntimeMode] {
        let ceiling = model.activeSessionEffectiveMaxRuntimeMode
        return KotoStrategyPolicy.allRuntimeModes.filter { KotoStrategyPolicy.isAllowed($0, ceiling: ceiling) }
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
                            KotoHarnessBadge(harnessId: session.harnessId, showsLabel: true, iconSize: 18)
                            Spacer()
                            Text("单会话固定绑定")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    } header: {
                        Text("执行器 · Harness")
                    } footer: {
                        Text("遵循 1 Coding Session ↔ 1 Harness 架构约定；如需切换 Harness 或 Machine，请使用下方「发起 Handoff」。")
                    }

                    // Model & Thinking Level within bound Harness
                    Section("模型与思考深度") {
                        if availableModels.isEmpty {
                            HStack {
                                Text("当前模型")
                                Spacer()
                                Text(selectedModelId.isEmpty ? "Harness 默认" : selectedModelId)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            }
                        } else {
                            let modelBinding = Binding<String>(
                                get: { selectedModelId },
                                set: { newModelId in
                                    hasUserModifiedModel = true
                                    selectedModelId = newModelId
                                    syncThinkingSelection(forModelId: newModelId)
                                }
                            )
                            Picker("模型", selection: modelBinding) {
                                ForEach(availableModels, id: \.id) { info in
                                    Text(info.name).tag(info.id)
                                }
                            }
                            .disabled(isReadOnly || model.isUpdatingSessionSettings)
                        }

                        if !availableThinkingLevels.isEmpty {
                            let thinkingBinding = Binding<String>(
                                get: { selectedThinkingLevel },
                                set: { newLevel in
                                    hasUserModifiedThinking = true
                                    selectedThinkingLevel = newLevel
                                }
                            )
                            Picker("Thinking Level", selection: thinkingBinding) {
                                ForEach(availableThinkingLevels, id: \.value) { opt in
                                    Text(opt.label).tag(opt.value)
                                }
                            }
                            .disabled(isReadOnly || model.isUpdatingSessionSettings)
                        }
                    }

                    // Dual-Axis Strategy (RuntimeMode × InteractionMode)
                    Section {
                        let runtimeIndexBinding = Binding<Int>(
                            get: {
                                allowedRuntimeModes.firstIndex(of: selectedRuntimeMode) ?? 0
                            },
                            set: { idx in
                                if allowedRuntimeModes.indices.contains(idx) {
                                    selectedRuntimeMode = allowedRuntimeModes[idx]
                                }
                            }
                        )
                        Picker("执行权限 · RuntimeMode", selection: runtimeIndexBinding) {
                            ForEach(Array(allowedRuntimeModes.enumerated()), id: \.offset) { idx, mode in
                                Text(KotoStrategyPolicy.displayName(for: mode)).tag(idx)
                            }
                        }
                        .disabled(isReadOnly || model.isUpdatingSessionSettings)

                        let interactionModes = KotoStrategyPolicy.allInteractionModes
                        let interactionIndexBinding = Binding<Int>(
                            get: {
                                interactionModes.firstIndex(of: selectedInteractionMode) ?? 0
                            },
                            set: { idx in
                                if interactionModes.indices.contains(idx) {
                                    selectedInteractionMode = interactionModes[idx]
                                }
                            }
                        )
                        Picker("交互模式 · InteractionMode", selection: interactionIndexBinding) {
                            ForEach(Array(interactionModes.enumerated()), id: \.offset) { idx, mode in
                                Text(KotoStrategyPolicy.displayName(for: mode)).tag(idx)
                            }
                        }
                        .disabled(isReadOnly || model.isUpdatingSessionSettings)
                    } header: {
                        Text("双轴执行策略")
                    } footer: {
                        let ceilingName = KotoStrategyPolicy.displayName(for: model.activeSessionEffectiveMaxRuntimeMode)
                        if isReadOnly {
                            Text("目标 Machine 当前离线，策略与模型设置暂不可修改（上限：\(ceilingName)）。")
                        } else {
                            Text("\(KotoStrategyPolicy.shortDescription(for: selectedRuntimeMode)) · 上限：\(ceilingName)")
                        }
                    }

                    if let errorMsg = model.sessionSettingsErrorMessage, !errorMsg.isEmpty {
                        Section {
                            Text(errorMsg)
                                .font(.system(size: 12.5))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        }
                    }

                    // Cross-boundary actions: Hand back to Mind / Handoff
                    Section("上下文接力与接管") {
                        Button {
                            model.handBackCodingSessionToMind(session)
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "sparkles")
                                    .foregroundStyle(KotoDesignTokens.accentColor)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("交回 Mind 接管")
                                        .font(.system(size: 14.5, weight: .semibold))
                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                    Text(
                                        session.sourceMindSessionId != nil
                                            ? "返回源 Mind Session 并携带本会话 @koto:// 引用"
                                            : "切回 Mind 对话并携带本会话 @koto:// 引用"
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
                                Image(systemName: "arrow.triangle.swap")
                                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("发起 Handoff")
                                        .font(.system(size: 14.5, weight: .semibold))
                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                    Text("生成结构化交接简报，在同机切换 Harness 或跨 Machine 续接")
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
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 14, weight: .semibold))
                    }
                    .accessibilityLabel("取消")
                }

                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        commitSettings()
                    } label: {
                        if model.isUpdatingSessionSettings {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "checkmark")
                                .font(.system(size: 14, weight: .bold))
                        }
                    }
                    .disabled(isReadOnly || model.isUpdatingSessionSettings || session == nil)
                    .accessibilityLabel("应用会话设置")
                }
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
        let pres = pickerPresentation
        selectedModelId = pres?.activeModelId ?? session.model ?? availableModels.first?.id ?? ""
        selectedThinkingLevel = pres?.activeThinkingLevel ?? session.thinkingLevel ?? availableThinkingLevels.first?.value ?? ""
        selectedRuntimeMode = KotoStrategyPolicy.clamped(
            session.runtimeMode,
            ceiling: model.activeSessionEffectiveMaxRuntimeMode
        )
        selectedInteractionMode = session.interactionMode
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
            runtimeMode: selectedRuntimeMode,
            interactionMode: selectedInteractionMode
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

    private let supportedHarnesses: [KotoHarnessId] = [.antigravity, .codex, .claude]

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
                                        Image(systemName: "exclamationmark.triangle.fill")
                                            .font(.system(size: 11))
                                            .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                            .padding(.top, 2)
                                        Text(warning)
                                            .font(.system(size: 12))
                                            .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                    }
                                }
                            }
                        }
                    }

                    Section("目标 Machine 与 Project") {
                        if recommendations.isEmpty {
                            Text("暂无可用目标 Project")
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        } else {
                            Picker("目标 Project", selection: $selectedTargetProjectId) {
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
                        Picker("目标 Harness", selection: harnessIndexBinding) {
                            ForEach(Array(supportedHarnesses.enumerated()), id: \.offset) { idx, harnessId in
                                Text(KotoHarnessDescriptor.descriptor(for: harnessId).displayName)
                                    .tag(idx)
                            }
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
            .navigationTitle("发起 Handoff")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 14, weight: .semibold))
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
                            Text("开始接力")
                                .font(.system(size: 14, weight: .semibold))
                        }
                    }
                    .disabled(!isTargetWritable || model.isExecutingHandoff || selectedProject == nil)
                }
            }
            .onAppear {
                initializeDefaults()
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
