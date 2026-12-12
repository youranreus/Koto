import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Full-canvas 2-step Welcome / Onboarding overlay for KotoMac (Issue #40, Variant A).
/// - Centered single rounded solid card (no top stepper bar, shrink-to-content height with overflow scroll).
/// - Step 1: Configure local Agent Providers (auto-enable ready tracks, copy/open-in-Terminal helpers + refresh).
/// - Step 2 (Optional): Add one or more local projects via NSOpenPanel.
/// - Primary CTA "开始使用 Koto" activates once >= 1 provider is enabled & ready; secondary "先跳过进入" always available.
struct KotoOnboardingView: View {
    @Bindable var model: KotoMacWorkbenchModel
    @State private var measuredBodyHeight: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            let maxBodyHeight = max(220, proxy.size.height - 230)

            ZStack {
                KotoDesignTokens.Colors.modalBackground
                    .ignoresSafeArea()

                VStack(spacing: 0) {
                    Spacer(minLength: 24)

                    centeredOnboardingCard(maxBodyHeight: maxBodyHeight)
                        .frame(maxWidth: 620)

                    Spacer(minLength: 24)
                }
                .padding(.horizontal, 28)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay(alignment: .bottom) {
                    if let feedback = model.settingsFeedbackMessage {
                        KotoFeedbackToastPill(message: feedback)
                            .padding(.bottom, 18)
                    }
                }
            }
        }
    }

    // MARK: - Centered Rounded Solid Card

    private func centeredOnboardingCard(maxBodyHeight: CGFloat) -> some View {
        let needsScroll = measuredBodyHeight > maxBodyHeight

        return VStack(alignment: .leading, spacing: 0) {
            cardHeader
                .padding(.horizontal, 22)
                .padding(.top, 20)
                .padding(.bottom, 14)

            if let errorMessage = model.settingsErrorMessage {
                KotoInlineErrorBanner(message: errorMessage) {
                    model.settingsErrorMessage = nil
                }
                .padding(.horizontal, 22)
                .padding(.bottom, 10)
            }

            Group {
                if needsScroll {
                    ScrollView(.vertical, showsIndicators: true) {
                        measuredStepBody
                    }
                    .frame(height: maxBodyHeight)
                } else {
                    measuredStepBody
                }
            }

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.8))
                .frame(height: 0.5)

            cardFooter
                .padding(.horizontal, 22)
                .padding(.vertical, 14)
                .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.85))
        }
        .background(KotoDesignTokens.Colors.modalCardBackground)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.95), lineWidth: 0.5)
        )
        .shadow(color: Color.black.opacity(0.08), radius: 22, x: 0, y: 10)
    }

    private var measuredStepBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch model.onboardingStep {
            case .harnesses:
                stepOneProvidersContent
            case .projects:
                stepTwoProjectsContent
            }
        }
        .padding(.horizontal, 22)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.height
        } action: { newHeight in
            if newHeight > 0 && abs(newHeight - measuredBodyHeight) > 0.5 {
                measuredBodyHeight = newHeight
            }
        }
    }

    private var cardHeader: some View {
        HStack(alignment: .center, spacing: 12) {
            kotoRealAppIcon

            Text(
                model.onboardingStep == .harnesses
                    ? "欢迎使用 Koto"
                    : "添加你的首个项目"
            )
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

            Spacer(minLength: 8)

            if model.onboardingStep == .harnesses {
                KotoPlainRefreshIconButton(
                    isRefreshing: model.isRefreshingAllHarnesses,
                    isDisabled: model.store.isLocalMachineReadOnly || model.isRefreshingAllHarnesses,
                    helpText: "刷新全部智能体提供商"
                ) {
                    model.refreshAllHarnesses(autoEnableReady: true)
                }
            }
        }
    }

    private var kotoRealAppIcon: some View {
        Group {
            if let icon = NSApplication.shared.applicationIconImage {
                Image(nsImage: icon)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFill()
            } else {
                ZStack {
                    KotoDesignTokens.accentColor
                    Image(systemName: "sparkles")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(.white)
                }
            }
        }
        .frame(width: 34, height: 34)
        .clipShape(RoundedRectangle(cornerRadius: 8.5, style: .continuous))
        .shadow(color: Color.black.opacity(0.1), radius: 4, y: 1)
    }

    // MARK: - Step 1: Configure Local Agent Providers

    private var stepOneProvidersContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            onboardingLocalMachineBanner

            ForEach(model.orderedHarnessEntries, id: \.kotoStableKey) { entry in
                onboardingProviderRow(entry)
            }
        }
    }

    private var onboardingLocalMachineBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: model.localMachineSnapshot.state.isLocalMachineAvailable ? "desktopcomputer" : "network")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(
                    model.localMachineSnapshot.state.isLocalMachineAvailable
                        ? KotoDesignTokens.Colors.statusOnline
                        : KotoDesignTokens.Colors.textSecondary
                )
                .frame(width: 26, height: 26)
                .background(KotoDesignTokens.Colors.surfaceElevated)
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))

            VStack(alignment: .leading, spacing: 2) {
                Text(onboardingLocalMachineTitle)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text(onboardingLocalMachineSubtitle)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .lineLimit(2)
            }

            Spacer(minLength: 8)

            if case .requiresApproval = model.localMachineSnapshot.state {
                Button("前往批准") {
                    model.openSystemSettingsLoginItems()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            } else if model.localMachineSnapshot.preferenceEnabled {
                Button("仅用远程模式") {
                    model.setLocalMachineEnabled(false)
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .kotoPointerCursor()
            } else {
                Button("启用本机 Machine") {
                    model.setLocalMachineEnabled(true)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.6))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.85), lineWidth: 0.5)
        )
    }

    private var onboardingLocalMachineTitle: String {
        switch model.localMachineSnapshot.state {
        case .appManagedRunning:
            return "本机 Machine 已就绪（KotoMac 后台常驻）"
        case .externalCLI:
            return "本机 Machine 已就绪（复用外部 CLI 实例）"
        case .appManagedStarting:
            return "正在启动本机 Machine 后台服务…"
        case .requiresApproval:
            return "需要在系统设置中允许 Koto 后台运行"
        case .needsMoveToApplications:
            return "请将 KotoMac.app 移入「应用程序」文件夹"
        case .disabled:
            return "纯远程 Client 模式（本机 Machine 已关闭）"
        case .unavailableInDevelopmentBuild:
            return "本地开发构建模式（连接外部 koto-machine）"
        case .draining:
            return "正在优雅排空本机 Machine…"
        case .error:
            return "本机 Machine 启动异常"
        }
    }

    private var onboardingLocalMachineSubtitle: String {
        switch model.localMachineSnapshot.state {
        case .appManagedRunning, .externalCLI:
            return "退出 KotoMac 后仍在后台保持在线，不中断 iOS、Mind 与活跃会话。"
        case .disabled:
            return "仅连接自建 Hub 上的远端 Machine，随时可在「设置 → 通用」重新开启。"
        case .needsMoveToApplications(let path):
            return "当前位置：\(path)。移入 /Applications 后即可启用 SMAppService 后台常驻。"
        case .error(let msg):
            return msg
        default:
            return "本地优先启动，无需先部署 Hub 即可直接使用本机 Coding Session。"
        }
    }

    private func onboardingProviderRow(_ entry: KotoHarnessCatalogEntry) -> some View {
        let isProbing = model.isProbingHarness(entry.harnessId)
        let isUpdating = model.isUpdatingHarnessConfig(entry.harnessId)
        let probeInfo = KotoHarnessProbePresentation.make(
            harnessId: entry.harnessId,
            status: entry.status,
            installHint: entry.installHint,
            isProbing: isProbing
        )
        let isToggleEnabled = Binding(
            get: { entry.enabled },
            set: { newValue in
                model.setHarnessEnabled(entry.harnessId, enabled: newValue, fromOnboarding: true)
            }
        )
        let defaultModelLabel = KotoHarnessModelSelectionPolicy.effectiveModel(for: entry)?.name
            ?? KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)

        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                KotoHarnessIconBox(harnessId: entry.harnessId, size: 28, iconSize: 16)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(entry.displayName)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                        KotoHarnessProbeStatusPill(presentation: probeInfo, isProbing: isProbing)

                        if entry.status == .ready && !entry.models.isEmpty {
                            Text("\(entry.models.count) 个模型")
                                .font(.system(size: 10.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    }

                    Text(
                        entry.status == .ready
                            ? (defaultModelLabel.map { "默认模型：\($0)" } ?? "已就绪")
                            : (entry.statusMessage ?? "未安装或未配置")
                    )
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
                    model.refreshSingleHarness(entry.harnessId, autoEnableIfReady: true)
                }

                Toggle("", isOn: isToggleEnabled)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .disabled(model.store.isLocalMachineReadOnly || isUpdating)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 10)

            if probeInfo.showsCommandHelper, let command = probeInfo.recommendedCommand {
                KotoHarnessCommandHelperBar(
                    command: command,
                    copyActionTitle: probeInfo.helperActionTitle,
                    onCopy: { model.copyCommandToPasteboard(command) },
                    onOpenTerminal: { model.openCommandInTerminal(command) }
                )
                .padding(.horizontal, 13)
                .padding(.bottom, 10)
            }
        }
        .background(KotoDesignTokens.Colors.modalCardBackground)
        .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.85), lineWidth: 0.5)
        )
    }

    // MARK: - Step 2: Add First Project (Optional)

    private var stepTwoProjectsContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("添加项目（可选）")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("可一次选择 1 个或多个目录，后续也可在「设置 → 项目」中管理。")
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 8)

                Button {
                    model.presentRegisterProjectPicker(allowsMultipleSelection: true)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "folder.badge.plus")
                            .font(.system(size: 12, weight: .medium))
                        Text("选择目录…")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6.5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(model.store.isLocalMachineReadOnly ? KotoDesignTokens.Colors.textTertiary.opacity(0.4) : KotoDesignTokens.accentColor)
                    )
                }
                .buttonStyle(.plain)
                .disabled(model.store.isLocalMachineReadOnly)
                .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
            }
            .padding(14)
            .background(KotoDesignTokens.Colors.sidebarBackground.opacity(0.7))
            .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
            )

            if model.store.projects.isEmpty {
                VStack(spacing: 4) {
                    Text("暂未添加任何项目")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Text("可点击上方「选择目录…」，或直接开始使用 Koto。")
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 20)
            } else {
                KotoSettingsCard {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(model.store.projects.enumerated()), id: \.element.projectId) { index, project in
                            if index > 0 {
                                Rectangle()
                                    .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.75))
                                    .frame(height: 0.5)
                            }
                            HStack(spacing: 10) {
                                KotoProjectMonogram(
                                    projectKey: project.projectId,
                                    projectName: project.name,
                                    size: 22
                                )

                                VStack(alignment: .leading, spacing: 1) {
                                    HStack(spacing: 6) {
                                        Text(project.name)
                                            .font(.system(size: 12.5, weight: .semibold))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                        if let branch = project.defaultBranch, !branch.isEmpty {
                                            Text(branch)
                                                .font(.system(size: 10, design: .monospaced))
                                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                                .padding(.horizontal, 5)
                                                .padding(.vertical, 1)
                                                .background(
                                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                                                )
                                        }
                                    }
                                    Text(project.rootPath)
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }

                                Spacer(minLength: 8)

                                Button("移除") {
                                    model.removeRegisteredProject(projectId: project.projectId)
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .disabled(model.store.isLocalMachineReadOnly || model.inFlightProjectMutationIds.contains(project.projectId))
                                .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
                            }
                            .padding(.horizontal, 13)
                            .padding(.vertical, 9)
                        }
                    }
                }
            }
        }
    }

    // MARK: - Card Footer

    private var cardFooter: some View {
        HStack(spacing: 10) {
            if model.onboardingStep == .projects {
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) {
                        model.onboardingStep = .harnesses
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 10.5, weight: .semibold))
                        Text("上一步")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
            }

            Button("先跳过进入") {
                model.skipOnboarding()
            }
            .buttonStyle(.plain)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .kotoPointerCursor()

            Spacer(minLength: 0)

            if model.onboardingStep == .harnesses {
                Button("下一步：添加项目") {
                    withAnimation(.easeInOut(duration: 0.16)) {
                        model.onboardingStep = .projects
                    }
                }
                .buttonStyle(.plain)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6.5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.modalCardBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
                .kotoPointerCursor()
            }

            Button("开始使用 Koto") {
                model.completeOnboarding()
            }
            .buttonStyle(.plain)
            .font(.system(size: 12.5, weight: .semibold))
            .foregroundStyle(Color.white)
            .padding(.horizontal, 15)
            .padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(
                        model.canCompleteOnboarding
                            ? KotoDesignTokens.accentColor
                            : KotoDesignTokens.Colors.textTertiary.opacity(0.35)
                    )
            )
            .disabled(!model.canCompleteOnboarding)
            .kotoPointerCursor(model.canCompleteOnboarding)
            .help(
                model.canCompleteOnboarding
                    ? "完成配置并进入 Koto 工作台"
                    : "至少需要 1 个已启用且就绪的智能体提供商"
            )
        }
    }
}
