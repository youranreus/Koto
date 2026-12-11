import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Right Mind drawer anchored beside the Mind Session canvas.
/// Uses a calm solid surface with 0.5pt hairline border and flat un-nested sections per docs/spec/koto-v1.md §5.3.
struct KotoMindDrawerView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        HStack(spacing: 0) {
            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle)
                .frame(width: 0.5)

            VStack(alignment: .leading, spacing: 0) {
                drawerHeader
                    .padding(.horizontal, 14)
                    .padding(.top, 38)
                    .padding(.bottom, 10)

                tabBar
                    .padding(.horizontal, 14)
                    .padding(.bottom, 10)

                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderSubtle)
                    .frame(height: 0.5)

                Group {
                    switch model.selectedMindDrawerTab {
                    case .overview:
                        overviewAndSettingsTab
                    case .machines:
                        machinesPostureTab
                    case .kanban:
                        KotoKanbanDrawerSectionView(model: model)
                            .padding(14)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            .background(KotoDesignTokens.Colors.sidebarBackground)
        }
        .onAppear {
            if model.store.isHubConnected && !model.hasLoadedMindSettingsDraft {
                model.loadMindSettings(forceSyncDraft: true)
            }
        }
    }

    // MARK: - Header & 3-Tab Switcher

    private var drawerHeader: some View {
        let anchor = model.mindAnchorPresentation
        return HStack(spacing: 8) {
            Image(systemName: "sparkles")
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)

            VStack(alignment: .leading, spacing: 1) {
                Text("Mind 控制台")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text("Hub · \(anchor.hubStatusLabel)")
                    .font(.system(size: 11))
                    .foregroundStyle(anchor.hubStatusTint)
            }

            Spacer(minLength: 0)

            Button {
                model.refreshMindWorkbenchState()
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .disabled(!model.store.isHubConnected)
            .kotoPointerCursor(model.store.isHubConnected)
            .help("刷新 Mind 状态、配置与看板")

            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    model.isMindDrawerOpen = false
                }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("收起抽屉")
        }
    }

    private var tabBar: some View {
        HStack(spacing: 4) {
            ForEach(KotoMindDrawerTab.allCases) { tab in
                let isSelected = model.selectedMindDrawerTab == tab
                Button {
                    model.selectMindDrawerTab(tab)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: tab.systemImage)
                            .font(.system(size: 10.5, weight: .semibold))
                        Text(tab.title)
                            .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                            .lineLimit(1)
                        if tab == .kanban, model.mindAnchorPresentation.reviewPendingTaskCount > 0 {
                            Text("\(model.mindAnchorPresentation.reviewPendingTaskCount)")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                .padding(.horizontal, 4.5)
                                .padding(.vertical, 0.5)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.16))
                                )
                        }
                    }
                    .foregroundStyle(
                        isSelected
                            ? KotoDesignTokens.Colors.textPrimary
                            : KotoDesignTokens.Colors.textSecondary
                    )
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(isSelected ? KotoDesignTokens.Colors.cardSelected : Color.clear)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .strokeBorder(
                                isSelected ? KotoDesignTokens.Colors.borderSubtle : Color.clear,
                                lineWidth: 0.5
                            )
                    )
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
            }
        }
        .padding(3)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }

    // MARK: - Tab 1: Mind 概览与配置

    private var overviewAndSettingsTab: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                sidecarStatusSection

                sectionDivider

                mindSessionsSection

                sectionDivider

                mindSettingsEditorSection

                if let settings = model.store.mindSettings {
                    sectionDivider
                    managedConstraintsSection(settings)
                }
            }
            .padding(14)
        }
    }

    private var sidecarStatusSection: some View {
        let sidecar = model.store.mindSidecar
        let badge = sidecar.map { KotoMindSettingsPresentation.sidecarBadge(for: $0.status) }

        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Mind 内核运行态")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                if let badge {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(badge.tint)
                            .frame(width: 6, height: 6)
                        Text(badge.label)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(badge.tint)
                    }
                } else {
                    Text(model.store.isHubConnected ? "未上报" : "Hub 离线")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            }

            if let sidecar {
                HStack(spacing: 12) {
                    if let profile = sidecar.profileId, !profile.isEmpty {
                        Label(profile, systemImage: "person.crop.circle")
                    }
                    if sidecar.restartCount > 0 {
                        Label("重启 \(sidecar.restartCount) 次", systemImage: "arrow.counterclockwise")
                    }
                }
                .font(.system(size: 11))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                if let lastError = sidecar.lastError, !lastError.isEmpty {
                    Text(lastError)
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
                }
            }
        }
    }

    private var mindSessionsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Mind Sessions（\(model.store.mindSessions.count)）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                Button {
                    model.createNewMindSession()
                } label: {
                    Label("新建", systemImage: "plus")
                        .font(.system(size: 11, weight: .semibold))
                }
                .buttonStyle(.borderless)
                .foregroundStyle(KotoDesignTokens.accentColor)
                .disabled(!model.store.isHubConnected || model.isMutatingMindSession)
                .kotoPointerCursor(model.store.isHubConnected && !model.isMutatingMindSession)
            }

            if model.store.mindSessions.isEmpty {
                Text("尚未创建 Mind Session。")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(model.store.mindSessions, id: \.sessionId) { session in
                        let isSelected = model.activeMindSessionId == session.sessionId
                        let isRenaming = model.renamingMindSessionId == session.sessionId

                        HStack(spacing: 6) {
                            if isRenaming {
                                TextField("重命名 Mind Session", text: $model.mindRenameDraftTitle)
                                    .textFieldStyle(.roundedBorder)
                                    .font(.system(size: 11.5))
                                    .onSubmit {
                                        model.commitRenameMindSession(sessionId: session.sessionId)
                                    }
                                Button("保存") {
                                    model.commitRenameMindSession(sessionId: session.sessionId)
                                }
                                .buttonStyle(.borderless)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                            } else {
                                Button {
                                    model.selectMindSession(session.sessionId)
                                } label: {
                                    HStack(spacing: 6) {
                                        Circle()
                                            .fill(
                                                session.status == .unknownTurn
                                                    ? KotoDesignTokens.Colors.statusAttention
                                                    : (session.status == .running
                                                        ? KotoDesignTokens.Colors.statusRunning
                                                        : KotoDesignTokens.Colors.textTertiary.opacity(0.45))
                                            )
                                            .frame(width: 6, height: 6)
                                        Text(session.title.isEmpty ? "未命名 Mind Session" : session.title)
                                            .font(.system(size: 12, weight: isSelected ? .semibold : .regular))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                            .lineLimit(1)
                                        Spacer(minLength: 4)
                                        Text(KotoRelativeTimeFormatter.format(isoTimestamp: session.updatedAt))
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .kotoPointerCursor()

                                if model.store.isHubConnected {
                                    Button {
                                        model.beginRenameMindSession(session)
                                    } label: {
                                        Image(systemName: "pencil")
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }
                                    .buttonStyle(.plain)
                                    .kotoPointerCursor()
                                    .help("重命名")

                                    Button {
                                        model.requestDeleteMindSession(session)
                                    } label: {
                                        Image(systemName: "trash")
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    }
                                    .buttonStyle(.plain)
                                    .kotoPointerCursor()
                                    .help("删除")
                                }
                            }
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : Color.clear)
                        )
                    }
                }
            }
        }
    }

    private var mindSettingsEditorSection: some View {
        let settings = model.store.mindSettings
        let canEdit = model.store.isHubConnected && !model.isSavingMindSettings

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("用户可配层设置（/data/hermes/）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                if model.isLoadingMindSettings {
                    ProgressView()
                        .controlSize(.mini)
                }
            }

            if !model.store.isHubConnected && settings == nil {
                Text("连接 Hub 后可查看与修改 Mind 模型、API Key 与 SOUL.md。")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            } else {
                // Provider
                VStack(alignment: .leading, spacing: 4) {
                    Text("Provider")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    HStack(spacing: 6) {
                        TextField("例如：anthropic / openai / openrouter", text: $model.mindSettingsProviderDraft)
                            .textFieldStyle(.roundedBorder)
                            .font(.system(size: 12))
                            .disabled(!canEdit)

                        Menu {
                            ForEach(KotoMindSettingsPresentation.commonProviders, id: \.self) { provider in
                                Button(provider) {
                                    model.mindSettingsProviderDraft = provider
                                }
                            }
                        } label: {
                            Image(systemName: "chevron.down.circle")
                                .font(.system(size: 13))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .menuStyle(.borderlessButton)
                        .menuIndicator(.hidden)
                        .fixedSize()
                        .disabled(!canEdit)
                    }
                }

                // Model
                VStack(alignment: .leading, spacing: 4) {
                    Text("模型（Model）")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    TextField("例如：claude-sonnet-4-6 / gpt-5.4", text: $model.mindSettingsModelDraft)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12, design: .monospaced))
                        .disabled(!canEdit)
                }

                // Reasoning Effort
                VStack(alignment: .leading, spacing: 4) {
                    Text("推理深度（Reasoning Effort）")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Picker("", selection: $model.mindSettingsEffortDraft) {
                        ForEach(KotoMindSettingsPresentation.reasoningEffortOptions, id: \.value) { opt in
                            Text(opt.label).tag(opt.value)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .disabled(!canEdit)
                }

                // API Key (masked on read, optional replace or explicit clear)
                let editedProviderKeyStatus = settings.map {
                    KotoMindSettingsPresentation.apiKeyStatus(
                        forProviderDraft: model.mindSettingsProviderDraft,
                        in: $0
                    )
                }
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("API Key")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        Spacer(minLength: 0)
                        if let editedProviderKeyStatus {
                            Text(editedProviderKeyStatus.summaryText)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(
                                    editedProviderKeyStatus.configured
                                        ? KotoDesignTokens.Colors.statusOnline
                                        : KotoDesignTokens.Colors.textTertiary
                                )
                        }
                    }

                    HStack(spacing: 6) {
                        SecureField("留空保持不变，输入新 Key 覆盖…", text: $model.mindSettingsApiKeyDraft)
                            .textFieldStyle(.roundedBorder)
                            .font(.system(size: 12, design: .monospaced))
                            .disabled(!canEdit)

                        if editedProviderKeyStatus?.configured == true {
                            Button("清除") {
                                model.clearMindApiKey()
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(!canEdit)
                            .kotoPointerCursor(canEdit)
                        }
                    }
                }

                // SOUL.md editor
                VStack(alignment: .leading, spacing: 4) {
                    Text("SOUL.md（Mind 人格与长期原则）")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    TextEditor(text: $model.mindSettingsSoulDraft)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .frame(minHeight: 130, maxHeight: 200)
                        .padding(6)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.canvasBackground)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                        .disabled(!canEdit)
                }

                if let errorMessage = model.mindSettingsErrorMessage {
                    Text(errorMessage)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                } else if let feedback = model.mindSettingsFeedbackMessage {
                    Text(feedback)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                }

                HStack(spacing: 8) {
                    Button {
                        model.saveMindSettings()
                    } label: {
                        Text(model.isSavingMindSettings ? "保存中…" : "保存配置")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(KotoDesignTokens.accentColor)
                    .controlSize(.small)
                    .disabled(!canEdit || !model.hasUnsavedMindSettingsChanges)
                    .kotoPointerCursor(canEdit && model.hasUnsavedMindSettingsChanges)

                    if let settings, model.hasUnsavedMindSettingsChanges {
                        Button("还原") {
                            model.applyMindSettingsToDrafts(settings)
                        }
                        .buttonStyle(.borderless)
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
            }
        }
    }

    private func managedConstraintsSection(_ settings: KotoMindSettings) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: "lock.shield")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Text("托管安全基线（只读 · HERMES_MANAGED_DIR）")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            Text("外部 IM 通道与非回环端口已由 Hub 托管层强制封锁，单一主 Profile「\(settings.managedProfile)」仅经 Hub 内部套接字对外服务。")
                .font(.system(size: 11))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if !settings.managedLockedKeys.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(settings.managedLockedKeys, id: \.self) { key in
                        Text("• \(KotoMindSettingsPresentation.lockedKeyDescription(for: key))")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .padding(.top, 2)
            }
        }
    }

    // MARK: - Tab 2: Machine 状态态势

    private var machinesPostureTab: some View {
        let items = model.machinePostureItems

        return ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("已接入 Machine（\(items.count)）")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Spacer(minLength: 0)
                    Button("Hub 与设备设置") {
                        model.openSettings(tab: .hub)
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .kotoPointerCursor()
                }

                if items.isEmpty {
                    Text("当前尚未检测到已接入的 Machine。")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .padding(.vertical, 16)
                } else {
                    ForEach(items) { item in
                        machinePostureRow(item)
                    }
                }
            }
            .padding(14)
        }
    }

    private func machinePostureRow(_ item: KotoMindMachinePostureItem) -> some View {
        let isHighlighted = model.highlightedMachineIdInDrawer == item.machineId

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle()
                    .fill(item.statusTint)
                    .frame(width: 7.5, height: 7.5)

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(item.name)
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                        if item.isLocal {
                            Text("本机")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(
                                    Capsule().fill(KotoDesignTokens.accentColor.opacity(0.12))
                                )
                        }
                    }
                    Text(item.platformArchLabel)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 0)

                Text(item.statusLabel)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(item.statusTint)
            }

            // Safety ceiling summary (localCeiling + runtime mode ceilings)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text("安全上限")
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Text(item.localCeilingLabel)
                        .fontWeight(.medium)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                }
                HStack(spacing: 10) {
                    Text("人工上限：\(item.maxRuntimeModeLabel)")
                    Text("Mind 上限：\(item.mindMaxRuntimeModeLabel)")
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
            .font(.system(size: 11))

            // Active Coding Session counts + quick @ / Pin actions
            HStack(spacing: 8) {
                Label("\(item.activeCodingSessionCount) 活跃会话", systemImage: "bubble.left.and.text.bubble.right")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                if item.runningSessionCount > 0 {
                    Text("\(item.runningSessionCount) 运行中")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusRunning)
                }

                if item.pendingApprovalCount > 0 {
                    Text("\(item.pendingApprovalCount) 待审批")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }

                Spacer(minLength: 0)

                Button("@引用") {
                    model.stageMindReference(uri: item.machineURI, label: item.name)
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(KotoDesignTokens.accentColor)
                .kotoPointerCursor()

                if model.store.isHubConnected {
                    Button("Pin") {
                        model.addMindSessionPin(uri: item.machineURI, label: item.name)
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .kotoPointerCursor()
                }
            }
        }
        .padding(11)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.cardSelected)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(
                    isHighlighted ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.borderSubtle,
                    lineWidth: isHighlighted ? 1.2 : 0.5
                )
        )
    }

    private var sectionDivider: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderSubtle)
            .frame(height: 0.5)
    }
}
