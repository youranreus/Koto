import SwiftUI

/// Static information is skipped by navigation. An empty children list opens an empty submenu.
public struct KotoCascadeMenuItem {
    public enum Mark: Equatable {
        case radio(Bool), checkbox(Bool)
    }

    let title: String
    let icon: KotoIconName?
    let detail: String?
    var mark: Mark?
    let disabled: Bool
    private(set) var isInformation = false
    var selectable: Bool { !disabled && !isInformation }

    public static func information(_ title: String, detail: String) -> Self {
        var item = Self(title, detail: detail)
        item.isInformation = true
        return item
    }

    var children: [Self]?
    let dismissOnSelect: Bool
    let action: @MainActor () -> Void

    public init(
        _ title: String, icon: KotoIconName? = nil, detail: String? = nil, mark: Mark? = nil,
        disabled: Bool = false, children: [Self]? = nil, dismissOnSelect: Bool = true,
        action: @escaping @MainActor () -> Void = {}
    ) {
        self.title = title
        self.icon = icon
        self.detail = detail
        self.mark = mark
        self.disabled = disabled
        self.children = children
        self.dismissOnSelect = dismissOnSelect
        self.action = action
    }
}

@MainActor @Observable final class KotoCascadeMenu {
    enum Key { case up, down, left, right, enter, escape }
    enum Result { case keepOpen, dismiss }

    private(set) var columns: [[KotoCascadeMenuItem]]
    private(set) var path: [Int?]

    init(_ items: [KotoCascadeMenuItem]) {
        columns = [items]
        path = [items.firstIndex { $0.selectable }]
    }

    @ObservationIgnored private var pendingHover: Task<Void, Never>?

    func enterPanel(depth: Int) {
        if depth > 0 { pendingHover?.cancel() }
    }

    func hover(depth: Int, index: Int) {
        pendingHover?.cancel()
        guard columns.indices.contains(depth), columns[depth].indices.contains(index),
              columns[depth][index].selectable else { return }
        // Allow diagonal travel across siblings. Entering the child cancels the pending switch.
        if depth < path.count - 1 {
            guard path[depth] != index else { return }
            pendingHover = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                self?.focus(depth: depth, index: index)
                _ = self?.handle(.right)
            }
        } else {
            focus(depth: depth, index: index)
            _ = handle(.right)
        }
    }

    func focus(depth: Int, index: Int) {
        while path.count > depth + 1 { _ = handle(.left) }
        path[depth] = index
    }

    func handle(_ key: Key) -> Result {
        pendingHover?.cancel()
        let depth = path.count - 1
        let rows = columns[depth]
        switch key {
        case .left, .escape:
            guard depth > 0 else { return key == .escape ? .dismiss : .keepOpen }
            path.removeLast()
            let children = columns.removeLast()
            if let parent = path[depth - 1] { columns[depth - 1][parent].children = children }
        case .up, .down:
            let enabled = rows.indices.filter { rows[$0].selectable }
            guard let index = path[depth], let offset = enabled.firstIndex(of: index) else { break }
            path[depth] = enabled[(offset + (key == .down ? 1 : -1) + enabled.count) % enabled.count]
        case .right, .enter:
            guard let index = path[depth] else { break }
            let item = rows[index]
            if let children = item.children {
                columns.append(children)
                path.append(children.firstIndex { $0.selectable })
            } else if key == .enter {
                switch item.mark {
                case .checkbox(let checked):
                    columns[depth][index].mark = .checkbox(!checked)
                case .radio:
                    for i in rows.indices {
                        if case .radio = rows[i].mark { columns[depth][i].mark = .radio(i == index) }
                    }
                case nil: break
                }
                item.action()
                if item.dismissOnSelect { return .dismiss }
            }
        }
        return .keepOpen
    }
}

extension EnvironmentValues {
    @Entry var menuAvailableHeight: CGFloat = .infinity
}

private let menuHeightLimit = 10 * KotoDesignTokens.Workbench.menuRowHeight + 2 * KotoDesignTokens.Spacing.xs

/// Keep the scroll thumb outside the rows, including on systems that always show scrollbars.
struct KotoMenuScroll<Content: View>: View {
    @Environment(\.menuAvailableHeight) private var availableHeight
    @State private var measuredHeight: CGFloat = 0
    @State private var position = ScrollPosition()
    @State private var offset: CGFloat = 0
    @State private var dragOrigin: CGFloat?
    var viewport: CGFloat?
    var onScroll: (CGFloat) -> Void = { _ in }
    @ViewBuilder var content: () -> Content

    var body: some View {
        let inset = KotoDesignTokens.Spacing.xs
        let limit = max(0, min(menuHeightLimit, availableHeight) - 2 * inset)
        let height = viewport ?? min(measuredHeight > 0 ? measuredHeight : limit, limit)
        let overflow = max(0, measuredHeight - height)
        ScrollView {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { measuredHeight = $0 }
        }
        .scrollPosition($position)
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { _, y in
            offset = y
            onScroll(y)
        }
        .frame(height: height)
        .clipped()
        .padding(.trailing, overflow > 0 ? KotoDesignTokens.Spacing.sm : 0)
        .overlay(alignment: .trailing) {
            if overflow > 0, height > 0 {
                let thumb = min(height, max(24, height * height / measuredHeight))
                let travel = height - thumb
                Capsule()
                    .fill(KotoDesignTokens.Colors.textPrimary.opacity(dragOrigin == nil ? 0.11 : 0.26))
                    .frame(width: inset, height: thumb)
                    .contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global)
                        .onChanged { value in
                            if dragOrigin == nil { dragOrigin = offset }
                            let y = (dragOrigin ?? offset) + value.translation.height * overflow / max(1, travel)
                            position.scrollTo(y: min(overflow, max(0, y)))
                        }
                        .onEnded { _ in dragOrigin = nil })
                    .offset(y: travel * (min(overflow, max(0, offset)) / overflow - 0.5))
                    .accessibilityHidden(true)
            }
        }
    }
}

extension KotoCascadeMenu {
    func size(at depth: Int, in container: CGSize) -> CGSize {
        let margin = KotoDesignTokens.Spacing.sm * 2
        let height = CGFloat(max(1, columns[depth].count)) * KotoDesignTokens.Workbench.menuRowHeight
        return CGSize(
            width: min(KotoDesignTokens.Workbench.menuWidth, max(0, container.width - margin)),
            height: min(menuHeightLimit, height + KotoDesignTokens.Spacing.xs * 2, max(0, container.height - margin))
        )
    }

    func frames(root: CGPoint, container: CGSize, scroll: [Int: CGFloat] = [:]) -> [CGRect] {
        let margin = KotoDesignTokens.Spacing.sm
        var result = [CGRect(origin: root, size: size(at: 0, in: container))]
        for depth in columns.indices.dropFirst() {
            let parent = result[depth - 1]
            let size = size(at: depth, in: container)
            let right = container.width - margin - parent.maxX
            let left = parent.minX - margin
            let x = right >= size.width || right >= left ? parent.maxX : parent.minX - size.width
            let y = parent.minY + CGFloat(path[depth - 1] ?? 0) * KotoDesignTokens.Workbench.menuRowHeight
                - (scroll[depth - 1] ?? 0)
            result.append(CGRect(
                x: max(margin, min(x, container.width - margin - size.width)),
                y: max(margin, min(y, container.height - margin - size.height)),
                width: size.width, height: size.height
            ))
        }
        return result
    }
}

struct KotoCascadePanels: View {
    let menu: KotoCascadeMenu
    let anchor: KotoFloatingMenuHost.ActiveMenu
    let host: KotoFloatingMenuHost
    let container: CGSize
    @State private var scroll: [Int: CGFloat] = [:]

    var body: some View {
        let root = KotoFloatingMenuOverlay.clampedOrigin(
            for: anchor, menuSize: menu.size(at: 0, in: container), containerSize: container
        )
        let frames = menu.frames(root: root, container: container, scroll: scroll)
        ZStack(alignment: .topLeading) {
            ForEach(frames.indices, id: \.self) { depth in
                let frame = frames[depth]
                panel(depth, rows: menu.columns[depth], active: menu.path[depth], size: frame.size)
                    .id(Array(menu.path.prefix(depth)))
                    .offset(x: frame.minX, y: frame.minY)
            }
        }
        .frame(width: container.width, height: container.height, alignment: .topLeading)
        .onChange(of: frames, initial: true) { _, rects in
            host.menuHitFrame = rects[0]
            host.submenuHitFrames = Array(rects.dropFirst())
        }
        .onChange(of: container.height, initial: true) { _, height in host.overlayHeight = height }
    }

    private func panel(_ depth: Int, rows: [KotoCascadeMenuItem], active: Int?, size: CGSize) -> some View {
        KotoMenuPopoverSurface(minWidth: size.width, maxWidth: size.width) {
            ScrollViewReader { proxy in
                KotoMenuScroll(viewport: max(0, size.height - 2 * KotoDesignTokens.Spacing.xs),
                               onScroll: { scroll[depth] = $0 }) {
                    VStack(spacing: 0) {
                        if rows.isEmpty {
                            Text("暂无选项")
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .frame(height: KotoDesignTokens.Workbench.menuRowHeight)
                        }
                        ForEach(rows.indices, id: \.self) { index in
                            row(rows[index], depth: depth, index: index, active: index == active)
                                .id(index)
                        }
                    }
                }
                .onChange(of: active) { _, index in
                    if let index { proxy.scrollTo(index) }
                }
            }
            .frame(height: max(0, size.height - 2 * KotoDesignTokens.Spacing.xs))
        }
        .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size))
        .onHover { if $0 { menu.enterPanel(depth: depth) } }
    }

    @ViewBuilder private func row(_ item: KotoCascadeMenuItem, depth: Int, index: Int, active: Bool) -> some View {
        let selected = item.mark == .radio(true) || item.mark == .checkbox(true)
        if item.isInformation {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Text(item.title)
                Spacer(minLength: 0)
                if let detail = item.detail { Text(detail).monospacedDigit() }
            }
            .lineLimit(1)
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            .padding(.horizontal, KotoDesignTokens.Spacing.sm)
            .frame(height: KotoDesignTokens.Workbench.menuRowHeight)
            .accessibilityElement(children: .combine)
        } else {
            actionRow(item, depth: depth, index: index, active: active, selected: selected)
        }
    }

    private func actionRow(_ item: KotoCascadeMenuItem, depth: Int, index: Int, active: Bool, selected: Bool) -> some View {
        Button {
            guard menu.columns.indices.contains(depth), menu.columns[depth].indices.contains(index) else { return }
            menu.focus(depth: depth, index: index)
            host.handleMenuKey(.enter)
        } label: {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                if let icon = item.icon { KotoIcon(icon) }
                Text(item.title).lineLimit(1).truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let detail = item.detail {
                    Text(detail).monospacedDigit().lineLimit(1).layoutPriority(1)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                if let mark = item.mark {
                    switch mark {
                    case .radio(let on): KotoIcon(on ? .circleCheck : .circle)
                    case .checkbox(let on):
                        KotoIcon(.check, size: KotoDesignTokens.Icon.Size.sm).opacity(on ? 1 : 0)
                            .overlay(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                .strokeBorder(lineWidth: KotoDesignTokens.hairlineWidth))
                    }
                }
                if item.children != nil { KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm) }
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.sm)
            .frame(height: KotoDesignTokens.Workbench.menuRowHeight)
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            .background(
                active ? KotoDesignTokens.Colors.workbenchSelected : Color.clear,
                in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusable(false)
        .disabled(item.disabled)
        .opacity(item.disabled ? 0.4 : 1)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .help(item.title)
        .kotoPointerCursor(!item.disabled)
        .onHover { inside in
            if inside { menu.hover(depth: depth, index: index) }
        }
    }
}
