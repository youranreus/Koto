import Foundation
import Observation
import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

// MARK: - KotoIconButton

/// Standard icon-only button sizes matching Grok Bot's `@sand/primitives` IconButton matrix.
public enum KotoIconButtonSize: String, CaseIterable, Hashable, Sendable {
    case xs
    case sm
    case md
    case lg
    case xl

    public var dimension: CGFloat {
        switch self {
        case .xs: return 20
        case .sm: return 24
        case .md: return 28
        case .lg: return 32
        case .xl: return 36
        }
    }

    public var defaultIconSize: CGFloat {
        switch self {
        case .xs: return KotoDesignTokens.Icon.Size.xs
        case .sm: return KotoDesignTokens.Icon.Size.sm
        case .md, .lg, .xl: return KotoDesignTokens.Icon.Size.base
        }
    }
}

/// Visual variants for `KotoIconButton`.
public enum KotoIconButtonVariant: String, CaseIterable, Hashable, Sendable {
    case ghost
    case secondary
    case elevated
    case active
}

/// Shape variants for `KotoIconButton` (`circle` = full pill, `square` = `Radius.md` 6pt continuous).
public enum KotoIconButtonShape: String, CaseIterable, Hashable, Sendable {
    case circle
    case square

    public var cornerRadius: CGFloat {
        switch self {
        case .circle: return KotoGeneratedTokens.Radius.full
        case .square: return KotoDesignTokens.Radius.md
        }
    }
}

/// Shared Grok-calibrated icon-only button backed by `KotoIcon`.
public struct KotoIconButton: View {
    private let icon: KotoIconName
    private let size: KotoIconButtonSize
    private let variant: KotoIconButtonVariant
    private let shape: KotoIconButtonShape
    private let iconSize: CGFloat
    private let iconVariant: KubaiLineVariant
    private let isActive: Bool
    private let isLoading: Bool
    private let accessibilityLabelText: String?
    private let action: () -> Void

    @State private var isHovered = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(
        _ icon: KotoIconName,
        size: KotoIconButtonSize = .md,
        variant: KotoIconButtonVariant = .ghost,
        shape: KotoIconButtonShape = .circle,
        iconSize: CGFloat? = nil,
        iconVariant: KubaiLineVariant = .outline,
        isActive: Bool = false,
        isLoading: Bool = false,
        accessibilityLabel: String? = nil,
        action: @escaping () -> Void
    ) {
        self.icon = icon
        self.size = size
        self.variant = variant
        self.shape = shape
        self.iconSize = iconSize ?? size.defaultIconSize
        self.iconVariant = iconVariant
        self.isActive = isActive
        self.isLoading = isLoading
        self.accessibilityLabelText = accessibilityLabel
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            buttonContent
        }
        .buttonStyle(
            KotoIconButtonStyle(
                dimension: size.dimension,
                variant: isActive ? .active : variant,
                shape: shape,
                isHovered: isHovered,
                reduceMotion: reduceMotion
            )
        )
        .kotoPointerCursor(isEnabled)
        .onHover { hovering in
            isHovered = hovering
        }
        .accessibilityLabel(Text(accessibilityLabelText ?? icon.rawValue))
        .help(Text(verbatim: accessibilityLabelText ?? ""))
    }

    @ViewBuilder
    private var buttonContent: some View {
        if isLoading {
            ProgressView()
                .controlSize(.mini)
                .scaleEffect(size == .xs ? 0.65 : 0.78)
                .frame(width: iconSize, height: iconSize)
        } else {
            KotoIcon(icon, size: iconSize, variant: iconVariant)
        }
    }
}

private struct KotoIconButtonStyle: ButtonStyle {
    let dimension: CGFloat
    let variant: KotoIconButtonVariant
    let shape: KotoIconButtonShape
    let isHovered: Bool
    let reduceMotion: Bool

    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let isPressed = configuration.isPressed && isEnabled

        configuration.label
            .foregroundStyle(foregroundColor)
            .frame(width: dimension, height: dimension)
            .background {
                backgroundShape(isPressed: isPressed)
            }
            .overlay {
                borderOverlay
            }
            .shadow(
                color: variant == .elevated
                    ? Color.black.opacity(0.05)
                    : .clear,
                radius: variant == .elevated ? 2 : 0,
                x: 0,
                y: variant == .elevated ? 1 : 0
            )
            .scaleEffect(isPressed && !reduceMotion ? 0.98 : 1.0)
            .opacity(isEnabled ? 1.0 : 0.45)
            .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: isHovered)
            .animation(.easeOut(duration: 0.08), value: isPressed)
            .contentShape(hitShape)
    }

    private var foregroundColor: Color {
        switch variant {
        case .ghost, .secondary:
            return isHovered ? KotoDesignTokens.Colors.iconPrimary : KotoDesignTokens.Colors.iconSecondary
        case .elevated, .active:
            return KotoDesignTokens.Colors.iconPrimary
        }
    }

    private func fillColor(isPressed: Bool) -> Color {
        switch variant {
        case .ghost:
            if isPressed { return KotoDesignTokens.Colors.fillSecondaryHover }
            return isHovered ? KotoDesignTokens.Colors.fillSecondary : .clear
        case .secondary:
            if isPressed { return KotoDesignTokens.Colors.fillSecondaryActive }
            return isHovered ? KotoDesignTokens.Colors.fillSecondaryHover : KotoDesignTokens.Colors.fillSecondary
        case .elevated:
            if isPressed || isHovered { return KotoDesignTokens.Colors.surfaceElevatedHover }
            return KotoDesignTokens.Colors.surfaceElevated
        case .active:
            if isPressed { return KotoDesignTokens.Colors.fillSecondaryActive }
            return isHovered ? KotoDesignTokens.Colors.fillSecondaryHover : KotoDesignTokens.Colors.fillActive
        }
    }

    @ViewBuilder
    private func backgroundShape(isPressed: Bool) -> some View {
        switch shape {
        case .circle:
            Circle().fill(fillColor(isPressed: isPressed))
        case .square:
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                .fill(fillColor(isPressed: isPressed))
        }
    }

    @ViewBuilder
    private var borderOverlay: some View {
        if variant == .elevated {
            switch shape {
            case .circle:
                Circle().strokeBorder(
                    KotoDesignTokens.Colors.borderTertiary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
            case .square:
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                    .strokeBorder(
                        KotoDesignTokens.Colors.borderTertiary,
                        lineWidth: KotoDesignTokens.hairlineWidth
                    )
            }
        }
    }

    private var hitShape: AnyShape {
        switch shape {
        case .circle:
            return AnyShape(Circle())
        case .square:
            return AnyShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
        }
    }
}

// MARK: - KotoSegmentedControl

/// Sizes for `KotoSegmentedControl` (`sm` = 24pt, `md` = 28pt).
public enum KotoSegmentedControlSize: String, CaseIterable, Hashable, Sendable {
    case sm
    case md

    public var itemHeight: CGFloat {
        switch self {
        case .sm: return 24
        case .md: return 28
        }
    }

    public var horizontalPadding: CGFloat {
        switch self {
        case .sm: return 11
        case .md: return 12
        }
    }

    public var iconSize: CGFloat {
        switch self {
        case .sm: return KotoDesignTokens.Icon.Size.xs
        case .md: return KotoDesignTokens.Icon.Size.sm
        }
    }

    public var font: Font {
        switch self {
        case .sm: return KotoDesignTokens.Typography.caption
        case .md: return KotoDesignTokens.Typography.rowTitle
        }
    }
}

/// Option descriptor for `KotoSegmentedControl`.
public struct KotoSegmentedOption<Selection: Hashable>: Identifiable {
    public let value: Selection
    public let label: String
    public let icon: KotoIconName?

    public var id: Selection { value }

    public init(value: Selection, label: String, icon: KotoIconName? = nil) {
        self.value = value
        self.label = label
        self.icon = icon
    }
}

/// Visual styles for `KotoSegmentedControl`.
public enum KotoSegmentedControlStyle: String, CaseIterable, Hashable, Sendable {
    /// Traditional Grok capsule segmented control (`fillTertiary` track + elevated active pill).
    case segmented
    /// Borderless transparent track where the active tab gets a soft `fillActive` capsule pill
    /// (matching Grok Bot's right panel tabs, e.g. 动态 / 资料库).
    case pillTabs
}

/// Shared Grok-calibrated capsule segmented control (`fillTertiary` track + elevated active pill),
/// also supporting borderless `.pillTabs` mode.
public struct KotoSegmentedControl<Selection: Hashable>: View {
    @Binding private var selection: Selection
    private let options: [KotoSegmentedOption<Selection>]
    private let size: KotoSegmentedControlSize
    private let style: KotoSegmentedControlStyle

    @Namespace private var activePillNamespace
    @State private var hoveredValue: Selection?
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(
        selection: Binding<Selection>,
        options: [KotoSegmentedOption<Selection>],
        size: KotoSegmentedControlSize = .sm,
        style: KotoSegmentedControlStyle = .segmented
    ) {
        self._selection = selection
        self.options = options
        self.size = size
        self.style = style
    }

    public var body: some View {
        switch style {
        case .segmented:
            HStack(spacing: 0) {
                ForEach(options) { option in
                    segmentButton(for: option)
                }
            }
            .padding(2)
            .background(Capsule().fill(KotoDesignTokens.Colors.fillTertiary))
            .overlay(
                Capsule().strokeBorder(
                    KotoDesignTokens.Colors.borderTertiary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
            )
        case .pillTabs:
            HStack(spacing: KotoDesignTokens.Spacing.xxs) {
                ForEach(options) { option in
                    pillTabButton(for: option)
                }
            }
        }
    }

    private func segmentButton(for option: KotoSegmentedOption<Selection>) -> some View {
        let isSelected = selection == option.value
        let isHovered = hoveredValue == option.value

        return Button {
            guard selection != option.value else { return }
            withAnimation(KotoMotion.quick(reduceMotion: reduceMotion)) {
                selection = option.value
            }
        } label: {
            HStack(spacing: 5) {
                if let icon = option.icon {
                    KotoIcon(icon, size: size.iconSize)
                }
                Text(option.label)
                    .font(size.font)
                    .lineLimit(1)
            }
            .foregroundStyle(
                isSelected || isHovered
                    ? KotoDesignTokens.Colors.textPrimary
                    : KotoDesignTokens.Colors.textSecondary
            )
            .padding(.horizontal, size.horizontalPadding)
            .frame(height: size.itemHeight)
            .background {
                if isSelected {
                    Capsule()
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                        .shadow(
                            color: Color.black.opacity(0.08),
                            radius: 2.5,
                            x: 0,
                            y: 1
                        )
                        .matchedGeometryEffect(id: "koto-segment-active-pill", in: activePillNamespace)
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .kotoPointerCursor(isEnabled)
        .help(option.label)
        .onHover { hovering in
            if hovering {
                hoveredValue = option.value
            } else if hoveredValue == option.value {
                hoveredValue = nil
            }
        }
    }

    private func pillTabButton(for option: KotoSegmentedOption<Selection>) -> some View {
        let isSelected = selection == option.value
        let isHovered = hoveredValue == option.value

        return Button {
            guard selection != option.value else { return }
            withAnimation(KotoMotion.quick(reduceMotion: reduceMotion)) {
                selection = option.value
            }
        } label: {
            HStack(spacing: 5) {
                if let icon = option.icon {
                    KotoIcon(icon, size: size.iconSize)
                }
                Text(option.label)
                    .font(size.font)
                    .lineLimit(1)
            }
            .foregroundStyle(
                isSelected || isHovered
                    ? KotoDesignTokens.Colors.textPrimary
                    : KotoDesignTokens.Colors.textSecondary
            )
            .padding(.horizontal, size.horizontalPadding)
            .frame(height: size.itemHeight)
            .background {
                if isSelected {
                    Capsule()
                        .fill(KotoDesignTokens.Colors.fillActive)
                        .matchedGeometryEffect(id: "koto-pill-tab-active", in: activePillNamespace)
                } else if isHovered {
                    Capsule()
                        .fill(KotoDesignTokens.Colors.fillHover)
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .kotoPointerCursor(isEnabled)
        .help(option.label)
        .onHover { hovering in
            if hovering {
                hoveredValue = option.value
            } else if hoveredValue == option.value {
                hoveredValue = nil
            }
        }
    }
}

/// Borderless transparent-track pill tab bar matching Grok Bot's right panel tabs (e.g. 动态 / 资料库).
public struct KotoPillTabBar<Selection: Hashable>: View {
    @Binding private var selection: Selection
    private let options: [KotoSegmentedOption<Selection>]
    private let size: KotoSegmentedControlSize

    public init(
        selection: Binding<Selection>,
        options: [KotoSegmentedOption<Selection>],
        size: KotoSegmentedControlSize = .sm
    ) {
        self._selection = selection
        self.options = options
        self.size = size
    }

    public var body: some View {
        KotoSegmentedControl(
            selection: $selection,
            options: options,
            size: size,
            style: .pillTabs
        )
    }
}

// MARK: - KotoSelectTrigger, KotoMenuPopover & KotoSelect

/// Visual trigger styles for `KotoSelectTrigger` and `KotoSelect`.
public enum KotoSelectTriggerStyle: String, CaseIterable, Hashable, Sendable {
    /// Elevated surface trigger (`Radius.base` 8pt, `1pt borderSecondary`, `minHeight: 32`, 14pt trailing chevron).
    case standard
    /// Compact inline trigger for composer pills and metadata rows (hover `fillHover` pill + 12pt trailing chevron).
    case subtle
    /// Borderless compact inline trigger (hover `fillHover` pill + 12pt trailing chevron).
    case borderless

    public var trailingIconSize: CGFloat {
        switch self {
        case .standard: return KotoDesignTokens.Icon.Size.sm
        case .subtle, .borderless: return KotoDesignTokens.Icon.Size.xs
        }
    }

    public var minHeight: CGFloat {
        switch self {
        case .standard: return 32
        case .subtle, .borderless: return 26
        }
    }
}

/// Standard Grok select trigger (`minHeight: 32`, `Radius.base`, `surfaceElevated`, `1pt borderSecondary`),
/// or compact `.subtle` / `.borderless` inline trigger for composer pills and metadata rows.
public struct KotoSelectTrigger: View {
    private let title: String
    private let leadingIcon: KotoIconName?
    private let trailingIcon: KotoIconName
    private let isPlaceholder: Bool
    private let isActive: Bool
    private let style: KotoSelectTriggerStyle
    private let minWidth: CGFloat?
    private let maxWidth: CGFloat?

    @State private var isHovered = false
    @Environment(\.isEnabled) private var isEnabled

    public init(
        _ title: String,
        leadingIcon: KotoIconName? = nil,
        trailingIcon: KotoIconName = .chevronDown,
        isPlaceholder: Bool = false,
        isActive: Bool = false,
        style: KotoSelectTriggerStyle = .standard,
        minWidth: CGFloat? = nil,
        maxWidth: CGFloat? = nil
    ) {
        self.title = title
        self.leadingIcon = leadingIcon
        self.trailingIcon = trailingIcon
        self.isPlaceholder = isPlaceholder
        self.isActive = isActive
        self.style = style
        self.minWidth = minWidth
        self.maxWidth = maxWidth
    }

    public var body: some View {
        switch style {
        case .standard:
            standardBody
        case .subtle, .borderless:
            compactInlineBody
        }
    }

    private var standardBody: some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)

        return HStack(spacing: KotoDesignTokens.Spacing.xs) {
            if let leadingIcon {
                KotoIcon(leadingIcon, size: KotoDesignTokens.Icon.Size.sm)
                    .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
            }

            Text(title)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(
                    isPlaceholder
                        ? KotoDesignTokens.Colors.textTertiary
                        : KotoDesignTokens.Colors.textPrimary
                )
                .lineLimit(1)
                .truncationMode(.tail)

            if maxWidth == .infinity {
                Spacer(minLength: KotoDesignTokens.Spacing.xxs)
            }

            KotoIcon(trailingIcon, size: style.trailingIconSize)
                .foregroundStyle(KotoDesignTokens.Colors.iconTertiary)
        }
        .padding(.vertical, 5)
        .padding(.horizontal, 10)
        .frame(minWidth: minWidth, maxWidth: maxWidth, minHeight: style.minHeight, alignment: .leading)
        .background {
            ZStack {
                shape.fill(KotoDesignTokens.Colors.surfaceElevated)
                if isHovered && isEnabled {
                    shape.fill(KotoDesignTokens.Colors.fillHover)
                }
            }
        }
        .overlay(
            shape.strokeBorder(
                isActive
                    ? KotoDesignTokens.Colors.borderPrimary
                    : KotoDesignTokens.Colors.borderSecondary,
                lineWidth: KotoDesignTokens.hairlineWidth
            )
        )
        .opacity(isEnabled ? 1.0 : 0.5)
        .contentShape(shape)
        .kotoPointerCursor(isEnabled)
        .animation(.easeOut(duration: 0.12), value: isHovered)
        .onHover { hovering in
            isHovered = hovering
        }
    }

    private var compactInlineBody: some View {
        let shape = Capsule()

        return HStack(spacing: KotoDesignTokens.Spacing.xxs) {
            if let leadingIcon {
                KotoIcon(leadingIcon, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
            }

            Text(title)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(
                    isPlaceholder
                        ? KotoDesignTokens.Colors.textTertiary
                        : (isHovered || isActive
                            ? KotoDesignTokens.Colors.textPrimary
                            : KotoDesignTokens.Colors.textSecondary)
                )
                .lineLimit(1)
                .truncationMode(.tail)

            if maxWidth == .infinity {
                Spacer(minLength: KotoDesignTokens.Spacing.xxs)
            }

            KotoIcon(trailingIcon, size: style.trailingIconSize)
                .foregroundStyle(KotoDesignTokens.Colors.iconTertiary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .frame(minWidth: minWidth, maxWidth: maxWidth, minHeight: style.minHeight, alignment: .leading)
        .background {
            if (isHovered || isActive) && isEnabled {
                shape.fill(KotoDesignTokens.Colors.fillHover)
            }
        }
        .opacity(isEnabled ? 1.0 : 0.5)
        .contentShape(shape)
        .kotoPointerCursor(isEnabled)
        .animation(.easeOut(duration: 0.12), value: isHovered)
        .onHover { hovering in
            isHovered = hovering
        }
    }
}

/// Reusable Grok popover menu surface (`Radius.xxl` 16pt, `6pt` inner padding, `surfaceElevated`,
/// `1pt borderSecondary`, `.kotoElevation(.popover)`, `minWidth: 180`).
/// Pairs with `KotoMenuPopoverRow` (`Radius.menuRow` 10pt) for strict concentric corner geometry.
public struct KotoMenuPopoverSurface<Content: View>: View {
    public static var defaultMinWidth: CGFloat { 180 }

    private let minWidth: CGFloat
    private let maxWidth: CGFloat?
    private let content: Content

    public init(
        minWidth: CGFloat = KotoMenuPopoverSurface.defaultMinWidth,
        maxWidth: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.minWidth = minWidth
        self.maxWidth = maxWidth
        self.content = content()
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous)

        VStack(alignment: .leading, spacing: 2) {
            content
        }
        .padding(KotoDesignTokens.Spacing.xs)
        .frame(minWidth: minWidth, maxWidth: maxWidth, alignment: .leading)
        .background {
            // Only the menu surface casts a shadow, including when a row is highlighted.
            shape.fill(KotoDesignTokens.Colors.surfaceElevated)
                .kotoElevation(.popover, cornerRadius: KotoDesignTokens.Radius.xxl)
        }
        .overlay(
            shape.strokeBorder(
                KotoDesignTokens.Colors.borderSecondary,
                lineWidth: KotoDesignTokens.hairlineWidth
            )
        )
    }
}

/// Reusable Grok popover menu row (`minHeight: 32`, `Radius.menuRow` 10pt, `10×6pt` padding,
/// hover `fillHover`, `14pt` label, optional `12pt` subtitle, trailing `14pt` check when selected).
public struct KotoMenuPopoverRow: View {
    private let title: String
    private let subtitle: String?
    private let leadingIcon: KotoIconName?
    private let isSelected: Bool
    private let isDestructive: Bool
    private let action: () -> Void

    @State private var isHovered = false
    @Environment(\.isEnabled) private var isEnabled

    public init(
        _ title: String,
        subtitle: String? = nil,
        leadingIcon: KotoIconName? = nil,
        isSelected: Bool = false,
        isDestructive: Bool = false,
        action: @escaping () -> Void
    ) {
        self.title = title
        self.subtitle = subtitle
        self.leadingIcon = leadingIcon
        self.isSelected = isSelected
        self.isDestructive = isDestructive
        self.action = action
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)

        Button(action: action) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                if let leadingIcon {
                    KotoIcon(leadingIcon, size: KotoDesignTokens.Icon.Size.sm)
                        .foregroundStyle(
                            isDestructive
                                ? KotoDesignTokens.Colors.statusDangerText
                                : (isHovered ? KotoDesignTokens.Colors.iconPrimary : KotoDesignTokens.Colors.iconSecondary)
                        )
                }

                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .regular))
                        .foregroundStyle(
                            isDestructive
                                ? KotoDesignTokens.Colors.statusDangerText
                                : KotoDesignTokens.Colors.textPrimary
                        )
                        .lineLimit(1)
                        .truncationMode(.tail)

                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.system(size: KotoGeneratedTokens.TypographyScale.xs.size, weight: .regular))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }

                Spacer(minLength: KotoDesignTokens.Spacing.sm)

                if isSelected {
                    KotoIcon(.check, size: KotoDesignTokens.Icon.Size.sm)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(minHeight: 32, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                if isHovered && isEnabled {
                    shape.fill(KotoDesignTokens.Colors.fillHover)
                }
            }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .opacity(isEnabled ? 1.0 : 0.45)
        .help(title)
        .kotoPointerCursor(isEnabled)
        .animation(.easeOut(duration: 0.1), value: isHovered)
        .onHover { hovering in
            isHovered = hovering
        }
    }
}

/// Subtle horizontal divider for grouping sections inside `KotoMenuPopoverSurface`.
public struct KotoMenuPopoverDivider: View {
    public init() {}

    public var body: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderTertiary)
            .frame(height: KotoDesignTokens.hairlineWidth)
            .padding(.horizontal, KotoDesignTokens.Spacing.xs)
            .padding(.vertical, KotoDesignTokens.Spacing.xxs)
    }
}

/// Reusable Grok-styled select control with an arrowless floating menu (replacing native grey NSMenu & beaked NSPopover).
public struct KotoSelect<Option: Hashable>: View {
    @Binding private var selection: Option
    private let options: [Option]
    private let label: (Option) -> String
    private let subtitle: ((Option) -> String?)?
    private let leadingIcon: KotoIconName?
    private let optionIcon: ((Option) -> KotoIconName?)?
    private let placeholder: String?
    private let style: KotoSelectTriggerStyle
    private let minWidth: CGFloat?
    private let maxWidth: CGFloat?
    private let popoverMinWidth: CGFloat
    private let arrowEdge: Edge
    private let alignment: HorizontalAlignment

    @State private var isPresented = false

    public init(
        selection: Binding<Option>,
        options: [Option],
        label: @escaping (Option) -> String,
        subtitle: ((Option) -> String?)? = nil,
        leadingIcon: KotoIconName? = nil,
        optionIcon: ((Option) -> KotoIconName?)? = nil,
        placeholder: String? = nil,
        style: KotoSelectTriggerStyle = .standard,
        minWidth: CGFloat? = nil,
        maxWidth: CGFloat? = nil,
        popoverMinWidth: CGFloat = KotoMenuPopoverSurface<EmptyView>.defaultMinWidth,
        arrowEdge: Edge = .bottom,
        alignment: HorizontalAlignment = .trailing
    ) {
        self._selection = selection
        self.options = options
        self.label = label
        self.subtitle = subtitle
        self.leadingIcon = leadingIcon
        self.optionIcon = optionIcon
        self.placeholder = placeholder
        self.style = style
        self.minWidth = minWidth
        self.maxWidth = maxWidth
        self.popoverMinWidth = popoverMinWidth
        self.arrowEdge = arrowEdge
        self.alignment = alignment
    }

    public var body: some View {
        let resolvedLabel = label(selection)
        let showingPlaceholder = resolvedLabel.isEmpty && placeholder != nil
        let verticalEdge: VerticalEdge = arrowEdge == .top ? .top : .bottom

        Button {
            isPresented.toggle()
        } label: {
            KotoSelectTrigger(
                showingPlaceholder ? (placeholder ?? "") : resolvedLabel,
                leadingIcon: leadingIcon ?? optionIcon?(selection),
                trailingIcon: .chevronDown,
                isPlaceholder: showingPlaceholder,
                isActive: isPresented,
                style: style,
                minWidth: minWidth,
                maxWidth: maxWidth
            )
        }
        .buttonStyle(.plain)
        .help(showingPlaceholder ? (placeholder ?? "") : resolvedLabel)
        .kotoFloatingMenu(isPresented: $isPresented, edge: verticalEdge, alignment: alignment) {
            KotoMenuPopoverSurface(minWidth: popoverMinWidth) {
                KotoMenuScroll {
                    VStack(spacing: 2) {
                        ForEach(options, id: \.self) { option in
                            KotoMenuPopoverRow(
                                label(option),
                                subtitle: subtitle?(option),
                                leadingIcon: optionIcon?(option),
                                isSelected: option == selection
                            ) {
                                selection = option
                                isPresented = false
                            }
                        }
                    }
                }
            }
        }
    }
}

// MARK: - Pure SwiftUI Root-Window Floating Menu Overlay

/// Shared coordinate space name for root-window floating menus (`KotoFloatingMenuOverlay`).
public enum KotoFloatingMenuCoordinateSpace {
    public static let name = "koto-floating-menu-root"
}

/// Centralized host that presents at most one arrowless floating menu in a pure SwiftUI root overlay.
@MainActor
@Observable
public final class KotoFloatingMenuHost {
    public static let shared = KotoFloatingMenuHost()

    public struct ActiveMenu: Identifiable {
        public let id: UUID
        public var anchorFrame: CGRect
        public var edge: VerticalEdge
        public var alignment: HorizontalAlignment
        var cascade: KotoCascadeMenu?
        public var content: AnyView
        public var dismiss: @MainActor () -> Void
    }

    public private(set) var activeMenu: ActiveMenu?

    /// Resolved menu rectangle and overlay height in the root coordinate space, kept in sync by
    /// `KotoFloatingMenuOverlay` so outside-click dismissal can hit-test without a blocking scrim.
    @ObservationIgnored var submenuHitFrames: [CGRect] = []
    @ObservationIgnored public var menuHitFrame: CGRect = .zero
    @ObservationIgnored public var overlayHeight: CGFloat = 0

    public var isMenuPresented: Bool {
        activeMenu != nil
    }

    public init() {}

    public func present(
        id: UUID,
        anchorFrame: CGRect,
        edge: VerticalEdge,
        alignment: HorizontalAlignment,
        content: AnyView,
        cascadeItems: [KotoCascadeMenuItem]? = nil,
        dismiss: @escaping @MainActor () -> Void
    ) {
        if let existing = activeMenu, existing.id != id {
            existing.dismiss()
        }
        submenuHitFrames = []
        activeMenu = ActiveMenu(
            id: id,
            anchorFrame: anchorFrame,
            edge: edge,
            alignment: alignment,
            cascade: cascadeItems.map(KotoCascadeMenu.init),
            content: content,
            dismiss: dismiss
        )
        invalidateWindowCursorRects()
    }

    public func update(
        id: UUID,
        anchorFrame: CGRect? = nil,
        edge: VerticalEdge? = nil,
        alignment: HorizontalAlignment? = nil,
        content: AnyView? = nil
    ) {
        guard var current = activeMenu, current.id == id else { return }
        if let anchorFrame { current.anchorFrame = anchorFrame }
        if let edge { current.edge = edge }
        if let alignment { current.alignment = alignment }
        if let content { current.content = content }
        activeMenu = current
    }

    public func dismiss(id: UUID) {
        guard activeMenu?.id == id else { return }
        activeMenu = nil
        invalidateWindowCursorRects()
    }

    /// Dismisses the active menu when a pointer press lands outside both the menu and its trigger.
    /// The press itself is never consumed: callers must still forward the event so the control under
    /// the pointer reacts immediately (native popover behavior). Presses on the trigger are left alone
    /// so its own toggle closes the menu instead of reopening it.
    public func dismissIfPointerDownOutside(locationInWindow: CGPoint) {
        guard let menu = activeMenu, overlayHeight > 0 else { return }
        // The overlay fills the window content, so its bottom-left corner coincides with the window's.
        let point = CGPoint(x: locationInWindow.x, y: overlayHeight - locationInWindow.y)
        if submenuHitFrames.contains(where: { $0.contains(point) }) { return }
        if menuHitFrame.contains(point) || menu.anchorFrame.contains(point) { return }
        dismissActive()
    }

    func handleMenuKey(_ key: KotoCascadeMenu.Key) {
        guard let menu = activeMenu else { return }
        if let cascade = menu.cascade {
            if cascade.handle(key) == .dismiss, activeMenu?.id == menu.id { dismissActive() }
        } else if key == .escape {
            dismissActive()
        }
    }

    public func dismissActive() {
        guard let current = activeMenu else { return }
        activeMenu = nil
        invalidateWindowCursorRects()
        current.dismiss()
    }

    private func invalidateWindowCursorRects() {
        #if os(macOS)
        DispatchQueue.main.async {
            for window in NSApp?.windows ?? [] where window.isVisible {
                window.resetCursorRects()
            }
        }
        #endif
    }
}

/// Root-window SwiftUI overlay that renders the active `KotoFloatingMenuHost` menu with exact clamped positioning,
/// pass-through outside-click dismissal (no blocking scrim), and Escape key dismissal.
public struct KotoFloatingMenuOverlay: View {
    private static let anchorGap: CGFloat = 4
    private static let containerMargin: CGFloat = 8
    #if os(macOS)
    private static let escapeKeyCode: UInt16 = 53
    #endif

    private struct HitGeometry: Equatable {
        var frame: CGRect
        var overlayHeight: CGFloat
    }

    private let host: KotoFloatingMenuHost
    @State private var measuredSize: CGSize = .zero
    @State private var measuredMenuID: UUID?
    #if os(macOS)
    @State private var escapeMonitorToken: Any?
    @State private var pointerMonitorToken: Any?
    #endif

    public init(host: KotoFloatingMenuHost = .shared) {
        self.host = host
    }

    public var body: some View {
        GeometryReader { container in
            if let menu = host.activeMenu, let cascade = menu.cascade {
                KotoCascadePanels(menu: cascade, anchor: menu, host: host, container: container.size)
                    .id(menu.id)
                    .transition(.opacity)
            } else if let menu = host.activeMenu {
                let isMeasured = measuredMenuID == menu.id && measuredSize.width > 0 && measuredSize.height > 0
                let origin = Self.clampedOrigin(
                    for: menu,
                    menuSize: isMeasured ? measuredSize : CGSize(width: 220, height: 80),
                    containerSize: container.size
                )

                ZStack(alignment: .topLeading) {
                    menu.content
                        .environment(\.menuAvailableHeight, max(0, container.size.height - 2 * Self.containerMargin))
                        .fixedSize()
                        .onGeometryChange(for: CGSize.self) { proxy in
                            proxy.size
                        } action: { newSize in
                            if newSize.width > 0 && newSize.height > 0 {
                                measuredSize = newSize
                                measuredMenuID = menu.id
                            }
                        }
                        .offset(x: origin.x, y: origin.y)
                        .transaction { transaction in
                            // Never animate menu position/offset when size is measured; fade opacity only.
                            transaction.animation = nil
                        }
                        .opacity(isMeasured ? 1 : 0)
                        .animation(.easeOut(duration: 0.14), value: isMeasured)
                }
                .frame(width: container.size.width, height: container.size.height, alignment: .topLeading)
                .onChange(
                    of: HitGeometry(
                        frame: CGRect(origin: origin, size: isMeasured ? measuredSize : .zero),
                        overlayHeight: container.size.height
                    ),
                    initial: true
                ) { _, geometry in
                    host.menuHitFrame = geometry.frame
                    host.overlayHeight = geometry.overlayHeight
                }
                .transition(.opacity)
                .onKeyPress(.escape) {
                    host.dismissActive()
                    return .handled
                }
            }
        }
        .animation(.easeOut(duration: 0.14), value: host.activeMenu?.id)
        .allowsHitTesting(host.isMenuPresented)
        #if os(macOS)
        .onChange(of: host.isMenuPresented, initial: true) { _, presented in
            updateEventMonitors(active: presented)
            if !presented {
                measuredMenuID = nil
            }
        }
        .onDisappear {
            removeEventMonitors()
        }
        #endif
    }

    static func clampedOrigin(
        for menu: KotoFloatingMenuHost.ActiveMenu,
        menuSize: CGSize,
        containerSize: CGSize
    ) -> CGPoint {
        let minX = Self.containerMargin
        let minY = Self.containerMargin
        let maxX = max(minX, containerSize.width - Self.containerMargin)
        let maxY = max(minY, containerSize.height - Self.containerMargin)

        let rawX: CGFloat
        switch menu.alignment {
        case .trailing:
            rawX = menu.anchorFrame.maxX - menuSize.width
        case .center:
            rawX = menu.anchorFrame.midX - menuSize.width / 2
        default:
            rawX = menu.anchorFrame.minX
        }

        let belowY = menu.anchorFrame.maxY + Self.anchorGap
        let aboveY = menu.anchorFrame.minY - Self.anchorGap - menuSize.height
        let rawY: CGFloat
        switch menu.edge {
        case .top:
            if aboveY >= minY || belowY + menuSize.height > maxY {
                rawY = aboveY
            } else {
                rawY = belowY
            }
        case .bottom:
            if belowY + menuSize.height <= maxY || aboveY < minY {
                rawY = belowY
            } else {
                rawY = aboveY
            }
        }

        let clampedX = min(max(rawX, minX), max(minX, maxX - menuSize.width))
        let clampedY = min(max(rawY, minY), max(minY, maxY - menuSize.height))
        return CGPoint(x: clampedX.rounded(), y: clampedY.rounded())
    }

    #if os(macOS)
    @MainActor
    private func updateEventMonitors(active: Bool) {
        if active {
            installEventMonitors()
        } else {
            removeEventMonitors()
        }
    }

    @MainActor
    private func installEventMonitors() {
        let targetHost = host
        if escapeMonitorToken == nil {
            escapeMonitorToken = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                guard event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty
                else { return event }
                let key: KotoCascadeMenu.Key
                switch event.keyCode {
                case Self.escapeKeyCode: key = .escape
                case 123: key = .left
                case 124: key = .right
                case 125: key = .down
                case 126: key = .up
                case 36, 76, 49: key = .enter
                default: return event
                }
                // Route navigation without moving the window's first responder into the overlay.
                let handled = MainActor.assumeIsolated { () -> Bool in
                    guard let menu = targetHost.activeMenu, menu.cascade != nil || key == .escape else { return false }
                    targetHost.handleMenuKey(key)
                    return true
                }
                return handled ? nil : event
            }
        }
        if pointerMonitorToken == nil {
            // Dismiss on any press outside the menu but always forward the event, so the first click
            // on another control both closes the menu and reaches that control.
            pointerMonitorToken = NSEvent.addLocalMonitorForEvents(
                matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
            ) { event in
                let location = event.locationInWindow
                MainActor.assumeIsolated {
                    targetHost.dismissIfPointerDownOutside(locationInWindow: location)
                }
                return event
            }
        }
    }

    @MainActor
    private func removeEventMonitors() {
        if let token = escapeMonitorToken {
            NSEvent.removeMonitor(token)
            escapeMonitorToken = nil
        }
        if let token = pointerMonitorToken {
            NSEvent.removeMonitor(token)
            pointerMonitorToken = nil
        }
    }
    #endif
}

public extension View {
    /// Items are captured when the trigger opens. Radio siblings form one exclusive group.
    func kotoCascadeMenu(
        isPresented: Binding<Bool>,
        edge: VerticalEdge = .bottom,
        alignment: HorizontalAlignment = .leading,
        items: @escaping @MainActor () -> [KotoCascadeMenuItem]
    ) -> some View {
        modifier(KotoFloatingMenuModifier(
            isPresented: isPresented, edge: edge, alignment: alignment,
            menuContent: { EmptyView() }, cascadeItems: items
        ))
    }

    /// Presents a Grok-style arrowless floating menu anchored to this view inside the root
    /// `KotoFloatingMenuOverlay` coordinate space (`KotoFloatingMenuCoordinateSpace.name`).
    func kotoFloatingMenu<MenuContent: View>(
        isPresented: Binding<Bool>,
        edge: VerticalEdge = .bottom,
        alignment: HorizontalAlignment = .leading,
        @ViewBuilder content: @escaping () -> MenuContent
    ) -> some View {
        modifier(
            KotoFloatingMenuModifier(
                isPresented: isPresented,
                edge: edge,
                alignment: alignment,
                menuContent: content
            )
        )
    }
}

private struct KotoFloatingMenuContentWrapper<MenuContent: View>: View {
    let builder: () -> MenuContent

    var body: some View {
        builder()
    }
}

private struct KotoFloatingMenuModifier<MenuContent: View>: ViewModifier {
    @Binding var isPresented: Bool
    let edge: VerticalEdge
    let alignment: HorizontalAlignment
    let menuContent: () -> MenuContent
    var cascadeItems: (@MainActor () -> [KotoCascadeMenuItem])? = nil

    @State private var menuID = UUID()
    @State private var anchorFrame: CGRect = .zero

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { proxy in
                proxy.frame(in: .named(KotoFloatingMenuCoordinateSpace.name))
            } action: { newFrame in
                anchorFrame = newFrame
                if isPresented {
                    KotoFloatingMenuHost.shared.update(
                        id: menuID,
                        anchorFrame: newFrame
                    )
                }
            }
            .onChange(of: isPresented, initial: true) { _, presented in
                if presented {
                    KotoFloatingMenuHost.shared.present(
                        id: menuID,
                        anchorFrame: anchorFrame,
                        edge: edge,
                        alignment: alignment,
                        content: AnyView(KotoFloatingMenuContentWrapper(builder: menuContent)),
                        cascadeItems: cascadeItems?(),
                        dismiss: {
                            isPresented = false
                        }
                    )
                } else {
                    KotoFloatingMenuHost.shared.dismiss(id: menuID)
                }
            }
            .onDisappear {
                KotoFloatingMenuHost.shared.dismiss(id: menuID)
            }
    }
}

// MARK: - KotoTextField & Input Field Style

/// Applies Grok-calibrated input field chrome (`minHeight: 32`, `Radius.base`, `surfaceElevated`,
/// `1pt borderSecondary` → `borderPrimary` when focused, `13pt` font).
public struct KotoInputFieldStyleModifier: ViewModifier {
    private let isFocused: Bool
    private let monospaced: Bool

    public init(isFocused: Bool = false, monospaced: Bool = false) {
        self.isFocused = isFocused
        self.monospaced = monospaced
    }

    public func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)

        content
            .font(monospaced ? KotoDesignTokens.Typography.monoCode : KotoDesignTokens.Typography.bodyCompact)
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            .textFieldStyle(.plain)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(minHeight: 32)
            .background(shape.fill(KotoDesignTokens.Colors.surfaceElevated))
            .overlay(
                shape.strokeBorder(
                    isFocused
                        ? KotoDesignTokens.Colors.borderPrimary
                        : KotoDesignTokens.Colors.borderSecondary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
            )
            .animation(.easeOut(duration: 0.12), value: isFocused)
    }
}

public extension View {
    /// Applies standard Grok input field styling to a `TextField` or `SecureField`.
    func kotoInputFieldStyle(isFocused: Bool = false, monospaced: Bool = false) -> some View {
        modifier(KotoInputFieldStyleModifier(isFocused: isFocused, monospaced: monospaced))
    }
}

/// Ready-to-use Grok-calibrated text input with automatic focus-border handling.
public struct KotoTextField: View {
    private let placeholder: String
    @Binding private var text: String
    private let isSecure: Bool
    private let monospaced: Bool
    private let onSubmit: (() -> Void)?

    @FocusState private var isFocused: Bool

    public init(
        _ placeholder: String,
        text: Binding<String>,
        isSecure: Bool = false,
        monospaced: Bool = false,
        onSubmit: (() -> Void)? = nil
    ) {
        self.placeholder = placeholder
        self._text = text
        self.isSecure = isSecure
        self.monospaced = monospaced
        self.onSubmit = onSubmit
    }

    public var body: some View {
        Group {
            if isSecure {
                SecureField(placeholder, text: $text)
                    .focused($isFocused)
                    .onSubmit { onSubmit?() }
            } else {
                TextField(placeholder, text: $text)
                    .focused($isFocused)
                    .onSubmit { onSubmit?() }
            }
        }
        .kotoInputFieldStyle(isFocused: isFocused, monospaced: monospaced)
    }
}

// MARK: - KotoKeycap

/// Standard Grok keyboard shortcut keycap (`20pt` height, `6pt` radius, `11pt` medium monospacedDigit).
public struct KotoKeycap: View {
    private let label: String

    public init(_ label: String) {
        self.label = label
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)

        Text(label)
            .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .medium))
            .monospacedDigit()
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 5)
            .frame(minWidth: 20, minHeight: 20)
            .background(shape.fill(KotoDesignTokens.Colors.fillSecondary))
            .overlay(
                shape.strokeBorder(
                    KotoDesignTokens.Colors.borderQuaternary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
            )
    }
}

// MARK: - KotoAssistantAvatarConfig, Store & View

/// Six preset neutral/brand accent color choices for the customizable assistant avatar.
public enum KotoAssistantAvatarColorPreset: String, CaseIterable, Codable, Hashable, Sendable {
    case blue
    case purple
    case cyan
    case green
    case orange
    case neutral

    public var displayName: String {
        switch self {
        case .blue: return "蓝色"
        case .purple: return "紫色"
        case .cyan: return "青色"
        case .green: return "绿色"
        case .orange: return "橙色"
        case .neutral: return "石墨"
        }
    }

    public var backgroundColor: Color {
        switch self {
        case .blue: return KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Hues.Blue.fill)
        case .purple: return KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Hues.Purple.fill)
        case .cyan: return KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Hues.Cyan.fill)
        case .green: return KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Hues.Green.fill)
        case .orange: return KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Hues.Orange.fill)
        case .neutral: return KotoDesignTokens.Colors.fillPrimary
        }
    }

    public var foregroundColor: Color {
        switch self {
        case .neutral: return KotoDesignTokens.Colors.textInverted
        case .blue, .purple, .cyan, .green, .orange: return KotoDesignTokens.Colors.textOnPrimary
        }
    }
}

/// Selectable glyph options for the customizable assistant avatar.
public enum KotoAssistantAvatarGlyph: String, CaseIterable, Codable, Hashable, Sendable {
    case initial
    case sparkles
    case brain
    case zap
    case asterisk
    case cpu

    public var displayName: String {
        switch self {
        case .initial: return "首字"
        case .sparkles: return "星光"
        case .brain: return "思考"
        case .zap: return "闪电"
        case .asterisk: return "星芒"
        case .cpu: return "核心"
        }
    }

    public var iconName: KotoIconName? {
        switch self {
        case .initial: return nil
        case .sparkles: return .sparkles
        case .brain: return .brain
        case .zap: return .zap
        case .asterisk: return .asterisk
        case .cpu: return .cpu
        }
    }
}

/// Local customizable assistant avatar configuration (persisted locally without extending Hub protocol).
public struct KotoAssistantAvatarConfig: Equatable, Hashable, Codable, Sendable {
    public var colorPreset: KotoAssistantAvatarColorPreset
    public var glyph: KotoAssistantAvatarGlyph
    public var imagePath: String?

    public static let `default` = KotoAssistantAvatarConfig()

    public init(
        colorPreset: KotoAssistantAvatarColorPreset = .blue,
        glyph: KotoAssistantAvatarGlyph = .initial,
        imagePath: String? = nil
    ) {
        self.colorPreset = colorPreset
        self.glyph = glyph
        let trimmed = imagePath?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.imagePath = (trimmed?.isEmpty == false) ? trimmed : nil
    }

    public var imageFileURL: URL? {
        guard let imagePath, !imagePath.isEmpty else { return nil }
        return URL(fileURLWithPath: imagePath)
    }

    public static func initialLetter(for displayName: String) -> String {
        let trimmed = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first else { return "助" }
        return String(first).uppercased()
    }
}

/// Local `UserDefaults`-backed store keeping sidebar, header, and drawer assistant avatars in sync.
@MainActor
@Observable
public final class KotoAssistantAvatarStore {
    public static let defaultStorageKey = "koto.assistant.avatar.config.v1"
    public static let shared = KotoAssistantAvatarStore()

    public var config: KotoAssistantAvatarConfig {
        didSet {
            guard config != oldValue else { return }
            persist(config)
        }
    }

    private let userDefaults: UserDefaults
    private let storageKey: String

    public init(
        userDefaults: UserDefaults = .standard,
        storageKey: String = KotoAssistantAvatarStore.defaultStorageKey
    ) {
        self.userDefaults = userDefaults
        self.storageKey = storageKey
        self.config = Self.load(from: userDefaults, key: storageKey)
    }

    public func reset() {
        config = .default
    }

    public func updateColorPreset(_ preset: KotoAssistantAvatarColorPreset) {
        var next = config
        next.colorPreset = preset
        config = next
    }

    public func updateGlyph(_ glyph: KotoAssistantAvatarGlyph) {
        var next = config
        next.glyph = glyph
        next.imagePath = nil
        config = next
    }

    public func updateImageURL(_ url: URL?) {
        var next = config
        next.imagePath = url?.path
        config = next
    }

    private func persist(_ value: KotoAssistantAvatarConfig) {
        guard let encoded = try? JSONEncoder().encode(value) else { return }
        userDefaults.set(encoded, forKey: storageKey)
    }

    private static func load(from defaults: UserDefaults, key: String) -> KotoAssistantAvatarConfig {
        guard
            let data = defaults.data(forKey: key),
            let decoded = try? JSONDecoder().decode(KotoAssistantAvatarConfig.self, from: data)
        else {
            return .default
        }
        return decoded
    }
}

/// Reusable assistant avatar view supporting preset colors, initial/Kubai glyph, local image file,
/// and optional corner star badge for the sidebar hero tile.
public struct KotoAssistantAvatarView: View {
    public enum StandardSize {
        public static let header: CGFloat = 24
        public static let sidebarTile: CGFloat = 44
        public static let drawerPreview: CGFloat = 56
    }

    private let displayName: String
    private let config: KotoAssistantAvatarConfig
    private let size: CGFloat
    private let showStarBadge: Bool
    private let badgeCutoutColor: Color

    public init(
        displayName: String,
        config: KotoAssistantAvatarConfig = .default,
        size: CGFloat = StandardSize.sidebarTile,
        showStarBadge: Bool = false,
        badgeCutoutColor: Color = KotoDesignTokens.Colors.sidebarBackground
    ) {
        self.displayName = displayName
        self.config = config
        self.size = size
        self.showStarBadge = showStarBadge
        self.badgeCutoutColor = badgeCutoutColor
    }

    public var body: some View {
        ZStack(alignment: .bottomTrailing) {
            avatarCircle
                .frame(width: size, height: size)
                .clipShape(Circle())

            if showStarBadge {
                starBadge
                    .offset(x: 1, y: 1)
            }
        }
        .frame(width: size, height: size)
    }

    @ViewBuilder
    private var avatarCircle: some View {
        if let localImage = loadLocalImage() {
            localImage
                .resizable()
                .scaledToFill()
        } else {
            ZStack {
                Circle().fill(config.colorPreset.backgroundColor)
                if let iconName = config.glyph.iconName {
                    KotoIcon(
                        iconName,
                        size: max(12, (size * 0.46).rounded()),
                        color: config.colorPreset.foregroundColor
                    )
                } else {
                    Text(KotoAssistantAvatarConfig.initialLetter(for: displayName))
                        .font(.system(size: max(11, (size * 0.38).rounded()), weight: .semibold))
                        .foregroundStyle(config.colorPreset.foregroundColor)
                }
            }
        }
    }

    private var starBadge: some View {
        let badgeSize = max(12, (size * 0.32).rounded())
        let badgeIconSize = max(7, (badgeSize * 0.56).rounded())
        let badgeInk = KotoDesignTokens.Colors.adaptive(
            KotoTokenAdaptiveColor(
                light: KotoGeneratedTokens.Text.primary.light,
                dark: KotoGeneratedTokens.Text.inverted.dark
            )
        )

        return ZStack {
            Circle()
                .fill(KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Hues.Yellow.bright))
            KotoIcon(.sparkles, size: badgeIconSize, color: badgeInk)
        }
        .frame(width: badgeSize, height: badgeSize)
        .overlay(
            Circle().stroke(badgeCutoutColor, lineWidth: 2)
        )
    }

    private func loadLocalImage() -> Image? {
        guard let url = config.imageFileURL else { return nil }
        #if canImport(AppKit)
        guard let nsImage = NSImage(contentsOf: url) else { return nil }
        return Image(nsImage: nsImage)
        #elseif canImport(UIKit)
        guard let uiImage = UIImage(contentsOfFile: url.path) else { return nil }
        return Image(uiImage: uiImage)
        #else
        return nil
        #endif
    }
}
