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

    /// Applies native Liquid Glass to the bottom floating minimalist composer shell,
    /// with a 0.5pt hairline semantic border so the edge remains crisp in light mode.
    func kotoFloatingComposerGlass(cornerRadius: CGFloat = KotoDesignTokens.Radius.xxl) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return self
            .glassEffect(.regular, in: shape)
            .overlay(
                shape.strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.85), lineWidth: 0.5)
            )
    }

    /// Applies interactive native Liquid Glass to a floating control group or status pill.
    func kotoFloatingControlGlass(interactive: Bool = true) -> some View {
        self
            .glassEffect(interactive ? .regular.interactive() : .regular, in: Capsule())
    }

    /// Applies interactive native Liquid Glass to a circular floating orb (e.g. iOS 26 Approval Orb
    /// or compact floating circular topbar actions).
    @ViewBuilder
    func kotoFloatingOrbGlass(tint: Color? = nil, interactive: Bool = true) -> some View {
        if let tint {
            self
                .glassEffect(interactive ? .regular.tint(tint).interactive() : .regular.tint(tint), in: Circle())
        } else {
            self
                .glassEffect(interactive ? .regular.interactive() : .regular, in: Circle())
        }
    }

    /// Applies macOS 26 HIG-calibrated restrained system material (`.regularMaterial` + 0.5pt semantic border)
    /// for multi-row floating info popovers. Explicitly avoids high-refraction `.glassEffect`.
    func kotoInfoPopoverSurface(cornerRadius: CGFloat = KotoDesignTokens.Radius.xl) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return self
            .background(.regularMaterial, in: shape)
            .overlay(
                shape.strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.85), lineWidth: 0.5)
            )
            .shadow(color: Color.black.opacity(0.14), radius: 18, x: 0, y: 8)
    }

    /// Applies macOS 26 HIG-calibrated quiet solid floating card styling (solid surface + 0.5pt semantic border
    /// + subtle shadow) for wide-screen inline docked info panels that sit beside the conversation stream.
    func kotoInfoInlineCardSurface(cornerRadius: CGFloat = KotoDesignTokens.Radius.xl) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return self
            .background(KotoDesignTokens.Colors.cardSelected, in: shape)
            .overlay(
                shape.strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.9), lineWidth: 0.5)
            )
            .shadow(color: Color.black.opacity(0.06), radius: 10, x: 0, y: 4)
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
