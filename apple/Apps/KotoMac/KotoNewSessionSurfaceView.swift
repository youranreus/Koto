import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface onboarding & project/harness picker for starting a new Coding Session.
struct KotoNewSessionSurfaceView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xl) {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("开启新的 Coding Session")
                        .font(.system(size: 24, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    Text("选择已登记的本机 Project，在下方输入首条指令即可启动 Antigravity 实时对话。")
                        .font(KotoDesignTokens.Typography.body)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("本机 Project")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    if model.store.projects.isEmpty {
                        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                            Text("尚未登记本机 Project")
                                .font(KotoDesignTokens.Typography.rowTitle)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("请通过左侧栏「登记 Project」按钮选择代码目录，登记后即可新建会话。")
                                .font(KotoDesignTokens.Typography.bodyCompact)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .padding(KotoDesignTokens.Spacing.lg)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                    } else {
                        LazyVGrid(
                            columns: [GridItem(.adaptive(minimum: 210), spacing: KotoDesignTokens.Spacing.sm)],
                            spacing: KotoDesignTokens.Spacing.sm
                        ) {
                            ForEach(model.store.projects, id: \.projectId) { project in
                                let isPicked = model.effectiveDraftProjectId == project.projectId
                                Button {
                                    model.draftProjectId = project.projectId
                                } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 6) {
                                            Image(systemName: "folder.fill")
                                                .font(.system(size: 12))
                                                .foregroundStyle(
                                                    isPicked
                                                        ? KotoDesignTokens.accentColor
                                                        : KotoDesignTokens.Colors.textTertiary
                                                )
                                            Text(project.name)
                                                .font(KotoDesignTokens.Typography.rowTitle)
                                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                .lineLimit(1)
                                            Spacer(minLength: 0)
                                        }
                                        Text(project.rootPath)
                                            .font(KotoDesignTokens.Typography.monoCaption)
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                    .padding(KotoDesignTokens.Spacing.md)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .fill(
                                                isPicked
                                                    ? KotoDesignTokens.Colors.surfaceSelected
                                                    : KotoDesignTokens.Colors.surfaceElevated
                                            )
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .strokeBorder(
                                                isPicked ? KotoDesignTokens.accentColor : Color.clear,
                                                lineWidth: 1.25
                                            )
                                    )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("执行 Harness")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        harnessOption(.antigravity)
                        harnessOption(.acp)
                    }
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        Text("权限策略（RuntimeMode）")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        Text("上限：\(KotoStrategyPolicy.displayName(for: model.effectiveMaxRuntimeMode))")
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }

                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        ForEach(Array(KotoStrategyPolicy.allRuntimeModes.enumerated()), id: \.offset) { _, mode in
                            runtimeModeOption(mode)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("交互模式（InteractionMode）")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        ForEach(Array(KotoStrategyPolicy.allInteractionModes.enumerated()), id: \.offset) { _, mode in
                            interactionModeOption(mode)
                        }
                    }
                }
            }
            .frame(maxWidth: 720, alignment: .leading)
            .padding(.horizontal, KotoDesignTokens.Spacing.xl)
            .padding(.top, 96)
            .padding(.bottom, KotoDesignTokens.Spacing.xxl)
            .frame(maxWidth: .infinity)
        }
    }

    private func harnessOption(_ harnessId: KotoHarnessId) -> some View {
        let isSelected = model.draftHarnessId == harnessId
        return Button {
            model.draftHarnessId = harnessId
        } label: {
            KotoHarnessBadge(harnessId: harnessId, showsLabel: true)
                .padding(.horizontal, 4)
                .padding(.vertical, 3)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(isSelected ? KotoDesignTokens.accentColor : Color.clear, lineWidth: 1.25)
                )
        }
        .buttonStyle(.plain)
    }

    private func runtimeModeOption(_ mode: KotoRuntimeMode) -> some View {
        let ceiling = model.effectiveMaxRuntimeMode
        let isAllowed = KotoStrategyPolicy.isAllowed(mode, ceiling: ceiling)
        let isSelected = model.activeRuntimeMode == mode

        return Button {
            model.updateStrategy(runtimeMode: mode)
        } label: {
            Text(KotoStrategyPolicy.displayName(for: mode))
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(
                    !isAllowed
                        ? KotoDesignTokens.Colors.textTertiary.opacity(0.6)
                        : (isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textPrimary)
                )
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(
                            isSelected && isAllowed
                                ? KotoDesignTokens.Colors.surfaceSelected
                                : KotoDesignTokens.Colors.surfaceElevated
                        )
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(
                            isSelected && isAllowed ? KotoDesignTokens.accentColor : Color.clear,
                            lineWidth: 1.25
                        )
                )
        }
        .buttonStyle(.plain)
        .disabled(!isAllowed)
        .help(
            isAllowed
                ? KotoStrategyPolicy.shortDescription(for: mode)
                : "受本机/Project 上限（\(KotoStrategyPolicy.displayName(for: ceiling))）限制不可选"
        )
    }

    private func interactionModeOption(_ mode: KotoInteractionMode) -> some View {
        let isSelected = model.activeInteractionMode == mode

        return Button {
            model.updateStrategy(interactionMode: mode)
        } label: {
            Text(KotoStrategyPolicy.displayName(for: mode))
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(
                    isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textPrimary
                )
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(isSelected ? KotoDesignTokens.accentColor : Color.clear, lineWidth: 1.25)
                )
        }
        .buttonStyle(.plain)
        .help(KotoStrategyPolicy.shortDescription(for: mode))
    }
}
