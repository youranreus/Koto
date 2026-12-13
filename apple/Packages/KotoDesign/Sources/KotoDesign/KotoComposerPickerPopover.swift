import SwiftUI

/// Pure keyboard-driven state machine for the Coding Session `@` / `$` / `/` composer picker popover.
public struct KotoComposerPickerState: Equatable, Sendable {
    public var trigger: KotoComposerActiveTrigger?
    public var items: [KotoComposerPickerItem]
    public var selectedIndex: Int
    public var isLoading: Bool

    public init(
        trigger: KotoComposerActiveTrigger? = nil,
        items: [KotoComposerPickerItem] = [],
        selectedIndex: Int = 0,
        isLoading: Bool = false
    ) {
        self.trigger = trigger
        self.items = items
        self.selectedIndex = items.isEmpty ? 0 : min(max(0, selectedIndex), items.count - 1)
        self.isLoading = isLoading
    }

    public var isPresented: Bool {
        trigger != nil
    }

    public var selectedItem: KotoComposerPickerItem? {
        guard items.indices.contains(selectedIndex) else { return nil }
        return items[selectedIndex]
    }

    public var emptyMessage: String {
        switch trigger?.kind {
        case .file:
            return "没有匹配的文件"
        case .skill, .slash, .none:
            return "没有匹配的 Skill"
        }
    }

    public var loadingMessage: String {
        "正在搜索…"
    }

    /// Updates trigger, items, and loading state while preserving the active selection by item ID when possible.
    public mutating func update(
        trigger: KotoComposerActiveTrigger?,
        items: [KotoComposerPickerItem],
        isLoading: Bool = false
    ) {
        let previousSelectedId = selectedItem?.id
        self.trigger = trigger
        self.items = items
        self.isLoading = isLoading

        guard !items.isEmpty else {
            self.selectedIndex = 0
            return
        }

        if let previousSelectedId,
           let matchedIndex = items.firstIndex(where: { $0.id == previousSelectedId })
        {
            self.selectedIndex = matchedIndex
        } else {
            self.selectedIndex = 0
        }
    }

    public mutating func moveUp() {
        guard !items.isEmpty else {
            selectedIndex = 0
            return
        }
        selectedIndex = selectedIndex <= 0 ? items.count - 1 : selectedIndex - 1
    }

    public mutating func moveDown() {
        guard !items.isEmpty else {
            selectedIndex = 0
            return
        }
        selectedIndex = selectedIndex >= items.count - 1 ? 0 : selectedIndex + 1
    }

    public mutating func selectIndex(_ index: Int) {
        guard items.indices.contains(index) else { return }
        selectedIndex = index
    }

    public mutating func reset() {
        trigger = nil
        items = []
        selectedIndex = 0
        isLoading = false
    }
}

/// Keyboard-driven Select popover anchored above the Coding Session composer for `@`, `$`, and `/` triggers.
/// Reuses `KotoMenuPopoverSurface` (`Radius.xxl` 16pt + `Radius.menuRow` 10pt concentric geometry)
/// and never steals keyboard focus from the underlying text view.
public struct KotoComposerPickerPopover: View {
    public static let maxVisibleRows: Int = 8
    public static let estimatedRowHeight: CGFloat = 34
    public static let maxListHeight: CGFloat = CGFloat(maxVisibleRows) * estimatedRowHeight + 16

    private let state: KotoComposerPickerState
    private let minWidth: CGFloat
    private let maxWidth: CGFloat
    private let onSelect: (KotoComposerPickerItem) -> Void
    private let onHoverIndex: ((Int) -> Void)?

    public init(
        state: KotoComposerPickerState,
        minWidth: CGFloat = 340,
        maxWidth: CGFloat = 520,
        onSelect: @escaping (KotoComposerPickerItem) -> Void,
        onHoverIndex: ((Int) -> Void)? = nil
    ) {
        self.state = state
        self.minWidth = minWidth
        self.maxWidth = maxWidth
        self.onSelect = onSelect
        self.onHoverIndex = onHoverIndex
    }

    public var body: some View {
        KotoMenuPopoverSurface(minWidth: minWidth, maxWidth: maxWidth) {
            if state.isLoading && state.items.isEmpty {
                statusRow(text: state.loadingMessage)
            } else if state.items.isEmpty {
                statusRow(text: state.emptyMessage)
            } else {
                ScrollViewReader { proxy in
                    ScrollView(.vertical, showsIndicators: state.items.count > Self.maxVisibleRows) {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(Array(state.items.enumerated()), id: \.element.id) { index, item in
                                pickerRow(
                                    item: item,
                                    index: index,
                                    isHighlighted: index == state.selectedIndex,
                                    triggerKind: state.trigger?.kind ?? .file
                                )
                                .id(item.id)
                            }
                        }
                    }
                    .frame(
                        maxHeight: min(
                            Self.maxListHeight,
                            CGFloat(state.items.count) * Self.estimatedRowHeight + CGFloat(max(0, state.items.count - 1)) * 2
                        )
                    )
                    .onChange(of: state.selectedItem?.id) { _, activeId in
                        guard let activeId else { return }
                        withAnimation(.easeOut(duration: 0.1)) {
                            proxy.scrollTo(activeId, anchor: .center)
                        }
                    }
                }
            }
        }
        .focusable(false)
        .transition(.opacity)
    }

    @ViewBuilder
    private func statusRow(text: String) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Text(text)
                .font(.system(size: KotoGeneratedTokens.TypographyScale.sm.size, weight: .regular))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(minHeight: 32, alignment: .leading)
    }

    @ViewBuilder
    private func pickerRow(
        item: KotoComposerPickerItem,
        index: Int,
        isHighlighted: Bool,
        triggerKind: KotoComposerTriggerKind
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)

        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            switch item {
            case .file(let relativePath, let basename, let directory, _, _):
                KotoFileTypeIconView(path: relativePath, size: KotoDesignTokens.Icon.Size.base)
                HStack(alignment: .firstTextBaseline, spacing: KotoDesignTokens.Spacing.xs) {
                    Text(basename)
                        .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .layoutPriority(1)

                    if !directory.isEmpty {
                        Text(directory)
                            .font(.system(size: KotoGeneratedTokens.TypographyScale.xs.size, weight: .regular))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
                Spacer(minLength: KotoDesignTokens.Spacing.xs)

            case .skill(let name, let description, let scope, _):
                KotoIcon(.cube, size: KotoDesignTokens.Icon.Size.sm)
                    .foregroundStyle(KotoDesignTokens.Colors.mentionSkillText)
                    .frame(width: KotoDesignTokens.Icon.Size.base, height: KotoDesignTokens.Icon.Size.base)

                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    if triggerKind == .slash {
                        Text("/skill:")
                            .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .regular))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    Text(name)
                        .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                }
                .lineLimit(1)
                .truncationMode(.tail)
                .layoutPriority(2)

                if !description.isEmpty {
                    Text(description)
                        .font(.system(size: KotoGeneratedTokens.TypographyScale.xs.size, weight: .regular))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .layoutPriority(0)
                }

                Spacer(minLength: KotoDesignTokens.Spacing.xs)

                scopeBadge(scope)
                    .layoutPriority(1)

            case .command(let id, let title, let subtitle):
                KotoIcon(.terminal, size: KotoDesignTokens.Icon.Size.sm)
                    .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
                    .frame(width: KotoDesignTokens.Icon.Size.base, height: KotoDesignTokens.Icon.Size.base)

                Text(title.isEmpty ? "/\(id)" : title)
                    .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)

                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.system(size: KotoGeneratedTokens.TypographyScale.xs.size, weight: .regular))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }

                Spacer(minLength: KotoDesignTokens.Spacing.xs)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(minHeight: 32, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            if isHighlighted {
                shape.fill(KotoDesignTokens.Colors.fillHover)
            }
        }
        .contentShape(shape)
        .kotoPointerCursor(true)
        .onTapGesture {
            onSelect(item)
        }
        .onHover { hovering in
            if hovering {
                onHoverIndex?(index)
            }
        }
    }

    @ViewBuilder
    private func scopeBadge(_ scope: KotoComposerSkillScope) -> some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
        HStack(spacing: 3) {
            KotoIcon(scope.iconName, size: KotoDesignTokens.Icon.Size.xs)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Text(scope.displayLabel)
                .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(shape.fill(KotoDesignTokens.Colors.fillSecondary))
        .overlay(
            shape.strokeBorder(
                KotoDesignTokens.Colors.borderTertiary,
                lineWidth: KotoDesignTokens.hairlineWidth
            )
        )
    }
}
