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
                alertURL: context.state.alertURL,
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
                alertURL: context.state.alertURL,
                fallbackURL: context.attributes.url
            )
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    KotoLiveActivityBrandMark(model: model, size: 21)
                        .padding(.leading, KotoDesignTokens.Spacing.sm)
                        .padding(.vertical, KotoDesignTokens.Spacing.xxs)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    KotoLiveActivityExpandedBottomView(model: model)
                }
            } compactLeading: {
                KotoLiveActivityBrandMark(model: model, size: 18)
            } compactTrailing: {
                KotoLiveActivityCompactTrailingView(model: model)
            } minimal: {
                KotoLiveActivityBrandMark(model: model, size: 18)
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
                    KotoLiveActivityBrandMark(model: model, size: 21)
                    Spacer()
                }

                Text(model.mediumBannerSummary)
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
                KotoLiveActivityBrandMark(model: model, size: 16)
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

private struct KotoLiveActivityExpandedBottomView: View {
    let model: KotoLiveActivityPresentationModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if model.expandedRows.isEmpty {
                Text(model.expandedStatusSummary)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
            ForEach(model.expandedRows) { row in
                KotoLiveActivityRowLink(row: row) {
                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: KotoDesignTokens.Spacing.xs) {
                                title(row)
                                if let project = KotoLiveActivityVisuals.secondaryMetadata(for: row) {
                                    Text(project)
                                        .font(.caption2)
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                            }
                            .fixedSize(horizontal: true, vertical: false)
                            title(row)
                        }
                        Spacer(minLength: 0)
                        Text(row.phase == .running ? "进行中" : row.statusLabel)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(KotoLiveActivityVisuals.toneTextColor(for: row.tone))
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    .lineLimit(1)
                    .frame(minHeight: 18)
                }
            }
        }
        // WidgetKit supplies the outer inset. Keep the final row clear of the curved corners.
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
        .padding(.top, KotoDesignTokens.Spacing.xxs)
        .padding(.bottom, KotoDesignTokens.Spacing.sm)
    }

    private func title(_ row: KotoLiveActivityRowPresentation) -> some View {
        Text(row.title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
    }
}

private struct KotoLiveActivityCompactTrailingView: View {
    let model: KotoLiveActivityPresentationModel

    var body: some View {
        switch model.compactTrailing {
        case .runningIndicator:
            Text("进行中")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(KotoLiveActivityVisuals.toneTextColor(for: .running))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        case .label(let text, let tone):
            Text(text)
                .font(.caption2.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(KotoLiveActivityVisuals.toneTextColor(for: tone))
                .lineLimit(1)
        }
    }
}

// MARK: - Shared Components

private struct KotoLiveActivityBrandMark: View {
    let model: KotoLiveActivityPresentationModel
    let size: CGFloat

    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let face = model.minimalIcon.rawValue
        ZStack {
            Image("KotoFace-\(face)")
                .renderingMode(.original)
                .resizable()
                .scaledToFit()
                .id(face)
                .transition(.scale(scale: 0.86).combined(with: .opacity))
        }
        .frame(width: size, height: size)
        .animation(dimmed || reduceMotion ? nil : .easeInOut(duration: 0.3), value: face)
        .accessibilityLabel("Koto")
        .accessibilityValue(Text(model.headerSummary))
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
