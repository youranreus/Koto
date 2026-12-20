import KotoCore
import KotoDesign
import SwiftUI
import UIKit

extension EnvironmentValues {
    @Entry var conversationBubbleWidth: CGFloat = 0
}

// Keep scroll-driven visibility changes out of the parent's transcript projection.
@Observable
final class ConversationScrollControls {
    var showsBottomButton = false
    var displayedReply: VisibleReadTarget?
}

struct ConversationBottomButton: View {
    let controls: ConversationScrollControls
    let action: () -> Void

    var body: some View {
        if controls.showsBottomButton {
            Button(action: action) {
                KotoIcon(.arrowDown, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.Colors.textPrimary)
                    .frame(width: 36, height: 36)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("回到底部")
            .kotoFloatingOrbGlass(interactive: true)
            .padding(.trailing, 16)
            .padding(.bottom, 12)
            .transition(.scale(scale: 0.85).combined(with: .opacity))
        }
    }
}

struct ConversationTimeline<Item: Identifiable & Equatable>: UIViewRepresentable where Item.ID == String {
    @Environment(\.openURL) var openURL
    let insets: EdgeInsets
    let horizontalInset: CGFloat
    let spacing: CGFloat
    let entries: [Item]
    let bottomToken: Int
    let controls: ConversationScrollControls
    let header: AnyView
    let footer: AnyView
    var rowContext: AnyHashable? = nil
    var readTarget: VisibleReadTarget? = nil
    let markdownTexts: (Item) -> [String]
    let row: (Int, KotoBubbleMarkdownCache) -> AnyView

    static func dismantleUIView(_ view: ConversationScrollView<Item>, coordinator: ()) {
        view.detach()
    }

    func makeUIView(context: Context) -> ConversationScrollView<Item> {
        let scrollView = ConversationScrollView<Item>()
        // Match the SwiftUI conversation edges under the floating header and composer.
        scrollView.topEdgeEffect.style = .soft
        scrollView.bottomEdgeEffect.style = .soft
        return scrollView
    }

    func updateUIView(_ view: ConversationScrollView<Item>, context: Context) {
        view.update(self, size: context.environment.dynamicTypeSize)
    }
}

/// Index rows in content coordinates. Height corrections above the reading line
/// move the scroll offset by exactly the same amount, including during deceleration.
final class ConversationScrollView<Item: Identifiable & Equatable>: UIScrollView where Item.ID == String {
    private typealias Row = KotoIOSMessageLayout.Row
    private var timeline = KotoIOSMessageLayout()
    private var rows: [Row] { timeline.rows }
    private let markdown = KotoBubbleMarkdownCache()
    private var prefetch: Task<Void, Never>?
    private var prefetchedEdge: Row?
    private var source: ConversationTimeline<Item>?
    private var heights: [Row: CGFloat] = [:]
    private var mounted: [Row: UIView] = [:]
    private var pending: [Row: CGFloat] = [:]
    private var textSize: DynamicTypeSize?
    private var columnWidth: CGFloat = 0
    private var lastOffset: CGFloat = 0
    private var following = true
    private var disclosureRow: Row?
    private var previousEnd: CGFloat = 0
    private var bottomButton: Bool?
    private var buffer: CGFloat = 0
    private var needsRebuild = true
    private var jumpToEnd = false

    func update(_ next: ConversationTimeline<Item>, size: DynamicTypeSize) {
        contentInsetAdjustmentBehavior = .never
        let insets = UIEdgeInsets(top: next.insets.top, left: 0, bottom: next.insets.bottom, right: 0)
        if contentInset != insets {
            contentInset = insets
            verticalScrollIndicatorInsets = insets
        }
        keyboardDismissMode = .interactive
        alwaysBounceVertical = true
        if let old = source, old.bottomToken != next.bottomToken {
            stopScrollingAndZooming()
            jumpToEnd = true
        }
        let previous = source
        source = next
        if textSize != size {
            textSize = size
            columnWidth = 0
        }
        let contextChanged = previous?.rowContext != next.rowContext
        if contextChanged || previous?.entries != next.entries {
            prefetchedEdge = nil
            let oldEntries = previous?.entries ?? []
            let indices = Dictionary(
                oldEntries.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first }
            )
            var valid: Set<Row> = [.header, .footer]
            for (i, entry) in next.entries.enumerated() {
                let key = Row.message(entry.id)
                valid.insert(key)
                guard let j = indices[entry.id] else { continue }
                let changed = contextChanged || oldEntries[j] != entry ||
                    (i == 0 ? nil : next.entries[i - 1].id) != (j == 0 ? nil : oldEntries[j - 1].id)
                guard changed else { continue }
                // Updating the existing host preserves disclosure and text selection state.
                if mounted[key] != nil {
                    configure(key, at: i + 1)
                } else {
                    heights[key] = nil
                }
            }
            for key in mounted.keys where !valid.contains(key) { unmount(key) }
            heights = heights.filter { valid.contains($0.key) }
            needsRebuild = true
        }
        for key in [Row.header, .footer] where mounted[key] != nil {
            configure(key, at: 0)
        }
        setNeedsLayout()
    }

    private func unmount(_ key: Row) {
        mounted.removeValue(forKey: key)?.removeFromSuperview()
        pending[key] = nil
        if disclosureRow == key { disclosureRow = nil }
    }

    private func configure(_ key: Row, at index: Int) {
        guard let source else { return }
        let content: AnyView
        switch key {
        case .header: content = source.header
        case .footer: content = source.footer
        case .message: content = source.row(index - 1, markdown)
        }
        let openURL = source.openURL
        let width = columnWidth
        let configuration = UIHostingConfiguration {
            content
                .environment(\.conversationBubbleWidth, width * 0.86)
                .environment(\.openURL, openURL)
                .environment(\.kotoWorkDisclosure, KotoWorkDisclosureAction { [weak self] in
                    self?.disclosureRow = key
                })
                .frame(width: width, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { [weak self] height in
                    guard let self, self.columnWidth == width, self.mounted[key] != nil else { return }
                    let measured = ceil(height)
                    guard self.heights[key] != measured || self.pending[key] != nil else { return }
                    self.pending[key] = measured
                    self.setNeedsLayout()
                }
                .frame(maxHeight: .infinity, alignment: .top)
        }.margins(.all, 0)
        if let host = mounted[key] as? UIContentView {
            host.configuration = configuration
        } else {
            let host = configuration.makeContentView()
            mounted[key] = host
            addSubview(host)
        }
    }

    func detach() {
        prefetch?.cancel()
        source = nil
    }

    private func prepareMarkdown(beyond edge: Int, step: Int) {
        guard let source, prefetchedEdge != rows[edge] else { return }
        prefetchedEdge = rows[edge]
        prefetch?.cancel()
        let texts = (1...8).flatMap { distance -> [String] in
            let index = edge - 1 + step * distance
            guard source.entries.indices.contains(index) else { return [] }
            return source.markdownTexts(source.entries[index])
        }
        guard !texts.isEmpty else { return }
        prefetch = Task.detached(priority: .utility) { [markdown] in
            for text in texts {
                if Task.isCancelled { return }
                _ = try? markdown.attributedString(for: text)
            }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let source, bounds.width > 2 * source.horizontalInset, bounds.height > 0 else { return }
        let inset = adjustedContentInset
        let viewport = max(1, bounds.height - inset.top - inset.bottom)
        let movement = contentOffset.y - lastOffset
        // Sample before applying layout corrections. Saving the final offset below
        // prevents our own compensation from looking like a change of direction.
        // Scroll-to-top and accessibility scrolling can occur without a drag.
        let endBeforeLayout = max(-inset.top, contentSize.height - bounds.height + inset.bottom)
        if endBeforeLayout <= -inset.top {
            following = true
        } else if !rows.isEmpty && (isDragging || isDecelerating || abs(previousEnd - endBeforeLayout) < 0.5) {
            if movement < -0.5 && contentOffset.y < previousEnd - 1 { following = false }
            if movement > 0 && contentOffset.y >= previousEnd - 1 { following = true }
        }
        if abs(movement) > 0.5 {
            let target = min(3 * viewport, viewport + abs(movement) * 16) * (movement < 0 ? -1 : 1)
            // Grow the lead gradually rather than mounting three screens on a single flick.
            buffer = min(buffer + 180, max(buffer - 180, target))
        }
        let width = bounds.width - 2 * source.horizontalInset
        if columnWidth != width {
            columnWidth = width
            for key in mounted.keys { unmount(key) }
            heights.removeAll()
            needsRebuild = true
        }
        var correction: CGFloat = 0
        if needsRebuild || !pending.isEmpty {
            // Keep the disclosure header
            // stationary even when the old transcript fit entirely on screen.
            if let key = disclosureRow, pending[key] != nil {
                following = false
                disclosureRow = nil
            }
            heights.merge(pending) { _, new in new }
            pending.removeAll(keepingCapacity: true)
            let oldOffset = contentOffset.y
            correction = timeline.update(
                messageIDs: needsRebuild ? source.entries.map(\.id) : nil,
                heights: heights, readingLine: oldOffset + inset.top, spacing: source.spacing
            )
            needsRebuild = false
            contentSize = CGSize(width: bounds.width, height: timeline.height)
            correction += oldOffset - contentOffset.y
        }
        let end = max(-inset.top, contentSize.height - bounds.height + inset.bottom)
        if jumpToEnd {
            following = true
            jumpToEnd = false
        }
        if following && !isDragging && !isDecelerating {
            if abs(contentOffset.y - end) > 0.1 { contentOffset.y = end }
        } else if correction != 0 {
            bounds.origin.y = min(end, max(-inset.top, contentOffset.y + correction))
        }
        lastOffset = contentOffset.y
        previousEnd = end
        let show = !following && end - contentOffset.y > 64
        if bottomButton != show {
            bottomButton = show
            DispatchQueue.main.async { [weak self] in
                guard let self, self.bottomButton == show, self.source?.controls.showsBottomButton != show else { return }
                self.source?.controls.showsBottomButton = show
            }
        }
        updateVisibleRows(top: contentOffset.y + inset.top, viewport: viewport)
        // A loaded page is not necessarily visible. Report only after layout
        // has reached the bottom and use the exact completion from that page.
        let displayed = end - contentOffset.y <= 1 && !isDragging && !isDecelerating ? source.readTarget : nil
        if source.controls.displayedReply != displayed {
            DispatchQueue.main.async { [weak self] in
                guard let self, let source = self.source, self.window != nil else { return }
                let bottom = max(-self.adjustedContentInset.top, self.contentSize.height - self.bounds.height + self.adjustedContentInset.bottom)
                source.controls.displayedReply = bottom - self.contentOffset.y <= 1 && !self.isDragging && !self.isDecelerating
                    ? source.readTarget : nil
            }
        }
    }

    private func updateVisibleRows(top: CGFloat, viewport: CGFloat) {
        let width = columnWidth
        let first = timeline.index(at: top - max(1.5 * viewport, -buffer))
        let last = timeline.index(at: top + viewport + max(viewport, buffer))
        prepareMarkdown(beyond: buffer <= 0 ? first : last, step: buffer <= 0 ? -1 : 1)
        let visible = Set(rows[first...last])
        for key in mounted.keys where !visible.contains(key) { unmount(key) }
        for i in first...last {
            let key = rows[i]
            if mounted[key] == nil { configure(key, at: i) }
            mounted[key]?.frame = CGRect(
                x: (bounds.width - width) / 2, y: timeline.tops[i], width: width, height: max(1, heights[key] ?? 180)
            )
        }
    }
}
