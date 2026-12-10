import SwiftUI

/// Functional-layer Liquid Glass modifiers for macOS 26 / iOS 26.
///
/// Architectural invariant (docs/spec/koto-v1.md §5.3 & ADR-0006):
/// Liquid Glass MUST ONLY be applied to floating functional-layer controls
/// (top-left header capsule, floating control groups, floating composer shell).
/// Content layers (sidebar, session stream, message bubbles, code blocks)
/// MUST remain solid surfaces.
public extension View {
    /// Applies native Liquid Glass to a floating header block (e.g. top-left `Project / Session` capsule).
    func kotoFloatingHeaderGlass(cornerRadius: CGFloat = KotoDesignTokens.Radius.xl) -> some View {
        self
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    }

    /// Applies native Liquid Glass to the bottom floating minimalist composer shell.
    func kotoFloatingComposerGlass(cornerRadius: CGFloat = KotoDesignTokens.Radius.pill) -> some View {
        self
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    }

    /// Applies interactive native Liquid Glass to a floating control group or status pill.
    func kotoFloatingControlGlass(interactive: Bool = true) -> some View {
        self
            .glassEffect(interactive ? .regular.interactive() : .regular, in: Capsule())
    }

    /// Applies native Liquid Glass to a floating popover shell (e.g. Project & Session Info Popover).
    func kotoFloatingPopoverGlass(cornerRadius: CGFloat = KotoDesignTokens.Radius.pill) -> some View {
        self
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    }
}

/// Groups neighboring floating Liquid Glass controls so macOS 26 / iOS 26
/// can blend and morph their specular edges cohesively.
public struct KotoFloatingGlassGroup<Content: View>: View {
    private let spacing: CGFloat
    private let content: Content

    public init(spacing: CGFloat = KotoDesignTokens.Spacing.sm, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }

    public var body: some View {
        GlassEffectContainer(spacing: spacing) {
            content
        }
    }
}
