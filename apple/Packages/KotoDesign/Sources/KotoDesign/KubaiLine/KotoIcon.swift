import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Type-erased `Hashable & Sendable` trigger value for `KotoIconMotion`.
public struct KotoIconTriggerValue: Hashable, @unchecked Sendable {
    private let storage: AnyHashable

    public init<T: Hashable & Sendable>(_ value: T) {
        self.storage = AnyHashable(value)
    }
}

/// Motion behavior for `KotoIcon` (defaults to `.none` for high-density productivity UI).
public enum KotoIconMotion: Equatable, Sendable {
    case none
    case hover
    case controlled(Bool)
    case trigger(KotoIconTriggerValue)
    case progress(Double)
}

/// Unified Kubai Line icon view for Koto (`strokeWidth` locked to `2.0` on the 24-grid by default).
public struct KotoIcon: View {
    private let icon: LineIcon?
    private let motionMode: KotoIconMotion
    private let size: CGFloat?
    private let strokeWidth: Double
    private let variant: KubaiLineVariant
    private let color: Color?
    private let background: Color?
    private let badge: KubaiBadgeColor
    private let label: String?

    @State private var playback = LinePlayback()
    @State private var hovered = false
    @State private var run = 0
    @State private var animating = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.self) private var env

    public init(
        _ name: KotoIconName,
        size: CGFloat? = KotoDesignTokens.Icon.Size.base,
        variant: KubaiLineVariant = .outline,
        strokeWidth: Double = KotoDesignTokens.Icon.strokeWidth,
        color: Color? = nil,
        background: Color? = nil,
        badge: KubaiBadgeColor = .primary,
        motion: KotoIconMotion = .none,
        label: String? = nil
    ) {
        self.icon = LineCatalog.icon(name.rawValue)
        self.motionMode = motion
        self.size = size
        self.strokeWidth = strokeWidth.isFinite && strokeWidth > 0
            ? round3(strokeWidth)
            : KotoDesignTokens.Icon.strokeWidth
        self.variant = variant
        self.color = color
        self.background = background
        self.badge = badge
        self.label = label
    }

    public init(
        _ name: KotoIconName,
        isActive: Bool,
        size: CGFloat? = KotoDesignTokens.Icon.Size.base,
        variant: KubaiLineVariant = .outline,
        strokeWidth: Double = KotoDesignTokens.Icon.strokeWidth,
        color: Color? = nil,
        background: Color? = nil,
        badge: KubaiBadgeColor = .primary,
        label: String? = nil
    ) {
        self.init(
            name,
            size: size,
            variant: variant,
            strokeWidth: strokeWidth,
            color: color,
            background: background,
            badge: badge,
            motion: .controlled(isActive),
            label: label
        )
    }

    public init<T: Hashable & Sendable>(
        _ name: KotoIconName,
        trigger: T,
        size: CGFloat? = KotoDesignTokens.Icon.Size.base,
        variant: KubaiLineVariant = .outline,
        strokeWidth: Double = KotoDesignTokens.Icon.strokeWidth,
        color: Color? = nil,
        background: Color? = nil,
        badge: KubaiBadgeColor = .primary,
        label: String? = nil
    ) {
        self.init(
            name,
            size: size,
            variant: variant,
            strokeWidth: strokeWidth,
            color: color,
            background: background,
            badge: badge,
            motion: .trigger(KotoIconTriggerValue(trigger)),
            label: label
        )
    }

    private static func now() -> Double { Date().timeIntervalSinceReferenceDate * 1000 }

    private var active: Bool {
        switch motionMode {
        case .hover:
            return hovered
        case .controlled(let on):
            return on
        case .none, .trigger, .progress:
            return false
        }
    }

    private var badgeColor: Color? {
        switch badge {
        case .primary:
            return nil
        case .semantic:
            return icon?.tone.flatMap(Color.init(hex:))
        case .custom(let customColor):
            return customColor
        }
    }

    public var body: some View {
        let scene = icon?.scene(stroke: strokeWidth, variant: variant)
        let bg = background ?? (colorScheme == .dark ? .black : .white)
        let palette = LinePalette.derived(dark: color, background: bg, badge: badgeColor, in: env)

        if motionMode == .none {
            Canvas { ctx, size in
                guard let scene else { return }
                LineRenderer.draw(scene, motion: nil, poses: [:], palette: palette, in: ctx, size: size)
            }
            .aspectRatio(1, contentMode: .fit)
            .frame(width: size, height: size)
            .modifier(KotoIconAccessibility(label: label))
        } else {
            let motion = icon.flatMap { i in scene.map { LineMotion(i, scene: $0) } }
            TimelineView(.animation(paused: !animating)) { tl in
                Canvas { ctx, size in
                    guard let scene, let motion else { return }
                    let t: Double?
                    if case .progress(let q) = motionMode {
                        t = q > 0 ? min(1, q) * motion.span : nil
                    } else {
                        t = playback.time(motion, at: tl.date.timeIntervalSinceReferenceDate * 1000)
                    }
                    LineRenderer.draw(scene, motion: motion, poses: motion.poses(at: t), palette: palette, in: ctx, size: size)
                }
            }
            .aspectRatio(1, contentMode: .fit)
            .frame(width: size, height: size)
            .modifier(KotoIconAccessibility(label: label))
            .modifier(KotoPointerHover { h in if case .hover = motionMode { hovered = h } })
            .onChange(of: active) { _, on in
                guard let motion else { return }
                playback.hover(on, motion: motion, at: Self.now(), reduceMotion: reduceMotion)
                run += 1
            }
            .onChange(of: motionMode) { old, new in
                guard case .trigger = new, old != new, let motion else { return }
                playback.play(motion, at: Self.now(), reduceMotion: reduceMotion)
                run += 1
            }
            .task(id: run) {
                guard let motion, run > 0 else { return }
                animating = true
                while !Task.isCancelled && playback.isRunning(motion, at: Self.now()) {
                    try? await Task.sleep(for: .milliseconds(100))
                }
                if !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(34))
                    animating = false
                }
            }
        }
    }
}

/// Offscreen template rasterizer & cache for native `Menu`, `contextMenu`, and `MenuBarExtra`.
@MainActor
public enum KotoIconImage {
    #if canImport(AppKit)
    private static var nsCache: [String: NSImage] = [:]

    public static func nsImage(
        _ name: KotoIconName,
        size: CGFloat = KotoDesignTokens.Icon.Size.base,
        variant: KubaiLineVariant = .outline,
        strokeWidth: Double = KotoDesignTokens.Icon.strokeWidth,
        scale: CGFloat = 2.0
    ) -> NSImage {
        let key = "\(name.rawValue)|\(size)|\(variant.rawValue)|\(strokeWidth)|\(scale)"
        if let cached = nsCache[key] {
            return cached
        }
        let view = KotoIcon(
            name,
            size: size,
            variant: variant,
            strokeWidth: strokeWidth,
            color: .black,
            motion: .none
        )
        let renderer = ImageRenderer(content: view)
        renderer.scale = scale
        let image = renderer.nsImage ?? NSImage(size: NSSize(width: size, height: size))
        image.size = NSSize(width: size, height: size)
        image.isTemplate = true
        nsCache[key] = image
        return image
    }

    public static func swiftUIImage(
        _ name: KotoIconName,
        size: CGFloat = KotoDesignTokens.Icon.Size.base,
        variant: KubaiLineVariant = .outline,
        strokeWidth: Double = KotoDesignTokens.Icon.strokeWidth
    ) -> Image {
        Image(nsImage: nsImage(name, size: size, variant: variant, strokeWidth: strokeWidth))
            .renderingMode(.template)
    }
    #elseif canImport(UIKit)
    private static var uiCache: [String: UIImage] = [:]

    public static func uiImage(
        _ name: KotoIconName,
        size: CGFloat = KotoDesignTokens.Icon.Size.base,
        variant: KubaiLineVariant = .outline,
        strokeWidth: Double = KotoDesignTokens.Icon.strokeWidth,
        scale: CGFloat = 3.0
    ) -> UIImage {
        let key = "\(name.rawValue)|\(size)|\(variant.rawValue)|\(strokeWidth)|\(scale)"
        if let cached = uiCache[key] {
            return cached
        }
        let view = KotoIcon(
            name,
            size: size,
            variant: variant,
            strokeWidth: strokeWidth,
            color: .black,
            motion: .none
        )
        let renderer = ImageRenderer(content: view)
        renderer.scale = scale
        let rendered = renderer.uiImage ?? UIImage()
        let template = rendered.withRenderingMode(.alwaysTemplate)
        uiCache[key] = template
        return template
    }

    public static func swiftUIImage(
        _ name: KotoIconName,
        size: CGFloat = KotoDesignTokens.Icon.Size.base,
        variant: KubaiLineVariant = .outline,
        strokeWidth: Double = KotoDesignTokens.Icon.strokeWidth
    ) -> Image {
        Image(uiImage: uiImage(name, size: size, variant: variant, strokeWidth: strokeWidth))
            .renderingMode(.template)
    }
    #endif
}

/// Kubai-backed label compatible with `Menu`, `contextMenu`, and `Button`.
public struct KotoIconLabel: View {
    #if os(iOS)
    public static let defaultSize = KotoDesignTokens.Icon.Size.lg
    #else
    public static let defaultSize = KotoDesignTokens.Icon.Size.sm
    #endif

    private let title: String
    private let icon: KotoIconName
    private let size: CGFloat
    private let variant: KubaiLineVariant

    public init(
        _ title: String,
        icon: KotoIconName,
        size: CGFloat = KotoIconLabel.defaultSize,
        variant: KubaiLineVariant = .outline
    ) {
        self.title = title
        self.icon = icon
        self.size = size
        self.variant = variant
    }

    public var body: some View {
        Label {
            Text(title)
        } icon: {
            KotoIconImage.swiftUIImage(icon, size: size, variant: variant)
        }
    }
}

private struct KotoPointerHover: ViewModifier {
    let action: (Bool) -> Void
    func body(content: Content) -> some View {
        #if os(iOS) || os(macOS) || os(visionOS)
        content.onHover(perform: action)
        #else
        content
        #endif
    }
}

private struct KotoIconAccessibility: ViewModifier {
    let label: String?
    func body(content: Content) -> some View {
        if let label {
            content.accessibilityElement().accessibilityLabel(Text(label)).accessibilityAddTraits(.isImage)
        } else {
            content.accessibilityHidden(true)
        }
    }
}

private extension Color {
    init?(hex: String) {
        let s = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        self.init(.sRGB, red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

extension KotoIconName {
    static func isLoaded(_ name: KotoIconName) -> Bool {
        LineCatalog.icon(name.rawValue) != nil
    }
}
