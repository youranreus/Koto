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
        let readyCount = model.readyEnabledHarnessCount
        let totalCount = model.orderedHarnessEntries.count

        return VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Circle()
                    .fill(machineInfo.color)
                    .frame(width: 6.5, height: 6.5)
                Text(machineInfo.stateLabel)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
            }
            Text("\(readyCount) / \(totalCount) Harness 就绪")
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
            VStack(alignment: .leading, spacing: 2) {
                Text(model.selectedSettingsTab.title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text(model.selectedSettingsTab.subtitle)
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .lineLimit(2)
            }

            Spacer(minLength: 8)

            if model.selectedSettingsTab == .harness {
                Button {
                    model.refreshAllHarnesses()
                } label: {
                    HStack(spacing: 5) {
                        if model.isRefreshingAllHarnesses {
                            ProgressView()
                                .controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 11, weight: .medium))
                        }
                        Text(model.isRefreshingAllHarnesses ? "探测中…" : "重新探测全部")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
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
                .disabled(model.store.isReadOnly || model.isRefreshingAllHarnesses)
                .kotoPointerCursor(!model.store.isReadOnly && !model.isRefreshingAllHarnesses)
            } else if model.selectedSettingsTab == .project && !model.store.projects.isEmpty {
                Button {
                    model.presentRegisterProjectPicker(allowsMultipleSelection: true)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "folder.badge.plus")
                            .font(.system(size: 11.5, weight: .medium))
                        Text("登记本地目录…")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5.5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(model.store.isReadOnly ? KotoDesignTokens.Colors.textTertiary.opacity(0.4) : KotoDesignTokens.accentColor)
                    )
                }
                .buttonStyle(.plain)
                .disabled(model.store.isReadOnly)
                .kotoPointerCursor(!model.store.isReadOnly)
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

                    Button {
                        model.refreshSingleHarness(entry.harnessId)
                    } label: {
                        HStack(spacing: 4) {
                            if isProbing {
                                ProgressView()
                                    .controlSize(.mini)
                            } else {
                                Image(systemName: "arrow.clockwise")
                                    .font(.system(size: 10.5, weight: .medium))
                            }
                            Text("重测")
                                .font(.system(size: 11, weight: .medium))
                        }
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.7))
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(model.store.isReadOnly || isProbing)
                    .kotoPointerCursor(!model.store.isReadOnly && !isProbing)
                    .help("重新探测 \(entry.displayName)")

                    Toggle("", isOn: isToggleEnabled)
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.small)
                        .disabled(model.store.isReadOnly || isUpdating)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)

                // Ready state: Default Model + Default Thinking Level rows
                if entry.status == .ready {
                    settingsHairline
                    harnessModelRow(entry, isDisabled: model.store.isReadOnly || !entry.enabled || isUpdating)
                    settingsHairline
                    harnessThinkingRow(entry, isDisabled: model.store.isReadOnly || !entry.enabled || isUpdating)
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
                                : "高级配置：自定义 CLI 路径与 \(entry.models.count) 个已探测模型"
                        )
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        Spacer(minLength: 8)

                        Text(entry.cliPath ?? entry.resolvedCliPath ?? "自动探测 PATH")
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
            ?? "未探测到模型"

        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("默认模型")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text(entry.models.isEmpty ? "当前未返回模型目录" : "新建会话时优先选用（共探测到 \(entry.models.count) 个）")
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
                    entry.resolvedCliPath ?? "留空按本机 PATH 自动探测",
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
                .disabled(model.store.isReadOnly || isUpdating)
                .onSubmit {
                    Task {
                        _ = await model.saveHarnessCliPath(entry.harnessId, cliPath: binding.wrappedValue)
                    }
                }

                Button("保存并重测") {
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
                            (model.store.isReadOnly || isUpdating)
                                ? KotoDesignTokens.Colors.textTertiary.opacity(0.4)
                                : KotoDesignTokens.accentColor
                        )
                )
                .disabled(model.store.isReadOnly || isUpdating)
                .kotoPointerCursor(!model.store.isReadOnly && !isUpdating)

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
                    .disabled(model.store.isReadOnly || isUpdating)
                    .kotoPointerCursor(!model.store.isReadOnly && !isUpdating)
                }
            }

            if !entry.models.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("本机探测到的模型目录")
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
            parts.append("已探测到 \(entry.models.count) 个可用模型")
        }
        if let probedAt = entry.probedAt, !probedAt.isEmpty {
            parts.append(KotoRelativeTimeFormatter.format(isoTimestamp: probedAt))
        }
        return parts.isEmpty ? "等待探测" : parts.joined(separator: " · ")
    }

    // MARK: - Tab 2: General (Editor Preference + ADR-0005 Read-Only Ceiling + Reopen Onboarding)

    private var generalTabContent: some View {
        VStack(alignment: .leading, spacing: 14) {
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
                            Text("重新进入 2 步引导，并行探测本机 Harness 或登记本地仓库")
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
                        Text("尚未登记任何本地 Project")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        Text("Koto 仅纳管你显式登记的本地代码仓库，不扫描磁盘或外部 CLI 历史。")
                            .font(.system(size: 11.5))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .multilineTextAlignment(.center)
                        Button("选择本机目录登记…") {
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
                        .disabled(model.store.isReadOnly)
                        .kotoPointerCursor(!model.store.isReadOnly)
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
                            .disabled(model.store.isReadOnly || isBusy)
                            .kotoPointerCursor(!model.store.isReadOnly && !isBusy)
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
                            .disabled(model.store.isReadOnly || isBusy)
                            .kotoPointerCursor(!model.store.isReadOnly && !isBusy)
                            .help("移除 Project 登记（不会删除磁盘源码）")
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
                                .disabled(model.store.isReadOnly || isBusy)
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
                                        (model.store.isReadOnly || isBusy)
                                            ? KotoDesignTokens.Colors.textTertiary.opacity(0.4)
                                            : KotoDesignTokens.accentColor
                                    )
                            )
                            .disabled(model.store.isReadOnly || isBusy)
                            .kotoPointerCursor(!model.store.isReadOnly && !isBusy)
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
