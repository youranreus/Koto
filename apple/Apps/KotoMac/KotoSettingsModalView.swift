import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Grok Bot-inspired centered rounded solid settings modal for KotoMac (Issue #40, Variant A).
/// - Dim backdrop scrim inside the main window; dismisses on outside click, `Esc`, or top-right `×`.
/// - Left minimal 3-tab navigation (`Harness 与模型` / `通用` / `Project`) + right grouped fine-bordered cards.
/// - Strictly solid surfaces with 0.5pt semantic borders per docs/spec/koto-v1.md §5.3 & ADR-0006.
struct KotoSettingsModalView: View {
    @Bindable var model: KotoMacWorkbenchModel

    @State private var expandedAdvancedHarnessKeys: Set<String> = []
    @State private var cliPathDraftsByHarnessKey: [String: String] = [:]
    @State private var editingProjectId: String?
    @State private var projectSetupCommandDraft: String = ""
    @State private var confirmingRemoveProjectId: String?

    var body: some View {
        GeometryReader { proxy in
            let modalWidth = min(768, max(620, proxy.size.width - 64))
            let modalHeight = min(590, max(480, proxy.size.height - 64))

            ZStack {
                KotoDesignTokens.Colors.modalScrim
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture {
                        model.closeSettings()
                    }

                HStack(spacing: 0) {
                    leftNavigationPane
                        .frame(width: 192)

                    Rectangle()
                        .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.85))
                        .frame(width: 0.5)

                    rightContentPane
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .frame(width: modalWidth, height: modalHeight)
                .background(KotoDesignTokens.Colors.modalBackground)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.95), lineWidth: 0.5)
                )
                .shadow(color: Color.black.opacity(0.24), radius: 32, x: 0, y: 14)
                .overlay(alignment: .topTrailing) {
                    closeButton
                        .padding(.top, 14)
                        .padding(.trailing, 14)
                }
                .overlay(alignment: .bottom) {
                    if let feedback = model.settingsFeedbackMessage {
                        KotoFeedbackToastPill(message: feedback)
                            .padding(.bottom, 16)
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
            syncCliDraftsFromCatalog()
        }
        .onChange(of: model.store.harnessCatalog?.updatedAt) { _, _ in
            syncCliDraftsFromCatalog()
        }
    }

    // MARK: - Left Navigation Sidebar

    private var leftNavigationPane: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("设置")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .padding(.horizontal, 10)
                .padding(.top, 18)
                .padding(.bottom, 10)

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

            navigationFooterSummary
                .padding(.horizontal, 10)
                .padding(.bottom, 14)
        }
        .padding(.horizontal, 10)
        .frame(maxHeight: .infinity, alignment: .topLeading)
        .background(KotoDesignTokens.Colors.modalNavBackground)
    }

    private var navigationFooterSummary: some View {
        let machineInfo = KotoMachineConnectionBadge.summary(
            for: model.store.connectionState,
            machineName: model.store.machine?.name
        )
        let hubInfo = KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)
        let readyCount = model.readyEnabledHarnessCount
        let totalCount = model.orderedHarnessEntries.count

        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Circle()
                    .fill(machineInfo.color)
                    .frame(width: 6.5, height: 6.5)
                Text("本机 · \(machineInfo.stateLabel)")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
            }
            if model.store.isHubConfigured {
                HStack(spacing: 6) {
                    Circle()
                        .fill(hubInfo.tint)
                        .frame(width: 6.5, height: 6.5)
                    Text("Hub · \(hubInfo.label)")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
            }
            Text("\(readyCount) / \(totalCount) 个已就绪")
                .font(.system(size: 10.5))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
    }

    // MARK: - Right Content Pane

    private var rightContentPane: some View {
        VStack(alignment: .leading, spacing: 0) {
            rightHeader
                .padding(.top, 18)
                .padding(.leading, 22)
                .padding(.trailing, 52)
                .padding(.bottom, 12)

            if let errorMessage = model.settingsErrorMessage {
                KotoInlineErrorBanner(message: errorMessage) {
                    model.settingsErrorMessage = nil
                }
                .padding(.horizontal, 22)
                .padding(.bottom, 10)
            }

            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 14) {
                    switch model.selectedSettingsTab {
                    case .harness:
                        harnessTabContent
                    case .hub:
                        hubTabContent
                    case .general:
                        generalTabContent
                    case .project:
                        projectTabContent
                    }
                }
                .padding(.horizontal, 22)
                .padding(.top, 2)
                .padding(.bottom, 24)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var rightHeader: some View {
        HStack(alignment: .center, spacing: 12) {
            Text(model.selectedSettingsTab.title)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

            Spacer(minLength: 8)

            if model.selectedSettingsTab == .harness {
                KotoPlainRefreshIconButton(
                    isRefreshing: model.isRefreshingAllHarnesses,
                    isDisabled: model.store.isLocalMachineReadOnly || model.isRefreshingAllHarnesses,
                    helpText: "刷新全部智能体提供商"
                ) {
                    model.refreshAllHarnesses()
                }
            } else if model.selectedSettingsTab == .hub && model.store.isHubConfigured {
                KotoPlainRefreshIconButton(
                    isRefreshing: false,
                    isDisabled: false,
                    helpText: "刷新 Hub 与远端设备状态"
                ) {
                    model.reconnectHubFromSettings()
                }
            } else if model.selectedSettingsTab == .project && !model.store.projects.isEmpty {
                Button {
                    model.presentRegisterProjectPicker(allowsMultipleSelection: true)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "folder.badge.plus")
                            .font(.system(size: 11.5, weight: .medium))
                        Text("添加本地目录…")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5.5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(model.store.isLocalMachineReadOnly ? KotoDesignTokens.Colors.textTertiary.opacity(0.4) : KotoDesignTokens.accentColor)
                    )
                }
                .buttonStyle(.plain)
                .disabled(model.store.isLocalMachineReadOnly)
                .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
            }
        }
    }

    private var closeButton: some View {
        Button {
            model.closeSettings()
        } label: {
            Image(systemName: "xmark")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .frame(width: 26, height: 26)
                .background(Circle().fill(KotoDesignTokens.Colors.surfaceHover.opacity(0.75)))
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .help("关闭设置（Esc）")
    }

    // MARK: - Tab 1: Harness & Models (Grok Bot Grouped Cards)

    private var harnessTabContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(model.orderedHarnessEntries, id: \.kotoStableKey) { entry in
                harnessCard(entry)
            }
        }
    }

    private func harnessCard(_ entry: KotoHarnessCatalogEntry) -> some View {
        let key = KotoHarnessSettingsPresentation.key(for: entry.harnessId)
        let isProbing = model.isProbingHarness(entry.harnessId)
        let isUpdating = model.isUpdatingHarnessConfig(entry.harnessId)
        let probeInfo = KotoHarnessProbePresentation.make(
            harnessId: entry.harnessId,
            status: entry.status,
            installHint: entry.installHint,
            isProbing: isProbing
        )
        let isAdvancedExpanded = expandedAdvancedHarnessKeys.contains(key)
        let isToggleEnabled = Binding(
            get: { entry.enabled },
            set: { newValue in
                model.setHarnessEnabled(entry.harnessId, enabled: newValue)
            }
        )

        return KotoSettingsCard {
            VStack(alignment: .leading, spacing: 0) {
                // Header row: Real brand icon + Name + Transport + Status Pill + Re-probe + Native Switch
                HStack(spacing: 10) {
                    KotoHarnessIconBox(harnessId: entry.harnessId, size: 30, iconSize: 17)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(entry.displayName)
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                            Text(KotoHarnessSettingsPresentation.transportSubtitle(for: entry.harnessId))
                                .font(.system(size: 10.5, weight: .regular, design: .monospaced))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                            KotoHarnessProbeStatusPill(
                                presentation: probeInfo,
                                isProbing: isProbing
                            )
                        }

                        Text(harnessSubtitleLine(for: entry))
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 8)

                    KotoPlainRefreshIconButton(
                        isRefreshing: isProbing,
                        isDisabled: model.store.isLocalMachineReadOnly || isProbing,
                        helpText: "刷新 \(entry.displayName) 状态"
                    ) {
                        model.refreshSingleHarness(entry.harnessId)
                    }

                    Toggle("", isOn: isToggleEnabled)
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.small)
                        .disabled(model.store.isLocalMachineReadOnly || isUpdating)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)

                // Ready state: Default Model + Default Thinking Level rows
                if entry.status == .ready {
                    settingsHairline
                    harnessModelRow(entry, isDisabled: model.store.isLocalMachineReadOnly || !entry.enabled || isUpdating)
                    settingsHairline
                    harnessThinkingRow(entry, isDisabled: model.store.isLocalMachineReadOnly || !entry.enabled || isUpdating)
                } else if probeInfo.showsCommandHelper, let command = probeInfo.recommendedCommand {
                    // Not installed / Not authenticated / Error command helper bar
                    KotoHarnessCommandHelperBar(
                        command: command,
                        copyActionTitle: probeInfo.helperActionTitle,
                        onCopy: { model.copyCommandToPasteboard(command) },
                        onOpenTerminal: { model.openCommandInTerminal(command) }
                    )
                    .padding(.horizontal, 14)
                    .padding(.bottom, 11)
                }

                // Expandable footer: Custom CLI path & Detected models catalog
                settingsHairline
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) {
                        if isAdvancedExpanded {
                            expandedAdvancedHarnessKeys.remove(key)
                        } else {
                            expandedAdvancedHarnessKeys.insert(key)
                            if cliPathDraftsByHarnessKey[key] == nil {
                                cliPathDraftsByHarnessKey[key] = entry.cliPath ?? ""
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: isAdvancedExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                        Text(
                            entry.models.isEmpty
                                ? "高级配置：自定义 CLI 路径"
                                : "高级配置：自定义 CLI 路径与 \(entry.models.count) 个可用模型"
                        )
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        Spacer(minLength: 8)

                        Text(entry.cliPath ?? entry.resolvedCliPath ?? "自动查找 PATH")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.75))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()

                if isAdvancedExpanded {
                    settingsHairline
                    harnessAdvancedSection(entry, key: key, isUpdating: isUpdating || isProbing)
                }
            }
        }
    }

    private func harnessModelRow(_ entry: KotoHarnessCatalogEntry, isDisabled: Bool) -> some View {
        let effectiveId = KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)
        let currentLabel = entry.models.first(where: { $0.id == effectiveId })?.name
            ?? effectiveId
            ?? "暂无可用模型"

        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("默认模型")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text(entry.models.isEmpty ? "当前暂无可用模型" : "新建会话时优先选用（共 \(entry.models.count) 个可用模型）")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            Spacer(minLength: 8)

            Menu {
                ForEach(entry.models, id: \.id) { modelInfo in
                    Button {
                        model.setHarnessDefaultModel(entry: entry, modelId: modelInfo.id)
                    } label: {
                        if modelInfo.id == effectiveId {
                            Label(modelInfo.name, systemImage: "checkmark")
                        } else {
                            Text(modelInfo.name)
                        }
                    }
                }
            } label: {
                KotoCompactDropdownCapsule(
                    title: currentLabel,
                    isDisabled: isDisabled || entry.models.isEmpty
                )
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(isDisabled || entry.models.isEmpty)
            .kotoPointerCursor(!isDisabled && !entry.models.isEmpty)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
    }

    private func harnessThinkingRow(_ entry: KotoHarnessCatalogEntry, isDisabled: Bool) -> some View {
        let levels = KotoHarnessModelSelectionPolicy.supportedThinkingLevels(for: entry)
        let effectiveLevel = KotoHarnessModelSelectionPolicy.effectiveThinkingLevel(for: entry)
        let currentLabel = levels.first(where: { $0.value == effectiveLevel })?.label
            ?? effectiveLevel
            ?? "不支持"

        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("默认 Thinking 档位")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text(levels.isEmpty ? "当前所选模型不提供离散思考档位" : "随所选模型动态匹配本机支持档位")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            Spacer(minLength: 8)

            Menu {
                ForEach(levels, id: \.value) { option in
                    Button {
                        model.setHarnessDefaultThinkingLevel(entry.harnessId, thinkingLevel: option.value)
                    } label: {
                        if option.value == effectiveLevel {
                            Label(option.label, systemImage: "checkmark")
                        } else {
                            Text(option.label)
                        }
                    }
                }
            } label: {
                KotoCompactDropdownCapsule(
                    title: currentLabel,
                    isDisabled: isDisabled || levels.isEmpty
                )
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(isDisabled || levels.isEmpty)
            .kotoPointerCursor(!isDisabled && !levels.isEmpty)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
    }

    private func harnessAdvancedSection(
        _ entry: KotoHarnessCatalogEntry,
        key: String,
        isUpdating: Bool
    ) -> some View {
        let binding = Binding(
            get: { cliPathDraftsByHarnessKey[key] ?? entry.cliPath ?? "" },
            set: { cliPathDraftsByHarnessKey[key] = $0 }
        )
        let effectiveModelId = KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("CLI 路径")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 56, alignment: .leading)

                TextField(
                    entry.resolvedCliPath ?? "留空按本机 PATH 自动查找",
                    text: binding
                )
                .textFieldStyle(.plain)
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(KotoDesignTokens.Colors.modalCardBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
                .disabled(model.store.isLocalMachineReadOnly || isUpdating)
                .onSubmit {
                    Task {
                        _ = await model.saveHarnessCliPath(entry.harnessId, cliPath: binding.wrappedValue)
                    }
                }

                Button("保存并刷新") {
                    Task {
                        _ = await model.saveHarnessCliPath(entry.harnessId, cliPath: binding.wrappedValue)
                    }
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(Color.white)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(
                            (model.store.isLocalMachineReadOnly || isUpdating)
                                ? KotoDesignTokens.Colors.textTertiary.opacity(0.4)
                                : KotoDesignTokens.accentColor
                        )
                )
                .disabled(model.store.isLocalMachineReadOnly || isUpdating)
                .kotoPointerCursor(!model.store.isLocalMachineReadOnly && !isUpdating)

                if let existingPath = entry.cliPath, !existingPath.isEmpty {
                    Button("清除") {
                        Task {
                            let ok = await model.saveHarnessCliPath(entry.harnessId, cliPath: "")
                            if ok {
                                cliPathDraftsByHarnessKey[key] = ""
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 5)
                    .disabled(model.store.isLocalMachineReadOnly || isUpdating)
                    .kotoPointerCursor(!model.store.isLocalMachineReadOnly && !isUpdating)
                }
            }

            if !entry.models.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("可用模型列表")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(entry.models, id: \.id) { modelInfo in
                            HStack(spacing: 8) {
                                Text(modelInfo.name)
                                    .font(.system(size: 11.5, weight: modelInfo.id == effectiveModelId ? .semibold : .regular))
                                    .foregroundStyle(
                                        modelInfo.id == effectiveModelId
                                            ? KotoDesignTokens.accentColor
                                            : KotoDesignTokens.Colors.textPrimary
                                    )
                                    .lineLimit(1)

                                if modelInfo.id == effectiveModelId {
                                    Text("默认")
                                        .font(.system(size: 9.5, weight: .semibold))
                                        .foregroundStyle(KotoDesignTokens.accentColor)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1)
                                        .background(
                                            Capsule().fill(KotoDesignTokens.accentColor.opacity(0.12))
                                        )
                                }

                                Spacer(minLength: 8)

                                if !modelInfo.supportedThinkingLevels.isEmpty {
                                    Text(modelInfo.supportedThinkingLevels.map(\.label).joined(separator: " / "))
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                        .lineLimit(1)
                                } else {
                                    Text("无离散思考档位")
                                        .font(.system(size: 10.5))
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                }
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.modalCardBackground)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.75), lineWidth: 0.5)
                            )
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.65))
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

    // MARK: - Tab 2: Hub Pairing, Connected Machines & In-App Machine Enroll Issuance

    private var hubTabContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            if model.store.isHubConfigured {
                hubPairedStatusCard
                hubConnectedMachinesSection
                hubIssueMachineEnrollSection
            } else {
                hubUnpairedEnrollSection
            }
        }
    }

    private var hubUnpairedEnrollSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader("连接自建 Koto Hub")

            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    // Header description + mode segmented pills
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: "network")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .frame(width: 28, height: 28)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .fill(KotoDesignTokens.accentColor.opacity(0.12))
                                )

                            VStack(alignment: .leading, spacing: 2) {
                                Text("尚未配对 Hub（当前为纯本机模式）")
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                Text("在自建 VPS 上运行 `koto-hub enroll issue --role client` 获取一次性配对 URI 或配对码，即可将本机与远端 Machine 统一纳入工作台。")
                                    .font(.system(size: 11))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }

                        HStack(spacing: 4) {
                            ForEach(HubPairingInputMode.allCases) { mode in
                                let isSelected = model.hubPairingMode == mode
                                Button {
                                    model.hubPairingMode = mode
                                    model.settingsErrorMessage = nil
                                } label: {
                                    Text(mode.label)
                                        .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                                        .foregroundStyle(isSelected ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 4.5)
                                        .background(
                                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                                .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : Color.clear)
                                        )
                                }
                                .buttonStyle(.plain)
                                .kotoPointerCursor()
                            }
                        }
                        .padding(3)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)

                    settingsHairline

                    VStack(alignment: .leading, spacing: 10) {
                        if model.hubPairingMode == .uri {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("配对 URI（koto://enroll?...）")
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                TextField(
                                    "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=...&role=client",
                                    text: $model.hubEnrollURIInput
                                )
                                .textFieldStyle(.plain)
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 6.5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.sidebarBackground)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                )
                                .onSubmit {
                                    model.enrollHubFromSettings()
                                }
                            }
                        } else {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Hub 地址")
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                TextField("https://hub.example.com", text: $model.hubManualURLInput)
                                    .textFieldStyle(.plain)
                                    .font(KotoDesignTokens.Typography.monoCaption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 6.5)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                            .fill(KotoDesignTokens.Colors.sidebarBackground)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                    )
                            }

                            VStack(alignment: .leading, spacing: 4) {
                                Text("一次性 Client 配对码")
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                TextField("粘贴 10 分钟内有效的一次性配对码", text: $model.hubManualCodeInput)
                                    .textFieldStyle(.plain)
                                    .font(KotoDesignTokens.Typography.monoCaption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 6.5)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                            .fill(KotoDesignTokens.Colors.sidebarBackground)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                    )
                                    .onSubmit {
                                        model.enrollHubFromSettings()
                                    }
                            }
                        }

                        VStack(alignment: .leading, spacing: 4) {
                            Text("本设备名称")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            TextField("MacBook Pro", text: $model.hubDeviceNameInput)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 6)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.sidebarBackground)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                )
                        }

                        HStack(spacing: 10) {
                            Button {
                                model.enrollHubFromSettings()
                            } label: {
                                HStack(spacing: 6) {
                                    if model.isEnrollingHub {
                                        ProgressView()
                                            .controlSize(.mini)
                                            .tint(.white)
                                    }
                                    Text(model.isEnrollingHub ? "正在配对…" : "配对并连接 Hub")
                                        .font(.system(size: 12, weight: .semibold))
                                }
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 6.5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(model.isEnrollingHub ? KotoDesignTokens.accentColor.opacity(0.6) : KotoDesignTokens.accentColor)
                                )
                            }
                            .buttonStyle(.plain)
                            .disabled(model.isEnrollingHub)
                            .kotoPointerCursor(!model.isEnrollingHub)

                            Text("凭证独立存储于本机钥匙串（不经 iCloud 同步）")
                                .font(.system(size: 10.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        .padding(.top, 2)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                }
            }
        }
    }

    private var hubPairedStatusCard: some View {
        let summary = KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)
        let credential = model.store.hubCredential

        return VStack(alignment: .leading, spacing: 8) {
            sectionHeader("Hub 连接状态")

            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 10) {
                        Circle()
                            .fill(summary.tint)
                            .frame(width: 9, height: 9)

                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text("自建 Hub")
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                                Text(summary.label)
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(summary.tint)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1.5)
                                    .background(
                                        Capsule().fill(summary.tint.opacity(0.14))
                                    )
                            }

                            Text(credential?.hubUrl ?? summary.detail ?? "—")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.middle)

                            if let detail = summary.detail, detail != credential?.hubUrl {
                                Text(detail)
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .lineLimit(2)
                            }
                        }

                        Spacer(minLength: 8)

                        if !summary.isConnected {
                            Button("重连") {
                                model.reconnectHubFromSettings()
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                            )
                            .kotoPointerCursor()
                        }

                        Button {
                            model.isConfirmingHubUnpair = true
                        } label: {
                            Text("解除配对")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.10))
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(model.isUnpairingHub)
                        .kotoPointerCursor(!model.isUnpairingHub)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)

                    if let credential {
                        settingsHairline
                        HStack(spacing: 14) {
                            Text("Device ID: \(credential.deviceId)")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer(minLength: 4)
                            if let hubState = model.store.hubState {
                                Text("在线 Machine: \(hubState.connectedMachineCount) · 在线 Client: \(hubState.connectedClientCount)")
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                    }

                    if model.isConfirmingHubUnpair {
                        settingsHairline
                        HStack(spacing: 10) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                            Text("确认解除与 Hub 的配对？本机钥匙串凭证与远端缓存将被清除，本机回环 ADE 不受影响。")
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 4)
                            Button("取消") {
                                model.isConfirmingHubUnpair = false
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .kotoPointerCursor()

                            Button(model.isUnpairingHub ? "解除中…" : "确认解除") {
                                model.unpairHubFromSettings()
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4.5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.statusDanger)
                            )
                            .disabled(model.isUnpairingHub)
                            .kotoPointerCursor(!model.isUnpairingHub)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(KotoDesignTokens.Colors.statusDanger.opacity(0.06))
                    }
                }
            }
        }
    }

    private var hubConnectedMachinesSection: some View {
        let machines = model.store.machines

        return VStack(alignment: .leading, spacing: 8) {
            sectionHeader("已接入 Machine（\(machines.count)）")

            KotoSettingsCard {
                if machines.isEmpty {
                    Text("暂未发现已接入的 Machine。可使用下方按钮签发一次性 Machine 配对码接入新设备。")
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(machines.enumerated()), id: \.element.machineId) { index, machine in
                            if index > 0 {
                                settingsHairline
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

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Image(systemName: isLocal ? "laptopcomputer" : "server.rack")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(machine.name)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)

                        if isLocal {
                            Text("本机回环")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(
                                    Capsule().fill(KotoDesignTokens.accentColor.opacity(0.12))
                                )
                        }

                        if isPanicLocked {
                            Text("熔断锁定")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(
                                    Capsule().fill(KotoDesignTokens.Colors.statusDanger.opacity(0.14))
                                )
                        }
                    }

                    Text("\(machine.platform)/\(machine.arch) · \(projectCount) Project · \(sessionCount) 会话")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                }

                Spacer(minLength: 8)

                HStack(spacing: 4) {
                    Circle()
                        .fill(badge.tint)
                        .frame(width: 6, height: 6)
                    Text(badge.label)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(badge.tint)
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 2.5)
                .background(
                    Capsule().fill(badge.tint.opacity(0.13))
                )
            }

            machinePolicyControlsRow(for: machine)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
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

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                HStack(spacing: 3.5) {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 9))
                    Text("只读上限：\(KotoDispatchPolicyPresentation.rawLabel(for: machine.localCeiling)) / \(KotoStrategyPolicy.displayName(for: machine.mindMaxRuntimeMode))")
                        .font(.system(size: 10.5, design: .monospaced))
                }
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                Spacer(minLength: 4)

                if isBusy {
                    ProgressView()
                        .controlSize(.mini)
                }
            }

            HStack(spacing: 10) {
                HStack(spacing: 5) {
                    Text("生效授权")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    Menu {
                        ForEach(Array(allowedAuths.enumerated()), id: \.offset) { _, level in
                            Button {
                                model.updateMachineAuthorizationPolicy(
                                    machineId: machine.machineId,
                                    authorizationLevel: level
                                )
                            } label: {
                                if level == effectiveAuth {
                                    Label(
                                        KotoDispatchPolicyPresentation.displayLabel(for: level),
                                        systemImage: "checkmark"
                                    )
                                } else {
                                    Text(KotoDispatchPolicyPresentation.displayLabel(for: level))
                                }
                            }
                        }
                    } label: {
                        KotoCompactDropdownCapsule(
                            title: KotoDispatchPolicyPresentation.shortLabel(for: effectiveAuth),
                            isDisabled: !canMutate
                        )
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .disabled(!canMutate)
                    .kotoPointerCursor(canMutate)
                }

                HStack(spacing: 5) {
                    Text("Mind 权限")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    Menu {
                        ForEach(Array(allowedMindModes.enumerated()), id: \.offset) { _, mode in
                            Button {
                                model.updateMachineAuthorizationPolicy(
                                    machineId: machine.machineId,
                                    mindMaxRuntimeMode: mode
                                )
                            } label: {
                                if mode == effectiveMindMode {
                                    Label(KotoStrategyPolicy.displayName(for: mode), systemImage: "checkmark")
                                } else {
                                    Text(KotoStrategyPolicy.displayName(for: mode))
                                }
                            }
                        }
                    } label: {
                        KotoCompactDropdownCapsule(
                            title: KotoStrategyPolicy.displayName(for: effectiveMindMode),
                            isDisabled: !canMutate
                        )
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .disabled(!canMutate)
                    .kotoPointerCursor(canMutate)
                }

                Spacer(minLength: 0)
            }
        }
        .padding(.top, 2)
    }

    private var hubIssueMachineEnrollSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader("接入新的 Machine（端内代签一次性配对码）")

            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 9) {
                        Text("为另一台电脑或云主机签发 10 分钟一次性 `machine` 配对码。遵循安全约束（ADR-0009），端内仅可代签 `machine` 配对码，新增 `client` 配对码请仅在 VPS 终端执行 `koto-hub enroll issue --role client`。")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)

                        HStack(spacing: 8) {
                            TextField("设备备注（可选，例如：云主机 / 公司 Mac）", text: $model.machineEnrollLabelInput)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 6)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.sidebarBackground)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                )
                                .disabled(!model.store.isHubConnected || model.isIssuingMachineEnrollCode)

                            Button {
                                model.issueMachineEnrollCodeFromSettings()
                            } label: {
                                HStack(spacing: 5) {
                                    if model.isIssuingMachineEnrollCode {
                                        ProgressView()
                                            .controlSize(.mini)
                                            .tint(.white)
                                    } else {
                                        Image(systemName: "qrcode")
                                            .font(.system(size: 11.5, weight: .semibold))
                                    }
                                    Text(model.isIssuingMachineEnrollCode ? "签发中…" : "签发 Machine 配对码")
                                        .font(.system(size: 11.5, weight: .semibold))
                                }
                                .foregroundStyle(.white)
                                .padding(.horizontal, 11)
                                .padding(.vertical, 6.5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(
                                            (!model.store.isHubConnected || model.isIssuingMachineEnrollCode)
                                                ? KotoDesignTokens.Colors.textTertiary.opacity(0.4)
                                                : KotoDesignTokens.accentColor
                                        )
                                )
                            }
                            .buttonStyle(.plain)
                            .disabled(!model.store.isHubConnected || model.isIssuingMachineEnrollCode)
                            .kotoPointerCursor(model.store.isHubConnected && !model.isIssuingMachineEnrollCode)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)

                    if let issued = model.issuedMachineEnrollResult {
                        settingsHairline
                        issuedMachineEnrollCard(issued)
                    }
                }
            }
        }
    }

    private func issuedMachineEnrollCard(_ issued: KotoHubEnrollIssueMachineResult) -> some View {
        let command = KotoMachineEnrollCommandFormatter.command(for: issued.enrollUri)
        let qrImage = KotoQRCodeRenderer.renderCGImage(from: issued.enrollUri, scale: 6.0)

        return HStack(alignment: .top, spacing: 14) {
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
                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                    )
            }

            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Text("一次性 Machine 配对凭证")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    if let label = issued.label, !label.isEmpty {
                        Text(label)
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(
                                Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                    }

                    Spacer(minLength: 4)

                    Text("有效期 \(issued.ttlSeconds / 60) 分钟")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text("在目标电脑 / VPS 终端运行：")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    Text(command)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .textSelection(.enabled)
                        .lineLimit(3)
                        .padding(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .fill(KotoDesignTokens.Colors.modalCardBackground)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                }

                HStack(spacing: 8) {
                    Button {
                        model.copyCommandToPasteboard(command)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "doc.on.doc")
                                .font(.system(size: 10.5, weight: .medium))
                            Text("复制 enroll 命令")
                                .font(.system(size: 11, weight: .medium))
                        }
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4.5)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .fill(KotoDesignTokens.Colors.modalCardBackground)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()

                    Button {
                        model.copyToPasteboard(issued.enrollUri)
                        model.showSettingsFeedback("已复制配对 URI")
                    } label: {
                        Text("复制 URI")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4.5)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.75))
    }

    // MARK: - Tab 3: General (Editor Preference + ADR-0005 Read-Only Ceiling + Reopen Onboarding)

    private var generalTabContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionHeader("本机 Machine 后台服务")

            localMachineServiceSettingsCard

            sectionHeader("本机偏好")

            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    // Default External Editor (shared with Info Popover Split Row)
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("默认外部编辑器")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("与项目信息浮层中的「在编辑器中打开」Split Row 共享同一偏好")
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }

                        Spacer(minLength: 8)

                        Menu {
                            ForEach(model.availableExternalEditors) { editor in
                                Button {
                                    model.setDefaultExternalEditor(editor)
                                } label: {
                                    if editor == model.defaultExternalEditor {
                                        Label(editor.displayName, systemImage: "checkmark")
                                    } else {
                                        Text(editor.displayName)
                                    }
                                }
                            }
                        } label: {
                            HStack(spacing: 6) {
                                KotoExternalEditorIcon(editor: model.defaultExternalEditor, size: 14)
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                Text(model.defaultExternalEditor.displayName)
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5.5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                            )
                        }
                        .menuStyle(.borderlessButton)
                        .menuIndicator(.hidden)
                        .fixedSize()
                        .kotoPointerCursor()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)

                    settingsHairline

                    // Reopen 2-step Onboarding
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("初始化引导")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("重新配置本机智能体提供商或添加项目")
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }

                        Spacer(minLength: 8)

                        Button("重新打开初始化引导") {
                            model.reopenOnboardingFromSettings()
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 5.5)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                        .kotoPointerCursor()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                }
            }

            HStack(spacing: 8) {
                sectionHeader("本机安全上限（ADR-0005 · 仅本机配置文件权威）")
                Spacer(minLength: 0)
                HStack(spacing: 4) {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 9.5, weight: .semibold))
                    Text("只读")
                        .font(.system(size: 10.5, weight: .semibold))
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 2.5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
            }

            KotoSettingsCard {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(model.securityCeilingRows.enumerated()), id: \.element.id) { index, row in
                        if index > 0 {
                            settingsHairline
                        }
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(row.key)
                                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                Text(row.title)
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            }
                            Spacer(minLength: 8)
                            VStack(alignment: .trailing, spacing: 1) {
                                Text(row.rawValue)
                                    .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                Text(row.displayValue)
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8.5)
                    }

                    settingsHairline

                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("为防远程或回环提权，以上安全上限不可在 UI 中修改，请直接编辑本机文件。")
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            Text(model.localConfigFileURL.path)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }

                        Spacer(minLength: 8)

                        Button {
                            model.openLocalConfigJSON()
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "doc.text")
                                    .font(.system(size: 11, weight: .medium))
                                Text("打开 config.json")
                                    .font(.system(size: 11.5, weight: .medium))
                            }
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5.5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.modalCardBackground)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                            )
                        }
                        .buttonStyle(.plain)
                        .kotoPointerCursor()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.75))
                }
            }

            if let localMachine = model.store.machine {
                sectionHeader("本机 Mind 授权策略（上限内收紧）")

                KotoSettingsCard {
                    machinePolicyControlsRow(for: localMachine)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                }
            }
        }
        .alert("确认重置本机 Machine 数据？", isPresented: $model.isResetLocalMachineDataConfirmPresented) {
            Button("取消", role: .cancel) {}
            Button("停止服务并清空数据", role: .destructive) {
                model.resetLocalMachineData()
            }
        } message: {
            Text("该操作将停止本机 koto-machine 后台服务并删除 \(model.localMachineSnapshot.userdataDirectoryPath) 中的本地数据库、配置与 Hub 配对凭证，且不可恢复。")
        }
    }

    private var localMachineServiceSettingsCard: some View {
        let snapshot = model.localMachineSnapshot
        return KotoSettingsCard {
            VStack(alignment: .leading, spacing: 0) {
                // Row 1: Enable / Disable Local Machine (Client-Only Mode toggle)
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text("启用本机 Machine（后台常驻）")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text(localMachineStatusBadgeText(snapshot.state))
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(localMachineStatusBadgeColor(snapshot.state))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(localMachineStatusBadgeColor(snapshot.state).opacity(0.12))
                                .clipShape(Capsule())
                        }
                        Text(localMachineStatusSubtitle(snapshot.state))
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }

                    Spacer(minLength: 8)

                    Toggle(
                        "",
                        isOn: Binding(
                            get: { snapshot.preferenceEnabled },
                            set: { model.setLocalMachineEnabled($0) }
                        )
                    )
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .labelsHidden()
                    .disabled(model.isUpdatingLocalMachineService)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)

                // Contextual action row: External CLI takeover / System Settings approval / One-click Hub enroll
                if snapshot.state.isExternalCLI
                    || snapshot.state == .requiresApproval
                    || (snapshot.state.isLocalMachineAvailable && model.store.isHubConnected) {
                    settingsHairline

                    HStack(spacing: 8) {
                        if snapshot.state.isExternalCLI && snapshot.hasEmbeddedPayload {
                            Button("一键切换为 App 托管") {
                                model.takeOverExternalCLILocalMachine()
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .disabled(model.isUpdatingLocalMachineService)
                        }

                        if snapshot.state == .requiresApproval {
                            Button("打开系统设置 → 登录项与扩展") {
                                model.openSystemSettingsLoginItems()
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                        }

                        if snapshot.state.isLocalMachineAvailable && model.store.isHubConnected {
                            Button(model.isEnrollingLocalMachine ? "正在配对本机…" : "一键配对当前 Hub") {
                                model.enrollLocalMachineWithActiveHub()
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(model.isEnrollingLocalMachine)
                        }

                        Spacer(minLength: 0)

                        Button("刷新状态") {
                            model.refreshLocalMachineServiceStatus()
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .kotoPointerCursor()
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9.5)
                }

                // Optional CLI symlink row when embedded payload is present
                if snapshot.hasEmbeddedPayload {
                    settingsHairline

                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("命令行工具软链（koto-machine）")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text(snapshot.cliSymlinkPath)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }

                        Spacer(minLength: 8)

                        Button(snapshot.cliSymlinkInstalled ? "移除软链" : "安装到 ~/.local/bin") {
                            model.toggleCLISymlink()
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                }

                settingsHairline

                // Optional menu bar status icon toggle
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("在菜单栏显示后台状态图标")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        Text("默认关闭；Cmd+Q 退出 KotoMac 时本机 Machine 仍会在后台常驻")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }

                    Spacer(minLength: 8)

                    Toggle(
                        "",
                        isOn: Binding(
                            get: { model.showMenuBarStatusItem },
                            set: { model.setShowMenuBarStatusItem($0) }
                        )
                    )
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .labelsHidden()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)

                settingsHairline

                // Explicit dangerous action: Reset ~/.koto/userdata/
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("重置本机 Machine 数据")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        Text("关闭开关或卸载 App 默认保留 ~/.koto/userdata/；仅在此处可手动清空")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }

                    Spacer(minLength: 8)

                    Button("重置本机数据…", role: .destructive) {
                        model.isResetLocalMachineDataConfirmPresented = true
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(model.isUpdatingLocalMachineService)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            }
        }
    }

    private func localMachineStatusBadgeText(_ state: LocalMachineServiceState) -> String {
        switch state {
        case .appManagedRunning(let version):
            return version.map { "App 托管 · v\($0)" } ?? "App 托管运行中"
        case .externalCLI(let version, _):
            return version.map { "外部 CLI 托管 · v\($0)" } ?? "外部 CLI 托管"
        case .appManagedStarting:
            return "启动中"
        case .requiresApproval:
            return "需系统批准"
        case .needsMoveToApplications:
            return "需移入应用程序"
        case .disabled:
            return "纯远程 Client"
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
            return "由 SMAppService 后台常驻托管；退出 KotoMac 后继续保持本机与 iOS/Mind 联通。"
        case .externalCLI(_, let path):
            return path.map { "已温和复用外部运行的 CLI 实例（\($0)）。" } ?? "已温和复用外部运行的 CLI 实例。"
        case .appManagedStarting:
            return "正在等待本机 loopback daemon.json 就绪…"
        case .requiresApproval:
            return "请在「系统设置 → 通用 → 登录项与扩展」中允许 Koto 后台运行。"
        case .needsMoveToApplications(let path):
            return "请将 KotoMac.app 从 \(path) 移入 /Applications 后再启用托管。"
        case .disabled:
            return "本机不运行 daemon，仅作为远程客户端访问自建 Hub 上的其他 Machine。"
        case .unavailableInDevelopmentBuild:
            return "当前为 Xcode 零 Node 开发构建，请外部运行 koto-machine 或使用 Release 归档包。"
        case .draining:
            return "正在优雅等待活跃 Coding Session 回合排空（最长 60 秒）…"
        case .error(let msg):
            return msg
        }
    }

    // MARK: - Tab 3: Registered Projects

    private var projectTabContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.store.projects.isEmpty {
                KotoSettingsCard {
                    VStack(spacing: 8) {
                        Image(systemName: "folder.badge.plus")
                            .font(.system(size: 24, weight: .regular))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        Text("尚未添加任何项目")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        Text("Koto 仅管理你主动添加的项目，不会自动扫描磁盘或外部 CLI 历史。")
                            .font(.system(size: 11.5))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .multilineTextAlignment(.center)
                        Button("添加项目…") {
                            model.presentRegisterProjectPicker(allowsMultipleSelection: true)
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.accentColor)
                        )
                        .padding(.top, 4)
                        .disabled(model.store.isLocalMachineReadOnly)
                        .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 28)
                    .padding(.horizontal, 18)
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
                HStack(spacing: 10) {
                    KotoProjectMonogram(
                        projectKey: project.projectId,
                        projectName: project.name,
                        size: 24
                    )

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(project.name)
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)

                            if isRemoteProject {
                                let badge = KotoHubConnectionPresentation.machineStatusBadge(
                                    for: model.store.isHubConnected ? (projectMachine?.status ?? .offline) : .offline
                                )
                                HStack(spacing: 3.5) {
                                    Circle()
                                        .fill(badge.tint)
                                        .frame(width: 5, height: 5)
                                    Text(projectMachine?.name ?? project.machineId)
                                        .font(.system(size: 10, weight: .medium))
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                                .padding(.horizontal, 5.5)
                                .padding(.vertical, 1.5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                                )
                            }

                            if let branch = project.defaultBranch, !branch.isEmpty {
                                Text(branch)
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1.5)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                                    )
                            }
                        }

                        Text(project.rootPath)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }

                    Spacer(minLength: 8)

                    if isConfirmingRemove {
                        HStack(spacing: 6) {
                            Button("取消") {
                                confirmingRemoveProjectId = nil
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .kotoPointerCursor()

                            Button("确认移除") {
                                confirmingRemoveProjectId = nil
                                if editingProjectId == project.projectId {
                                    editingProjectId = nil
                                }
                                model.removeRegisteredProject(projectId: project.projectId)
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.statusDanger)
                            )
                            .disabled(!isProjectWritable || isBusy)
                            .kotoPointerCursor(isProjectWritable && !isBusy)
                        }
                    } else {
                        HStack(spacing: 6) {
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
                            .buttonStyle(.plain)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.75))
                            )
                            .kotoPointerCursor()

                            Button {
                                confirmingRemoveProjectId = project.projectId
                            } label: {
                                Image(systemName: "trash")
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                    .frame(width: 26, height: 24)
                            }
                            .buttonStyle(.plain)
                            .disabled(!isProjectWritable || isBusy)
                            .kotoPointerCursor(isProjectWritable && !isBusy)
                            .help("移除项目（不会删除磁盘源码）")
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)

                if isEditing {
                    settingsHairline
                    VStack(alignment: .leading, spacing: 6) {
                        Text("worktreeSetupCommand（新建受管 Worktree 后自动执行，留空则清除）")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        HStack(spacing: 8) {
                            TextField("例如：pnpm install --frozen-lockfile", text: $projectSetupCommandDraft)
                                .textFieldStyle(.plain)
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5.5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.modalCardBackground)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                )
                                .disabled(!isProjectWritable || isBusy)
                                .onSubmit {
                                    saveProjectCommand(projectId: project.projectId)
                                }

                            Button("保存") {
                                saveProjectCommand(projectId: project.projectId)
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 11)
                            .padding(.vertical, 5.5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(
                                        (!isProjectWritable || isBusy)
                                            ? KotoDesignTokens.Colors.textTertiary.opacity(0.4)
                                            : KotoDesignTokens.accentColor
                                    )
                            )
                            .disabled(!isProjectWritable || isBusy)
                            .kotoPointerCursor(isProjectWritable && !isBusy)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.75))
                } else if let setupCmd = project.worktreeSetupCommand, !setupCmd.isEmpty {
                    settingsHairline
                    HStack(spacing: 6) {
                        Image(systemName: "terminal")
                            .font(.system(size: 10))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        Text("Worktree 初始化：")
                            .font(.system(size: 10.5))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        Text(setupCmd)
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 7)
                    .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.65))
                }

                settingsHairline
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

        return VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 8) {
                Text("Mind 跨机授权（受 Machine 上限封顶）")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                Spacer(minLength: 4)

                if isPolicyBusy {
                    ProgressView()
                        .controlSize(.mini)
                } else if isPanicLocked {
                    Text("已熔断锁定")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                } else if !model.store.canMutatePolicy(forMachineId: project.machineId) {
                    Text("离线只读")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            }

            HStack(spacing: 10) {
                HStack(spacing: 5) {
                    Text("授权档位")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    Menu {
                        ForEach(Array(allowedProjectAuths.enumerated()), id: \.offset) { _, level in
                            Button {
                                model.updateProjectAuthorizationPolicy(
                                    projectId: project.projectId,
                                    authorizationLevel: level
                                )
                            } label: {
                                if level == effectiveProjectAuth {
                                    Label(KotoDispatchPolicyPresentation.shortLabel(for: level), systemImage: "checkmark")
                                } else {
                                    Text(KotoDispatchPolicyPresentation.shortLabel(for: level))
                                }
                            }
                        }
                    } label: {
                        KotoCompactDropdownCapsule(
                            title: KotoDispatchPolicyPresentation.shortLabel(for: effectiveProjectAuth),
                            isDisabled: !canMutate
                        )
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .disabled(!canMutate)
                    .kotoPointerCursor(canMutate)
                }

                HStack(spacing: 5) {
                    Text("Mind 权限")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    Menu {
                        ForEach(Array(allowedMindModes.enumerated()), id: \.offset) { _, mode in
                            Button {
                                model.updateProjectAuthorizationPolicy(
                                    projectId: project.projectId,
                                    mindMaxRuntimeMode: mode
                                )
                            } label: {
                                if mode == effectiveProjectMindMode {
                                    Label(KotoStrategyPolicy.displayName(for: mode), systemImage: "checkmark")
                                } else {
                                    Text(KotoStrategyPolicy.displayName(for: mode))
                                }
                            }
                        }
                    } label: {
                        KotoCompactDropdownCapsule(
                            title: KotoStrategyPolicy.displayName(for: effectiveProjectMindMode),
                            isDisabled: !canMutate
                        )
                    }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .disabled(!canMutate)
                    .kotoPointerCursor(canMutate)
                }

                Spacer(minLength: 4)

                HStack(spacing: 6) {
                    Text("主工作区直写")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Toggle("", isOn: mainWorkspaceBinding)
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.mini)
                        .disabled(!canMutate)
                }
                .help("关闭时（默认），auto-dispatch 强制在受管 Worktree 中新建/Handoff 会话；开启后允许 Mind 直接在主工作区派发")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.45))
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

    // MARK: - Helpers

    private func syncCliDraftsFromCatalog() {
        for entry in model.orderedHarnessEntries {
            let key = KotoHarnessSettingsPresentation.key(for: entry.harnessId)
            if !expandedAdvancedHarnessKeys.contains(key) {
                cliPathDraftsByHarnessKey[key] = entry.cliPath ?? ""
            }
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            .padding(.leading, 2)
    }

    private var settingsHairline: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.75))
            .frame(height: 0.5)
    }
}

// MARK: - Shared Settings & Onboarding UI Components (Real Icons + Fine-Bordered Solid Cards)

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
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(.system(size: 11.5))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .lineLimit(2)
            Spacer(minLength: 4)
            if let onDismiss {
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.1))
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.25), lineWidth: 0.5)
        )
    }
}

struct KotoFeedbackToastPill: View {
    let message: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
            Text(message)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Color.white)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(
            Capsule()
                .fill(Color(red: 0.10, green: 0.11, blue: 0.14).opacity(0.94))
        )
        .shadow(color: Color.black.opacity(0.22), radius: 14, y: 6)
    }
}

struct KotoSettingsCard<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .background(KotoDesignTokens.Colors.modalCardBackground)
            .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.9), lineWidth: 0.5)
            )
    }
}

struct KotoPlainRefreshIconButton: View {
    let isRefreshing: Bool
    var isDisabled: Bool = false
    let helpText: String
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            Group {
                if isRefreshing {
                    ProgressView()
                        .controlSize(.mini)
                } else {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(
                            isDisabled
                                ? KotoDesignTokens.Colors.textTertiary.opacity(0.45)
                                : (isHovered ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
                        )
                }
            }
            .frame(width: 26, height: 26)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                    .fill(isHovered && !isDisabled ? KotoDesignTokens.Colors.surfaceHover : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .kotoPointerCursor(!isDisabled)
        .help(helpText)
        .onHover { hovering in
            isHovered = hovering
        }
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
                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.75), lineWidth: 0.5)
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
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(presentation.tint)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2.5)
        .background(
            Capsule().fill(presentation.tint.opacity(0.12))
        )
    }
}

struct KotoHarnessCommandHelperBar: View {
    let command: String
    let copyActionTitle: String
    let onCopy: () -> Void
    let onOpenTerminal: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Text(command)
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
                .textSelection(.enabled)

            Spacer(minLength: 6)

            Button(action: onCopy) {
                HStack(spacing: 4) {
                    Image(systemName: "doc.on.doc")
                        .font(.system(size: 10, weight: .medium))
                    Text(copyActionTitle)
                        .font(.system(size: 11, weight: .medium))
                }
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4.5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(KotoDesignTokens.Colors.modalCardBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()

            Button(action: onOpenTerminal) {
                HStack(spacing: 4) {
                    Image(systemName: "terminal")
                        .font(.system(size: 10, weight: .medium))
                    Text("在终端中打开")
                        .font(.system(size: 11, weight: .medium))
                }
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4.5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(KotoDesignTokens.Colors.modalCardBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.85), lineWidth: 0.5)
        )
    }
}

struct KotoCompactDropdownCapsule: View {
    let title: String
    var isDisabled: Bool = false

    var body: some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(
                    isDisabled
                        ? KotoDesignTokens.Colors.textTertiary
                        : KotoDesignTokens.Colors.textPrimary
                )
                .lineLimit(1)
            Image(systemName: "chevron.up.chevron.down")
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
        )
        .opacity(isDisabled ? 0.6 : 1)
    }
}

private struct SettingsNavTabButton: View {
    let tab: KotoSettingsTab
    let isSelected: Bool
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: tab.systemImage)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(
                        isSelected
                            ? KotoDesignTokens.Colors.textPrimary
                            : KotoDesignTokens.Colors.textSecondary
                    )
                    .frame(width: 16, alignment: .center)

                Text(tab.title)
                    .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                    .foregroundStyle(
                        isSelected
                            ? KotoDesignTokens.Colors.textPrimary
                            : KotoDesignTokens.Colors.textSecondary
                    )
                    .lineLimit(1)

                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7.5)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(backgroundColor)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(
                        isSelected ? KotoDesignTokens.Colors.borderSubtle.opacity(0.9) : Color.clear,
                        lineWidth: 0.5
                    )
            )
            .shadow(color: isSelected ? Color.black.opacity(0.05) : Color.clear, radius: 2, y: 1)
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
            return KotoDesignTokens.Colors.modalCardBackground
        }
        if isHovered {
            return KotoDesignTokens.Colors.surfaceHover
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
                // Do not steal Escape from modal system panels (e.g. NSOpenPanel) or active text input / IME
                if event.window is NSPanel {
                    return event
                }
                if let textView = event.window?.firstResponder as? NSTextView, textView.hasMarkedText() {
                    return event
                }
                MainActor.assumeIsolated {
                    handler()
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
