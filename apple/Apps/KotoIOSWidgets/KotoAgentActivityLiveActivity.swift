import ActivityKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import WidgetKit

struct KotoAgentActivityLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: KotoAgentActivityAttributes.self) { context in
            let model = KotoLiveActivityPresentationModel(
                propsJSON: context.state.props,
                isStale: context.isStale,
                fallbackURL: context.attributes.url
            )
            KotoLiveActivityLockScreenView(model: model)
                .activityBackgroundTint(.clear)
                .activitySystemActionForegroundColor(KotoDesignTokens.Colors.textPrimary)
                .widgetURL(model.deepLinkURL)
        } dynamicIsland: { context in
            let model = KotoLiveActivityPresentationModel(
                propsJSON: context.state.props,
                isStale: context.isStale,
                fallbackURL: context.attributes.url
            )
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    KotoLiveActivityExpandedLeadingView(model: model)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    KotoLiveActivityExpandedTrailingView(model: model)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    KotoLiveActivityExpandedBottomView(model: model)
                }
            } compactLeading: {
                KotoLiveActivityBrandMark(
                    tone: model.leadingTone,
                    size: KotoDesignTokens.Icon.Size.sm,
                    usesFullColor: true
                )
            } compactTrailing: {
                KotoLiveActivityCompactTrailingView(model: model)
            } minimal: {
                KotoLiveActivityMinimalView(model: model)
            }
            .widgetURL(model.deepLinkURL)
            .keylineTint(KotoLiveActivityVisuals.toneTextColor(for: model.leadingTone))
        }
        .supplementalActivityFamilies([.small, .medium])
    }
}

// MARK: - Lock Screen Adaptive Banner

private struct KotoLiveActivityLockScreenView: View {
    let model: KotoLiveActivityPresentationModel

    @Environment(\.activityFamily) private var activityFamily
    @Environment(\.widgetRenderingMode) private var widgetRenderingMode
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced
    @Environment(\.colorScheme) private var colorScheme

    private var usesFullColor: Bool {
        widgetRenderingMode == .fullColor && !isLuminanceReduced
    }

    private var primaryTextColor: Color {
        if usesFullColor {
            return KotoDesignTokens.Colors.textPrimary
        }
        return .primary
    }

    private var secondaryTextColor: Color {
        if usesFullColor {
            return KotoDesignTokens.Colors.textSecondary
        }
        return .secondary
    }

    private var dividerColor: Color {
        if usesFullColor {
            return KotoDesignTokens.Colors.borderTertiary
        }
        return colorScheme == .dark ? KotoDesignTokens.Colors.borderTertiary : KotoDesignTokens.Colors.borderSecondary
    }

    var body: some View {
        switch activityFamily {
        case .small:
            smallBanner
        default:
            mediumBanner
        }
    }

    private var mediumBanner: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            ZStack {
                HStack {
                    KotoLiveActivityBrandMark(
                        tone: model.leadingTone,
                        size: KotoDesignTokens.Icon.Size.base,
                        usesFullColor: usesFullColor
                    )
                    Spacer()
                }

                Text(KotoLiveActivityVisuals.mediumBannerSummary(for: model))
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(primaryTextColor)
                    .lineLimit(1)
                    .padding(.horizontal, KotoDesignTokens.Icon.Size.xl)
            }

            if !model.bannerRows.isEmpty {
                Rectangle()
                    .fill(dividerColor)
                    .frame(height: KotoDesignTokens.hairlineWidth)

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                    ForEach(model.bannerRows) { row in
                        KotoLiveActivityRowLink(row: row) {
                            KotoLiveActivityRowView(
                                row: row,
                                primaryTextColor: primaryTextColor,
                                secondaryTextColor: secondaryTextColor,
                                usesFullColor: usesFullColor,
                                isLuminanceReduced: isLuminanceReduced
                            )
                        }
                    }
                }
            }
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
        .padding(.vertical, KotoDesignTokens.Spacing.md)
    }

    private var smallBanner: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            HStack(spacing: KotoDesignTokens.Spacing.xs) {
                KotoLiveActivityBrandMark(
                    tone: model.leadingTone,
                    size: KotoDesignTokens.Icon.Size.xs,
                    usesFullColor: usesFullColor
                )
                Text(model.headerSummary)
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(primaryTextColor)
                    .lineLimit(1)
            }

            if let primaryRow = model.primaryRow {
                HStack(spacing: KotoDesignTokens.Spacing.xs) {
                    Text(primaryRow.title)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(primaryTextColor)
                        .lineLimit(1)
                        .opacity(primaryRow.isDimmed ? 0.6 : 1.0)

                    Spacer(minLength: KotoDesignTokens.Spacing.xs)

                    Text(primaryRow.statusLabel)
                        .font(.caption2.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(
                            KotoLiveActivityVisuals.statusForeground(
                                for: primaryRow.tone,
                                usesFullColor: usesFullColor
                            )
                        )
                        .widgetAccentable(!usesFullColor)
                        .lineLimit(1)
                        .layoutPriority(1)
                        .opacity(primaryRow.isDimmed ? 0.6 : 1.0)
                }
            }
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.sm)
        .padding(.vertical, KotoDesignTokens.Spacing.xs)
        .opacity(isLuminanceReduced ? 0.85 : 1.0)
    }
}

// MARK: - Dynamic Island Regions

private struct KotoLiveActivityExpandedLeadingView: View {
    let model: KotoLiveActivityPresentationModel

    var body: some View {
        HStack(spacing: KotoDesignTokens.Spacing.xs) {
            KotoLiveActivityBrandMark(
                tone: model.leadingTone,
                size: KotoDesignTokens.Icon.Size.base,
                usesFullColor: true
            )

            if model.activeCount > 0 {
                Text("\(model.activeCount)")
                    .font(.headline.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
            } else {
                Text(KotoLiveActivityVisuals.expandedLeadingTerminalLabel(for: model))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(KotoLiveActivityVisuals.toneTextColor(for: model.leadingTone))
                    .lineLimit(1)
            }
        }
    }
}

private struct KotoLiveActivityExpandedTrailingView: View {
    let model: KotoLiveActivityPresentationModel

    var body: some View {
        if model.attentionCount > 0 {
            HStack(spacing: KotoDesignTokens.Spacing.xxs) {
                KotoIcon(
                    .shieldAlert,
                    size: KotoDesignTokens.Icon.Size.xs,
                    color: KotoDesignTokens.Colors.statusAttentionText,
                    motion: .none
                )
                Text("\(model.attentionCount) 项待处理")
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttentionText)
                    .lineLimit(1)
            }
        } else if model.activeCount > 0 {
            Text("运行中")
                .font(.caption.weight(.semibold))
                .foregroundStyle(KotoDesignTokens.Colors.accentText)
                .lineLimit(1)
        } else {
            EmptyView()
        }
    }
}

private struct KotoLiveActivityExpandedBottomView: View {
    let model: KotoLiveActivityPresentationModel

    var body: some View {
        if model.expandedRows.isEmpty {
            HStack {
                Spacer()
                Text(model.expandedStatusSummary)
                    .font(.footnote.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
                Spacer()
            }
            .padding(.top, KotoDesignTokens.Spacing.xxs)
        } else {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                ForEach(model.expandedRows) { row in
                    KotoLiveActivityRowLink(row: row) {
                        KotoLiveActivityRowView(
                            row: row,
                            primaryTextColor: KotoDesignTokens.Colors.textPrimary,
                            secondaryTextColor: KotoDesignTokens.Colors.textSecondary,
                            usesFullColor: true,
                            isLuminanceReduced: false
                        )
                    }
                }
            }
            .padding(.top, KotoDesignTokens.Spacing.xxs)
        }
    }
}

private struct KotoLiveActivityCompactTrailingView: View {
    let model: KotoLiveActivityPresentationModel

    var body: some View {
        switch model.compactTrailing {
        case .runningIndicator:
            let iconName = KotoLiveActivityVisuals.iconName(for: model.primaryRow?.icon ?? .running)
            KotoIcon(
                iconName,
                size: KotoDesignTokens.Icon.Size.sm,
                color: KotoLiveActivityVisuals.toneGlyphColor(for: .running),
                motion: .none,
                label: "运行中"
            )
        case .label(let text, let tone):
            Text(text)
                .font(.caption2.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(KotoLiveActivityVisuals.toneTextColor(for: tone))
                .lineLimit(1)
        }
    }
}

private struct KotoLiveActivityMinimalView: View {
    let model: KotoLiveActivityPresentationModel

    var body: some View {
        let semanticIcon: KotoLiveActivitySemanticIcon = if let rowIcon = model.primaryRow?.icon {
            rowIcon
        } else if model.isStale {
            .stale
        } else if model.activeCount > 0 {
            .running
        } else {
            .completed
        }

        KotoIcon(
            KotoLiveActivityVisuals.iconName(for: semanticIcon),
            size: KotoDesignTokens.Icon.Size.sm,
            color: KotoLiveActivityVisuals.toneGlyphColor(for: model.leadingTone),
            motion: .none,
            label: model.headerSummary
        )
    }
}

// MARK: - Shared Components

private struct KotoLiveActivityBrandMark: View {
    let tone: KotoLiveActivitySemanticTone
    let size: CGFloat
    let usesFullColor: Bool

    var body: some View {
        let color = KotoLiveActivityVisuals.toneGlyphColor(for: tone)
        KotoIcon(
            .sparkles,
            size: size,
            color: usesFullColor ? color : nil,
            motion: .none,
            label: "Koto"
        )
        .foregroundStyle(usesFullColor ? color : .primary)
        .widgetAccentable(!usesFullColor)
    }
}

private struct KotoLiveActivityRowLink<Content: View>: View {
    let row: KotoLiveActivityRowPresentation
    @ViewBuilder let content: () -> Content

    var body: some View {
        if let url = row.deepLinkURL {
            Link(destination: url) {
                content()
            }
            .buttonStyle(.plain)
        } else {
            content()
        }
    }
}

private struct KotoLiveActivityRowView: View {
    let row: KotoLiveActivityRowPresentation
    let primaryTextColor: Color
    let secondaryTextColor: Color
    let usesFullColor: Bool
    let isLuminanceReduced: Bool

    var body: some View {
        let iconColor = KotoLiveActivityVisuals.toneGlyphColor(for: row.tone)
        let secondaryLabel = KotoLiveActivityVisuals.secondaryMetadata(for: row)
        let effectiveOpacity: Double = if row.isDimmed {
            0.55
        } else if isLuminanceReduced {
            0.85
        } else {
            1.0
        }

        HStack(spacing: KotoDesignTokens.Spacing.xs) {
            KotoIcon(
                KotoLiveActivityVisuals.iconName(for: row.icon),
                size: KotoDesignTokens.Icon.Size.sm,
                color: usesFullColor ? iconColor : nil,
                motion: .none
            )
            .foregroundStyle(usesFullColor ? iconColor : .primary)
            .widgetAccentable(!usesFullColor)

            Text(row.title)
                .font(.footnote.weight(.bold))
                .foregroundStyle(primaryTextColor)
                .lineLimit(1)

            if let secondaryLabel {
                Text(secondaryLabel)
                    .font(.caption)
                    .foregroundStyle(secondaryTextColor)
                    .lineLimit(1)
            }

            Spacer(minLength: KotoDesignTokens.Spacing.xs)

            Text(row.statusLabel)
                .font(.caption.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(
                    KotoLiveActivityVisuals.statusForeground(
                        for: row.tone,
                        usesFullColor: usesFullColor
                    )
                )
                .widgetAccentable(!usesFullColor)
                .lineLimit(1)
                .layoutPriority(1)
        }
        .opacity(effectiveOpacity)
    }
}

// MARK: - Token & Icon Mapping

private enum KotoLiveActivityVisuals {
    static func mediumBannerSummary(for model: KotoLiveActivityPresentationModel) -> String {
        if model.activeCount > 0 && model.attentionCount > 0 {
            return "\(model.activeCount) 个会话运行中 · \(model.attentionCount) 项待处理"
        }
        if model.activeCount > 0 {
            return "\(model.activeCount) 个会话运行中"
        }
        if model.attentionCount > 0 {
            return "\(model.attentionCount) 项待处理"
        }
        if model.hasFailed {
            return "执行失败"
        }
        if model.isStale {
            return "状态已过期"
        }
        return "任务已完成"
    }

    static func expandedLeadingTerminalLabel(for model: KotoLiveActivityPresentationModel) -> String {
        if model.hasFailed {
            return "失败"
        }
        if model.isStale {
            return "状态过期"
        }
        return "已完成"
    }

    static func secondaryMetadata(for row: KotoLiveActivityRowPresentation) -> String? {
        if let projectName = row.projectName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !projectName.isEmpty,
           projectName != row.title {
            return projectName
        }
        if let subtitle = row.subtitle?.trimmingCharacters(in: .whitespacesAndNewlines),
           !subtitle.isEmpty,
           subtitle != row.title {
            return subtitle
        }
        return nil
    }

    static func iconName(for semanticIcon: KotoLiveActivitySemanticIcon) -> KotoIconName {
        switch semanticIcon {
        case .approval:
            return .shieldAlert
        case .question:
            return .messageCircleQuestion
        case .failed:
            return .triangleAlert
        case .running:
            return .zap
        case .starting:
            return .sync
        case .completed:
            return .circleCheck
        case .stale:
            return .clockAlert
        }
    }

    static func toneGlyphColor(for tone: KotoLiveActivitySemanticTone) -> Color {
        switch tone {
        case .attention:
            return KotoDesignTokens.Colors.statusAttention
        case .danger:
            return KotoDesignTokens.Colors.statusDanger
        case .running:
            return KotoDesignTokens.Colors.statusRunning
        case .completed:
            return KotoDesignTokens.Colors.statusOnline
        case .stale:
            return KotoDesignTokens.Colors.statusOffline
        }
    }

    static func toneTextColor(for tone: KotoLiveActivitySemanticTone) -> Color {
        switch tone {
        case .attention:
            return KotoDesignTokens.Colors.statusAttentionText
        case .danger:
            return KotoDesignTokens.Colors.statusDangerText
        case .running:
            return KotoDesignTokens.Colors.accentText
        case .completed:
            return KotoDesignTokens.Colors.statusOnlineText
        case .stale:
            return KotoDesignTokens.Colors.statusOffline
        }
    }

    static func statusForeground(
        for tone: KotoLiveActivitySemanticTone,
        usesFullColor: Bool
    ) -> Color {
        if usesFullColor {
            return toneTextColor(for: tone)
        }
        return tone == .stale ? .secondary : .primary
    }
}
