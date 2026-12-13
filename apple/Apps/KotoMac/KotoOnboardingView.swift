import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Full-window immersive 5-step onboarding experience for KotoMac.
/// - Step 1 (`.welcome`): Centered brand Hero + local workbench vs remote-only mode selector.
/// - Steps 2–5 (`.permissions`, `.keychain`, `.harnesses`, `.ready`) & `.remoteHub`:
///   Raycast-inspired editorial asymmetric stage (left narrative + right interactive stage),
///   giant low-opacity peeking Koto mascot watermark in bottom-left, unobstructed top drag region,
///   and bottom 4pt glowing pill progress navigation bar.
struct KotoOnboardingView: View {
    @Bindable var model: KotoMacWorkbenchModel
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            KotoDesignTokens.Colors.sidebarBackground
                .ignoresSafeArea()

            ambientGlowLayer
                .ignoresSafeArea()

            if model.onboardingStep != .welcome {
                mascotWatermarkLayer
                    .ignoresSafeArea()
                    .transition(.opacity)
            }

            VStack(spacing: 0) {
                // Unobstructed 56pt top drag region for native macOS traffic lights
                Color.clear
                    .frame(height: 56)

                if let errorMessage = model.settingsErrorMessage {
                    KotoInlineErrorBanner(message: errorMessage) {
                        model.settingsErrorMessage = nil
                    }
                    .frame(maxWidth: 680)
                    .padding(.horizontal, 48)
                    .padding(.bottom, 8)
                }

                Group {
                    switch model.onboardingStep {
                    case .welcome:
                        welcomeHeroStage
                    case .permissions:
                        permissionsStage
                    case .keychain:
                        keychainStage
                    case .harnesses:
                        harnessesStage
                    case .ready:
                        readyStage
                    case .remoteHub:
                        remoteHubStage
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .id(model.onboardingStep)
                .transition(.opacity)

                bottomNavigationBar
            }
            .overlay(alignment: .bottom) {
                if let feedback = model.settingsFeedbackMessage {
                    KotoFeedbackToastPill(message: feedback)
                        .padding(.bottom, 84)
                        .transition(.opacity)
                }
            }
        }
        .animation(
            reduceMotion ? nil : .easeOut(duration: 0.18),
            value: model.onboardingStep
        )
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            if model.onboardingStep == .permissions {
                model.refreshMacSystemPermissions()
            }
        }
    }

    // MARK: - Ambient Background Layers

    private var ambientGlowLayer: some View {
        GeometryReader { proxy in
            let isHero = model.onboardingStep == .welcome
            let center = isHero
                ? UnitPoint(x: 0.50, y: 0.34)
                : UnitPoint(x: 0.66, y: 0.46)
            let radius = max(proxy.size.width, proxy.size.height) * 0.56

            ZStack {
                RadialGradient(
                    stops: [
                        .init(
                            color: KotoDesignTokens.Colors.textPrimary.opacity(colorScheme == .dark ? 0.065 : 0.0),
                            location: 0.0
                        ),
                        .init(
                            color: KotoDesignTokens.Colors.accentFill.opacity(colorScheme == .dark ? 0.048 : 0.065),
                            location: 0.38
                        ),
                        .init(color: .clear, location: 0.78),
                    ],
                    center: center,
                    startRadius: 20,
                    endRadius: radius
                )
            }
        }
        .allowsHitTesting(false)
    }

    private var mascotWatermarkLayer: some View {
        VStack {
            Spacer(minLength: 0)
            HStack {
                if let mascot = KotoOnboardingAssets.mascotImage {
                    mascot
                        .resizable()
                        .interpolation(.high)
                        .scaledToFit()
                        .frame(width: 556, height: 556)
                        .saturation(colorScheme == .dark ? 0.80 : 0.70)
                        .opacity(colorScheme == .dark ? 0.10 : 0.072)
                        .mask(
                            RadialGradient(
                                stops: [
                                    .init(color: .black, location: 0.38),
                                    .init(color: .black.opacity(0.60), location: 0.72),
                                    .init(color: .clear, location: 1.0),
                                ],
                                center: UnitPoint(x: 0.26, y: 0.80),
                                startRadius: 10,
                                endRadius: 430
                            )
                        )
                        .offset(x: -46, y: 74)
                }
                Spacer(minLength: 0)
            }
        }
        .clipped()
        .allowsHitTesting(false)
    }

    // MARK: - Step 1: Centered Hero Welcome

    private var welcomeHeroStage: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 16)

            ZStack {
                Circle()
                    .fill(
                        RadialGradient(
                            colors: [
                                KotoDesignTokens.Colors.accentFill.opacity(colorScheme == .dark ? 0.24 : 0.16),
                                .clear,
                            ],
                            center: .center,
                            startRadius: 12,
                            endRadius: 84
                        )
                    )
                    .frame(width: 152, height: 152)
                    .blur(radius: 14)

                kotoHeroAppIcon
            }
            .padding(.bottom, 12)

            Text("欢迎使用 Koto")
                .font(.system(size: 40, weight: .semibold))
                .tracking(-0.8)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .padding(.bottom, 12)

            Text("连接你的编码智能体与多台设备，\n在一个安静、克制的原生工作台里推进每一次开发任务。")
                .font(.system(size: 15.5))
                .lineSpacing(5)
                .multilineTextAlignment(.center)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .frame(maxWidth: 540)
                .padding(.bottom, 36)

            HStack(spacing: 16) {
                onboardingModeCard(
                    mode: .localWorkbench,
                    icon: .desktop,
                    title: "本机工作台",
                    badge: "推荐",
                    description: "启用本机后台服务，无需先部署 Hub 即可直接使用本机已安装的智能体与项目。"
                )

                onboardingModeCard(
                    mode: .remoteOnly,
                    icon: .network,
                    title: "仅连接远程 Hub",
                    badge: nil,
                    description: "不启用本机后台服务，作为纯客户端连接你已部署的自建 Hub 与远程设备。"
                )
            }
            .frame(maxWidth: 660)
            .padding(.bottom, 34)

            VStack(spacing: 12) {
                Button {
                    model.beginOnboardingFlow()
                } label: {
                    HStack(spacing: 6) {
                        Text("开始配置")
                        KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm)
                    }
                    .padding(.horizontal, 8)
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .primary, size: .lg))

                Button("暂不配置，直接进入工作台") {
                    model.skipOnboarding()
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .sm))
            }

            Spacer(minLength: 24)
        }
        .padding(.horizontal, 48)
    }

    private var kotoHeroAppIcon: some View {
        Group {
            if let icon = NSApplication.shared.applicationIconImage {
                Image(nsImage: icon)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFill()
            } else {
                ZStack {
                    KotoDesignTokens.accentColor
                    KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.hero)
                        .foregroundStyle(KotoDesignTokens.Colors.textOnPrimary)
                }
            }
        }
        .frame(width: 92, height: 92)
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
        )
        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.45 : 0.14), radius: 22, y: 10)
    }

    private func onboardingModeCard(
        mode: KotoOnboardingMode,
        icon: KotoIconName,
        title: String,
        badge: String?,
        description: String
    ) -> some View {
        let isSelected = model.onboardingMode == mode

        return Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
                model.onboardingMode = mode
            }
        } label: {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    ZStack {
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)
                            .fill(isSelected ? KotoDesignTokens.Colors.accentTint : KotoDesignTokens.Colors.fillSecondary)
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)
                                    .strokeBorder(
                                        isSelected ? KotoDesignTokens.Colors.accentFill.opacity(0.35) : KotoDesignTokens.Colors.borderTertiary,
                                        lineWidth: KotoDesignTokens.hairlineWidth
                                    )
                            )
                        KotoIcon(icon, size: 18)
                            .foregroundStyle(
                                isSelected ? KotoDesignTokens.Colors.accentText : KotoDesignTokens.Colors.iconSecondary
                            )
                    }
                    .frame(width: 36, height: 36)

                    Spacer()

                    ZStack {
                        Circle()
                            .fill(isSelected ? KotoDesignTokens.Colors.accentFill : Color.clear)
                            .overlay(
                                Circle()
                                    .strokeBorder(
                                        isSelected ? KotoDesignTokens.Colors.accentFill : KotoDesignTokens.Colors.borderPrimary,
                                        lineWidth: 1.5
                                    )
                            )
                        if isSelected {
                            KotoIcon(.check, size: 11)
                                .foregroundStyle(Color.white)
                        }
                    }
                    .frame(width: 18, height: 18)
                }

                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(title)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                        if let badge {
                            Text(badge)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.accentText)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(
                                    Capsule().fill(KotoDesignTokens.Colors.accentTint)
                                )
                        }
                    }

                    Text(description)
                        .font(.system(size: 13))
                        .lineSpacing(3.5)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.bubble, style: .continuous)
                    .fill(isSelected ? KotoDesignTokens.Colors.accentTint : KotoDesignTokens.Colors.paneBackground)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.bubble, style: .continuous)
                    .strokeBorder(
                        isSelected
                            ? KotoDesignTokens.Colors.accentFill.opacity(0.45)
                            : KotoDesignTokens.Colors.borderSecondary,
                        lineWidth: KotoDesignTokens.hairlineWidth
                    )
            )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }

    // MARK: - Shared Editorial Asymmetric Stage Container

    private func editorialSplitStage<Narrative: View, Interactive: View>(
        @ViewBuilder narrative: () -> Narrative,
        @ViewBuilder interactive: () -> Interactive
    ) -> some View {
        HStack(alignment: .center, spacing: 48) {
            VStack(alignment: .leading, spacing: 0) {
                narrative()
            }
            .frame(width: 400, alignment: .leading)
            .padding(.bottom, 128)

            VStack(alignment: .leading, spacing: 0) {
                interactive()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.leading, 64)
        .padding(.trailing, 56)
        .frame(maxWidth: 1220, maxHeight: .infinity)
    }

    private func narrativeHeader(title: String, lead: String) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(title)
                .font(.system(size: 35, weight: .semibold))
                .tracking(-0.7)
                .lineSpacing(5)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)

            Text(lead)
                .font(.system(size: 15))
                .lineSpacing(5)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func narrativeTrustBullet(icon: KotoIconName, text: LocalizedStringKey) -> some View {
        HStack(alignment: .top, spacing: 10) {
            KotoIcon(icon, size: KotoDesignTokens.Icon.Size.sm)
                .foregroundStyle(KotoDesignTokens.Colors.accentText)
                .padding(.top, 3)

            Text(text)
                .font(.system(size: 13))
                .lineSpacing(4)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: - Step 2: System Environment & Permissions

    private var permissionsStage: some View {
        editorialSplitStage {
            narrativeHeader(
                title: "解锁 Koto 的\n完整能力",
                lead: "完成以下基础授权，让本机后台服务与编码智能体在你的 Mac 上顺畅运行。"
            )

            VStack(alignment: .leading, spacing: 12) {
                narrativeTrustBullet(
                    icon: .rotateCw,
                    text: "在「系统设置」完成授权并切回 Koto，状态将自动刷新生效。"
                )
                narrativeTrustBullet(
                    icon: .info,
                    text: "除核心后台服务外，其余权限均可先跳过，随时在设置中补齐。"
                )
            }
            .padding(.top, 26)
        } interactive: {
            VStack(spacing: 0) {
                localMachinePermissionRow

                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderTertiary)
                    .frame(height: KotoDesignTokens.hairlineWidth)

                fullDiskAccessPermissionRow

                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderTertiary)
                    .frame(height: KotoDesignTokens.hairlineWidth)

                terminalAutomationPermissionRow
            }
        }
        .onAppear {
            model.refreshMacSystemPermissions()
        }
    }

    private var localMachinePermissionRow: some View {
        let state = model.localMachineSnapshot.state
        let isGranted = state.isLocalMachineAvailable

        return permissionRow(
            icon: .desktop,
            isGranted: isGranted,
            title: localMachineRowTitle(for: state),
            description: localMachineRowDescription(for: state),
            levelLabel: "核心项"
        ) {
            switch state {
            case .appManagedRunning, .externalCLI:
                grantedStatusPill("已就绪")
            case .requiresApproval:
                Button("前往批准") {
                    model.openSystemSettingsLoginItems()
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                .frame(maxWidth: .infinity)
            case .needsMoveToApplications:
                Button("打开应用程序") {
                    model.openApplicationsFolder()
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                .frame(maxWidth: .infinity)
            case .appManagedStarting, .draining:
                statusWaitingPill("启动中…")
            case .unavailableInDevelopmentBuild:
                statusWaitingPill("开发构建")
            case .disabled, .error:
                Button("启用服务") {
                    model.setLocalMachineEnabled(true)
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                .frame(maxWidth: .infinity)
            }
        }
    }

    private var fullDiskAccessPermissionRow: some View {
        let isGranted = model.macPermissionsSnapshot.fullDiskAccess == .granted

        return permissionRow(
            icon: .folderSearch,
            isGranted: isGranted,
            title: "完全磁盘访问",
            description: "允许智能体顺畅读写「桌面」「文稿」「下载」等受保护目录中的代码项目，避免中途反复弹窗。",
            levelLabel: "推荐开启"
        ) {
            if isGranted {
                grantedStatusPill("已授权")
            } else {
                Button("前往授权") {
                    model.openFullDiskAccessSettings()
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                .frame(maxWidth: .infinity)
            }
        }
    }

    private var terminalAutomationPermissionRow: some View {
        let isGranted = model.macPermissionsSnapshot.terminalAutomation == .granted

        return permissionRow(
            icon: .terminal,
            isGranted: isGranted,
            title: "终端自动化",
            description: "允许一键在 macOS「终端」中执行智能体的安装与登录命令，跳过时会自动回退为复制命令。",
            levelLabel: "可选"
        ) {
            if isGranted {
                grantedStatusPill("已授权")
            } else {
                Button(model.isRequestingTerminalAutomation ? "请求中…" : "允许控制") {
                    model.requestTerminalAutomationPermission()
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
                .disabled(model.isRequestingTerminalAutomation)
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func permissionRow<ActionView: View>(
        icon: KotoIconName,
        isGranted: Bool,
        title: String,
        description: String,
        levelLabel: String,
        @ViewBuilder action: () -> ActionView
    ) -> some View {
        HStack(alignment: .center, spacing: 20) {
            ZStack {
                RoundedRectangle(cornerRadius: 13, style: .continuous)
                    .fill(isGranted ? KotoDesignTokens.Colors.statusOnlineTint : KotoDesignTokens.Colors.paneBackground)
                    .overlay(
                        RoundedRectangle(cornerRadius: 13, style: .continuous)
                            .strokeBorder(
                                isGranted
                                    ? KotoDesignTokens.Colors.statusOnline.opacity(0.32)
                                    : KotoDesignTokens.Colors.borderSecondary,
                                lineWidth: KotoDesignTokens.hairlineWidth
                            )
                    )
                KotoIcon(icon, size: 21)
                    .foregroundStyle(
                        isGranted ? KotoDesignTokens.Colors.statusOnlineText : KotoDesignTokens.Colors.iconPrimary
                    )
            }
            .frame(width: 46, height: 46)

            VStack(alignment: .leading, spacing: 5) {
                Text(title)
                    .font(.system(size: 15.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                Text(description)
                    .font(.system(size: 13.5))
                    .lineSpacing(3.5)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            VStack(spacing: 6) {
                action()
                Text(levelLabel)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textQuaternary)
            }
            .frame(width: 128)
        }
        .padding(.vertical, 26)
        .padding(.horizontal, 4)
    }

    private func grantedStatusPill(_ title: String) -> some View {
        HStack(spacing: 5) {
            KotoIcon(.check, size: KotoDesignTokens.Icon.Size.sm)
            Text(title)
                .font(.system(size: 12.5, weight: .semibold))
        }
        .foregroundStyle(KotoDesignTokens.Colors.statusOnlineText)
        .frame(maxWidth: .infinity, minHeight: 32)
        .background(
            Capsule().fill(KotoDesignTokens.Colors.statusOnlineTint)
        )
        .overlay(
            Capsule().strokeBorder(
                KotoDesignTokens.Colors.statusOnline.opacity(0.30),
                lineWidth: KotoDesignTokens.hairlineWidth
            )
        )
    }

    private func statusWaitingPill(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .frame(maxWidth: .infinity, minHeight: 32)
            .background(
                Capsule().fill(KotoDesignTokens.Colors.fillSecondary)
            )
            .overlay(
                Capsule().strokeBorder(
                    KotoDesignTokens.Colors.borderSecondary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
            )
    }

    private func localMachineRowTitle(for state: LocalMachineServiceState) -> String {
        switch state {
        case .requiresApproval:
            return "本机后台服务（需系统批准）"
        case .needsMoveToApplications:
            return "将 Koto 移入「应用程序」"
        case .error:
            return "本机后台服务异常"
        default:
            return "本机后台服务"
        }
    }

    private func localMachineRowDescription(for state: LocalMachineServiceState) -> String {
        switch state {
        case .appManagedRunning, .externalCLI:
            return "退出窗口后仍在后台保持在线，不中断活跃会话、iOS 端与\(model.assistantDisplayName)连接。"
        case .requiresApproval:
            return "请在「系统设置 → 通用 → 登录项与扩展」中允许 Koto 在后台运行。"
        case .needsMoveToApplications(let path):
            return "当前位置：\(path)。将 Koto 拖入「应用程序」文件夹后即可启用后台常驻。"
        case .unavailableInDevelopmentBuild:
            return "当前为本地开发构建模式，可在终端运行本机后台服务进行联调。"
        case .error(let msg):
            return msg
        default:
            return "本地优先启动本机后台服务，无需先部署 Hub 即可直接开始使用。"
        }
    }

    // MARK: - Step 3: Keychain Authorization Primer (Real macOS Screenshot)

    private var keychainStage: some View {
        editorialSplitStage {
            narrativeHeader(
                title: "接下来，系统会\n请求钥匙串授权",
                lead: "下一步开始探测本机编码智能体时，macOS 会弹出系统钥匙串确认窗口，用于读取你已登录的智能体授权。"
            )

            VStack(alignment: .leading, spacing: 14) {
                narrativeTrustBullet(
                    icon: .shieldLock,
                    text: "**推荐点击「始终允许」**——输入一次登录密码后，后续启动与会话运行都不会再反复弹窗打扰。"
                )
                narrativeTrustBullet(
                    icon: .check,
                    text: "所有凭证均保留在你的 Mac 本机钥匙串中，Koto 不会读取明文密钥或上传至任何第三方。"
                )
            }
            .padding(.top, 26)
        } interactive: {
            VStack(spacing: 6) {
                if let promptImage = KotoOnboardingAssets.keychainPromptImage {
                    promptImage
                        .resizable()
                        .interpolation(.high)
                        .scaledToFit()
                        .frame(maxWidth: 590)
                }

                Text("若不小心点了「拒绝」或关闭了弹窗，下一步仍可在对应智能体卡片上随时重试。")
                    .font(.system(size: 12.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .multilineTextAlignment(.center)
                    .padding(.top, -8)
            }
            .frame(maxWidth: .infinity)
        }
    }

    // MARK: - Step 4: Local Harness Detection & Enablement

    private var harnessesStage: some View {
        editorialSplitStage {
            narrativeHeader(
                title: "已为你探测\n本机智能体",
                lead: "已自动启用检测就绪的编码智能体。未登录或钥匙串被取消的项目，可随时一键在终端完成登录或重试。"
            )
        } interactive: {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 12) {
                    if !model.store.connectionState.isConnected {
                        localMachineConnectingNotice
                    }

                    ForEach(model.orderedHarnessEntries, id: \.kotoStableKey) { entry in
                        onboardingHarnessCard(entry)
                    }
                }
                .padding(.vertical, 4)
            }
            .frame(maxHeight: 540)
        }
        .onAppear {
            model.triggerPendingOnboardingProbeIfNeeded()
        }
    }

    private var localMachineConnectingNotice: some View {
        HStack(spacing: 10) {
            ProgressView()
                .controlSize(.small)
            Text("正在等待本机后台服务就绪并扫描智能体…")
                .font(.system(size: 13))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Spacer()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.paneBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
        )
    }

    private func onboardingHarnessCard(_ entry: KotoHarnessCatalogEntry) -> some View {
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
        let isAttention = entry.status == .notAuthenticated || entry.status == .error

        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                KotoHarnessIconBox(harnessId: entry.harnessId, size: 38, iconSize: 20)

                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(entry.displayName)
                            .font(.system(size: 14.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                        KotoHarnessProbeStatusPill(presentation: probeInfo, isProbing: isProbing)

                        if entry.status == .ready && !entry.models.isEmpty {
                            Text("\(entry.models.count) 个模型")
                                .font(.system(size: 12))
                                .monospacedDigit()
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    }

                    Text(harnessCardSubtitle(entry: entry, defaultModelLabel: defaultModelLabel))
                        .font(.system(size: 12.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(2)
                }

                Spacer(minLength: 10)

                KotoPlainRefreshIconButton(
                    isRefreshing: isProbing,
                    isDisabled: model.store.isLocalMachineReadOnly || isProbing,
                    helpText: "重新探测 \(entry.displayName)"
                ) {
                    model.refreshSingleHarness(entry.harnessId, autoEnableIfReady: true)
                }

                Toggle("", isOn: isToggleEnabled)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.regular)
                    .disabled(model.store.isLocalMachineReadOnly || isUpdating)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 15)

            if probeInfo.showsCommandHelper, let command = probeInfo.recommendedCommand {
                KotoHarnessCommandHelperBar(
                    command: command,
                    copyActionTitle: probeInfo.helperActionTitle,
                    onCopy: { model.copyCommandToPasteboard(command) },
                    onOpenTerminal: { model.openCommandInTerminal(command) }
                )
                .padding(.horizontal, 18)
                .padding(.bottom, 14)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous)
                .fill(KotoDesignTokens.Colors.paneBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous)
                .strokeBorder(
                    isAttention
                        ? KotoDesignTokens.Colors.statusAttention.opacity(0.32)
                        : KotoDesignTokens.Colors.borderSecondary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
        )
    }

    private func harnessCardSubtitle(entry: KotoHarnessCatalogEntry, defaultModelLabel: String?) -> String {
        switch entry.status {
        case .ready:
            if let defaultModelLabel {
                return "默认模型：\(defaultModelLabel)"
            }
            return "已就绪"
        case .notAuthenticated:
            return "未检测到有效登录态（若刚才取消了钥匙串弹窗，可点击右侧重试）"
        case .notInstalled:
            if entry.harnessId == .acp {
                return "稍后可在「设置 → 智能体」中填入兼容 ACP 协议的 CLI 路径"
            }
            return entry.statusMessage ?? "未检测到已安装的命令行工具"
        case .error:
            return entry.statusMessage ?? "探测异常，若钥匙串授权被取消请点击右侧重试"
        case .unknown:
            return entry.statusMessage ?? "未配置"
        }
    }

    // MARK: - Step 5: Add Projects + Optional Hub Pairing

    private var readyStage: some View {
        editorialSplitStage {
            narrativeHeader(
                title: "添加一个项目，\n即刻开始工作",
                lead: "选择你常用的代码仓库文件夹作为首批项目。也可以跳过这一步，随时在工作台左侧栏添加。"
            )

            VStack(alignment: .leading, spacing: 12) {
                narrativeTrustBullet(
                    icon: .gitFork,
                    text: "自动识别 Git 仓库与分支，支持独立 Worktree 与行级变更审阅。"
                )
                narrativeTrustBullet(
                    icon: .settings,
                    text: "随时可在「设置 → 通用」重新打开本次初始化引导。"
                )
            }
            .padding(.top, 26)
        } interactive: {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 16) {
                    projectsCard
                    optionalHubCard
                }
                .padding(.vertical, 4)
            }
            .frame(maxHeight: 540)
        }
    }

    private var projectsCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("项目文件夹")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text(
                        model.store.projects.isEmpty
                            ? "可一次选择 1 个或多个代码目录（仅登记路径，不改动本地文件）"
                            : "已添加 \(model.store.projects.count) 个本地项目（仅登记路径，不改动文件）"
                    )
                    .font(.system(size: 12.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 8)

                Button {
                    model.presentRegisterProjectPicker(allowsMultipleSelection: true)
                } label: {
                    HStack(spacing: 6) {
                        KotoIcon(.folderPlus, size: KotoDesignTokens.Icon.Size.sm)
                        Text("添加项目文件夹…")
                    }
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                .disabled(model.store.isLocalMachineReadOnly)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 18)

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderTertiary)
                .frame(height: KotoDesignTokens.hairlineWidth)

            if model.store.projects.isEmpty {
                VStack(spacing: 4) {
                    Text("暂未添加项目")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Text("点击上方「添加项目文件夹…」，或直接进入工作台。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 28)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(model.store.projects.enumerated()), id: \.element.projectId) { index, project in
                        if index > 0 {
                            Rectangle()
                                .fill(KotoDesignTokens.Colors.borderTertiary)
                                .frame(height: KotoDesignTokens.hairlineWidth)
                        }

                        HStack(spacing: 14) {
                            KotoProjectMonogram(
                                projectKey: project.projectId,
                                projectName: project.name,
                                size: 30
                            )

                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 8) {
                                    Text(project.name)
                                        .font(.system(size: 14, weight: .semibold))
                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                                    if let branch = project.defaultBranch, !branch.isEmpty {
                                        Text(branch)
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .padding(.horizontal, 7)
                                            .padding(.vertical, 1.5)
                                            .background(
                                                RoundedRectangle(cornerRadius: 5, style: .continuous)
                                                    .fill(KotoDesignTokens.Colors.fillSecondary)
                                            )
                                    }
                                }

                                Text(project.rootPath)
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }

                            Spacer(minLength: 10)

                            Button("移除") {
                                model.removeRegisteredProject(projectId: project.projectId)
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .disabled(model.store.isLocalMachineReadOnly || model.inFlightProjectMutationIds.contains(project.projectId))
                            .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
                        }
                        .padding(.horizontal, 20)
                        .padding(.vertical, 14)
                    }
                }
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.modal, style: .continuous)
                .fill(KotoDesignTokens.Colors.paneBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.modal, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
        )
    }

    private var optionalHubCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 16) {
                ZStack {
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .fill(
                            model.store.isHubConfigured
                                ? KotoDesignTokens.Colors.statusOnlineTint
                                : KotoDesignTokens.Colors.fillSecondary
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 11, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderTertiary, lineWidth: KotoDesignTokens.hairlineWidth)
                        )
                    KotoIcon(.network, size: 19)
                        .foregroundStyle(
                            model.store.isHubConfigured
                                ? KotoDesignTokens.Colors.statusOnlineText
                                : KotoDesignTokens.Colors.iconSecondary
                        )
                }
                .frame(width: 40, height: 40)

                VStack(alignment: .leading, spacing: 3) {
                    Text(model.store.isHubConfigured ? "已连接自建 Hub" : "连接自建 Hub（可选）")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    Text("启用跨设备会话同步、iOS 端远程审批与「\(model.assistantDisplayName)」功能")
                        .font(.system(size: 12.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 10)

                if model.store.isHubConfigured {
                    HStack(spacing: 5) {
                        KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs)
                        Text("已配对")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.statusOnlineText)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(KotoDesignTokens.Colors.statusOnlineTint))
                } else {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
                            model.onboardingShowOptionalHubPairing.toggle()
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text(model.onboardingShowOptionalHubPairing ? "收起" : "配对 Hub")
                            KotoIcon(
                                model.onboardingShowOptionalHubPairing ? .chevronUp : .chevronRight,
                                size: KotoDesignTokens.Icon.Size.sm
                            )
                        }
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 18)

            if model.onboardingShowOptionalHubPairing && !model.store.isHubConfigured {
                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderTertiary)
                    .frame(height: KotoDesignTokens.hairlineWidth)

                hubPairingFormContent
                    .padding(20)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.bubble, style: .continuous)
                .fill(KotoDesignTokens.Colors.paneBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.bubble, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
        )
    }

    // MARK: - Remote-Only Shortcut Step (.remoteHub)

    private var remoteHubStage: some View {
        editorialSplitStage {
            narrativeHeader(
                title: "连接你的\n自建 Hub",
                lead: "粘贴一次性客户端配对链接或手动填写地址，作为纯客户端访问多台远程设备与「\(model.assistantDisplayName)」。"
            )

            VStack(alignment: .leading, spacing: 12) {
                narrativeTrustBullet(
                    icon: .lock,
                    text: "配对凭证独立存入本机钥匙串并关闭 iCloud 同步，随时可在 Hub 侧单独吊销。"
                )
                narrativeTrustBullet(
                    icon: .settings,
                    text: "日后若需启用本机后台服务，可随时在「设置 → 通用」中一键开启。"
                )
            }
            .padding(.top, 26)
        } interactive: {
            VStack(alignment: .leading, spacing: 16) {
                if model.store.isHubConfigured {
                    HStack(spacing: 14) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(KotoDesignTokens.Colors.statusOnlineTint)
                            KotoIcon(.check, size: 20)
                                .foregroundStyle(KotoDesignTokens.Colors.statusOnlineText)
                        }
                        .frame(width: 44, height: 44)

                        VStack(alignment: .leading, spacing: 3) {
                            Text("已配对自建 Hub")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("点击下方「开始使用 Koto」即可进入远程工作台。")
                                .font(.system(size: 13))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        Spacer()
                    }
                    .padding(22)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.modal, style: .continuous)
                            .fill(KotoDesignTokens.Colors.paneBackground)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.modal, style: .continuous)
                            .strokeBorder(
                                KotoDesignTokens.Colors.statusOnline.opacity(0.32),
                                lineWidth: KotoDesignTokens.hairlineWidth
                            )
                    )
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        hubPairingFormContent
                            .padding(22)
                    }
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.modal, style: .continuous)
                            .fill(KotoDesignTokens.Colors.paneBackground)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.modal, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
                    )
                }
            }
        }
    }

    private var hubPairingFormContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            KotoSegmentedControl(
                selection: Binding(
                    get: { model.hubPairingMode },
                    set: { model.hubPairingMode = $0 }
                ),
                options: [
                    KotoSegmentedOption(value: HubPairingInputMode.uri, label: "配对链接"),
                    KotoSegmentedOption(value: HubPairingInputMode.manual, label: "手动填写"),
                ]
            )

            if model.hubPairingMode == .uri {
                VStack(alignment: .leading, spacing: 6) {
                    Text("一次性配对链接")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    TextField(
                        "koto://enroll?hub=https://...&code=...&role=client",
                        text: $model.hubEnrollURIInput
                    )
                    .font(.system(size: 12.5, design: .monospaced))
                    .kotoInputFieldStyle()
                }
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Hub 地址")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        TextField("https://hub.example.com", text: $model.hubManualURLInput)
                            .font(.system(size: 12.5, design: .monospaced))
                            .kotoInputFieldStyle()
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text("一次性客户端配对码")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        TextField("粘贴由 Hub 签发的一次性配对码", text: $model.hubManualCodeInput)
                            .font(.system(size: 12.5, design: .monospaced))
                            .kotoInputFieldStyle()
                    }
                }
            }

            HStack {
                Spacer()
                Button {
                    model.enrollHubFromSettings()
                } label: {
                    HStack(spacing: 6) {
                        if model.isEnrollingHub {
                            ProgressView()
                                .controlSize(.small)
                        }
                        Text(model.isEnrollingHub ? "正在配对…" : "连接 Hub")
                    }
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
                .disabled(model.isEnrollingHub)
            }
        }
    }

    // MARK: - Bottom Navigation Bar (4pt Glowing Pill Progress)

    private var bottomNavigationBar: some View {
        let steps = KotoOnboardingPolicy.steps(for: model.onboardingMode)
        let currentIndex = KotoOnboardingPolicy.stepIndex(of: model.onboardingStep, in: model.onboardingMode)

        return ZStack {
            HStack {
                bottomLeftAction
                Spacer(minLength: 0)
                bottomRightActions
            }

            HStack(spacing: 8) {
                ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                    let isActive = index == currentIndex
                    let isCompleted = index < currentIndex

                    Capsule()
                        .fill(
                            isActive
                                ? KotoDesignTokens.Colors.accentFill
                                : isCompleted
                                    ? KotoDesignTokens.Colors.textPrimary.opacity(0.36)
                                    : KotoDesignTokens.Colors.textPrimary.opacity(0.14)
                        )
                        .frame(width: isActive ? 40 : 22, height: 4)
                        .shadow(
                            color: isActive ? KotoDesignTokens.Colors.accentFill.opacity(0.65) : .clear,
                            radius: isActive ? 10 : 0
                        )
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.onboardingStep)
                        .accessibilityLabel(step.shortTitle)
                }
            }
        }
        .frame(height: 76)
        .padding(.horizontal, 36)
    }

    @ViewBuilder
    private var bottomLeftAction: some View {
        if model.onboardingStep == .welcome {
            Text("Koto for macOS")
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.textQuaternary)
        } else {
            Button {
                model.goBackOnboardingStep()
            } label: {
                HStack(spacing: 4) {
                    KotoIcon(.chevronLeft, size: KotoDesignTokens.Icon.Size.sm)
                    Text("上一步")
                }
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .sm))
        }
    }

    @ViewBuilder
    private var bottomRightActions: some View {
        switch model.onboardingStep {
        case .welcome:
            Text("约需 1 分钟")
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.textQuaternary)

        case .permissions:
            HStack(spacing: 10) {
                Button("稍后授权") {
                    model.advanceOnboardingStep()
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .sm))

                Button {
                    model.advanceOnboardingStep()
                } label: {
                    HStack(spacing: 5) {
                        Text("下一步")
                        KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm)
                    }
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .primary, size: .md))
            }

        case .keychain:
            HStack(spacing: 10) {
                Button("先跳过探测") {
                    model.skipOnboardingHarnessProbe()
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .ghost, size: .sm))

                Button {
                    model.beginOnboardingHarnessProbe()
                } label: {
                    HStack(spacing: 5) {
                        Text("我已了解，开始探测")
                        KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm)
                    }
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .md))
            }

        case .harnesses:
            let hasReadyHarness = model.readyEnabledHarnessCount > 0
            Button {
                model.advanceOnboardingStep()
            } label: {
                HStack(spacing: 5) {
                    Text(hasReadyHarness ? "下一步" : "暂不配置，继续")
                    KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm)
                }
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .primary, size: .md))

        case .ready, .remoteHub:
            Button {
                model.completeOnboarding()
            } label: {
                HStack(spacing: 5) {
                    Text("开始使用 Koto")
                    KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm)
                }
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .primary, size: .md))
        }
    }
}
