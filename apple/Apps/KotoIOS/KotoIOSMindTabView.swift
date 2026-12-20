import KotoCore
import KotoDesign
import KotoProtocol
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Full native iOS 26 Mind conversation tab.
/// Content stream remains strictly solid opaque (§5.3); only the floating composer & switcher chrome use Liquid Glass / Sheets.
struct KotoIOSMindTabView: View {
    @Bindable var model: KotoIOSModel
    @State private var showsBottomButton = false
    @State private var scrollToBottomToken = 0

    var body: some View {
        mindTimelineScrollView
            .sheet(isPresented: $model.isMindSessionSwitcherPresented) {
                KotoIOSMindSessionSwitcherSheet(model: model)
            }
            .sheet(isPresented: $model.isReferencePickerPresented, onDismiss: model.referencePickerDidDismiss) {
                KotoIOSReferencePickerSheet(model: model)
            }
    }

    private var mindTimelineScrollView: some View {
        let detail = model.activeMindSessionDetail
        let conversation = KotoIOSMindConversation(
            transcript: detail?.transcript ?? [], draft: detail?.activeDraft
        )
        let entries = conversation.messages
        let isRunning = model.isActiveMindSessionRunning
        let unknownBanner = model.activeMindUnknownTurnPresentation
        let pendingProposals = model.activeMindSessionDispatchProposals.filter { $0.status == .pending }

        let isEmpty = entries.isEmpty && pendingProposals.isEmpty && conversation.streamingReply == nil && !isRunning
        return GeometryReader { geometry in
            MindTimeline(
                insets: geometry.safeAreaInsets,
                model: model, entries: entries, bottomToken: scrollToBottomToken,
                showsBottomButton: $showsBottomButton,
                header: AnyView(VStack(alignment: .leading, spacing: 14) {
                    if !model.activeMindPinnedFocus.isEmpty { pinnedFocusStrip }
                    if let unknownBanner { unknownTurnRecoveryCard(unknownBanner) }
                    if let error = model.mindInlineErrorMessage, !error.isEmpty { inlineErrorCard(error) }
                }),
                footer: AnyView(VStack(alignment: .leading, spacing: 14) {
                    if let reply = conversation.streamingReply {
                        KotoStreamingMarkdownView(markdown: reply, isStreaming: isRunning, hugging: true)
                            .equatable()
                            .modifier(MindAssistantBubble())
                    } else if isRunning {
                        KotoStreamingPulseIndicator().padding(.vertical, 4)
                    }
                    ForEach(pendingProposals, id: \.proposalId) { dispatchProposalCard($0) }
                })
            )
            .id(model.activeMindSessionId)
            .ignoresSafeArea(.container, edges: .vertical)
        }
        .overlay {
            if isEmpty { mindEmptyHero.allowsHitTesting(false) }
        }
        .onChange(of: model.isMindSubmitting) { _, sending in
            if sending { scrollToBottomToken += 1 }
        }
        .overlay(alignment: .bottomTrailing) {
            if showsBottomButton { scrollToBottomButton }
        }
    }

    private var scrollToBottomButton: some View {
        Button {
            scrollToBottomToken += 1
        } label: {
            KotoIcon(.arrowDown, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.Colors.textPrimary)
                .frame(width: 36, height: 36)
        }
        .buttonStyle(.plain)
        .kotoFloatingOrbGlass(interactive: true)
        .padding(.trailing, 16)
        .padding(.bottom, 12)
        .transition(.scale(scale: 0.85).combined(with: .opacity))
    }

    // MARK: - Empty Hero & Pinned Focus

    private var mindEmptyHero: some View {
        Text("有什么可以帮你？")
            .font(.title2.weight(.medium))
            .frame(maxWidth: .infinity)
    }

    private var pinnedFocusStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                KotoIcon(.pin, size: 11, color: KotoDesignTokens.accentColor)
                ForEach(model.activeMindPinnedFocus, id: \.uri) { pin in
                    let chip = model.resolveChip(uri: pin.uri, explicitLabel: pin.label)
                    HStack(spacing: 5) {
                        Button {
                            if let target = chip.target {
                                model.navigateToContextReference(target)
                            }
                        } label: {
                            HStack(spacing: 4) {
                                KotoIcon(chip.icon, size: 11)
                                Text(chip.title)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(KotoDesignTokens.accentColor)
                        }
                        .buttonStyle(.plain)

                        if model.store.isHubConnected {
                            Button {
                                model.unpinReferenceFromActiveMindSession(uri: pin.uri)
                            } label: {
                                KotoIcon(.x, size: 10, color: KotoDesignTokens.Colors.textTertiary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        Capsule()
                            .fill(KotoDesignTokens.accentColor.opacity(0.11))
                    )
                }
            }
        }
    }

    // MARK: - prompt.resolve_unknown Inline Recovery Banner

    private func unknownTurnRecoveryCard(_ presentation: KotoMindUnknownTurnPresentation) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.sm, variant: .fill, color: KotoDesignTokens.Colors.statusAttention)
                Text(presentation.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            }

            Text(presentation.detailText)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            Text(presentation.metadataText)
                .font(.system(size: 10.5, design: .monospaced))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            if let errorMessage = presentation.errorMessage, !errorMessage.isEmpty {
                Text(errorMessage)
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            }

            Button {
                model.resolveUnknownMindTurn()
            } label: {
                HStack(spacing: 6) {
                    if presentation.isResolving {
                        ProgressView()
                            .controlSize(.small)
                    }
                    Text(presentation.confirmButtonTitle)
                        .font(.system(size: 13, weight: .semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(KotoDesignTokens.Colors.statusAttention)
            .disabled(!presentation.canConfirm)
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.45), lineWidth: 1.0)
        )
    }

    private func inlineErrorCard(_ message: String) -> some View {
        HStack(spacing: 8) {
            KotoIcon(.circleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button {
                model.mindInlineErrorMessage = nil
            } label: {
                KotoIcon(.x, size: 10, color: KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
    }

    private func dispatchProposalCard(_ proposal: KotoDispatchProposal) -> some View {
        KotoIOSBoundDispatchProposalCardView(model: model, proposal: proposal)
    }
}

// MARK: - Mind transcript

private extension KotoIOSModel {
    func resolveChip(
        uri: String,
        explicitLabel: String? = nil,
        resolved: KotoMindResolvedReference? = nil
    ) -> KotoMindReferenceChipPresentation {
        KotoMindReferenceParser.resolveChipPresentation(
            uri: uri,
            explicitLabel: explicitLabel,
            resolved: resolved,
            machinesById: store.machinesById,
            projectsById: store.projectsById,
            sessionsById: store.sessionsById,
            tasksById: store.kanbanTasksById
        )
    }
}

private extension EnvironmentValues {
    @Entry var mindBubbleWidth: CGFloat = 0
}

private struct MindTimeline: UIViewRepresentable {
    let insets: EdgeInsets
    let model: KotoIOSModel
    let entries: [MindTranscriptEntry]
    let bottomToken: Int
    @Binding var showsBottomButton: Bool
    let header: AnyView
    let footer: AnyView

    static func dismantleUIView(_ view: MindTimelineScrollView, coordinator: ()) {
        view.detach()
    }

    func makeUIView(context: Context) -> MindTimelineScrollView {
        let scrollView = MindTimelineScrollView()
        // Match the SwiftUI conversation edges under the floating header and composer.
        scrollView.topEdgeEffect.style = .soft
        scrollView.bottomEdgeEffect.style = .soft
        return scrollView
    }

    func updateUIView(_ view: MindTimelineScrollView, context: Context) {
        view.update(self, size: context.environment.dynamicTypeSize)
    }
}

/// Index rows in content coordinates. Height corrections above the reading line
/// move the scroll offset by exactly the same amount, including during deceleration.
private final class MindTimelineScrollView: UIScrollView {
    private typealias Row = KotoIOSMessageLayout.Row
    private var timeline = KotoIOSMessageLayout()
    private var rows: [Row] { timeline.rows }
    private let markdown = KotoBubbleMarkdownCache()
    private var prefetch: Task<Void, Never>?
    private var prefetchedEdge: Row?
    private var source: MindTimeline?
    private var heights: [Row: CGFloat] = [:]
    private var mounted: [Row: UIView] = [:]
    private var pending: [Row: CGFloat] = [:]
    private var textSize: DynamicTypeSize?
    private var columnWidth: CGFloat = 0
    private var lastOffset: CGFloat = 0
    private var following = true
    private var previousEnd: CGFloat = 0
    private var bottomButton: Bool?
    private var buffer: CGFloat = 0
    private var needsRebuild = true
    private var jumpToEnd = false

    func update(_ next: MindTimeline, size: DynamicTypeSize) {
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
        if previous?.entries != next.entries {
            prefetchedEdge = nil
            let oldEntries = previous?.entries ?? []
            let indices = Dictionary(
                oldEntries.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first }
            )
            var valid: Set<Row> = [.header, .footer]
            for (i, entry) in next.entries.enumerated() {
                guard let j = indices[entry.id], oldEntries[j] == entry,
                      (i == 0 ? nil : next.entries[i - 1].timestamp) == (j == 0 ? nil : oldEntries[j - 1].timestamp)
                else { continue }
                valid.insert(.message(entry.id))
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
    }

    private func configure(_ key: Row, at index: Int) {
        guard let source else { return }
        let content: AnyView
        switch key {
        case .header: content = source.header
        case .footer: content = source.footer
        case .message:
            let i = index - 1
            content = AnyView(MindMessageRow(
                model: source.model, markdown: markdown, entry: source.entries[i],
                previousTimestamp: i == 0 ? nil : source.entries[i - 1].timestamp
            ).equatable())
        }
        let width = columnWidth
        let configuration = UIHostingConfiguration {
            content
                .environment(\.mindBubbleWidth, width * 0.86)
                .frame(width: width, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { [weak self] height in
                    guard let self, self.columnWidth == width, self.mounted[key] != nil else { return }
                    let measured = ceil(height)
                    guard self.heights[key] != measured || self.pending[key] != nil else { return }
                    self.pending[key] = measured
                    self.setNeedsLayout()
                }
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
        let texts = (1...8).compactMap { distance -> String? in
            let index = edge - 1 + step * distance
            guard source.entries.indices.contains(index),
                  case .assistantMessage(let text, _, _) = source.entries[index].kind else { return nil }
            return text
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
        guard let source, bounds.width > 38, bounds.height > 0 else { return }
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
        let width = bounds.width - 38
        if columnWidth != width {
            columnWidth = width
            for key in mounted.keys { unmount(key) }
            heights.removeAll()
            needsRebuild = true
        }
        var correction: CGFloat = 0
        if needsRebuild || !pending.isEmpty {
            heights.merge(pending) { _, new in new }
            pending.removeAll(keepingCapacity: true)
            let oldOffset = contentOffset.y
            correction = timeline.update(
                messageIDs: needsRebuild ? source.entries.map(\.id) : nil,
                heights: heights, readingLine: oldOffset + inset.top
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
                guard let self, self.bottomButton == show, self.source?.showsBottomButton != show else { return }
                self.source?.showsBottomButton = show
            }
        }
        updateVisibleRows(top: contentOffset.y + inset.top, viewport: viewport)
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
                x: 19, y: timeline.tops[i], width: width, height: max(1, heights[key] ?? 180)
            )
        }
    }
}

private struct MindMessageRow: View, Equatable {
    @Environment(\.mindBubbleWidth) private var bubbleWidth
    @ScaledMetric(relativeTo: .body) private var referenceIconSize: CGFloat = 16
    let model: KotoIOSModel
    let markdown: KotoBubbleMarkdownCache
    let entry: MindTranscriptEntry
    let previousTimestamp: String?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.model === rhs.model && lhs.entry == rhs.entry && lhs.previousTimestamp == rhs.previousTimestamp
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let date = KotoADETimestampFormatter.parseISO8601(entry.timestamp),
               previousTimestamp.flatMap(KotoADETimestampFormatter.parseISO8601)
                .map({ date.timeIntervalSince($0) >= 300 }) ?? true {
                Text(date, format: .dateTime.month().day().hour().minute())
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .frame(maxWidth: .infinity)
            }
            transcriptRow(entry)
        }
    }

    // MARK: - Transcript Rows (Solid Surface)

    @ViewBuilder
    private func transcriptRow(_ entry: MindTranscriptEntry) -> some View {
        switch entry.kind {
        case .userMessage(let text, let references, let resolvedReferences, _, let deliveryState):
            userBubble(
                text: text,
                references: references,
                resolvedReferences: resolvedReferences,
                deliveryState: deliveryState
            )

        case .assistantMessage(let text, _, _):
            VStack(alignment: .leading, spacing: 6) {
                KotoStreamingMarkdownView(markdown: text, hugging: true, bubbleCache: markdown)
                let inlineURIs = KotoMindReferenceParser.extractReferenceURIs(from: text)
                if !inlineURIs.isEmpty {
                    referenceChipsRow(uris: inlineURIs, labelsByURI: [:], resolvedByURI: [:])
                }
            }
            .modifier(MindAssistantBubble())

        case .toolMessage, .systemMessage:
            EmptyView()
        }
    }

    private func userBubble(
        text: String,
        references: [KotoMindContextReferenceInput],
        resolvedReferences: [KotoMindResolvedReference],
        deliveryState: TranscriptDeliveryState
    ) -> some View {
        let parts = KotoMindReferenceParser.inlineContent(text)
        var labelsByURI: [String: String] = [:]
        var resolvedByURI: [String: KotoMindResolvedReference] = [:]
        for ref in resolvedReferences {
            resolvedByURI[KotoURIParser.canonicalizeContextReferenceURI(ref.uri) ?? ref.uri] = ref
        }
        var seen = Set<String>()
        for case .reference(let uri, _) in parts { seen.insert(uri) }
        var separateURIs: [String] = []
        for ref in references {
            let uri = KotoURIParser.canonicalizeContextReferenceURI(ref.uri) ?? ref.uri
            if seen.insert(uri).inserted { separateURIs.append(uri) }
            if let label = ref.label { labelsByURI[uri] = label }
        }

        return HStack {
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 6) {
                if !separateURIs.isEmpty {
                    referenceChipsRow(uris: separateURIs, labelsByURI: labelsByURI, resolvedByURI: resolvedByURI)
                }

                inlineMessage(parts, labels: labelsByURI, resolved: resolvedByURI)
                    .tint(KotoDesignTokens.Colors.accentText)
                    .environment(\.openURL, OpenURLAction { url in
                        guard url.scheme?.lowercased() == "koto" else { return .systemAction }
                        guard let target = KotoMindReferenceParser.parse(uri: url.absoluteString) else { return .discarded }
                        model.navigateToContextReference(target)
                        return .handled
                    })
                    .textSelection(.enabled)
                    .kotoUserBubble(accented: false)
                    .contextMenu {
                        Button { UIPasteboard.general.string = text } label: {
                            KotoIconLabel("复制消息", icon: .copy)
                        }
                    }

                switch deliveryState {
                case .pending:
                    Text("发送中…")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                case .failed(let err):
                    Text("发送失败：\(err.message)")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                case .confirmed:
                    EmptyView()
                }
            }
            .frame(width: bubbleWidth, alignment: .trailing)
        }
    }

    private func inlineMessage(
        _ parts: [KotoMindReferenceParser.InlineContent],
        labels: [String: String],
        resolved: [String: KotoMindResolvedReference]
    ) -> Text {
        parts.reduce(Text("")) { message, part in
            switch part {
            case .text(let content):
                return Text("\(message)\(Text(content))")
            case .reference(let uri, let label):
                let chip = model.resolveChip(uri: uri, explicitLabel: labels[uri] ?? label, resolved: resolved[uri])
                let image = KotoIconImage.swiftUIImage(chip.icon, size: referenceIconSize)
                let capHeight = UIFont.preferredFont(forTextStyle: .body).capHeight
                let icon = Text(image).baselineOffset((capHeight - referenceIconSize) / 2)
                var title = AttributedString(chip.title)
                title.link = URL(string: uri)
                let mention = Text("\(icon) \(title)").fontWeight(.medium)
                    .foregroundStyle(KotoDesignTokens.Colors.accentText)
                return Text("\(message)\(mention)")
            }
        }
    }

    private func referenceChipsRow(
        uris: [String],
        labelsByURI: [String: String],
        resolvedByURI: [String: KotoMindResolvedReference]
    ) -> some View {
        KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
            ForEach(uris, id: \.self) { uri in
                let chip = model.resolveChip(
                    uri: uri,
                    explicitLabel: labelsByURI[uri],
                    resolved: resolvedByURI[uri]
                )
                Button {
                    if let target = chip.target {
                        model.navigateToContextReference(target)
                    }
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(chip.icon, size: 11)
                        Text(chip.title)
                            .font(.system(size: 11.5, weight: .medium))
                            .lineLimit(1)
                    }
                    .foregroundStyle(
                        chip.isUnavailable
                            ? KotoDesignTokens.Colors.textTertiary
                            : KotoDesignTokens.accentColor
                    )
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        Capsule()
                            .fill(KotoDesignTokens.accentColor.opacity(chip.isUnavailable ? 0.06 : 0.11))
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }
}

// MARK: - Bottom Floating Liquid Glass Mind Composer

struct KotoIOSMindFloatingComposer: View {
    @Bindable var model: KotoIOSModel
    let focus: FocusState<Bool>.Binding

    var body: some View {
        let gate = model.mindComposerGate
        let stagedRefs = model.currentMindStagedReferences
        let attachments = model.currentMindPendingAttachments
        let mentionCandidates = model.mindMentionCandidates

        VStack(alignment: .leading, spacing: 6) {
            if !mentionCandidates.isEmpty {
                mentionAutocompleteBar(mentionCandidates)
            }

            VStack(alignment: .leading, spacing: 8) {
                if !stagedRefs.isEmpty || !attachments.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(stagedRefs, id: \.uri) { ref in
                                let chip = KotoMindReferenceParser.resolveChipPresentation(
                                    uri: ref.uri,
                                    explicitLabel: ref.label,
                                    machinesById: model.store.machinesById,
                                    projectsById: model.store.projectsById,
                                    sessionsById: model.store.sessionsById,
                                    tasksById: model.store.kanbanTasksById
                                )
                                HStack(spacing: 4) {
                                    KotoIcon(chip.icon, size: 11)
                                    Text(chip.title)
                                        .font(.system(size: 11.5, weight: .medium))
                                        .lineLimit(1)
                                    Button {
                                        model.removeStagedReference(uri: ref.uri)
                                    } label: {
                                        KotoIcon(.x, size: 10)
                                    }
                                    .buttonStyle(.plain)
                                }
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(Capsule().fill(KotoDesignTokens.accentColor.opacity(0.13)))
                            }

                            ForEach(attachments, id: \.attachmentId) { attachment in
                                HStack(spacing: 4) {
                                    KotoIcon(attachment.kind == .image ? .image : .file, size: 11)
                                    Text(attachment.filename)
                                        .font(.system(size: 11.5, weight: .medium))
                                        .lineLimit(1)
                                    Button {
                                        model.removePendingAttachment(attachmentId: attachment.attachmentId)
                                    } label: {
                                        KotoIcon(.x, size: 10)
                                    }
                                    .buttonStyle(.plain)
                                }
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle))
                            }
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.top, 6)
                }

                HStack(alignment: .bottom, spacing: 2) {
                    KotoIOSComposerInput(
                        model: model, destination: .mind, focus: focus,
                        placeholder: gate.isReadOnly ? gate.placeholder : "给\(model.assistantDisplayName)发消息",
                        readOnly: gate.isReadOnly
                    )

                    // Send or Stop button
                    if model.isActiveMindSessionRunning && model.store.isHubConnected {
                        Button {
                            model.interruptActiveMindSession()
                        } label: {
                            KotoIOSComposerIcon(.stop)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("停止\(model.assistantDisplayName)回复")
                    } else if model.currentMindDraftText.isEmpty && attachments.isEmpty && stagedRefs.isEmpty {
                        Button { model.isReferencePickerPresented = true } label: {
                            KotoIOSComposerIcon(.atSign)
                        }
                        .accessibilityLabel("添加引用")
                        .disabled(gate.isReadOnly)
                    } else {
                        Button {
                            model.sendMindMessage()
                        } label: {
                            KotoIOSComposerIcon(.arrowUp)
                        }
                        .buttonStyle(.plain)
                        .disabled(!gate.canSend)
                        .accessibilityLabel("发送给\(model.assistantDisplayName)")
                    }
                }
            }
            .padding(3)
            .kotoFloatingComposerGlass(cornerRadius: 23)
        }
    }

    private func mentionAutocompleteBar(_ candidates: [KotoMindMentionCandidate]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(candidates) { candidate in
                    Button {
                        model.stageReference(candidate, removeInlineTrigger: true)
                    } label: {
                        HStack(spacing: 5) {
                            KotoIcon(candidate.icon, size: 11, color: KotoDesignTokens.accentColor)
                            Text(candidate.title)
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            Capsule()
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                        .overlay(
                            Capsule()
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 2)
        }
    }
}

// MARK: - Mind Session Switcher Sheet (Create / Switch / Rename / Delete)

struct KotoIOSMindSessionSwitcherSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("会话") {
                    if model.store.mindSessions.isEmpty {
                        Text("还没有会话，点击右上角新建或直接发送消息自动创建。")
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    } else {
                        ForEach(model.store.mindSessions, id: \.sessionId) { session in
                            let isSelected = (session.sessionId == model.activeMindSessionId)
                            Button {
                                model.selectMindSession(session.sessionId)
                                dismiss()
                            } label: {
                                HStack(spacing: 10) {
                                    KotoIcon(
                                        isSelected ? .sparkles : .messageSquare,
                                        size: KotoDesignTokens.Icon.Size.base,
                                        color: isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary
                                    )
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(session.title)
                                            .font(.system(size: 14, weight: isSelected ? .semibold : .medium))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                        Text("\(session.messageCount) 条消息 · \(session.status == .unknownTurn ? "需恢复确认" : (session.status == .running ? "回复中" : "就绪"))")
                                            .font(.system(size: 11.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    }
                                    Spacer()
                                    if isSelected {
                                        KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
                                    }
                                }
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button(role: .destructive) {
                                    model.pendingMindSessionDeletion = session
                                } label: {
                                    KotoIconLabel("删除", icon: .trash, size: KotoDesignTokens.Icon.Size.base)
                                }
                                .disabled(!model.store.isHubConnected)

                                Button {
                                    model.beginRenamingMindSession(session)
                                } label: {
                                    KotoIconLabel("重命名", icon: .pencil, size: KotoDesignTokens.Icon.Size.base)
                                }
                                .tint(KotoDesignTokens.accentColor)
                                .disabled(!model.store.isHubConnected)
                            }
                        }
                    }
                }
            }
            .navigationTitle("\(model.assistantDisplayName)会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        model.createNewMindSession()
                        dismiss()
                    } label: {
                        KotoIconLabel("新建", icon: .plus, size: KotoDesignTokens.Icon.Size.base)
                    }
                    .disabled(!model.store.isHubConnected || model.isMutatingMindSession)
                }
            }
            .alert(
                "重命名会话",
                isPresented: Binding(
                    get: { model.renamingMindSession != nil },
                    set: { if !$0 { model.renamingMindSession = nil } }
                )
            ) {
                TextField("会话名称", text: $model.renameMindSessionDraft)
                Button("取消", role: .cancel) {
                    model.renamingMindSession = nil
                }
                Button("保存") {
                    model.commitRenameMindSession()
                }
            }
            .alert(
                "删除会话",
                isPresented: Binding(
                    get: { model.pendingMindSessionDeletion != nil },
                    set: { if !$0 { model.pendingMindSessionDeletion = nil } }
                ),
                presenting: model.pendingMindSessionDeletion
            ) { _ in
                Button("取消", role: .cancel) {
                    model.pendingMindSessionDeletion = nil
                }
                Button("删除", role: .destructive) {
                    model.confirmDeleteMindSession()
                }
            } message: { session in
                Text("确定永久删除「\(session.title)」？")
            }
        }
    }
}

// MARK: - @koto:// Context Reference Picker Sheet

struct KotoIOSReferencePickerSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss
    @State private var searchQuery: String = ""

    private var candidates: [KotoMindMentionCandidate] {
        if searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return model.allReferencePickerCandidates
        }
        return model.referencePickerCandidates(query: searchQuery)
    }

    var body: some View {
        NavigationStack {
            List {
                if candidates.isEmpty {
                    Text("没有可引用的设备、项目、会话或任务")
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                } else {
                    ForEach(candidates) { candidate in
                        HStack(spacing: 10) {
                            KotoIcon(candidate.icon, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.accentColor)
                                .frame(width: 22)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(candidate.title)
                                    .font(.system(size: 14, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                Text(candidate.uri)
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Button("引用") {
                                model.stageReference(candidate)
                                dismiss()
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)

                            if model.store.isHubConnected && model.activeMindSessionId != nil {
                                Button {
                                    model.pinReferenceToActiveMindSession(uri: candidate.uri, label: candidate.title)
                                    dismiss()
                                } label: {
                                    KotoIcon(.pin, size: KotoDesignTokens.Icon.Size.sm)
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                            }
                        }
                    }
                }
            }
            .searchable(text: $searchQuery, prompt: "搜索设备 / 项目 / 会话 / 任务")
            .navigationTitle("引用跨设备上下文")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}

private struct MindAssistantBubble: ViewModifier {
    @Environment(\.mindBubbleWidth) var width

    func body(content: Content) -> some View {
        content.kotoAssistantBubble().frame(width: width, alignment: .leading)
    }
}

struct KotoIOSComposerIcon: View {
    let icon: KotoIconName
    @Environment(\.isEnabled) private var isEnabled

    init(_ icon: KotoIconName) {
        self.icon = icon
    }

    var body: some View {
        let filled = icon == .arrowUp || icon == .stop
        let foreground = KotoDesignTokens.Colors.textPrimary
        KotoIcon(
            icon, size: 22, variant: icon == .stop ? .fill : .outline,
            color: filled ? KotoDesignTokens.Colors.canvasBackground : foreground
        )
        .frame(width: 34, height: 34)
        .background(filled ? foreground : Color.clear, in: Circle())
        .frame(width: 40, height: 40)
        .contentShape(Rectangle())
        .opacity(isEnabled ? 1 : 0.4)
    }
}

struct KotoIOSComposerInput: View {
    enum Destination { case mind, coding }
    @Bindable var model: KotoIOSModel
    let destination: Destination
    let focus: FocusState<Bool>.Binding
    let placeholder: String
    let readOnly: Bool
    @State private var isFileImporterPresented = false
    @State private var isPhotosPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?

    private var draftKey: String? {
        destination == .mind ? model.activeMindDraftKey : model.activeCodingSessionId
    }

    private var draft: Binding<String> {
        switch destination {
        case .mind:
            Binding(get: { model.currentMindDraftText }, set: { model.handleMindDraftChange($0) })
        case .coding:
            Binding(get: { model.activeCodingDraftText }, set: { model.handleCodingDraftChange($0) })
        }
    }

    var body: some View {
        Menu {
            Group {
                Button { isPhotosPickerPresented = true } label: {
                    KotoIconLabel("照片与截图", icon: .image)
                }
                Button { isFileImporterPresented = true } label: {
                    KotoIconLabel("选择文件", icon: .file)
                }
                Button {
                    if destination == .mind {
                        model.isReferencePickerPresented = true
                    } else {
                        model.isProjectReferencePresented = true
                    }
                } label: {
                    KotoIconLabel("添加引用", icon: .atSign)
                }
            }
            .disabled(readOnly)
            if destination == .coding, model.activeCodingSession?.harnessId != nil {
                Button { model.openSessionSettingsSheet() } label: {
                    KotoIconLabel("会话设置", icon: .settings)
                }
            }
        } label: {
            KotoIOSComposerIcon(.plus)
        }
        .disabled(readOnly && destination == .mind)
        .accessibilityLabel("添加附件或引用")
        .fileImporter(
            isPresented: $isFileImporterPresented,
            allowedContentTypes: [.data, .image, .plainText, .pdf],
            allowsMultipleSelection: false
        ) { result in
            guard case .success(let urls) = result, let url = urls.first else { return }
            let didAccess = url.startAccessingSecurityScopedResource()
            defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { return }
            let mimeType = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            upload(data: data, filename: url.lastPathComponent, mimeType: mimeType)
        }
        .photosPicker(
            isPresented: $isPhotosPickerPresented,
            selection: $selectedPhotoItem,
            matching: .images
        )
        .onChange(of: selectedPhotoItem) { _, newItem in
            guard let newItem else { return }
            let key = draftKey
            Task {
                if let data = try? await newItem.loadTransferable(type: Data.self), key == draftKey {
                    upload(data: data, filename: "photo.jpg", mimeType: "image/jpeg")
                }
                selectedPhotoItem = nil
            }
        }

        TextField(placeholder, text: draft, axis: .vertical)
            .focused(focus)
            .multilineTextAlignment(draft.wrappedValue.isEmpty && !focus.wrappedValue ? .center : .leading)
            .font(.body)
            .lineLimit(1...5)
            .padding(.vertical, 8)
            .frame(minHeight: 40)
    }

    private func upload(data: Data, filename: String, mimeType: String) {
        switch destination {
        case .mind: model.uploadMindAttachment(data: data, filename: filename, mimeType: mimeType)
        case .coding: model.uploadCodingAttachment(data: data, filename: filename, mimeType: mimeType)
        }
    }
}

struct ProjectReferenceSheet: View {
    @Environment(\.dismiss) private var dismiss
    let model: KotoIOSModel
    let session: KotoCodingSession
    @State private var query = ""
    @State private var results: [KotoProjectFileSearchEntry] = []

    var body: some View {
        NavigationStack {
            List(results, id: \.relativePath) { file in
                Button {
                    guard model.activeCodingSessionId == session.sessionId else { return }
                    let token = KotoComposerPickerItem.file(
                        relativePath: file.relativePath, basename: file.basename, directory: file.directory,
                        isImage: file.isImage, fileExtension: file.fileExtension ?? ""
                    ).insertionToken
                    model.handleCodingDraftChange(model.activeCodingDraftText + token + " ")
                    dismiss()
                } label: {
                    HStack {
                        if file.isDirectory == true {
                            KotoIcon(.folder)
                        } else {
                            KotoFileIcon(path: file.relativePath)
                        }
                        Text(file.relativePath)
                    }
                }
                .buttonStyle(.plain)
            }
            .navigationTitle("引用项目文件")
            .searchable(text: $query, prompt: "搜索文件或文件夹")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
            }
            .task(id: query) {
                let cwd = session.cwd
                let files = await model.store.searchProjectFiles(machineId: session.machineId, cwd: cwd, query: query)
                guard !Task.isCancelled else { return }
                results = files
            }
        }
    }
}

extension View {
    func followConversation(
        state: Binding<KotoStreamScrollFollowState>, dragging: Binding<Bool>,
        position: Binding<ScrollPosition>, bottomID: String
    ) -> some View {
        self
            .scrollPosition(position)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: KotoScrollGeometrySnapshot.self) { geometry in
                KotoScrollGeometrySnapshot(
                    contentOffsetY: geometry.contentOffset.y,
                    contentHeight: geometry.contentSize.height,
                    visibleHeight: geometry.containerSize.height,
                    topInset: geometry.contentInsets.top,
                    bottomInset: geometry.contentInsets.bottom
                )
            } action: { previous, newSnapshot in
                if state.wrappedValue.isPinnedToBottom, !dragging.wrappedValue,
                   previous.visibleHeight != newSnapshot.visibleHeight || previous.bottomInset != newSnapshot.bottomInset {
                    position.wrappedValue.scrollTo(id: bottomID, anchor: .bottom)
                }
                state.wrappedValue.handleGeometryChange(newSnapshot, isUserDragging: dragging.wrappedValue)
            }
            .onScrollPhaseChange { _, newPhase in
                dragging.wrappedValue = (newPhase == .interacting || newPhase == .decelerating)
            }
    }
}
