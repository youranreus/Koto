import CoreGraphics
import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

public enum KotoDesignTokens: Sendable {
    public static let accentHex: String = KotoGeneratedTokens.accentHex
    public static let cornerRadii: [CGFloat] = [
        Radius.xs,
        Radius.sm,
        Radius.md,
        Radius.base,
        Radius.lg,
        Radius.xl,
        Radius.xxl,
        Radius.pill,
    ]
    /// Complete radius ladder including concentric menu row, bubble, composer, and settings card radii.
    public static let extendedCornerRadii: [CGFloat] = [
        Radius.xs,
        Radius.sm,
        Radius.md,
        Radius.base,
        Radius.menuRow,
        Radius.lg,
        Radius.xl,
        Radius.xxl,
        Radius.bubble,
        Radius.modal,
        Radius.composer,
        Radius.settingsCard,
    ]
    /// Canonical 1pt subtle semantic border width (Grok Build ADE calibrated).
    public static let hairlineWidth: CGFloat = KotoGeneratedTokens.hairlineWidth

    /// Unified Kubai Line icon stroke width (locked to 2.0 on the 24-grid) and size scale.
    public enum Icon: Sendable {
        public static let strokeWidth: Double = KotoGeneratedTokens.iconStrokeWidth

        public enum Size: Sendable {
            public static let xs: CGFloat = KotoGeneratedTokens.IconSize.xs
            public static let sm: CGFloat = KotoGeneratedTokens.IconSize.sm
            public static let base: CGFloat = KotoGeneratedTokens.IconSize.base
            public static let lg: CGFloat = KotoGeneratedTokens.IconSize.lg
            public static let xl: CGFloat = KotoGeneratedTokens.IconSize.xl
            public static let hero: CGFloat = KotoGeneratedTokens.IconSize.hero
        }
    }

    public static var accentColor: Color {
        Colors.accentFill
    }

    public enum Radius: Sendable {
        public static let xs: CGFloat = KotoGeneratedTokens.Radius.xs
        public static let sm: CGFloat = KotoGeneratedTokens.Radius.sm
        public static let md: CGFloat = KotoGeneratedTokens.Radius.md
        public static let base: CGFloat = KotoGeneratedTokens.Radius.base
        /// Concentric row radius inside 16pt popover menus (`16 - 6 = 10`) and 22pt composer attachments (`22 - 12 = 10`).
        public static let menuRow: CGFloat = KotoGeneratedTokens.Radius.menuRow
        public static let lg: CGFloat = KotoGeneratedTokens.Radius.lg
        public static let xl: CGFloat = KotoGeneratedTokens.Radius.xl
        public static let xxl: CGFloat = KotoGeneratedTokens.Radius.xxl
        /// Single-line message bubble radius (`18pt`, yielding a full capsule at 36pt single-line height).
        public static let bubble: CGFloat = KotoGeneratedTokens.Radius.bubble
        /// Shared inner-side corner radius for consecutive grouped message bubbles (`6pt`).
        public static let bubbleGrouped: CGFloat = KotoGeneratedTokens.Radius.md
        public static let pill: CGFloat = KotoGeneratedTokens.Radius.pill
        public static let modal: CGFloat = KotoGeneratedTokens.Radius.modal
        public static let composer: CGFloat = KotoGeneratedTokens.Radius.composer
        public static let settingsCard: CGFloat = KotoGeneratedTokens.Radius.settingsCard
    }

    public enum Spacing: Sendable {
        public static let xxs: CGFloat = KotoGeneratedTokens.Spacing.xxs
        public static let xs: CGFloat = KotoGeneratedTokens.Spacing.xs
        public static let sm: CGFloat = KotoGeneratedTokens.Spacing.sm
        public static let md: CGFloat = KotoGeneratedTokens.Spacing.md
        public static let lg: CGFloat = KotoGeneratedTokens.Spacing.lg
        public static let xl: CGFloat = KotoGeneratedTokens.Spacing.xl
        public static let xxl: CGFloat = KotoGeneratedTokens.Spacing.xxl
    }

    /// Grok Build ADE Agent Reply layout & interaction metrics (Coding Session document lane).
    public enum ADE: Sendable {
        public static let laneMaxWidth: CGFloat = KotoGeneratedTokens.ADE.laneMaxWidth
        public static let laneWideMaxWidth: CGFloat = KotoGeneratedTokens.ADE.laneWideMaxWidth
        public static let rowGap: CGFloat = KotoGeneratedTokens.ADE.rowGap
        public static let paragraphGap: CGFloat = KotoGeneratedTokens.ADE.paragraphGap
        public static let listItemGap: CGFloat = KotoGeneratedTokens.ADE.listItemGap
        public static let listIndent: CGFloat = KotoGeneratedTokens.ADE.listIndent
        public static let inlineCodePaddingBlock: CGFloat = KotoGeneratedTokens.ADE.inlineCodePaddingBlock
        public static let inlineCodePaddingInline: CGFloat = KotoGeneratedTokens.ADE.inlineCodePaddingInline
        public static let codeBlockPaddingBlock: CGFloat = KotoGeneratedTokens.ADE.codeBlockPaddingBlock
        public static let codeBlockPaddingInline: CGFloat = KotoGeneratedTokens.ADE.codeBlockPaddingInline
        public static let codeBlockCopySize: CGFloat = KotoGeneratedTokens.ADE.codeBlockCopySize
        public static let blockquoteBarWidth: CGFloat = KotoGeneratedTokens.ADE.blockquoteBarWidth
        public static let stepRowGap: CGFloat = KotoGeneratedTokens.ADE.stepRowGap
        public static let stepPeekMaxHeight: CGFloat = KotoGeneratedTokens.ADE.stepPeekMaxHeight
        public static let stepPeekFadeHeight: CGFloat = KotoGeneratedTokens.ADE.stepPeekFadeHeight
        public static let stepDetailMaxHeight: CGFloat = KotoGeneratedTokens.ADE.stepDetailMaxHeight
        public static let footerCopySizeDesktop: CGFloat = KotoGeneratedTokens.ADE.footerCopySizeDesktop
        public static let footerCopySizeTouch: CGFloat = KotoGeneratedTokens.ADE.footerCopySizeTouch
        public static let footerCopyIconSize: CGFloat = KotoGeneratedTokens.ADE.footerCopyIconSize
        public static let footerTimestampGap: CGFloat = KotoGeneratedTokens.ADE.footerTimestampGap
        public static let copyFeedbackDurationMs: Int = KotoGeneratedTokens.ADE.copyFeedbackDurationMs
    }

    public typealias Workbench = KotoGeneratedTokens.Workbench

    /// Zero-tint neutral surface, translucent fill, hairline border, and semantic color tokens
    /// generated from `packages/design-tokens/tokens.json` (Grok Bot v1.11.1 baseline).
    /// Content layers (sidebar, message stream, code blocks, settings modal) MUST use these solid tokens
    /// rather than Liquid Glass.
    public enum Colors: Sendable {
        public static var workbenchBackground: Color { adaptive(KotoGeneratedTokens.Surfaces.workbench) }
        public static var workbenchHover: Color { adaptive(KotoGeneratedTokens.Surfaces.workbenchHover) }
        public static var workbenchSelected: Color { adaptive(KotoGeneratedTokens.Surfaces.workbenchSelected) }
        public static var workbenchDivider: Color { adaptive(KotoGeneratedTokens.Surfaces.workbenchDivider) }
        public static var addition: Color { adaptive(KotoGeneratedTokens.Status.addition) }
        public static var deletion: Color { adaptive(KotoGeneratedTokens.Status.deletion) }
        public static var additionLine: Color { adaptive(KotoGeneratedTokens.Status.additionLine) }
        public static var deletionLine: Color { adaptive(KotoGeneratedTokens.Status.deletionLine) }
        public static var additionInline: Color { adaptive(KotoGeneratedTokens.Status.additionInline) }
        public static var deletionInline: Color { adaptive(KotoGeneratedTokens.Status.deletionInline) }

        // MARK: - Surfaces (Monotonic Z-Axis: sidebar -> canvas -> pane -> elevated)

        public static var sidebarBackground: Color {
            adaptive(KotoGeneratedTokens.Surfaces.sidebar)
        }

        public static var canvasBackground: Color {
            adaptive(KotoGeneratedTokens.Surfaces.canvas)
        }

        public static var paneBackground: Color {
            adaptive(KotoGeneratedTokens.Surfaces.pane)
        }

        public static var surfaceElevated: Color {
            adaptive(KotoGeneratedTokens.Surfaces.elevated)
        }

        public static var surfaceElevatedHover: Color {
            adaptive(KotoGeneratedTokens.Surfaces.elevatedHover)
        }

        public static var surfaceSubtle: Color {
            adaptive(KotoGeneratedTokens.Fills.secondary)
        }

        public static var surfaceHover: Color {
            adaptive(KotoGeneratedTokens.Fills.hover)
        }

        public static var surfaceSelected: Color {
            adaptive(KotoGeneratedTokens.Fills.active)
        }

        public static var cardSelected: Color {
            adaptive(KotoGeneratedTokens.Surfaces.elevated)
        }

        public static var modalBackground: Color {
            adaptive(KotoGeneratedTokens.Surfaces.canvas)
        }

        public static var modalNavBackground: Color {
            adaptive(KotoGeneratedTokens.Surfaces.canvas)
        }

        public static var modalCardBackground: Color {
            adaptive(KotoGeneratedTokens.Surfaces.elevated)
        }

        public static var modalScrim: Color {
            adaptive(KotoGeneratedTokens.Surfaces.scrim)
        }

        public static var modalScrimHeavy: Color {
            adaptive(KotoGeneratedTokens.Surfaces.scrimHeavy)
        }

        public static var codeBlockBackground: Color {
            adaptive(KotoGeneratedTokens.Surfaces.pane)
        }

        // MARK: - Interactive Fills & Bubbles

        public static var fillHover: Color {
            adaptive(KotoGeneratedTokens.Fills.hover)
        }

        public static var fillActive: Color {
            adaptive(KotoGeneratedTokens.Fills.active)
        }

        public static var fillPrimary: Color {
            adaptive(KotoGeneratedTokens.Fills.primary)
        }

        public static var fillPrimaryHover: Color {
            adaptive(KotoGeneratedTokens.Fills.primaryHover)
        }

        public static var fillPrimaryDisabled: Color {
            adaptive(KotoGeneratedTokens.Fills.primaryDisabled)
        }

        public static var fillSecondary: Color {
            adaptive(KotoGeneratedTokens.Fills.secondary)
        }

        public static var fillSecondaryHover: Color {
            adaptive(KotoGeneratedTokens.Fills.secondaryHover)
        }

        public static var fillSecondaryActive: Color {
            adaptive(KotoGeneratedTokens.Fills.secondaryActive)
        }

        public static var fillTertiary: Color {
            adaptive(KotoGeneratedTokens.Fills.tertiary)
        }

        public static var fillQuaternary: Color {
            adaptive(KotoGeneratedTokens.Fills.quaternary)
        }

        public static var inlineCodeBackground: Color {
            adaptive(KotoGeneratedTokens.Fills.inlineCode)
        }

        public static var bubbleAgent: Color {
            adaptive(KotoGeneratedTokens.Bubbles.agent)
        }

        public static var bubbleUserMono: Color {
            adaptive(KotoGeneratedTokens.Bubbles.userMono)
        }

        public static var bubbleUserAccent: Color {
            adaptive(KotoGeneratedTokens.Bubbles.userAccent)
        }

        // MARK: - Translucent Hairline Borders & Specular Glaze

        public static var borderPrimary: Color {
            adaptive(KotoGeneratedTokens.Borders.primary)
        }

        public static var borderSecondary: Color {
            adaptive(KotoGeneratedTokens.Borders.secondary)
        }

        public static var borderTertiary: Color {
            adaptive(KotoGeneratedTokens.Borders.tertiary)
        }

        public static var borderQuaternary: Color {
            adaptive(KotoGeneratedTokens.Borders.quaternary)
        }

        public static var borderFocus: Color {
            adaptive(KotoGeneratedTokens.Borders.focus)
        }

        /// Canonical translucent hairline border for cards, popovers, and modal containers.
        public static var borderSubtle: Color {
            borderSecondary
        }

        /// Stronger semantic border used under Reduce Transparency or focused input controls.
        public static var borderStrong: Color {
            borderPrimary
        }

        public static var specularPrimary: Color {
            adaptive(KotoGeneratedTokens.Specular.primary)
        }

        public static var specularSecondary: Color {
            adaptive(KotoGeneratedTokens.Specular.secondary)
        }

        public static var specularQuaternary: Color {
            adaptive(KotoGeneratedTokens.Specular.quaternary)
        }

        public static var shadowRing: Color {
            adaptive(KotoGeneratedTokens.Elevation.ring)
        }

        // MARK: - Text & Icon Hierarchy

        public static var textPrimary: Color {
            adaptive(KotoGeneratedTokens.Text.primary)
        }

        public static var textSecondary: Color {
            adaptive(KotoGeneratedTokens.Text.secondary)
        }

        public static var textTertiary: Color {
            adaptive(KotoGeneratedTokens.Text.tertiary)
        }

        public static var textQuaternary: Color {
            adaptive(KotoGeneratedTokens.Text.quaternary)
        }

        public static var textOnPrimary: Color {
            adaptive(KotoGeneratedTokens.Text.onPrimary)
        }

        public static var textInverted: Color {
            adaptive(KotoGeneratedTokens.Text.inverted)
        }

        public static var iconPrimary: Color {
            adaptive(KotoGeneratedTokens.Icons.primary)
        }

        public static var iconSecondary: Color {
            adaptive(KotoGeneratedTokens.Icons.secondary)
        }

        public static var iconTertiary: Color {
            adaptive(KotoGeneratedTokens.Icons.tertiary)
        }

        public static var iconQuaternary: Color {
            adaptive(KotoGeneratedTokens.Icons.quaternary)
        }

        // MARK: - Accent & Semantic Status

        public static var accentFill: Color {
            adaptive(KotoGeneratedTokens.Accent.fill)
        }

        public static var accentHover: Color {
            adaptive(KotoGeneratedTokens.Accent.hover)
        }

        public static var accentText: Color {
            adaptive(KotoGeneratedTokens.Accent.text)
        }

        public static var accentTint: Color {
            adaptive(KotoGeneratedTokens.Accent.tint)
        }

        public static var linkHoverBackground: Color {
            adaptive(KotoGeneratedTokens.Accent.linkHover)
        }

        public static var statusOnline: Color {
            adaptive(KotoGeneratedTokens.Status.online)
        }

        public static var statusOnlineText: Color {
            adaptive(KotoGeneratedTokens.Status.onlineText)
        }

        public static var statusOnlineTint: Color {
            adaptive(KotoGeneratedTokens.Status.onlineTint)
        }

        public static var statusRunning: Color {
            accentFill
        }

        public static var statusAttention: Color {
            adaptive(KotoGeneratedTokens.Status.attention)
        }

        public static var statusAttentionText: Color {
            adaptive(KotoGeneratedTokens.Status.attentionText)
        }

        public static var statusAttentionTint: Color {
            adaptive(KotoGeneratedTokens.Status.attentionTint)
        }

        public static var statusDanger: Color {
            adaptive(KotoGeneratedTokens.Status.danger)
        }

        public static var statusDangerText: Color {
            adaptive(KotoGeneratedTokens.Status.dangerText)
        }

        public static var statusDangerTint: Color {
            adaptive(KotoGeneratedTokens.Status.dangerTint)
        }

        public static var statusHandoff: Color {
            adaptive(KotoGeneratedTokens.Status.handoff)
        }

        public static var statusHandoffText: Color {
            adaptive(KotoGeneratedTokens.Status.handoffText)
        }

        public static var statusHandoffTint: Color {
            adaptive(KotoGeneratedTokens.Status.handoffTint)
        }

        public static var statusOffline: Color {
            adaptive(KotoGeneratedTokens.Status.offline)
        }

        // MARK: - Inline Mentions & Skill Chips

        public static var mentionFileTint: Color {
            adaptive(KotoGeneratedTokens.Mentions.fileTint)
        }

        public static var mentionFileBorder: Color {
            adaptive(KotoGeneratedTokens.Mentions.fileBorder)
        }

        public static var mentionFileText: Color {
            adaptive(KotoGeneratedTokens.Mentions.fileText)
        }

        public static var mentionSkillTint: Color {
            adaptive(KotoGeneratedTokens.Mentions.skillTint)
        }

        public static var mentionSkillBorder: Color {
            adaptive(KotoGeneratedTokens.Mentions.skillBorder)
        }

        public static var mentionSkillText: Color {
            adaptive(KotoGeneratedTokens.Mentions.skillText)
        }

        public static var mentionOnAccentFileTint: Color {
            adaptive(KotoGeneratedTokens.Mentions.onAccentFileTint)
        }

        public static var mentionOnAccentFileBorder: Color {
            adaptive(KotoGeneratedTokens.Mentions.onAccentFileBorder)
        }

        public static var mentionOnAccentFileText: Color {
            adaptive(KotoGeneratedTokens.Mentions.onAccentFileText)
        }

        public static var mentionOnAccentSkillTint: Color {
            adaptive(KotoGeneratedTokens.Mentions.onAccentSkillTint)
        }

        public static var mentionOnAccentSkillBorder: Color {
            adaptive(KotoGeneratedTokens.Mentions.onAccentSkillBorder)
        }

        public static var mentionOnAccentSkillText: Color {
            adaptive(KotoGeneratedTokens.Mentions.onAccentSkillText)
        }

        #if canImport(AppKit)
        public static func adaptiveNSColor(_ pair: KotoTokenAdaptiveColor) -> NSColor {
            NSColor(name: nil) { appearance in
                let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                let token = isDark ? pair.dark : pair.light
                let components = rgbComponents(token.rgb)
                return NSColor(
                    srgbRed: components.red,
                    green: components.green,
                    blue: components.blue,
                    alpha: token.alpha
                )
            }
        }
        #endif

        public static func hex(_ rgb: UInt32, alpha: Double = 1.0) -> Color {
            let components = rgbComponents(rgb)
            return Color(red: components.red, green: components.green, blue: components.blue, opacity: alpha)
        }

        public static func adaptive(_ pair: KotoTokenAdaptiveColor) -> Color {
            #if canImport(AppKit)
            let nsColor = NSColor(name: nil) { appearance in
                let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                let token = isDark ? pair.dark : pair.light
                let components = rgbComponents(token.rgb)
                return NSColor(
                    srgbRed: components.red,
                    green: components.green,
                    blue: components.blue,
                    alpha: token.alpha
                )
            }
            return Color(nsColor: nsColor)
            #elseif canImport(UIKit)
            let uiColor = UIColor { traits in
                let token = traits.userInterfaceStyle == .dark ? pair.dark : pair.light
                let components = rgbComponents(token.rgb)
                return UIColor(
                    red: components.red,
                    green: components.green,
                    blue: components.blue,
                    alpha: token.alpha
                )
            }
            return Color(uiColor: uiColor)
            #else
            return hex(pair.light.rgb, alpha: pair.light.alpha)
            #endif
        }

        private static func rgbComponents(_ hex: UInt32) -> (red: Double, green: Double, blue: Double) {
            (
                red: Double((hex >> 16) & 0xFF) / 255.0,
                green: Double((hex >> 8) & 0xFF) / 255.0,
                blue: Double(hex & 0xFF) / 255.0
            )
        }
    }

    /// SF Pro & SF Mono typographic hierarchy calibrated to the 8-step Sand scale (11..26pt).
    public enum Typography: Sendable {
        public enum LineSpacing: Sendable {
            public static let body: CGFloat = KotoGeneratedTokens.LineSpacing.body
            public static let compact: CGFloat = KotoGeneratedTokens.LineSpacing.compact
            public static let code: CGFloat = KotoGeneratedTokens.LineSpacing.code
            public static let transcript: CGFloat = KotoGeneratedTokens.LineSpacing.transcript
        }

        public static let displayMetric: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.xxxl.size,
            weight: .medium,
            design: .default
        )
        public static let settingsTitle: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.xxl.size,
            weight: .medium,
            design: .default
        )
        public static let pageTitle: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.xl.size,
            weight: .semibold,
            design: .default
        )
        public static let messageBody: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.lg.size,
            weight: .regular,
            design: .default
        )

        public static let transcriptBody: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.transcript.size,
            weight: .regular,
            design: .default
        )
        public static let markdownH1: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.heading1.size,
            weight: .semibold,
            design: .default
        )
        public static let markdownH2: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.heading2.size,
            weight: .semibold,
            design: .default
        )
        public static let markdownH3: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.heading3.size,
            weight: .semibold,
            design: .default
        )
        public static let markdownH4: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.heading4.size,
            weight: .semibold,
            design: .default
        )
        public static let markdownH5: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.heading5.size,
            weight: .semibold,
            design: .default
        )
        public static let inlineCode: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.inlineCode.size,
            weight: .regular,
            design: .monospaced
        )
        public static let codeBlock: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.codeBlock.size,
            weight: .regular,
            design: .monospaced
        )
        public static let headerCapsuleTitle: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.base.size,
            weight: .semibold,
            design: .default
        )
        public static let headerCapsuleSubtitle: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.sm.size,
            weight: .medium,
            design: .default
        )
        public static let sectionLabel: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.xxs.size,
            weight: .semibold,
            design: .default
        )
        public static let rowTitle: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.sm.size,
            weight: .medium,
            design: .default
        )
        public static let rowMeta: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.xs.size,
            weight: .regular,
            design: .default
        )
        public static let body: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.base.size,
            weight: .regular,
            design: .default
        )
        public static let bodyCompact: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.sm.size,
            weight: .regular,
            design: .default
        )
        public static let caption: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.xs.size,
            weight: .medium,
            design: .default
        )
        public static let monoCode: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.sm.size,
            weight: .regular,
            design: .monospaced
        )
        public static let monoCaption: Font = .system(
            size: KotoGeneratedTokens.TypographyScale.xs.size,
            weight: .regular,
            design: .monospaced
        )
    }
}

/// Multi-layer elevation levels matching Grok Bot's shadow & Dark 12% luminous ring system.
public enum KotoElevationLevel: String, CaseIterable, Sendable {
    case control
    case inline
    case popover
    case modal
}

public extension View {
    /// Applies Grok Bot-calibrated elevation: ambient shadow + key shadow + hairline/luminous ring stroke.
    @ViewBuilder
    func kotoElevation(
        _ level: KotoElevationLevel,
        cornerRadius: CGFloat = KotoDesignTokens.Radius.xxl
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        switch level {
        case .control:
            self
                .overlay(shape.strokeBorder(KotoDesignTokens.Colors.borderTertiary, lineWidth: KotoDesignTokens.hairlineWidth))
                .shadow(color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.controlShadow), radius: 2, x: 0, y: 1)
        case .inline:
            self
                .overlay(shape.strokeBorder(KotoDesignTokens.Colors.shadowRing, lineWidth: 1))
                .shadow(color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.inlineKey), radius: 2, x: 0, y: 2)
                .shadow(color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.inlineAmbient), radius: 8, x: 0, y: 4)
        case .popover:
            self
                .overlay(shape.strokeBorder(KotoDesignTokens.Colors.shadowRing, lineWidth: 1))
                .shadow(color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.popoverKey), radius: 4, x: 0, y: 4)
                .shadow(color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.popoverAmbient), radius: 14, x: 0, y: 10)
        case .modal:
            self
                .overlay(shape.strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth))
                .shadow(color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.modalKey), radius: 8, x: 0, y: 8)
                .shadow(color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.modalAmbient), radius: 22, x: 0, y: 20)
        }
    }
}

/// Grouped message bubble corner radii (`18pt` outer, `6pt` on consecutive same-sender edges).
public enum KotoBubbleCornerRadii: Sendable {
    public static func radii(
        isUser: Bool,
        continuedFromPrevious: Bool,
        continuedToNext: Bool
    ) -> RectangleCornerRadii {
        let full = KotoDesignTokens.Radius.bubble
        let grouped = KotoDesignTokens.Radius.bubbleGrouped
        if isUser {
            return RectangleCornerRadii(
                topLeading: full,
                bottomLeading: full,
                bottomTrailing: continuedToNext ? grouped : full,
                topTrailing: continuedFromPrevious ? grouped : full
            )
        } else {
            return RectangleCornerRadii(
                topLeading: continuedFromPrevious ? grouped : full,
                bottomLeading: continuedToNext ? grouped : full,
                bottomTrailing: full,
                topTrailing: full
            )
        }
    }
}

public extension View {
    /// Applies Grok Bot-calibrated user message bubble styling (`15pt`, `7×12pt` padding, `18pt / 6pt` continuous corners,
    /// top specular glaze, and Koto Blue accent or neutral monochrome fill).
    func kotoUserBubble(
        accented: Bool,
        continuedFromPrevious: Bool = false,
        continuedToNext: Bool = false
    ) -> some View {
        let shape = UnevenRoundedRectangle(
            cornerRadii: KotoBubbleCornerRadii.radii(
                isUser: true,
                continuedFromPrevious: continuedFromPrevious,
                continuedToNext: continuedToNext
            ),
            style: .continuous
        )
        return self
            .font(KotoDesignTokens.Typography.messageBody)
            .lineSpacing(KotoDesignTokens.Typography.LineSpacing.body)
            .foregroundStyle(KotoDesignTokens.Colors.textOnPrimary)
            .padding(.horizontal, KotoDesignTokens.Spacing.md)
            .padding(.vertical, 7)
            .background {
                ZStack {
                    shape.fill(accented ? KotoDesignTokens.Colors.bubbleUserAccent : KotoDesignTokens.Colors.bubbleUserMono)
                    shape.fill(
                        LinearGradient(
                            colors: [KotoDesignTokens.Colors.specularQuaternary, .clear],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                }
            }
            .clipShape(shape)
    }

    /// Applies Grok Bot-calibrated assistant message bubble styling (`15pt`, `7×12pt` padding, `18pt / 6pt` continuous corners,
    /// translucent neutral fill, top specular glaze, and `0.5pt` quaternary inner stroke).
    func kotoAssistantBubble(
        continuedFromPrevious: Bool = false,
        continuedToNext: Bool = false
    ) -> some View {
        let shape = UnevenRoundedRectangle(
            cornerRadii: KotoBubbleCornerRadii.radii(
                isUser: false,
                continuedFromPrevious: continuedFromPrevious,
                continuedToNext: continuedToNext
            ),
            style: .continuous
        )
        return self
            .font(KotoDesignTokens.Typography.messageBody)
            .lineSpacing(KotoDesignTokens.Typography.LineSpacing.body)
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            .padding(.horizontal, KotoDesignTokens.Spacing.md)
            .padding(.vertical, 7)
            .background {
                ZStack {
                    shape.fill(KotoDesignTokens.Colors.bubbleAgent)
                    shape.fill(
                        LinearGradient(
                            colors: [KotoDesignTokens.Colors.specularSecondary, .clear],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                }
            }
            .overlay(
                shape.strokeBorder(
                    KotoDesignTokens.Colors.borderQuaternary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
            )
            .clipShape(shape)
    }
}

/// Canonical capsule button variants matching Grok Bot's `@sand/primitives` button matrix.
public enum KotoCapsuleButtonVariant: Sendable {
    case accent
    case primary
    case secondary
    case outline
    case ghost
    case danger
    case dangerSoft
}

public enum KotoCapsuleButtonSize: Sendable {
    case sm
    case compact
    case md
    case lg
}

public struct KotoCapsuleButtonStyle: ButtonStyle {
    private let variant: KotoCapsuleButtonVariant
    private let size: KotoCapsuleButtonSize

    @State private var isHovered = false
    @Environment(\.isEnabled) private var isEnabled

    public init(
        variant: KotoCapsuleButtonVariant = .secondary,
        size: KotoCapsuleButtonSize = .md
    ) {
        self.variant = variant
        self.size = size
    }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(font)
            .foregroundStyle(foregroundColor)
            .padding(.horizontal, horizontalPadding)
            .padding(.vertical, verticalPadding)
            .frame(minHeight: minHeight)
            .background(Capsule().fill(backgroundColor(isPressed: configuration.isPressed)))
            .overlay(
                Capsule().strokeBorder(borderColor, lineWidth: variant == .outline ? KotoDesignTokens.hairlineWidth : 0)
            )
            .scaleEffect(configuration.isPressed && isEnabled ? 0.98 : 1.0)
            .opacity(isEnabled ? 1.0 : 0.45)
            .kotoPointerCursor(isEnabled)
            .animation(.easeOut(duration: 0.12), value: isHovered)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
            .onHover { hovering in
                isHovered = hovering
            }
    }

    private var font: Font {
        switch size {
        case .sm:
            return KotoDesignTokens.Typography.caption
        case .compact, .md:
            return KotoDesignTokens.Typography.rowTitle
        case .lg:
            return .system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .medium)
        }
    }

    private var horizontalPadding: CGFloat {
        switch size {
        case .sm: return 8
        case .compact: return 10
        case .md: return 12
        case .lg: return 16
        }
    }

    private var verticalPadding: CGFloat {
        switch size {
        case .sm: return 4
        case .compact: return 0
        case .md: return 6
        case .lg: return 8
        }
    }

    private var minHeight: CGFloat? {
        switch size {
        case .compact: return 28
        default: return nil
        }
    }

    private var foregroundColor: Color {
        switch variant {
        case .accent, .danger:
            return KotoDesignTokens.Colors.textOnPrimary
        case .primary:
            return KotoDesignTokens.Colors.textInverted
        case .secondary, .outline:
            return KotoDesignTokens.Colors.textPrimary
        case .ghost:
            return isHovered ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary
        case .dangerSoft:
            return KotoDesignTokens.Colors.statusDangerText
        }
    }

    private var borderColor: Color {
        variant == .outline ? KotoDesignTokens.Colors.borderSecondary : .clear
    }

    private func backgroundColor(isPressed: Bool) -> Color {
        switch variant {
        case .accent:
            return isHovered || isPressed ? KotoDesignTokens.Colors.accentHover : KotoDesignTokens.Colors.accentFill
        case .primary:
            return isHovered || isPressed ? KotoDesignTokens.Colors.fillPrimaryHover : KotoDesignTokens.Colors.fillPrimary
        case .secondary, .outline:
            if isPressed { return KotoDesignTokens.Colors.fillSecondaryActive }
            return isHovered ? KotoDesignTokens.Colors.fillSecondaryHover : KotoDesignTokens.Colors.fillSecondary
        case .ghost:
            if isPressed { return KotoDesignTokens.Colors.fillSecondaryHover }
            return isHovered ? KotoDesignTokens.Colors.fillSecondary : .clear
        case .danger:
            return isHovered || isPressed
                ? KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Status.dangerHover)
                : KotoDesignTokens.Colors.statusDanger
        case .dangerSoft:
            return KotoDesignTokens.Colors.statusDangerTint
        }
    }
}

/// Calibrated native spring & transition curves that automatically honor `accessibilityReduceMotion`.
public enum KotoMotion: Sendable {
    public static func spring(reduceMotion: Bool) -> Animation {
        reduceMotion
            ? .easeInOut(duration: 0.12)
            : .spring(response: 0.30, dampingFraction: 0.86)
    }

    public static func drawer(reduceMotion: Bool) -> Animation {
        reduceMotion
            ? .easeInOut(duration: 0.10)
            : .spring(response: 0.28, dampingFraction: 0.90)
    }

    public static func quick(reduceMotion: Bool) -> Animation {
        reduceMotion
            ? .linear(duration: 0.08)
            : .easeInOut(duration: 0.12)
    }

    public static func allowsContinuousPulse(reduceMotion: Bool) -> Bool {
        !reduceMotion
    }
}
