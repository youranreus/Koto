import WebKit
import KotoDiffWeb
import KotoProtocol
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
    var showsWaitingDots = false
    var displayedReply: VisibleReadTarget?
}

private struct ConversationWaitingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { frame in
            HStack(spacing: 3) {
                ForEach(0..<3) { index in
                    let time = frame.date.timeIntervalSinceReferenceDate - Double(index) * 0.13
                    let wave = reduceMotion ? 0 : max(0, sin(time * 2 * .pi))
                    Circle().frame(width: 5, height: 5)
                        .offset(y: -3 * wave)
                        .opacity(reduceMotion ? 1 : 0.5 + wave * 0.5)
                }
            }
        }
        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
        .accessibilityHidden(true)
    }
}

struct ConversationBottomButton: View {
    let controls: ConversationScrollControls
    let action: () -> Void

    var body: some View {
        if controls.showsBottomButton {
            Button(action: action) {
                Group {
                    if controls.showsWaitingDots {
                        ConversationWaitingDots()
                    } else {
                        KotoIcon(.arrowDown, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.Colors.textPrimary)
                    }
                }
                .frame(width: 44, height: 44)
                .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("回到底部")
            .accessibilityValue(controls.showsWaitingDots ? "正在等待回复" : "")
            .kotoFloatingOrbGlass(interactive: true)
            .padding(.trailing, 16)
            .padding(.bottom, 12)
            .transition(.opacity)
        }
    }
}

// The same clock survives the new-session composer being replaced by the
// regular editor. The real row remains in WebKit and supplies the final size.
@MainActor @Observable
final class ConversationFlights {
    struct Flight: Identifiable {
        let id: String
        let text: String
        let image: CGImage?
        let assistant: Bool
        let start = Date.now
    }
    private(set) var active: [Flight] = []
    private let thumbnails = NSCache<NSString, UIImage>()

    func cacheThumbnail(_ image: CGImage, for id: String) {
        thumbnails.countLimit = 12
        thumbnails.setObject(UIImage(cgImage: image), forKey: id as NSString)
    }

    func dismiss(_ id: String) {
        active.removeAll { $0.id == id }
    }

    func play(_ row: ReaderRow) {
        let image = row.attachments.lazy.compactMap { self.thumbnails.object(forKey: $0.id as NSString)?.cgImage }.first
        let text = row.attachments.isEmpty
            ? String((row.text ?? "").prefix(300))
            : row.attachments.map(\.name).joined(separator: "、")
        dismiss(row.id)
        let flight = Flight(id: row.id, text: text, image: image, assistant: row.mode == .assistant)
        active.append(flight)
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(360))
            self?.active.removeAll { $0.id == row.id && $0.start == flight.start }
        }
    }
}

struct ConversationFlightLayer: View {
    let flights: ConversationFlights
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { box in
            ZStack(alignment: .bottomTrailing) {
                ForEach(flights.active) { flight in
                    TimelineView(.animation) { frame in
                        let t = min(1, max(0, frame.date.timeIntervalSince(flight.start) / 0.36))
                        let up = 1 - pow(1 - min(1, t / 0.44), 3)
                        let down = pow(max(0, (t - 0.44) / 0.56), 2)
                        bubble(flight)
                            .frame(maxWidth: min(400, max(1, box.size.width - 40)), alignment: .trailing)
                            .scaleEffect(reduceMotion ? 1 : 0.9 + up * 0.1 - down * 0.75,
                                         anchor: UnitPoint(x: 0.85, y: 0.65))
                            .offset(x: reduceMotion ? 0 : -17 * up + 23 * sqrt(down),
                                    y: reduceMotion ? -20 : -40 * up + 75 * down)
                            .opacity(reduceMotion ? min(1, t * 4, (1 - t) * 4) : up)
                    }
                    .padding(.trailing, 20)
                    .padding(.bottom, box.size.height - 14)
                }
            }
            .frame(width: box.size.width, height: box.size.height + 180, alignment: .bottomTrailing)
            // Even transparent glass must occlude the descending preview.
            .overlay(alignment: .bottom) {
                RoundedRectangle(cornerRadius: 23, style: .continuous)
                    .frame(height: box.size.height)
                    .blendMode(.destinationOut)
            }
            .compositingGroup()
            .offset(y: -180)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func bubble(_ flight: ConversationFlights.Flight) -> some View {
        HStack(spacing: 6) {
            if let image = flight.image {
                Image(decorative: image, scale: 3).resizable().scaledToFill()
                    .frame(width: 30, height: 30)
                    .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base))
            }
            Text(verbatim: flight.text).font(.subheadline).lineLimit(2)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .foregroundStyle(KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Bubbles.onMindUserIOS))
        .background(flight.assistant ? KotoDesignTokens.Colors.adaptive(KotoGeneratedTokens.Bubbles.mindUserIOS)
                                    : KotoDesignTokens.Colors.bubbleUserMono,
                    in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.bubble, style: .continuous))
    }
}

// Child pages can be rebuilt when navigating back. Keep geometry and
// explicit disclosure choices without retaining a web view or its contents.
@MainActor
final class ConversationReadingState {
    fileprivate var offset: CGFloat?
    fileprivate var heights: [KotoIOSMessageLayout.Row: CGFloat] = [:]
    fileprivate var folds: [String: [String: Bool]] = [:]
}

struct ConversationTimeline<Item: Identifiable & Equatable>: UIViewRepresentable where Item.ID == String {
    @Environment(\.openURL) var openURL
    let insets: EdgeInsets
    let horizontalInset: CGFloat
    let spacing: CGFloat
    let entries: [Item]
    let bottomToken: Int
    let controls: ConversationScrollControls
    var localSendID: String?
    var sendAttempt: UUID?
    var flights: ConversationFlights?
    var isRejected: (Item) -> Bool = { _ in false }
    let header: AnyView
    let footer: AnyView
    var reading: ConversationReadingState? = nil
    var onContentHeight: ((CGFloat) -> Void)?
    var showsEdgeEffects = true
    var rowContext: AnyHashable? = nil
    var readTarget: VisibleReadTarget? = nil
    var cwd: String = ""
    var openReview: (() -> Void)? = nil
    var openAttachment: ((Item, String) -> Void)? = nil
    var loadReplyImage: (@MainActor (Item, String) async -> String?)? = nil
    var media: ReaderMedia? = nil
    var assistantHTML: ReaderMedia? = nil
    var pagedHistory = false
    var onInitialPaint: (() -> Void)?
    var spacingBetween: ((Item, Item) -> CGFloat?)? = nil
    var receiptActions: ((Item) -> ReceiptActions?)? = nil
    var hasNativeFooter: (Item) -> Bool = { _ in false }
    let webRow: (Item) -> ReaderRow?
    let row: (Int, KotoBubbleMarkdownCache) -> AnyView

    static func dismantleUIView(_ view: ConversationScrollView<Item>, coordinator: ()) {
        view.detach()
    }

    func makeUIView(context: Context) -> ConversationScrollView<Item> {
        let scrollView = ConversationScrollView<Item>()
        if showsEdgeEffects {
            scrollView.topEdgeEffect.style = .soft
            scrollView.bottomEdgeEffect.style = .soft
        } else {
            scrollView.topEdgeEffect.isHidden = true
            scrollView.bottomEdgeEffect.isHidden = true
        }
        return scrollView
    }

    func updateUIView(_ view: ConversationScrollView<Item>, context: Context) {
        view.update(self, size: context.environment.dynamicTypeSize)
    }
}

struct ReceiptActions {
    let check: () -> Void
    let requestEdit: () -> Void
}

// A hosted row can remain mounted well beyond the visible page. Only expose
// a zoom source while the actual tapped button intersects the reading area.
@MainActor
private protocol ConversationAnchorHost: AnyObject {
    var anchors: NSHashTable<ConversationAnchorView> { get }
}

private final class ConversationAnchorView: UIView {
    var onVisibility: ((Bool) -> Void)?
    private weak var host: (any ConversationAnchorHost)?
    private var visible = true

    override func didMoveToWindow() {
        super.didMoveToWindow()
        host?.anchors.remove(self)
        guard window != nil else { return }
        var ancestor = superview
        while let view = ancestor {
            if let timeline = view as? any ConversationAnchorHost {
                host = timeline
                timeline.anchors.add(self)
                view.setNeedsLayout()
                break
            }
            ancestor = view.superview
        }
    }

    func update(in scroll: UIScrollView) {
        let viewport = scroll.bounds.inset(by: scroll.adjustedContentInset)
        let next = viewport.intersects(convert(bounds, to: scroll))
        guard next != visible else { return }
        visible = next
        DispatchQueue.main.async { [weak self] in
            guard let self, self.visible == next else { return }
            self.onVisibility?(next)
        }
    }
}

private struct ConversationAnchor: UIViewRepresentable {
    @Binding var visible: Bool
    func makeUIView(context: Context) -> ConversationAnchorView {
        let view = ConversationAnchorView()
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: ConversationAnchorView, context: Context) {
        view.onVisibility = { visible = $0 }
    }
}

struct ConversationZoomSource: ViewModifier {
    let id: String
    let namespace: Namespace.ID
    @State private var visible = true

    func body(content: Content) -> some View {
        content
            .background(ConversationAnchor(visible: $visible))
            .matchedTransitionSource(id: visible ? id : "offscreen:" + id, in: namespace)
    }
}

/// Index rows in content coordinates. Height corrections above the reading line
/// move the scroll offset by exactly the same amount, including during deceleration.
final class ConversationScrollView<Item: Identifiable & Equatable>: UIScrollView, UIContextMenuInteractionDelegate, ConversationAnchorHost where Item.ID == String {
    private typealias Row = KotoIOSMessageLayout.Row
    private var timeline = KotoIOSMessageLayout()
    private var rows: [Row] { timeline.rows }
    private let markdown = KotoBubbleMarkdownCache()
    private let reader = ReaderPage.takePrepared()
    private var selecting = false
    private var webRows: [Row: ReaderRow] = [:]
    private var source: ConversationTimeline<Item>?
    // A user message can have a WebKit body and native actions below it.
    private var bodyHeights: [Row: CGFloat] = [:]
    private var footerHeights: [Row: CGFloat] = [:]
    private var heights: [Row: CGFloat] = [:]
    private var fallbackHeights: [Row: CGFloat] = [:]
    private var mounted: [Row: UIView] = [:]
    fileprivate let anchors = NSHashTable<ConversationAnchorView>.weakObjects()
    private var pending: [Row: CGFloat] = [:]
    private var textSize: DynamicTypeSize?
    private var columnWidth: CGFloat = 0
    private var lastOffset: CGFloat = 0
    private var following = true
    private var awaitingReplyTo: String?
    private var firstReply: Row?
    private var hasLocalRow = false
    private enum Entrance { case rise, preview }
    private var incoming: [Row: Entrance] = [:]
    private var rising = Set<Row>()
    private var flying = Set<Row>()
    private var disclosureRow: Row?
    private var previousEnd: CGFloat = 0
    private var bottomButton: Bool?
    private var waitingDelay: Task<Void, Never>?
    private var waitingReady = false

    private func updateWaiting(_ waiting: Bool) {
        if !waiting {
            waitingDelay?.cancel()
            waitingDelay = nil
            waitingReady = false
        } else if waitingDelay == nil {
            waitingDelay = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(200))
                guard !Task.isCancelled else { return }
                self?.waitingReady = true
                self?.setNeedsLayout()
            }
        }
    }
    private var buffer: CGFloat = 0
    private var needsRebuild = true
    private var jumpToEnd = false
    private var pageAnchor: String?
    private var pageCover: UIView?
    private var revealTask: Task<Void, Never>?

    private var lastReaderStyle: UIUserInterfaceStyle?
    private var paintGeneration = 0
    private var awaitingPaint = false

    private func beginPage(anchor: String?) {
        finishPage()
        if let anchor {
            stopScrollingAndZooming()
            following = false
            pageAnchor = anchor
            // Keep the current viewport visible while the new page is measured.
            if let cover = snapshotView(afterScreenUpdates: false) {
                cover.frame = bounds
                addSubview(cover)
                pageCover = cover
            }
        }
        reader.view.alpha = 0
        // Never leave the transcript hidden if the web process is interrupted.
        revealTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { self?.finishPage() }
        }
    }

    private func finishPage() {
        paintGeneration += 1
        awaitingPaint = false
        pageAnchor = nil
        reader.view.alpha = 1
        pageCover?.removeFromSuperview()
        pageCover = nil
        revealTask?.cancel()
        revealTask = nil
        setNeedsLayout()
    }

    func update(_ next: ConversationTimeline<Item>, size: DynamicTypeSize) {
        if reader.view.superview == nil {
            insertSubview(reader.view, at: 0)
            addInteraction(UIContextMenuInteraction(delegate: self))
            reader.event = { [weak self] action, value in self?.handle(action, value) }
            reader.loadReplyImage = { [weak self] row, id in
                guard let source = self?.source,
                      let entry = source.entries.first(where: { $0.id == row }) else { return nil }
                return await source.loadReplyImage?(entry, id)
            }
        }
        contentInsetAdjustmentBehavior = .never
        if let old = source, let id = next.localSendID, old.localSendID != id || old.sendAttempt != next.sendAttempt {
            // Capture intent before the editor collapses, even if optimistic insertion
            // is deferred to the next main actor turn.
            awaitingReplyTo = id
            hasLocalRow = false
            firstReply = nil
            let distance = contentSize.height + adjustedContentInset.bottom - bounds.maxY
            following = following || distance <= KotoStreamScrollFollowState().pinThreshold
            incoming[.message(id)] = following ? .rise : .preview
            if isScrollAnimating { stopScrollingAndZooming() }
        }
        let insets = UIEdgeInsets(top: next.insets.top, left: 0, bottom: next.insets.bottom, right: 0)
        // UIKit clamps synchronously when a multiline editor or the keyboard
        // collapses. Keep only the missing extent until real rows have measured.
        if awaitingReplyTo != nil && !following {
            let minimum = contentOffset.y + bounds.height - insets.bottom
            if contentSize.height < minimum { contentSize.height = minimum }
        }
        if contentInset != insets {
            contentInset = insets
            verticalScrollIndicatorInsets = insets
        }
        keyboardDismissMode = .interactive
        alwaysBounceVertical = true
        if let old = source, old.bottomToken != next.bottomToken {
            stopScrollingAndZooming()
            jumpToEnd = true
            if !flying.isEmpty {
                revealFlyingRows()
                needsRebuild = true
            }
        }
        let previous = source
        source = next
        accessibilityCustomActions = next.receiptActions.map { actions in
            let pending = next.entries.filter { actions($0) != nil }
            return pending.enumerated().flatMap { index, entry -> [UIAccessibilityCustomAction] in
                let id = entry.id
                let preview = String((next.webRow(entry)?.text ?? "").prefix(18))
                let suffix = pending.count > 1 ? "，第 \(index + 1) 条消息，\(preview)" : ""
                return [
                    UIAccessibilityCustomAction(name: "核对发送结果" + suffix) { [weak self] _ in
                        guard let current = self?.receiptActions(for: id) else { return false }
                        current.check()
                        return true
                    },
                    UIAccessibilityCustomAction(name: "退回编辑" + suffix) { [weak self] _ in
                        guard let current = self?.receiptActions(for: id) else { return false }
                        current.requestEdit()
                        return true
                    }
                ]
            }
        }
        reader.media = next.media
        reader.assistantHTML = next.assistantHTML
        if textSize != size {
            textSize = size
            columnWidth = 0
        }
        let contextChanged = previous?.rowContext != next.rowContext
        if contextChanged || previous?.entries != next.entries {
            let oldEntries = previous?.entries ?? []
            updateWaiting(next.entries.reversed().lazy.compactMap { next.webRow($0) }.first?.isWaiting == true)
            if let id = awaitingReplyTo {
                // A snapshot can replace a local Mind entry with its server ID.
                let sent = next.entries.lastIndex(where: { $0.id == id }) ??
                    (hasLocalRow ? next.entries.lastIndex(where: { next.webRow($0)?.user == true }) : nil)
                if let sent {
                    hasLocalRow = true
                    let user = next.entries[sent]
                    if next.isRejected(user) {
                        awaitingReplyTo = nil
                        firstReply = nil
                        revealFlyingRows()
                        following = false
                    } else if let reply = next.entries.suffix(from: sent + 1).lazy
                        .compactMap({ next.webRow($0) }).first(where: { $0.hasReplyBody }),
                        firstReply != .message(reply.id) {
                        if reply.mode == .assistant && firstReply == nil { incoming[.message(reply.id)] = .rise }
                        firstReply = .message(reply.id)
                    }
                }
            }
            if next.pagedHistory && !next.entries.isEmpty {
                if oldEntries.isEmpty {
                    // Only mask initial mount or bulk history hydration; live first sends
                    // on an already-open empty session measure smoothly without alpha-0 blink.
                    if previous == nil || (awaitingReplyTo == nil && (next.onInitialPaint != nil || next.entries.count > 2)) {
                        beginPage(anchor: nil)
                    }
                } else if let anchor = oldEntries.first?.id, next.entries.first?.id != anchor,
                          next.entries.contains(where: { $0.id == anchor }) {
                    beginPage(anchor: anchor)
                }
            }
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
                if mounted[key] != nil || webRows[key] != nil {
                    configure(key, at: i + 1)
                } else {
                    heights[key] = nil
                }
            }
            // Carry over the previous tail row's measured height when a transient tail
            // (e.g. pending coding turn or Mind 3-dot waiting row) is swapped in place
            // for the real turn/reply row so scroll offset stays stationary during measurement.
            if let oldLast = oldEntries.last, let newLast = next.entries.last,
               oldLast.id != newLast.id,
               !valid.contains(.message(oldLast.id)),
               indices[newLast.id] == nil,
               let prevHeight = heights[.message(oldLast.id)] ?? fallbackHeights[.message(oldLast.id)] {
                fallbackHeights[.message(newLast.id)] = prevHeight
            }
            for key in mounted.keys where !valid.contains(key) { unmount(key) }
            webRows = webRows.filter { valid.contains($0.key) }
            bodyHeights = bodyHeights.filter { valid.contains($0.key) }
            heights = heights.filter { valid.contains($0.key) }
            fallbackHeights = fallbackHeights.filter { valid.contains($0.key) && heights[$0.key] == nil }
            needsRebuild = true
        }
        for key in [Row.header, .footer] where mounted[key] != nil {
            configure(key, at: 0)
        }
        setNeedsLayout()
    }

    private func unmount(_ key: Row) {
        webRows[key] = nil
        bodyHeights[key] = nil
        footerHeights[key] = nil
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
        case .message:
            let entry = source.entries[index - 1]
            var row = source.webRow(entry)
            if let reading = source.reading { row?.initialFolds = reading.folds[entry.id] ?? [:] }
            webRows[key] = row
            if webRows[key] != nil && !source.hasNativeFooter(entry) {
                mounted.removeValue(forKey: key)?.removeFromSuperview()
                footerHeights[key] = nil
                measure(key)
                return
            }
            if webRows[key] == nil { bodyHeights[key] = nil }
            content = source.row(index - 1, markdown)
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
                    self.footerHeights[key] = ceil(height)
                    self.measure(key)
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
        finishPage()
        updateWaiting(false)
        reader.detach()
        source = nil
    }

    private func measure(_ key: Row) {
        if webRows[key] != nil && bodyHeights[key] == nil { return }
        let height = (bodyHeights[key] ?? 0) + (footerHeights[key] ?? 0)
        guard height != (pending[key] ?? heights[key]) else { return }
        pending[key] = height
        setNeedsLayout()
    }

    // Resolve against the live row again at activation. A receipt may arrive while the menu is open.
    private func receiptActions(for id: String) -> ReceiptActions? {
        guard let source, let entry = source.entries.first(where: { $0.id == id }) else { return nil }
        return source.receiptActions?(entry)
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        let index = timeline.index(at: location.y)
        guard !selecting, let source, let actions = source.receiptActions,
              rows.indices.contains(index), case .message(let id) = rows[index],
              let height = bodyHeights[.message(id)], location.y < timeline.tops[index] + height,
              source.entries.indices.contains(index - 1), source.entries[index - 1].id == id,
              actions(source.entries[index - 1]) != nil else { return nil }
        return UIContextMenuConfiguration(identifier: id as NSString, previewProvider: nil) { [weak self] _ in
            guard self?.receiptActions(for: id) != nil else { return nil }
            return UIMenu(children: [
                UIAction(title: "核对发送结果") { [weak self] _ in self?.receiptActions(for: id)?.check() },
                UIAction(title: "退回编辑") { [weak self] _ in self?.receiptActions(for: id)?.requestEdit() }
            ])
        }
    }

    private func revealFlyingRows() {
        for case .message(let id) in flying { source?.flights?.dismiss(id) }
        flying.removeAll()
    }

    private func handle(_ action: String, _ value: Any) {
        guard let source else { return }
        switch action {
        case "replyVisible":
            guard let id = value as? String, awaitingReplyTo == id else { return }
            awaitingReplyTo = nil
            firstReply = nil
            revealFlyingRows()
            needsRebuild = true
            setNeedsLayout()
        case "height":
            guard let data = value as? [String: Any], let id = data["id"] as? String,
                  let height = data["height"] as? Double, height.isFinite, height > 0,
                  webRows[.message(id)] != nil else { return }
            bodyHeights[.message(id)] = height
            measure(.message(id))
        case "folds":
            if let data = value as? [String: Any], let id = data["id"] as? String,
               let folds = data["values"] as? [String: Bool], webRows[.message(id)] != nil {
                source.reading?.folds[id] = folds
            }
        case "toggle":
            if let id = value as? String { disclosureRow = .message(id) }
        case "selection":
            selecting = value as? Bool == true
            setNeedsLayout()
        case "review": source.openReview?()
        case "attachment":
            guard let request = value as? [String: String], let row = request["row"], let id = request["id"],
                  webRows[.message(row)]?.attachments.contains(where: { $0.id == id }) == true,
                  let entry = source.entries.first(where: { $0.id == row }) else { return }
            source.openAttachment?(entry, id)
        case "file":
            if !source.cwd.isEmpty, let path = value as? String,
               let location = KotoSessionFileLocation(readerLink: path, cwd: source.cwd),
               let target = location.previewURL { source.openURL(target) }
        case "link":
            if let string = value as? String, let url = URL(string: string),
               ["https", "http", "koto"].contains(url.scheme?.lowercased() ?? "") { source.openURL(url) }
        default: break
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
        if pageAnchor != nil {
            following = false
        } else if endBeforeLayout <= -inset.top && awaitingReplyTo == nil {
            following = true
        } else if !rows.isEmpty && (isDragging || isDecelerating || abs(previousEnd - endBeforeLayout) < 0.5) {
            if movement < -0.5 && contentOffset.y < previousEnd - 1 { following = false }
            if movement > 0 && contentOffset.y >= previousEnd - 1 { following = true }
        }
        if !flying.isEmpty && (isDragging || abs(movement) > 0.5) {
            revealFlyingRows()
            needsRebuild = true
        }
        if abs(movement) > 0.5 {
            let target = min(3 * viewport, viewport + abs(movement) * 16) * (movement < 0 ? -1 : 1)
            // Grow the lead gradually rather than mounting three screens on a single flick.
            buffer = min(buffer + 180, max(buffer - 180, target))
        }
        let restore = rows.isEmpty && !source.entries.isEmpty ? source.reading?.offset : nil
        let width = bounds.width - 2 * source.horizontalInset
        if columnWidth != width {
            columnWidth = width
            for key in mounted.keys { unmount(key) }
            webRows.removeAll()
            bodyHeights.removeAll()
            footerHeights.removeAll()
            heights.removeAll()
            fallbackHeights.removeAll()
            needsRebuild = true
        }
        if restore != nil, let reading = source.reading {
            following = false
            heights = reading.heights
        }
        var correction: CGFloat = 0
        let changed = needsRebuild || !pending.isEmpty
        if changed {
            paintGeneration += 1
            awaitingPaint = false
            // Keep the disclosure header
            // stationary even when the old transcript fit entirely on screen.
            if let key = disclosureRow, pending[key] != nil {
                following = false
                disclosureRow = nil
            }
            heights.merge(pending) { _, new in new }
            for key in pending.keys { fallbackHeights[key] = nil }
            pending.removeAll(keepingCapacity: true)
            let oldOffset = contentOffset.y
            let entriesById: [String: Item]? = source.spacingBetween == nil ? nil : Dictionary(
                source.entries.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }
            )
            let customSpacing: ((Row, Row) -> CGFloat?)? = source.spacingBetween.map { resolver in
                { prevRow, nextRow in
                    guard case .message(let prevId) = prevRow,
                          case .message(let nextId) = nextRow,
                          let prevItem = entriesById?[prevId],
                          let nextItem = entriesById?[nextId] else { return nil }
                    return resolver(prevItem, nextItem)
                }
            }
            let liveDefaultHeight: CGFloat = (source.pagedHistory && revealTask == nil) ? 0 : 180
            correction = timeline.update(
                messageIDs: needsRebuild ? source.entries.map(\.id) : nil,
                heights: heights, readingLine: oldOffset + inset.top, spacing: source.spacing, anchorID: pageAnchor,
                spacingBetween: customSpacing,
                defaultHeight: liveDefaultHeight,
                fallbackHeights: fallbackHeights
            )
            needsRebuild = false
            if let report = source.onContentHeight {
                let height = ceil(timeline.height)
                DispatchQueue.main.async { report(height) }
            }
            let minimum = following || awaitingReplyTo == nil ? 0 : oldOffset + bounds.height - inset.bottom
            contentSize = CGSize(width: bounds.width, height: max(timeline.height, minimum))
            correction += oldOffset - contentOffset.y
        }
        if contentSize.height > timeline.height {
            let minimum = following || awaitingReplyTo == nil ? 0 : contentOffset.y + bounds.height - inset.bottom
            let required = max(timeline.height, minimum)
            if required != contentSize.height { contentSize.height = required }
        }
        let end = max(-inset.top, contentSize.height - bounds.height + inset.bottom)
        if jumpToEnd {
            following = true
            jumpToEnd = false
        }
        if following && !selecting && !isDragging && !isDecelerating && !isScrollAnimating {
            if abs(contentOffset.y - end) > 0.1 {
                let animate = awaitingReplyTo != nil && !UIAccessibility.isReduceMotionEnabled
                setContentOffset(CGPoint(x: 0, y: end), animated: animate)
            }
        } else if let restore {
            bounds.origin.y = min(end, max(-inset.top, restore - inset.top))
        } else if correction != 0 {
            bounds.origin.y = min(end, max(-inset.top, contentOffset.y + correction))
        }
        if let reading = source.reading, !source.entries.isEmpty {
            reading.offset = following ? nil : contentOffset.y + inset.top
            if changed { reading.heights = fallbackHeights.merging(heights) { _, new in new } }
        }
        lastOffset = contentOffset.y
        previousEnd = end
        let offscreen = end - contentOffset.y > 1
        if !offscreen && !flying.isEmpty && source.flights?.active.isEmpty == true {
            revealFlyingRows()
            needsRebuild = true
        }
        let pendingButton = waitingDelay != nil && !waitingReady && bottomButton != true
        let show = !following && offscreen && !pendingButton
        let dots = show && waitingReady
        reader.hideWaiting(waitingDelay != nil && (show || !waitingReady))
        if bottomButton != show || source.controls.showsWaitingDots != dots {
            bottomButton = show
            DispatchQueue.main.async { [weak self] in
                guard let self, self.bottomButton == show, let controls = self.source?.controls else { return }
                controls.showsWaitingDots = show && self.waitingReady
                controls.showsBottomButton = show
            }
        }
        if source.pagedHistory {
            reader.updateImageWindow(top: contentOffset.y + inset.top, height: viewport)
        }
        // A loaded history page stays mounted. Scrolling alone must not start
        // another WebKit layout or a fresh round of estimated heights.
        if !source.pagedHistory || changed || reader.view.bounds.height < viewport ||
            lastReaderStyle != traitCollection.userInterfaceStyle {
            lastReaderStyle = traitCollection.userInterfaceStyle
            updateVisibleRows(top: contentOffset.y + inset.top, viewport: viewport)
        }
        for anchor in anchors.allObjects { anchor.update(in: self) }
        // A loaded page is not necessarily visible. Report only after layout
        // has reached the bottom and use the exact completion from that page.
        let measured = webRows.keys.allSatisfy { bodyHeights[$0] != nil && heights[$0] != nil }
        if revealTask != nil {
            pageCover?.frame = bounds
            if let pageCover { bringSubviewToFront(pageCover) }
            if measured && pending.isEmpty && !awaitingPaint {
                awaitingPaint = true
                let generation = paintGeneration
                let geometry = bounds
                let margins = adjustedContentInset
                reader.view.callAsyncJavaScript(
                    """
                    await document.fonts.ready;
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    """,
                    arguments: [:], in: nil, in: .page
                ) { [weak self] _ in
                    guard let self, self.paintGeneration == generation else { return }
                    guard self.pending.isEmpty, self.bounds == geometry, self.adjustedContentInset == margins else {
                        self.awaitingPaint = false
                        self.setNeedsLayout()
                        return
                    }
                    self.finishPage()
                    self.source?.onInitialPaint?()
                }
            }
        }
        let displayed = revealTask == nil && measured && end - contentOffset.y <= 1 && !isDragging && !isDecelerating ? source.readTarget : nil
        if source.controls.displayedReply != displayed {
            DispatchQueue.main.async { [weak self] in
                guard let self, let source = self.source, self.window != nil else { return }
                let bottom = max(-self.adjustedContentInset.top, self.contentSize.height - self.bounds.height + self.adjustedContentInset.bottom)
                source.controls.displayedReply = self.revealTask == nil && self.webRows.keys.allSatisfy { self.heights[$0] != nil } && bottom - self.contentOffset.y <= 1 && !self.isDragging && !self.isDecelerating
                    ? source.readTarget : nil
            }
        }
    }

    private func updateVisibleRows(top: CGFloat, viewport: CGFloat) {
        let width = columnWidth
        let first = source?.pagedHistory == true ? 0 : timeline.index(at: top - max(1.5 * viewport, -buffer))
        let last = source?.pagedHistory == true ? rows.count - 1 : timeline.index(at: top + viewport + max(viewport, buffer))
        let origin = timeline.tops[first]
        var placements: [ReaderPage.Placement] = []
        let visible = Set(rows[first...last])
        for key in mounted.keys where !visible.contains(key) { unmount(key) }
        for key in webRows.keys where !visible.contains(key) { unmount(key) }
        let hideUnmeasuredLiveRows = source?.pagedHistory == true && revealTask == nil
        for i in first...last {
            let key = rows[i]
            if mounted[key] == nil && webRows[key] == nil { configure(key, at: i) }
            if let row = webRows[key] {
                if let entrance = incoming[key], heights[key] != nil {
                    incoming[key] = nil
                    if entrance == .rise {
                        rising.insert(key)
                        Task { [weak self] in
                            try? await Task.sleep(for: .milliseconds(230))
                            self?.rising.remove(key)
                        }
                    } else {
                        flying.insert(key)
                        Task { [weak self] in
                            guard self?.flying.contains(key) == true else { return }
                            self?.source?.flights?.play(row)
                            try? await Task.sleep(for: .milliseconds(360))
                            if self?.awaitingReplyTo == nil { self?.flying.remove(key) }
                            self?.needsRebuild = true
                            self?.setNeedsLayout()
                        }
                    }
                }
                let isHidden = flying.contains(key) || hideUnmeasuredLiveRows && heights[key] == nil && (incoming[key] != nil || fallbackHeights[key] == nil)
                placements.append(.init(row: row, top: timeline.tops[i] - origin, hidden: isHidden,
                                        rise: rising.contains(key), replyTo: key == firstReply && !isHidden ? awaitingReplyTo : nil))
            }
            mounted[key]?.frame = CGRect(
                x: (bounds.width - width) / 2, y: timeline.tops[i] + (bodyHeights[key] ?? 0),
                width: width, height: max(1, footerHeights[key] ?? 1)
            )
        }
        // Keep WKWebView frame height quantized in 512pt buckets so routine sends,
        // working-state swaps, and streaming deltas do not resize WKWebView's viewport
        // and trigger full-screen tile re-compositing flashes on iOS.
        let lastKey = rows[last]
        let lastHeight = heights[lastKey] ?? fallbackHeights[lastKey] ?? 0
        let neededHeight = max(viewport, timeline.tops[last] - origin + max(lastHeight, 240))
        let bucket: CGFloat = 512
        let targetX = (bounds.width - width) / 2
        let currentFrame = reader.view.frame
        let targetHeight: CGFloat
        if currentFrame.width == width,
           currentFrame.origin.y == origin,
           currentFrame.height >= neededHeight,
           currentFrame.height <= neededHeight + bucket * 2 {
            targetHeight = currentFrame.height
        } else {
            targetHeight = ceil(neededHeight / bucket) * bucket
        }
        let targetFrame = CGRect(x: targetX, y: origin, width: width, height: targetHeight)
        if currentFrame != targetFrame {
            reader.view.frame = targetFrame
        }
        reader.update(placements, dark: traitCollection.userInterfaceStyle == .dark,
                      scale: UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize / 17)
    }
}


struct ReaderRow: Encodable, Equatable {
    enum Mode: String, Codable { case coding, assistant, preview }
    enum Waiting: String, Codable { case working }

    struct Item: Encodable, Equatable {
        enum Kind: String, Codable { case markdown, thinking, tool, approval, askQuestion, compaction, plan }
        enum Status: String, Codable { case skipped, aborted, running, done, error }

        let id: String
        let kind: Kind
        var title: String?
        var text: String?
        var prose: Bool?
        var tool: KotoToolCallSummary?
        var status: Status?
        struct ImageRef: Encodable, Equatable {
            let id: String
            let name: String
            let offsets: [Int]
            let width: Int?
            let ratio: Double?
            let version: String
            let expired: Bool
        }
        var images: [ImageRef]?
        var beforeTokens: Int?
        var afterTokens: Int?
        var errorMessage: String?

        init(id: String, kind: Kind, text: String? = nil, tool: KotoToolCallSummary? = nil) {
            self.id = id
            self.kind = kind
            self.text = text
            self.tool = tool
        }

        init(_ step: KotoADEStepItem) {
            switch step {
            case .thinking(let id, let text, _): self.init(id: id, kind: .thinking, text: text)
            case .toolCall(let id, let summary): self.init(id: id, kind: .tool, tool: summary)
            }
        }
    }

    let id: String
    let mode: Mode
    var items: [Item] = []
    var initialFolds: [String: Bool]?
    var text: String?
    var user = false
    var steered: Bool? = nil
    var running = false
    var stopping: Bool? = nil
    var reconnecting: Bool? = nil
    var startingLabel: String? = nil
    var pendingApprovalTitle: String? = nil
    var pendingQuestionTitle: String? = nil
    var waiting: Waiting? = nil
    var contPrev: Bool? = nil
    var contNext: Bool? = nil
    var stopped: Bool? = nil
    var errorMessage: String? = nil
    var timestamp: Double?
    var footerMarkdown: String?
    var skills: [String] = []
    struct Attachment: Encodable, Equatable {
        let id: String
        let name: String
        let kind: String
    }
    var attachments: [Attachment] = []
    var htmlSnapshot: KotoHtmlSnapshotReference?

    var isWaiting: Bool {
        if mode == .assistant { return waiting != nil }
        guard running, stopping != true, pendingApprovalTitle == nil, pendingQuestionTitle == nil else { return false }
        return items.last?.kind != .markdown || items.last?.text?.contains(where: { !$0.isWhitespace }) != true
    }

    var hasReplyBody: Bool {
        guard !user else { return false }
        if mode == .assistant { return text?.contains(where: { !$0.isWhitespace }) == true }
        return items.contains { $0.kind == .markdown && $0.text?.contains(where: { !$0.isWhitespace }) == true }
    }

    static func mindUser(id: String, text: String, timestamp: Double?) -> Self {
        var row = Self(id: id, mode: .assistant, text: text, user: true, timestamp: timestamp)
        // Hermes adds a metadata trailer for historical uploads. Never expose its storage paths.
        if let start = text.range(of: "\n\n[Koto Attachments]\n", options: .backwards) {
            let lines = text[start.upperBound...].split(separator: "\n")
            let files = lines.compactMap { line -> Attachment? in
                guard let match = line.wholeMatch(of: /^- \[Koto Attachment\] id=([A-Za-z0-9_-]{1,128}) name=(.+) mime=(\S+) bytes=\d+ path=.+$/) else { return nil }
                return Attachment(id: String(match.1), name: String(match.2), kind: match.3.hasPrefix("image/") ? "image" : "file")
            }
            if !files.isEmpty && files.count == lines.count {
                row.text = String(text[..<start.lowerBound])
                row.attachments = files
            }
        }
        for part in KotoMindReferenceParser.inlineContent(row.text ?? "") {
            if case .attachment(let id, let label) = part, !row.attachments.contains(where: { $0.id == id }) {
                row.attachments.append(Attachment(id: id, name: label, kind: "file"))
            }
        }
        return row
    }

    static func coding(_ turn: KotoADEAssistantTurn) -> Self {
        var row = Self(id: turn.id, mode: .coding, running: turn.isRunning,
                       timestamp: turn.completedAt.map { $0.timeIntervalSince1970 * 1000 })
        for work in turn.workGroup?.items ?? turn.unwrappedWorkItems {
            switch work {
            case .stepGroup(_, let steps, _): row.items += steps.map(Item.init)
            case .singleStep(let step): row.items.append(Item(step))
            case .standaloneTool(let id, let summary):
                row.items.append(Item(id: id, kind: .tool, tool: summary))
            case .planUpdate(let id, let payload):
                var item = Item(
                    id: id,
                    kind: .plan,
                    text: KotoSessionPlanPresentation.timelineDetail(for: payload)
                )
                item.title = KotoSessionPlanPresentation.timelineTitle(for: payload)
                if KotoSessionPlanPresentation.isProseOnly(payload) {
                    item.prose = true
                }
                row.items.append(item)
            case .contextCompaction(let id, let payload):
                var item = Item(id: id, kind: .compaction)
                switch payload.status {
                case .running: item.status = .running
                case .failed: item.status = .error
                case .interrupted: item.status = .aborted
                case .completed, .unknown: item.status = .done
                }
                item.beforeTokens = payload.beforeTokens
                item.afterTokens = payload.afterTokens
                item.errorMessage = payload.errorMessage
                row.items.append(item)
            case .requestHistory(let request):
                var item = Item(id: work.id, kind: request.kind == .permission ? .approval : .askQuestion,
                                text: [request.title, request.message].compactMap { $0 }.joined(separator: "\n"))
                if request.status == .cancelled { item.status = .aborted }
                else if request.decision == .decline { item.status = .skipped }
                row.items.append(item)
            case .intermediateMarkdown(let id, let text):
                row.items.append(Item(id: id, kind: .markdown, text: text))
            }
        }
        for (id, text) in zip(turn.markdownIDs, turn.markdownSegments) {
            row.items.append(Item(id: id, kind: .markdown, text: text))
        }
        for i in row.items.indices where row.items[i].kind == .markdown {
            guard let images = turn.replyImages[row.items[i].id] else { continue }
            row.items[i].images = images.map { ref in
                let file = ref.file
                let rotated = (file.imageOrientation ?? 1) >= 5
                let width = rotated ? file.pixelHeight : file.pixelWidth
                let height = rotated ? file.pixelWidth : file.pixelHeight
                let ratio = width.flatMap { w in height.map { h in Double(w) / Double(max(1, h)) } }
                return .init(id: file.attachmentId, name: file.filename, offsets: ref.offsets,
                             width: width, ratio: ratio, version: file.sha256, expired: file.status == .expired)
            }
            row.attachments += images.map { .init(id: $0.file.attachmentId, name: $0.file.filename, kind: "image") }
        }
        return row
    }
}

// One offline page per conversation. UIKit owns the reading position and native
// cards. Only rows in the existing layout window cross the WebKit boundary.
@MainActor
final class ReaderPage: NSObject, WKNavigationDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    // Only a fresh, empty document can be handed off. Never reuse conversation data.
    private static var prepared: ReaderPage?

    static func prepare() {
        if prepared == nil { prepared = ReaderPage() }
    }

    static func discardPrepared() {
        prepared?.detach()
        prepared = nil
    }

    static func takePrepared() -> ReaderPage {
        defer { prepared = nil }
        return prepared ?? ReaderPage()
    }

    struct Placement: Encodable, Equatable {
        let row: ReaderRow
        let top: CGFloat
        var hidden: Bool = false
        var rise: Bool = false
        var replyTo: String?
    }

    let view: WKWebView
    private var loaded = false
    private var waitingHidden = false

    func hideWaiting(_ hidden: Bool) {
        guard hidden != waitingHidden else { return }
        waitingHidden = hidden
        if loaded { applyWaitingVisibility() }
    }

    private func applyWaitingVisibility() {
        view.callAsyncJavaScript("document.documentElement.classList.toggle('readerHideWaiting', hidden)",
                                 arguments: ["hidden": waitingHidden], in: nil, in: .page, completionHandler: nil)
    }
    private var placements: [Placement] = []
    private var displayed: [String: ReaderRow] = [:]
    private var hasReplyImages = false
    private var imageWindow = CGRect.null

    func updateImageWindow(top: CGFloat, height: CGFloat) {
        let visible = CGRect(x: 0, y: top, width: 1, height: height)
        guard !imageWindow.contains(visible) else { return }
        imageWindow = visible.insetBy(dx: 0, dy: -256)
        sendImageWindow()
    }

    private func sendImageWindow() {
        guard loaded, hasReplyImages, !imageWindow.isNull else { return }
        view.callAsyncJavaScript("window.setImageWindow(top, bottom)",
                                 arguments: ["top": imageWindow.minY - 256, "bottom": imageWindow.maxY + 256],
                                 in: nil, in: .page, completionHandler: nil)
    }
    private var theme = ""
    private var scale: CGFloat = 1
    var media: ReaderMedia?
    var event: ((String, Any) -> Void)?
    var loadReplyImage: (@MainActor (String, String) async -> String?)?

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        view.navigationDelegate = self
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        config.userContentController.add(self, name: "reader")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "replyImage")
        load()
    }

    var assistantHTML: ReaderMedia?
    private let htmlSlots = HTMLSlots()
    private let players = ReaderPlayers()
    private var imageTasks: [String: Task<Void, Never>] = [:]
    private func cancelImages() {
        players.clear()
        htmlSlots.clear()
        for task in imageTasks.values { task.cancel() }
        imageTasks.removeAll()
    }

    func detach() {
        cancelImages()
        view.configuration.userContentController.removeScriptMessageHandler(forName: "reader")
        view.configuration.userContentController.removeScriptMessageHandler(forName: "replyImage", contentWorld: .page)
        media = nil
        assistantHTML = nil
        loadReplyImage = nil
        event = nil
    }

    private func load() {
        guard let dir = KotoReaderBundle.directoryURL else { return }
        cancelImages()
        loaded = false
        displayed.removeAll()
        for i in placements.indices { placements[i].rise = false }
        view.loadFileURL(dir.appendingPathComponent("reader.html"), allowingReadAccessTo: dir)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        applyWaitingVisibility()
        render()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url?.isFileURL == true && action.request.url?.lastPathComponent == "reader.html" ? .allow : .cancel
    }

    func update(_ next: [Placement], dark: Bool, scale: CGFloat) {
        let appearance = dark ? "dark" : "light"
        guard next != placements || appearance != theme || scale != self.scale else { return }
        hasReplyImages = next.contains { placement in
            placement.row.attachments.contains { $0.kind == "image" }
                || placement.row.text?.contains("![") == true
                || placement.row.items.contains { $0.images?.isEmpty == false || $0.text?.contains("![") == true }
        }
        placements = next
        theme = appearance
        self.scale = scale
        render()
    }

    private func render() {
        // Repositioning and streaming must not resend earlier message bodies.
        struct Patch: Encodable {
            let id: String
            let top: CGFloat
            let hidden: Bool?
            let rise: Bool?
            let replyTo: String?
            let row: ReaderRow?
        }
        guard loaded else { return }
        let patches = placements.map { placement in
            let row = placement.row
            return Patch(
                id: row.id,
                top: placement.top,
                hidden: placement.hidden ? true : nil,
                rise: placement.rise ? true : nil,
                replyTo: placement.replyTo,
                row: displayed[row.id] == row ? nil : row
            )
        }
        guard let bytes = try? JSONEncoder().encode(patches),
              let rows = try? JSONSerialization.jsonObject(with: bytes) else { return }
        displayed = Dictionary(placements.map { ($0.row.id, $0.row) }, uniquingKeysWith: { _, last in last })
        sendImageWindow()
        view.callAsyncJavaScript("window.renderRows(rows, theme, scale)",
                                 arguments: ["rows": rows, "theme": theme, "scale": scale],
                                 in: nil, in: .page, completionHandler: nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let request = message.body as? [String: String] else { return replyHandler(nil, nil) }
        if let key = request["cancel"] {
            imageTasks.removeValue(forKey: key)?.cancel()
            return replyHandler(nil, nil)
        }
        guard let key = request["request"], imageTasks[key] == nil,
              let row = request["row"], let owner = displayed[row] else { return replyHandler(nil, nil) }
        let load: @MainActor () async -> String?
        if let id = request["id"], owner.attachments.contains(where: { $0.kind == "image" && $0.id == id }),
           let loadReplyImage {
            load = { await loadReplyImage(row, id) }
        } else if let src = request["src"], !src.isEmpty, src.utf8.count <= 12288,
                  ([owner.text] + owner.items.map(\.text)).compactMap({ $0 }).contains(where: {
                      $0.contains(src) || $0.contains(src.removingPercentEncoding ?? src)
                  }) {
            let media = media ?? assistantHTML
            load = { await ReaderMedia.image(src, owner: media) }
        } else { return replyHandler(nil, nil) }
        imageTasks[key] = Task { [weak self] in
            let result = await load()
            if !Task.isCancelled { self?.imageTasks[key] = nil }
            replyHandler(Task.isCancelled ? nil : result, nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let data = message.body as? [String: Any],
              let action = data["action"] as? String, let value = data["value"] else { return }
        if action == "htmlSlot", let fields = value as? [String: Any],
           let key = fields["row"] as? String, let row = displayed[key] {
            htmlSlots.place(fields, row: row, page: self)
            return
        }
        if action == "releaseHTML", let fields = value as? [String: Any], let id = fields["id"] as? String {
            htmlSlots.remove(id)
            return
        }
        if action == "htmlCode", let fields = value as? [String: Any],
           let row = fields["row"] as? String, let owner = displayed[row] {
            openHTMLCode(fields, owner: owner)
            return
        }
        if action == "player", let fields = value as? [String: Any],
           let key = fields["row"] as? String, let row = displayed[key] {
            players.place(fields, row: row, in: view, owner: media ?? assistantHTML)
            return
        }
        if action == "releasePlayer", let key = value as? String {
            players.remove(key)
            return
        }
        if action == "link", let source = value as? String, let url = URL(string: source),
           KotoDevService.isLoopback(url) {
            DevServicePreview.present(url, owner: media, from: view)
            return
        }
        if action == "link", let source = value as? String, let url = URL(string: source),
           ["https", "http"].contains(url.scheme?.lowercased() ?? ""), let kind = KotoMediaKind(source: source) {
            players.present(source, kind: kind, in: view, owner: media)
            return
        }
        if action == "file", media == nil, let source = value as? String, let kind = KotoMediaKind(source: source) {
            players.present(source, kind: kind, in: view, owner: assistantHTML)
            return
        }
        if action == "zoom", let fields = value as? [String: String], let src = fields["src"],
           let comma = src.firstIndex(of: ","), src.hasPrefix("data:image/"), src.utf8.count < 32 * 1024 * 1024,
           let data = Data(base64Encoded: String(src[src.index(after: comma)...])) {
            Task { [weak self] in
                guard let image = await scaledImage(data, maxPixel: 4096), let view = self?.view, view.window != nil else { return }
                var responder: UIResponder? = view
                while let current = responder, !(current is UIViewController) { responder = current.next }
                guard let presenter = responder as? UIViewController, presenter.presentedViewController == nil else { return }
                let sheet = UIHostingController(rootView: ReaderPhoto(image: image, title: fields["title"] ?? "图片"))
                sheet.modalPresentationStyle = .fullScreen
                presenter.present(sheet, animated: true)
            }
            return
        }
        if action == "copy", let text = value as? String { UIPasteboard.general.string = text }
        else { event?(action, value) }
    }
}

struct ReaderPreview: UIViewRepresentable {
    @Environment(\.openURL) private var openURL
    let text: String
    let cwd: String
    let media: ReaderMedia
    var running = false
    var measured: ((CGFloat) -> Void)? = nil
    let navigate: (KotoSessionFileLocation) -> Void

    func makeCoordinator() -> ReaderPage { ReaderPage() }
    func makeUIView(context: Context) -> WKWebView {
        let view = context.coordinator.view
        view.scrollView.isScrollEnabled = measured == nil
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.media = media
        context.coordinator.event = { action, value in
            if action == "height", let data = value as? [String: Any], let height = data["height"] as? Double {
                measured?(height)
                return
            }
            guard let string = value as? String, let url = URL(string: string) else { return }
            if action == "file", let location = KotoSessionFileLocation(readerLink: string, cwd: cwd, document: media.document) {
                navigate(location)
            } else if action == "link", ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                openURL(url)
            }
        }
        context.coordinator.update([.init(row: ReaderRow(id: media.document ?? "preview", mode: .preview, text: text, running: running), top: 0)],
                                   dark: context.environment.colorScheme == .dark,
                                   scale: UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection).pointSize / 17)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: ReaderPage) { coordinator.detach() }
}

struct MessageGallery<Content: View>: View {
    let ids: [String]
    @State private var selected: String
    let content: (String) -> Content

    init(selected: String, ids: [String], @ViewBuilder content: @escaping (String) -> Content) {
        _selected = State(initialValue: selected)
        self.ids = ids
        self.content = content
    }

    var body: some View {
        if ids.count > 1 {
            TabView(selection: $selected) {
                ForEach(ids, id: \.self) { id in content(id).tag(id) }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .safeAreaInset(edge: .bottom) {
                if let index = ids.firstIndex(of: selected) {
                    Text("\(index + 1) / \(ids.count)").monospacedDigit().padding()
                }
            }
        } else {
            content(selected)
        }
    }
}

func messageGalleryIDs(selected: String, text: String, images: [String]) -> [String] {
    let inline = KotoMindReferenceParser.inlineContent(text).compactMap { part -> String? in
        if case .attachment(let id, _) = part { return id }
        return nil
    }
    return AttachmentPreview.gallery(selected: selected, imageIDs: images, inlineIDs: inline)
}

// MARK: - Shared Delivery Recovery Helpers (Coding & Mind)

struct KotoIOSCodingDeliveryFooter: View {
    let message: String
    let canRetry: Bool
    let onRetry: () -> Void
    let onEditFailed: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Text(message)
                .font(.caption)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .multilineTextAlignment(.trailing)
            HStack(spacing: 12) {
                if canRetry {
                    Button("重试", action: onRetry)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
                Button("退回编辑", action: onEditFailed)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }.controlSize(.large)
        }
    }
}

extension View {
    func kotoConfirmReturnUnknownAlert(
        isPresented: Binding<Bool>,
        onConfirm: @escaping () -> Void
    ) -> some View {
        alert("确认退回编辑？", isPresented: isPresented) {
            Button("取消", role: .cancel) {}
            Button("确认退回编辑", role: .destructive, action: onConfirm)
        } message: {
            Text("如果原消息已在后台执行，再次发送可能导致重复执行。")
        }
    }
}

@MainActor
struct ReaderMedia {
    let store: KotoStore
    let sessionID: String
    var document: String? = nil

    var assistant = false

    func reader(_ source: String) async throws -> KotoMediaReader {
        if assistant { return try await store.assistantMedia(source, sessionID: sessionID) }
        return try await store.readerMedia(source, sessionID: sessionID, document: document)
    }

    func imageData(_ source: String) async throws -> Data {
        if !assistant { return try await store.readerImageData(source, sessionID: sessionID, document: document) }
        let media = try await reader(source)
        let size = await media.size
        guard size <= 16 * 1024 * 1024 else { throw KotoSessionFileFailure.tooLarge }
        return try await media.read(offset: 0, count: size)
    }

    static func image(_ source: String, owner: ReaderMedia?) async -> String? {
        let bytes: Data?
        if let url = URL(string: source), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            bytes = try? await KotoReaderNetwork.download(url)
        } else if let owner {
            bytes = try? await owner.imageData(source)
        } else {
            return nil
        }
        guard !Task.isCancelled, let bytes, let decoded = await scaledImage(bytes, maxPixel: 2048),
              !Task.isCancelled else { return nil }
        return await Task.detached(priority: .utility) {
            UIImage(cgImage: decoded).pngData().map { "data:image/png;base64," + $0.base64EncodedString() }
        }.value
    }
}

private struct ReaderPhoto: View {
    @Environment(\.dismiss) private var dismiss
    let image: CGImage
    let title: String

    var body: some View {
        NavigationStack {
            ReaderPhotoScroll(image: image, title: title)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("关闭") { dismiss() } } }
        }
    }
}

struct ReaderPhotoScroll: UIViewRepresentable {
    let image: CGImage
    let title: String

    final class Coordinator: NSObject, UIScrollViewDelegate {
        let photo = UIImageView()
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { photo }
        @objc func toggleZoom(_ recognizer: UITapGestureRecognizer) {
            guard let scroll = recognizer.view as? UIScrollView else { return }
            scroll.setZoomScale(scroll.zoomScale > 1 ? 1 : 2, animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.delegate = context.coordinator
        scroll.maximumZoomScale = 6
        let photo = context.coordinator.photo
        photo.contentMode = .scaleAspectFit
        photo.isAccessibilityElement = true
        photo.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(photo)
        NSLayoutConstraint.activate([
            photo.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            photo.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            photo.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            photo.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            photo.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            photo.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor)
        ])
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.toggleZoom(_:)))
        tap.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(tap)
        return scroll
    }
    func updateUIView(_ view: UIScrollView, context: Context) {
        let photo = context.coordinator.photo
        if photo.image?.cgImage !== image { photo.image = UIImage(cgImage: image) }
        photo.accessibilityLabel = title
    }
}
