import SwiftUI

/// Explicit surface layering taxonomy enforcing docs/spec/koto-v1.md §5.3 & ADR-0006.
public enum KotoSurfaceRole: String, CaseIterable, Sendable {
    /// Floating top header capsule (e.g. `Project / Session` or centered `Mind` capsule).
    case floatingHeaderGlass
    /// Bottom floating composer shell.
    case floatingComposerGlass
    /// Floating compact control bar, tab capsule, or transient toast pill.
    case floatingControlGlass
    /// Floating circular orb (e.g. iOS 26 Approval Orb, Panic Stop shield, back/diff orb).
    case floatingOrbGlass
    /// Multi-row floating info popover (narrow screen or overlay state).
    case infoPopover
    /// Wide-screen docked inline info panel beside the conversation stream.
    case infoInlineCard
}

/// Resolved rendering recipe for a `KotoSurfaceRole` under standard or Reduce Transparency settings.
public struct KotoSurfaceAppearanceSpec: Equatable, Sendable {
    public let usesLiquidGlass: Bool
    public let usesTranslucentMaterial: Bool
    public let borderLineWidth: CGFloat
    public let borderOpacity: Double
    public let shadowRadius: CGFloat
    public let shadowYOffset: CGFloat

    public init(
        usesLiquidGlass: Bool,
        usesTranslucentMaterial: Bool,
        borderLineWidth: CGFloat,
        borderOpacity: Double,
        shadowRadius: CGFloat,
        shadowYOffset: CGFloat
    ) {
        self.usesLiquidGlass = usesLiquidGlass
        self.usesTranslucentMaterial = usesTranslucentMaterial
        self.borderLineWidth = borderLineWidth
        self.borderOpacity = borderOpacity
        self.shadowRadius = shadowRadius
        self.shadowYOffset = shadowYOffset
    }
}

/// Deterministic surface layering policy honoring both §5.3 Liquid Glass restraint
/// and macOS 26 / iOS 26 `accessibilityReduceTransparency`.
public enum KotoSurfaceAppearancePolicy: Sendable {
    public static func resolve(
        for role: KotoSurfaceRole,
        reduceTransparency: Bool
    ) -> KotoSurfaceAppearanceSpec {
        if reduceTransparency {
            switch role {
            case .floatingHeaderGlass, .floatingControlGlass, .floatingOrbGlass:
                return KotoSurfaceAppearanceSpec(
                    usesLiquidGlass: false,
                    usesTranslucentMaterial: false,
                    borderLineWidth: 1.0,
                    borderOpacity: 1.0,
                    shadowRadius: 8,
                    shadowYOffset: 3
                )
            case .floatingComposerGlass:
                return KotoSurfaceAppearanceSpec(
                    usesLiquidGlass: false,
                    usesTranslucentMaterial: false,
                    borderLineWidth: 1.0,
                    borderOpacity: 1.0,
                    shadowRadius: 12,
                    shadowYOffset: 4
                )
            case .infoPopover:
                return KotoSurfaceAppearanceSpec(
                    usesLiquidGlass: false,
                    usesTranslucentMaterial: false,
                    borderLineWidth: 1.0,
                    borderOpacity: 1.0,
                    shadowRadius: 14,
                    shadowYOffset: 6
                )
            case .infoInlineCard:
                return KotoSurfaceAppearanceSpec(
                    usesLiquidGlass: false,
                    usesTranslucentMaterial: false,
                    borderLineWidth: 1.0,
                    borderOpacity: 1.0,
                    shadowRadius: 8,
                    shadowYOffset: 3
                )
            }
        }

        switch role {
        case .floatingHeaderGlass:
            return KotoSurfaceAppearanceSpec(
                usesLiquidGlass: true,
                usesTranslucentMaterial: false,
                borderLineWidth: KotoDesignTokens.hairlineWidth,
                borderOpacity: 0.72,
                shadowRadius: 0,
                shadowYOffset: 0
            )
        case .floatingComposerGlass:
            return KotoSurfaceAppearanceSpec(
                usesLiquidGlass: true,
                usesTranslucentMaterial: false,
                borderLineWidth: KotoDesignTokens.hairlineWidth,
                borderOpacity: 0.85,
                shadowRadius: 0,
                shadowYOffset: 0
            )
        case .floatingControlGlass:
            return KotoSurfaceAppearanceSpec(
                usesLiquidGlass: true,
                usesTranslucentMaterial: false,
                borderLineWidth: KotoDesignTokens.hairlineWidth,
                borderOpacity: 0.65,
                shadowRadius: 0,
                shadowYOffset: 0
            )
        case .floatingOrbGlass:
            return KotoSurfaceAppearanceSpec(
                usesLiquidGlass: true,
                usesTranslucentMaterial: false,
                borderLineWidth: KotoDesignTokens.hairlineWidth,
                borderOpacity: 0.65,
                shadowRadius: 0,
                shadowYOffset: 0
            )
        case .infoPopover:
            return KotoSurfaceAppearanceSpec(
                usesLiquidGlass: false,
                usesTranslucentMaterial: true,
                borderLineWidth: KotoDesignTokens.hairlineWidth,
                borderOpacity: 0.85,
                shadowRadius: 18,
                shadowYOffset: 8
            )
        case .infoInlineCard:
            return KotoSurfaceAppearanceSpec(
                usesLiquidGlass: false,
                usesTranslucentMaterial: false,
                borderLineWidth: KotoDesignTokens.hairlineWidth,
                borderOpacity: 0.90,
                shadowRadius: 10,
                shadowYOffset: 4
            )
        }
    }
}

private extension View {
    func kotoOpaqueFallbackSurface<S: InsettableShape>(
        in shape: S,
        spec: KotoSurfaceAppearanceSpec,
        borderColor: Color = KotoDesignTokens.Colors.borderStrong,
        tint: Color? = nil,
        shadowOpacity: Double = 0.10
    ) -> some View {
        self
            .background {
                ZStack {
                    shape.fill(KotoDesignTokens.Colors.cardSelected)
                    if let tint {
                        shape.fill(tint)
                    }
                }
            }
            .overlay(
                shape.strokeBorder(
                    borderColor.opacity(spec.borderOpacity),
                    lineWidth: spec.borderLineWidth
                )
            )
            .shadow(
                color: Color.black.opacity(shadowOpacity),
                radius: spec.shadowRadius,
                x: 0,
                y: spec.shadowYOffset
            )
    }
}

private struct KotoRoundedGlassSurfaceModifier: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    let role: KotoSurfaceRole
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let spec = KotoSurfaceAppearancePolicy.resolve(for: role, reduceTransparency: reduceTransparency)

        if spec.usesLiquidGlass {
            content
                .glassEffect(.regular, in: shape)
                .overlay(
                    shape.strokeBorder(
                        KotoDesignTokens.Colors.borderSubtle.opacity(spec.borderOpacity),
                        lineWidth: spec.borderLineWidth
                    )
                )
        } else {
            content
                .kotoOpaqueFallbackSurface(in: shape, spec: spec)
        }
    }
}

private struct KotoCapsuleControlGlassModifier: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    let interactive: Bool

    func body(content: Content) -> some View {
        let spec = KotoSurfaceAppearancePolicy.resolve(
            for: .floatingControlGlass,
            reduceTransparency: reduceTransparency
        )

        if spec.usesLiquidGlass {
            content
                .glassEffect(interactive ? .regular.interactive() : .regular, in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(
                            KotoDesignTokens.Colors.borderSubtle.opacity(spec.borderOpacity),
                            lineWidth: spec.borderLineWidth
                        )
                )
        } else {
            content
                .kotoOpaqueFallbackSurface(in: Capsule(), spec: spec)
        }
    }
}

private struct KotoOrbGlassModifier: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    let tint: Color?
    let interactive: Bool

    func body(content: Content) -> some View {
        let spec = KotoSurfaceAppearancePolicy.resolve(
            for: .floatingOrbGlass,
            reduceTransparency: reduceTransparency
        )

        if spec.usesLiquidGlass {
            if let tint {
                content
                    .glassEffect(interactive ? .regular.tint(tint).interactive() : .regular.tint(tint), in: Circle())
                    .overlay(
                        Circle()
                            .strokeBorder(
                                KotoDesignTokens.Colors.borderSubtle.opacity(spec.borderOpacity),
                                lineWidth: spec.borderLineWidth
                            )
                    )
            } else {
                content
                    .glassEffect(interactive ? .regular.interactive() : .regular, in: Circle())
                    .overlay(
                        Circle()
                            .strokeBorder(
                                KotoDesignTokens.Colors.borderSubtle.opacity(spec.borderOpacity),
                                lineWidth: spec.borderLineWidth
                            )
                    )
            }
        } else {
            content
                .kotoOpaqueFallbackSurface(in: Circle(), spec: spec, tint: tint)
        }
    }
}

private struct KotoInfoSurfaceModifier: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    let role: KotoSurfaceRole
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let spec = KotoSurfaceAppearancePolicy.resolve(for: role, reduceTransparency: reduceTransparency)
        let borderColor = reduceTransparency
            ? KotoDesignTokens.Colors.borderStrong
            : KotoDesignTokens.Colors.borderSubtle

        if spec.usesTranslucentMaterial {
            content
                .background {
                    ZStack {
                        shape.fill(KotoDesignTokens.Colors.surfaceElevated.opacity(0.92))
                        shape.fill(.regularMaterial).opacity(0.35)
                    }
                }
                .clipShape(shape)
                .overlay(
                    shape.strokeBorder(
                        KotoDesignTokens.Colors.shadowRing,
                        lineWidth: 1
                    )
                )
                .shadow(
                    color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.popoverKey),
                    radius: 4,
                    x: 0,
                    y: 4
                )
                .shadow(
                    color: KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Elevation.popoverAmbient),
                    radius: spec.shadowRadius,
                    x: 0,
                    y: spec.shadowYOffset
                )
        } else {
            content
                .kotoOpaqueFallbackSurface(
                    in: shape,
                    spec: spec,
                    borderColor: borderColor,
                    shadowOpacity: role == .infoPopover ? 0.24 : 0.08
                )
        }
    }
}

/// Functional-layer Liquid Glass modifiers for macOS 26 / iOS 26.
///
/// Architectural invariant (docs/spec/koto-v1.md §5.3 & ADR-0006):
/// Liquid Glass MUST ONLY be applied to floating functional-layer controls
/// (top-left header capsule, floating control groups, floating composer shell, iOS tab capsule & approval orb).
/// Content layers (sidebar, session stream, message bubbles, code blocks, diffs, settings modal)
/// MUST remain solid surfaces. Under Reduce Transparency, all translucent surfaces automatically
/// degrade to high-contrast opaque cards with crisp semantic borders.
public extension View {
    /// Applies native Liquid Glass to a floating header block (e.g. top-left `Project / Session` capsule).
    func kotoFloatingHeaderGlass(cornerRadius: CGFloat = KotoDesignTokens.Radius.xl) -> some View {
        modifier(KotoRoundedGlassSurfaceModifier(role: .floatingHeaderGlass, cornerRadius: cornerRadius))
    }

    /// Applies native Liquid Glass to the bottom floating minimalist composer shell,
    /// with a 0.5pt hairline semantic border so the edge remains crisp in light mode.
    func kotoFloatingComposerGlass(cornerRadius: CGFloat = KotoDesignTokens.Radius.composer) -> some View {
        modifier(KotoRoundedGlassSurfaceModifier(role: .floatingComposerGlass, cornerRadius: cornerRadius))
    }

    /// Applies interactive native Liquid Glass to a floating control group or status pill.
    func kotoFloatingControlGlass(interactive: Bool = true) -> some View {
        modifier(KotoCapsuleControlGlassModifier(interactive: interactive))
    }

    /// Applies interactive native Liquid Glass to a circular floating orb (e.g. iOS 26 Approval Orb
    /// or compact floating circular topbar actions).
    func kotoFloatingOrbGlass(tint: Color? = nil, interactive: Bool = true) -> some View {
        modifier(KotoOrbGlassModifier(tint: tint, interactive: interactive))
    }

    /// Applies calibrated neutral elevated popover surface (`16pt` continuous squircle + Dark 12% luminous ring
    /// + multi-layer popover shadow) for multi-row floating info popovers.
    func kotoInfoPopoverSurface(cornerRadius: CGFloat = KotoDesignTokens.Radius.xxl) -> some View {
        modifier(KotoInfoSurfaceModifier(role: .infoPopover, cornerRadius: cornerRadius))
    }

    /// Applies quiet solid floating card styling (solid surface + 0.5pt semantic border + subtle shadow)
    /// for wide-screen inline docked info panels that sit beside the conversation stream.
    func kotoInfoInlineCardSurface(cornerRadius: CGFloat = KotoDesignTokens.Radius.xxl) -> some View {
        modifier(KotoInfoSurfaceModifier(role: .infoInlineCard, cornerRadius: cornerRadius))
    }
}

/// Groups neighboring floating Liquid Glass controls so macOS 26 / iOS 26
/// can blend and morph their specular edges cohesively.
/// Automatically bypasses `GlassEffectContainer` when Reduce Transparency is enabled.
public struct KotoFloatingGlassGroup<Content: View>: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    private let spacing: CGFloat
    private let content: Content

    public init(spacing: CGFloat = KotoDesignTokens.Spacing.sm, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }

    public var body: some View {
        if reduceTransparency {
            content
        } else {
            GlassEffectContainer(spacing: spacing) {
                content
            }
        }
    }
}
