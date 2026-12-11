import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Full-canvas 2-step Welcome / Onboarding overlay for KotoMac (Issue #40, Variant A).
/// - Step 1: Parallel Harness probe (reusing Settings probe components), auto-enable ready tracks,
///   copy install/login command or open in Terminal for missing/unauthenticated tracks + Re-probe.
/// - Step 2 (Optional): Register one or more local Git repositories via NSOpenPanel.
/// - Primary CTA "开始使用 Koto" activates once >= 1 Harness is enabled & ready; secondary "先跳过进入" always available.
struct KotoOnboardingView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        ZStack {
            KotoDesignTokens.Colors.modalBackground
                .ignoresSafeArea()

            VStack(spacing: 16) {
                stepperHeader
                    .padding(.top, 38)

                centeredOnboardingCard
                    .frame(maxWidth: 620)
                    .frame(maxHeight: 540)

                Spacer(minLength: 16)
            }
            .padding(.horizontal, 28)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay(alignment: .bottom) {
                if let feedback = model.settingsFeedbackMessage {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                        Text(feedback)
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
                    .padding(.bottom, 18)
                }
            }
        }
    }

    // MARK: - Top 2-Step Pill Stepper

    private var stepperHeader: some View {
        HStack(spacing: 10) {
            stepPill(
                step: .harnesses,
                isActive: model.onboardingStep == .harnesses,
                isDone: model.onboardingStep == .projects && model.canCompleteOnboarding
            )

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle)
                .frame(width: 22, height: 1)

            stepPill(
                step: .projects,
                isActive: model.onboardingStep == .projects,
                isDone: false
            )
        }
    }

    private func stepPill(step: KotoOnboardingStep, isActive: Bool, isDone: Bool) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.16)) {
                model.onboardingStep = step
            }
        } label: {
            HStack(spacing: 6) {
                if isDone {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                } else {
                    Text("\(step.rawValue)")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(isActive ? Color.white : KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 17, height: 17)
                        .background(
                            Circle().fill(isActive ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.surfaceElevated)
                        )
                }

                Text(step.shortTitle)
                    .font(.system(size: 12, weight: isActive ? .semibold : .medium))
                    .foregroundStyle(
                        isActive
                            ? KotoDesignTokens.accentColor
                            : (isDone ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.textSecondary)
                    )
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(
                Capsule()
                    .fill(isActive ? KotoDesignTokens.accentColor.opacity(0.11) : KotoDesignTokens.Colors.modalCardBackground)
            )
            .overlay(
                Capsule()
                    .strokeBorder(
                        isActive ? KotoDesignTokens.accentColor.opacity(0.65) : KotoDesignTokens.Colors.borderSubtle,
                        lineWidth: 0.5
                    )
            )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }

    // MARK: - Centered Rounded Solid Card

    private var centeredOnboardingCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            cardHeader
                .padding(.horizontal, 22)
                .padding(.top, 20)
                .padding(.bottom, 14)

            if let errorMessage = model.settingsErrorMessage {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text(errorMessage)
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
                    Spacer(minLength: 4)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.1))
                )
                .padding(.horizontal, 22)
                .padding(.bottom, 10)
            }

            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 10) {
                    switch model.onboardingStep {
                    case .harnesses:
                        stepOneHarnessesContent
                    case .projects:
                        stepTwoProjectsContent
                    }
                }
                .padding(.horizontal, 22)
                .padding(.bottom, 16)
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

    private var cardHeader: some View {
        HStack(alignment: .center, spacing: 12) {
            kotoRealAppIcon

            VStack(alignment: .leading, spacing: 3) {
                Text(
                    model.onboardingStep == .harnesses
                        ? "欢迎使用 Koto — 探测本机 Harness"
                        : "登记你的首个 Project"
                )
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                Text(
                    model.onboardingStep == .harnesses
                        ? "已自动并行探测本机编码后端；就绪项自动启用并缓存模型目录。"
                        : "选择一个或多个本地代码仓库，即可发起受管 Worktree 与多 Harness 会话。"
                )
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .lineLimit(2)
            }

            Spacer(minLength: 8)

            if model.onboardingStep == .harnesses {
                Button {
                    model.refreshAllHarnesses(autoEnableReady: true)
                } label: {
                    HStack(spacing: 5) {
                        if model.isRefreshingAllHarnesses || model.store.isRefreshingHarnessCatalog {
                            ProgressView()
                                .controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 11, weight: .medium))
                        }
                        Text(model.isRefreshingAllHarnesses ? "检测中…" : "重新检测")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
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
                .buttonStyle(.plain)
                .disabled(model.store.isReadOnly || model.isRefreshingAllHarnesses)
                .kotoPointerCursor(!model.store.isReadOnly && !model.isRefreshingAllHarnesses)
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
        .frame(width: 36, height: 36)
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        .shadow(color: Color.black.opacity(0.1), radius: 4, y: 1)
    }

    // MARK: - Step 1: Probe & Enable Harnesses

    private var stepOneHarnessesContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(model.orderedHarnessEntries, id: \.displayName) { entry in
                onboardingHarnessRow(entry)
            }
        }
    }

    private func onboardingHarnessRow(_ entry: KotoHarnessCatalogEntry) -> some View {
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
                            ? (defaultModelLabel.map { "默认模型：\($0)" } ?? "已就绪并缓存模型目录")
                            : (entry.statusMessage ?? "未检测到可用 CLI")
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .lineLimit(1)
                }

                Spacer(minLength: 8)

                Button {
                    model.refreshSingleHarness(entry.harnessId, autoEnableIfReady: true)
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 24, height: 24)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.65))
                        )
                }
                .buttonStyle(.plain)
                .disabled(model.store.isReadOnly || isProbing)
                .kotoPointerCursor(!model.store.isReadOnly && !isProbing)
                .help("重新检测 \(entry.displayName)")

                Toggle("", isOn: isToggleEnabled)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .disabled(model.store.isReadOnly || isUpdating)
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

    // MARK: - Step 2: Register First Project (Optional)

    private var stepTwoProjectsContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("登记本地代码仓库（可选）")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("可一次选择 1 个或多个仓库；后续随时可在左侧栏或「设置 → Project」维护。")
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
                            .fill(model.store.isReadOnly ? KotoDesignTokens.Colors.textTertiary.opacity(0.4) : KotoDesignTokens.accentColor)
                    )
                }
                .buttonStyle(.plain)
                .disabled(model.store.isReadOnly)
                .kotoPointerCursor(!model.store.isReadOnly)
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
                    Text("暂未登记任何 Project")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Text("你可以现在点击上方「选择目录…」，或直接开始使用 Koto。")
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 26)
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
                                .disabled(model.store.isReadOnly || model.inFlightProjectMutationIds.contains(project.projectId))
                                .kotoPointerCursor(!model.store.isReadOnly)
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
                Button("下一步：登记 Project") {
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
                    ? "完成引导并进入 Koto 工作台"
                    : "至少需要 1 个已启用且就绪的 Harness 才可启用"
            )
        }
    }
}
