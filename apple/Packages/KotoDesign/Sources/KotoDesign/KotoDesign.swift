import CoreGraphics
import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

public enum KotoDesignTokens: Sendable {
    public static let accentHex: String = "#1680F3"
    public static let cornerRadii: [CGFloat] = [2, 4, 6, 8, 12, 14, 16, 20]
    /// Canonical 0.5pt semantic hairline stroke width (§5.3 visual restraint contract).
    public static let hairlineWidth: CGFloat = 0.5

    public static var accentColor: Color {
        Colors.hex(0x1680F3)
    }

    public enum Radius: Sendable {
        public static let xs: CGFloat = 2
        public static let sm: CGFloat = 4
        public static let md: CGFloat = 6
        public static let base: CGFloat = 8
        public static let lg: CGFloat = 12
        public static let xl: CGFloat = 14
        public static let xxl: CGFloat = 16
        public static let pill: CGFloat = 20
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

    /// Grok-inspired restrained solid surface hierarchy (light & dark).
    /// Content layers (sidebar, message stream, code blocks) MUST use these solid tokens
    /// rather than Liquid Glass.
    public enum Colors: Sendable {
        public static var canvasBackground: Color {
            adaptive(light: 0xFFFFFF, dark: 0x111317)
        }

        public static var sidebarBackground: Color {
            adaptive(light: 0xF7F8FA, dark: 0x16181E)
        }

        public static var surfaceElevated: Color {
            adaptive(light: 0xF2F3F5, dark: 0x1D2129)
        }

        public static var surfaceSubtle: Color {
            adaptive(light: 0xEFEFF1, dark: 0x1C1F26)
        }

        public static var surfaceHover: Color {
            adaptive(light: 0xECEEF1, dark: 0x222630)
        }

        public static var surfaceSelected: Color {
            adaptive(light: 0xE7EBF1, dark: 0x282D3A)
        }

        public static var cardSelected: Color {
            adaptive(light: 0xFFFFFF, dark: 0x1D2129)
        }

        public static var modalBackground: Color {
            adaptive(light: 0xF6F7F9, dark: 0x14171D)
        }

        public static var modalNavBackground: Color {
            adaptive(light: 0xF1F2F5, dark: 0x111318)
        }

        public static var modalCardBackground: Color {
            adaptive(light: 0xFFFFFF, dark: 0x1A1D24)
        }

        public static var modalScrim: Color {
            #if canImport(AppKit)
            let nsColor = NSColor(name: nil) { appearance in
                let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                return NSColor(srgbRed: 0.05, green: 0.06, blue: 0.09, alpha: isDark ? 0.62 : 0.42)
            }
            return Color(nsColor: nsColor)
            #elseif canImport(UIKit)
            let uiColor = UIColor { traits in
                let isDark = (traits.userInterfaceStyle == .dark)
                return UIColor(red: 0.05, green: 0.06, blue: 0.09, alpha: isDark ? 0.62 : 0.42)
            }
            return Color(uiColor: uiColor)
            #else
            return Color.black.opacity(0.45)
            #endif
        }

        public static var codeBlockBackground: Color {
            adaptive(light: 0xF5F6F8, dark: 0x16181D)
        }

        public static var borderSubtle: Color {
            adaptive(light: 0xE2E5EB, dark: 0x2C313B)
        }

        /// Stronger semantic border used under Reduce Transparency or elevated opaque fallback surfaces.
        public static var borderStrong: Color {
            adaptive(light: 0xC6CCD6, dark: 0x424959)
        }

        public static var textPrimary: Color {
            adaptive(light: 0x111214, dark: 0xF2F4F7)
        }

        public static var textSecondary: Color {
            adaptive(light: 0x525866, dark: 0xA5ACB9)
        }

        public static var textTertiary: Color {
            adaptive(light: 0x6E7584, dark: 0x828A9B)
        }

        public static var statusOnline: Color {
            adaptive(light: 0x1F9D55, dark: 0x34C759)
        }

        public static var statusRunning: Color {
            KotoDesignTokens.accentColor
        }

        public static var statusAttention: Color {
            adaptive(light: 0xD97706, dark: 0xF59E0B)
        }

        public static var statusDanger: Color {
            adaptive(light: 0xDC2626, dark: 0xF87171)
        }

        public static var statusOffline: Color {
            adaptive(light: 0x6B7280, dark: 0x8E95A5)
        }

        public static func hex(_ rgb: UInt32, alpha: Double = 1.0) -> Color {
            let components = rgbComponents(rgb)
            return Color(red: components.red, green: components.green, blue: components.blue, opacity: alpha)
        }

        private static func rgbComponents(_ hex: UInt32) -> (red: Double, green: Double, blue: Double) {
            (
                red: Double((hex >> 16) & 0xFF) / 255.0,
                green: Double((hex >> 8) & 0xFF) / 255.0,
                blue: Double(hex & 0xFF) / 255.0
            )
        }

        private static func adaptive(light: UInt32, dark: UInt32) -> Color {
            #if canImport(AppKit)
            let nsColor = NSColor(name: nil) { appearance in
                let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                let components = rgbComponents(isDark ? dark : light)
                return NSColor(
                    srgbRed: components.red,
                    green: components.green,
                    blue: components.blue,
                    alpha: 1.0
                )
            }
            return Color(nsColor: nsColor)
            #elseif canImport(UIKit)
            let uiColor = UIColor { traits in
                let components = rgbComponents(traits.userInterfaceStyle == .dark ? dark : light)
                return UIColor(
                    red: components.red,
                    green: components.green,
                    blue: components.blue,
                    alpha: 1.0
                )
            }
            return Color(uiColor: uiColor)
            #else
            return hex(light)
            #endif
        }
    }

    /// SF Pro & SF Mono typographic hierarchy.
    public enum Typography: Sendable {
        public enum LineSpacing: Sendable {
            public static let body: CGFloat = 4
            public static let compact: CGFloat = 2.5
            public static let code: CGFloat = 3
        }

        public static let pageTitle: Font = .system(size: 18, weight: .semibold, design: .default)
        public static let headerCapsuleTitle: Font = .system(size: 14, weight: .semibold, design: .default)
        public static let headerCapsuleSubtitle: Font = .system(size: 13, weight: .medium, design: .default)
        public static let sectionLabel: Font = .system(size: 11, weight: .semibold, design: .default)
        public static let rowTitle: Font = .system(size: 13, weight: .medium, design: .default)
        public static let rowMeta: Font = .system(size: 11.5, weight: .regular, design: .default)
        public static let body: Font = .system(size: 14, weight: .regular, design: .default)
        public static let bodyCompact: Font = .system(size: 13, weight: .regular, design: .default)
        public static let caption: Font = .system(size: 11.5, weight: .medium, design: .default)
        public static let monoCode: Font = .system(size: 12.5, weight: .regular, design: .monospaced)
        public static let monoCaption: Font = .system(size: 11.5, weight: .regular, design: .monospaced)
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
            : .easeInOut(duration: 0.16)
    }

    public static func allowsContinuousPulse(reduceMotion: Bool) -> Bool {
        !reduceMotion
    }
}
