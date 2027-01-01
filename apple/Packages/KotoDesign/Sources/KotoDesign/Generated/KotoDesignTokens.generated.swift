// AUTO-GENERATED from packages/design-tokens/tokens.json — DO NOT EDIT DIRECTLY.
// Run `pnpm design-tokens:codegen` after modifying tokens.json.

import CoreGraphics

public struct KotoTokenRGBA: Equatable, Sendable {
    public let rgb: UInt32
    public let alpha: Double

    public init(rgb: UInt32, alpha: Double = 1.0) {
        self.rgb = rgb
        self.alpha = alpha
    }
}

public struct KotoTokenAdaptiveColor: Equatable, Sendable {
    public let light: KotoTokenRGBA
    public let dark: KotoTokenRGBA

    public init(light: KotoTokenRGBA, dark: KotoTokenRGBA) {
        self.light = light
        self.dark = dark
    }
}

public struct KotoTokenTypeStep: Equatable, Sendable {
    public let size: CGFloat
    public let lineHeight: CGFloat
    public let letterSpacingEm: CGFloat

    public init(size: CGFloat, lineHeight: CGFloat, letterSpacingEm: CGFloat) {
        self.size = size
        self.lineHeight = lineHeight
        self.letterSpacingEm = letterSpacingEm
    }
}

public enum KotoGeneratedTokens: Sendable {
    public static let version: String = "1.0.0"
    public static let accentHex: String = "#1680F3"
    public static let hairlineWidth: CGFloat = 1
    public static let iconStrokeWidth: Double = 2

    public enum IconSize: Sendable {
        public static let xs: CGFloat = 12
        public static let sm: CGFloat = 14
        public static let base: CGFloat = 16
        public static let lg: CGFloat = 20
        public static let xl: CGFloat = 24
        public static let hero: CGFloat = 32
    }

    public enum Radius: Sendable {
        public static let xs: CGFloat = 2
        public static let sm: CGFloat = 4
        public static let md: CGFloat = 6
        public static let base: CGFloat = 8
        public static let menuRow: CGFloat = 10
        public static let lg: CGFloat = 12
        public static let xl: CGFloat = 14
        public static let xxl: CGFloat = 16
        public static let bubble: CGFloat = 18
        public static let pill: CGFloat = 20
        public static let modal: CGFloat = 20
        public static let composer: CGFloat = 22
        public static let settingsCard: CGFloat = 24
        public static let full: CGFloat = 9999
    }

    public enum Spacing: Sendable {
        public static let xxs: CGFloat = 4
        public static let xs: CGFloat = 6
        public static let sm: CGFloat = 8
        public static let md: CGFloat = 12
        public static let lg: CGFloat = 16
        public static let xl: CGFloat = 24
        public static let xxl: CGFloat = 32
    }

    public enum TypographyScale: Sendable {
        public static let xxs = KotoTokenTypeStep(size: 11, lineHeight: 16, letterSpacingEm: 0.005)
        public static let xs = KotoTokenTypeStep(size: 12, lineHeight: 16, letterSpacingEm: 0)
        public static let sm = KotoTokenTypeStep(size: 13, lineHeight: 18, letterSpacingEm: 0)
        public static let base = KotoTokenTypeStep(size: 14, lineHeight: 20, letterSpacingEm: 0)
        public static let lg = KotoTokenTypeStep(size: 15, lineHeight: 22, letterSpacingEm: 0)
        public static let xl = KotoTokenTypeStep(size: 17, lineHeight: 24, letterSpacingEm: -0.008)
        public static let xxl = KotoTokenTypeStep(size: 22, lineHeight: 28, letterSpacingEm: -0.012)
        public static let xxxl = KotoTokenTypeStep(size: 26, lineHeight: 32, letterSpacingEm: -0.015)
        public static let transcript = KotoTokenTypeStep(size: 15, lineHeight: 24, letterSpacingEm: 0)
        public static let heading1 = KotoTokenTypeStep(size: 22, lineHeight: 28, letterSpacingEm: -0.012)
        public static let heading2 = KotoTokenTypeStep(size: 19, lineHeight: 26, letterSpacingEm: -0.008)
        public static let heading3 = KotoTokenTypeStep(size: 17, lineHeight: 24, letterSpacingEm: -0.004)
        public static let heading4 = KotoTokenTypeStep(size: 15, lineHeight: 24, letterSpacingEm: 0)
        public static let heading5 = KotoTokenTypeStep(size: 13, lineHeight: 18, letterSpacingEm: 0)
        public static let inlineCode = KotoTokenTypeStep(size: 13, lineHeight: 13, letterSpacingEm: 0)
        public static let codeBlock = KotoTokenTypeStep(size: 12, lineHeight: 20, letterSpacingEm: 0)
    }

    public enum LineSpacing: Sendable {
        public static let body: CGFloat = 4
        public static let compact: CGFloat = 2.5
        public static let code: CGFloat = 3
        public static let transcript: CGFloat = 6
    }

    public enum Workbench: Sendable {
        public static let tabBarHeight: CGFloat = 40
        public static let tabHeight: CGFloat = 26
        public static let tabMaxWidth: CGFloat = 160
        public static let toolbarHeight: CGFloat = 44
        public static let treeWidth: CGFloat = 160
        public static let treeRowHeight: CGFloat = 28
        public static let treeFontSize: CGFloat = 14
        public static let diffHeaderHeight: CGFloat = 36
        public static let codeFontSize: CGFloat = 12
        public static let codeLineHeight: CGFloat = 20
        public static let menuRowHeight: CGFloat = 32
        public static let menuWidth: CGFloat = 240
    }

    public enum ADE: Sendable {
        public static let laneMaxWidth: CGFloat = 780
        public static let laneWideMaxWidth: CGFloat = 1200
        public static let rowGap: CGFloat = 14
        public static let paragraphGap: CGFloat = 12
        public static let listItemGap: CGFloat = 6
        public static let listIndent: CGFloat = 24
        public static let inlineCodePaddingBlock: CGFloat = 1
        public static let inlineCodePaddingInline: CGFloat = 2
        public static let codeBlockPaddingBlock: CGFloat = 10
        public static let codeBlockPaddingInline: CGFloat = 12
        public static let codeBlockCopySize: CGFloat = 20
        public static let blockquoteBarWidth: CGFloat = 3
        public static let stepRowGap: CGFloat = 6
        public static let stepPeekMaxHeight: CGFloat = 144
        public static let stepPeekFadeHeight: CGFloat = 32
        public static let stepDetailMaxHeight: CGFloat = 260
        public static let footerCopySizeDesktop: CGFloat = 24
        public static let footerCopySizeTouch: CGFloat = 28
        public static let footerCopyIconSize: CGFloat = 13
        public static let footerTimestampGap: CGFloat = 8
        public static let copyFeedbackDurationMs: Int = 2000
    }

    public enum Surfaces: Sendable {
        public static let workbench = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x1B1B1B, alpha: 1.0)
        )
        public static let workbenchHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xF6F6F6, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x282828, alpha: 1.0)
        )
        public static let workbenchSelected = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xECECEC, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x393939, alpha: 1.0)
        )
        public static let workbenchDivider = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xE9E9E9, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x343434, alpha: 1.0)
        )
        public static let sidebar = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x0E0E0E, alpha: 1.0)
        )
        public static let canvas = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFCFCFC, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x121212, alpha: 1.0)
        )
        public static let pane = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x161616, alpha: 1.0)
        )
        public static let elevated = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x1F1F1F, alpha: 1.0)
        )
        public static let elevatedHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xF1F1F1, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x2C2C2C, alpha: 1.0)
        )
        public static let scrim = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x000000, alpha: 0.502),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.698)
        )
        public static let scrimHeavy = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x000000, alpha: 0.898),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.949)
        )
    }

    public enum Fills: Sendable {
        public static let hover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0588),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0588)
        )
        public static let active = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0784),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0784)
        )
        public static let primary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 1.0)
        )
        public static let primaryHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x363636, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xDBDBDB, alpha: 1.0)
        )
        public static let primaryDisabled = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.149),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.1294)
        )
        public static let secondary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0588),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0392)
        )
        public static let secondaryHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.102),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0784)
        )
        public static let secondaryActive = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.1804),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.2)
        )
        public static let secondaryDisabled = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0392),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0196)
        )
        public static let tertiary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0588),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0392)
        )
        public static let quaternary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0392),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0196)
        )
        public static let inlineCode = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0784),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0784)
        )
    }

    public enum Bubbles: Sendable {
        public static let agent = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0588),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0392)
        )
        public static let userMono = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.1804)
        )
        public static let mindUserIOS = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x0B64C1, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x0B64C1, alpha: 1.0)
        )
        public static let onMindUserIOS = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0)
        )
        public static let userAccent = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x126FD4, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x116DD2, alpha: 1.0)
        )
    }

    public enum Text: Sendable {
        public static let primary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 1.0)
        )
        public static let secondary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.6784),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.6588)
        )
        public static let tertiary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.5608),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.5412)
        )
        public static let quaternary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.4),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.3804)
        )
        public static let onPrimary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 1.0)
        )
        public static let inverted = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFCFCFC, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x121212, alpha: 1.0)
        )
    }

    public enum Icons: Sendable {
        public static let fastMode = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x2E3036, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 1.0)
        )
        public static let primary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.9216),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.902)
        )
        public static let secondary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.6588),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.6392)
        )
        public static let tertiary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.5216),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.502)
        )
        public static let quaternary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.3216),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.302)
        )
        public static let official = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1680F3, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x4D9BFF, alpha: 1.0)
        )
    }

    public enum Borders: Sendable {
        public static let primary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.2392),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.2196)
        )
        public static let secondary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.1216),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.102)
        )
        public static let tertiary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0784),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0588)
        )
        public static let quaternary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0588),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.0392)
        )
        public static let focus = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1E86FC, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x1884FC, alpha: 1.0)
        )
    }

    public enum Specular: Sendable {
        public static let primary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.5608),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.1216)
        )
        public static let secondary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.1608),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.0314)
        )
        public static let tertiary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.1216),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.0196)
        )
        public static let quaternary = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.0588),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.0118)
        )
    }

    public enum Elevation: Sendable {
        public static let ring = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0392),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.1216)
        )
        public static let controlShadow = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.1216),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.3216)
        )
        public static let inlineAmbient = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0784),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.3608)
        )
        public static let inlineKey = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.0588),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.2392)
        )
        public static let popoverAmbient = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.102),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.4784)
        )
        public static let popoverKey = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.102),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.3216)
        )
        public static let modalAmbient = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.1216),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.5608)
        )
        public static let modalKey = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.102),
            dark: KotoTokenRGBA(rgb: 0x000000, alpha: 0.3608)
        )
    }

    public enum Accent: Sendable {
        public static let bright = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1E86FC, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x1884FC, alpha: 1.0)
        )
        public static let fill = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1680F3, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x116DD2, alpha: 1.0)
        )
        public static let hover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x126FD4, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x1784FB, alpha: 1.0)
        )
        public static let text = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x0B6DD3, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x4D9BFF, alpha: 1.0)
        )
        public static let pressed = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x0D5EB6, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x0C58AA, alpha: 1.0)
        )
        public static let tint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1E86FC, alpha: 0.0902),
            dark: KotoTokenRGBA(rgb: 0x1884FC, alpha: 0.0706)
        )
        public static let linkHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1E86FC, alpha: 0.1216),
            dark: KotoTokenRGBA(rgb: 0x1884FC, alpha: 0.1216)
        )
    }

    public enum Status: Sendable {
        public static let addition = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x008554, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x65D9A1, alpha: 1.0)
        )
        public static let deletion = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xCF3443, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xFF8790, alpha: 1.0)
        )
        public static let additionLine = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xDEF6EB, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x14382B, alpha: 1.0)
        )
        public static let deletionLine = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFDEE1, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x47262C, alpha: 1.0)
        )
        public static let additionInline = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x14C776, alpha: 0.251),
            dark: KotoTokenRGBA(rgb: 0x14C776, alpha: 0.251)
        )
        public static let deletionInline = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xEF505C, alpha: 0.251),
            dark: KotoTokenRGBA(rgb: 0xEF505C, alpha: 0.251)
        )
        public static let online = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x10AB61, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x0E9F5A, alpha: 1.0)
        )
        public static let onlineHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x0D9655, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x13BB6B, alpha: 1.0)
        )
        public static let onlineText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x00854A, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x00BA69, alpha: 1.0)
        )
        public static let onlineTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x14C16F, alpha: 0.0902),
            dark: KotoTokenRGBA(rgb: 0x14C370, alpha: 0.0706)
        )
        public static let attention = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xDA830E, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xC8770C, alpha: 1.0)
        )
        public static let attentionHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xC2730B, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xEA8C10, alpha: 1.0)
        )
        public static let attentionText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xAA6300, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xE28600, alpha: 1.0)
        )
        public static let attentionTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xF59312, alpha: 0.0902),
            dark: KotoTokenRGBA(rgb: 0xF69412, alpha: 0.0706)
        )
        public static let danger = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xE72E3B, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xCF2B35, alpha: 1.0)
        )
        public static let dangerHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xC82532, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF73643, alpha: 1.0)
        )
        public static let dangerText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xCD2834, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xFF6463, alpha: 1.0)
        )
        public static let dangerTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFB2B3E, alpha: 0.0902),
            dark: KotoTokenRGBA(rgb: 0xFC2C3E, alpha: 0.0706)
        )
        public static let handoff = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x8351E4, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x7845D7, alpha: 1.0)
        )
        public static let handoffHover = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x7442D1, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x8E59F8, alpha: 1.0)
        )
        public static let handoffText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x7547D0, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xA582FF, alpha: 1.0)
        )
        public static let handoffTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x8F59F9, alpha: 0.0902),
            dark: KotoTokenRGBA(rgb: 0x905AFB, alpha: 0.0784)
        )
        public static let offline = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1C1C1C, alpha: 0.5608),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 0.5412)
        )
    }

    public enum Mentions: Sendable {
        public static let fileTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1E86FC, alpha: 0.102),
            dark: KotoTokenRGBA(rgb: 0x1884FC, alpha: 0.1412)
        )
        public static let fileBorder = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1E86FC, alpha: 0.2196),
            dark: KotoTokenRGBA(rgb: 0x4D9BFF, alpha: 0.2392)
        )
        public static let fileText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x0B6DD3, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x4D9BFF, alpha: 1.0)
        )
        public static let skillTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x8F59F9, alpha: 0.102),
            dark: KotoTokenRGBA(rgb: 0x905AFB, alpha: 0.1412)
        )
        public static let skillBorder = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x8F59F9, alpha: 0.2196),
            dark: KotoTokenRGBA(rgb: 0xA582FF, alpha: 0.2392)
        )
        public static let skillText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x7547D0, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xA582FF, alpha: 1.0)
        )
        public static let onAccentFileTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.1804),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.149)
        )
        public static let onAccentFileBorder = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.302),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.251)
        )
        public static let onAccentFileText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 1.0)
        )
        public static let onAccentSkillTint = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.1804),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.149)
        )
        public static let onAccentSkillBorder = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.302),
            dark: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 0.251)
        )
        public static let onAccentSkillText = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFFFFFF, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xF5F5F5, alpha: 1.0)
        )
    }

    public enum DataViz: Sendable {
        public static let series0 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1084FE, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x1084FE, alpha: 1.0)
        )
        public static let series1 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xC24E00, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xFF6700, alpha: 1.0)
        )
        public static let series2 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x9159FE, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x9159FE, alpha: 1.0)
        )
        public static let series3 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x009957, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x00C972, alpha: 1.0)
        )
        public static let series4 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xFF309B, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xFF309B, alpha: 1.0)
        )
        public static let series5 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xC27400, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xFF9800, alpha: 1.0)
        )
        public static let series6 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x008F7E, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x00BCA6, alpha: 1.0)
        )
        public static let series7 = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x97683D, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x97683D, alpha: 1.0)
        )
        public static let other = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x777777, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0x777777, alpha: 1.0)
        )
        public static let negative = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0xC21D2E, alpha: 1.0),
            dark: KotoTokenRGBA(rgb: 0xFF263C, alpha: 1.0)
        )
        public static let area = KotoTokenAdaptiveColor(
            light: KotoTokenRGBA(rgb: 0x1084FE, alpha: 0.1412),
            dark: KotoTokenRGBA(rgb: 0x1084FE, alpha: 0.1412)
        )
    }

    public enum Hues: Sendable {
        public enum Red: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xFB2B3E, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xFC2C3E, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xE72E3B, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xCF2B35, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xC82532, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xF73643, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xCD2834, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xFF6463, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xAB1E29, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xA8222A, alpha: 1.0)
            )
        }

        public enum Orange: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xFD690F, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xF9670E, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xEE620D, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xCD5309, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xD2550A, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xF4650E, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xC14C00, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xFE6600, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xB64907, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xA84306, alpha: 1.0)
            )
        }

        public enum Yellow: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xF59312, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xF69412, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xDA830E, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xC8770C, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xC2730B, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xEA8C10, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xAA6300, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xE28600, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xAA6409, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xA76308, alpha: 1.0)
            )
        }

        public enum Green: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x14C16F, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x14C370, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x10AB61, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x0E9F5A, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x0D9655, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x13BB6B, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x00854A, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x00BA69, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x098249, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x0A844A, alpha: 1.0)
            )
        }

        public enum Cyan: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x13B7A2, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x13B8A3, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x10A693, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x0E9886, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x0D9381, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x12B39F, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x008273, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x00B7A2, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x0A7F70, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x097D6E, alpha: 1.0)
            )
        }

        public enum Blue: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x1E86FC, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x1884FC, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x1680F3, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x116DD2, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x126FD4, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x1784FB, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x0B6DD3, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x4D9BFF, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x0D5EB6, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x0C58AA, alpha: 1.0)
            )
        }

        public enum Purple: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x8F59F9, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x905AFB, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x8351E4, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x7845D7, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x7442D1, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x8E59F8, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x7547D0, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xA582FF, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x6539B7, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x6036AF, alpha: 1.0)
            )
        }

        public enum Magenta: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xF93498, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xFB3499, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xE52F8B, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xCF297E, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xC82779, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xF63397, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xC62378, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xFF55A4, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xAB2067, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xAA2066, alpha: 1.0)
            )
        }

        public enum Brown: Sendable {
            public static let bright = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0xA06B39, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xA16B39, alpha: 1.0)
            )
            public static let fill = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x9D6937, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x8C5D31, alpha: 1.0)
            )
            public static let hover = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x86592E, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xAA723D, alpha: 1.0)
            )
            public static let text = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x996B42, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0xC59E7D, alpha: 1.0)
            )
            public static let pressed = KotoTokenAdaptiveColor(
                light: KotoTokenRGBA(rgb: 0x714A25, alpha: 1.0),
                dark: KotoTokenRGBA(rgb: 0x704925, alpha: 1.0)
            )
        }
    }
}
