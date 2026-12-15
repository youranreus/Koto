import SwiftUI
#if os(macOS)
import AppKit

/// Bidirectional `NSAttributedString` projection, UTF-16 offset mapping, lossless copy serialization,
/// and live chip refresh helpers for macOS inline mention & skill chips (`NSTextAttachment`).
@MainActor
public enum KotoInlineChipDocument {
    /// Finder files on this Mac stay references even before a workspace is selected.
    public static func finderReference(for url: URL, local: Bool, root: URL?, isDirectory: Bool) -> String? {
        guard local, url.isFileURL else { return nil }
        if let root, let reference = workspaceReference(for: url, root: root, isDirectory: isDirectory) {
            return reference
        }
        guard !isDirectory else { return nil }
        return "[\(url.lastPathComponent)](\(url.path))"
    }

    /// A trailing slash preserves directory identity in Markdown.
    public static func workspaceReference(for url: URL, root: URL?, isDirectory: Bool) -> String? {
        guard let root, url.isFileURL else { return nil }
        let base = root.standardizedFileURL.resolvingSymlinksInPath().pathComponents
        let path = url.standardizedFileURL.resolvingSymlinksInPath().pathComponents
        guard path.starts(with: base) else { return nil }
        let relative = path.dropFirst(base.count).joined(separator: "/")
        let destination = relative.isEmpty ? "." : relative
        return "[\(path.last ?? url.lastPathComponent)](\(destination)\(isDirectory ? "/" : ""))"
    }

    /// Fixed-height paragraph style matching `KotoInlineChipMetrics` so mixed plain text and chips
    /// have strictly identical line height and zero vertical jitter.
    public static func paragraphStyle(for metrics: KotoInlineChipMetrics) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = metrics.lineHeight
        style.maximumLineHeight = metrics.lineHeight
        return style
    }

    /// Uniform typing/text attributes calibrated to `metrics`.
    public static func textAttributes(
        font: NSFont? = nil,
        textColor: NSColor = .labelColor,
        metrics: KotoInlineChipMetrics
    ) -> [NSAttributedString.Key: Any] {
        let resolvedFont = font ?? NSFont.systemFont(ofSize: metrics.fontSize, weight: .regular)
        return [
            .font: resolvedFont,
            .baselineOffset: (metrics.lineHeight - ceil(resolvedFont.ascender - resolvedFont.descender + resolvedFont.leading)) / 2,
            .foregroundColor: textColor,
            .paragraphStyle: paragraphStyle(for: metrics),
        ]
    }

    /// Appends non-empty plain text to `segments`, coalescing with a trailing `.text` segment.
    private static func appendText(_ value: String, to segments: inout [KotoComposerInlineSegment]) {
        guard !value.isEmpty else { return }
        if case .text(let existing) = segments.last {
            segments[segments.count - 1] = .text(existing + value)
        } else {
            segments.append(.text(value))
        }
    }

    /// Returns the set of plain-text UTF-16 ranges currently materialized as `KotoInlineChipAttachment`s
    /// in `attributedString`.
    private static func materializedChipPlainRanges(
        in attributedString: NSAttributedString
    ) -> Set<NSRange> {
        guard attributedString.length > 0 else { return [] }
        var ranges = Set<NSRange>()
        var plainCursor = 0
        let fullRange = NSRange(location: 0, length: attributedString.length)
        attributedString.enumerateAttribute(.attachment, in: fullRange, options: []) { value, subrange, _ in
            if let chip = value as? KotoInlineChipAttachment {
                let tokenLength = (chip.plainTextRepresentation as NSString).length
                for _ in 0..<subrange.length {
                    ranges.insert(NSRange(location: plainCursor, length: tokenLength))
                    plainCursor += tokenLength
                }
            } else {
                plainCursor += subrange.length
            }
        }
        return ranges
    }

    /// Computes the desired inline segments for `plainText`, optionally deferring a newly typed
    /// plain-text `$skill-name` token that the user is still actively typing at
    /// `deferSkillTokenTouchingCaretUTF16Offset`.
    ///
    /// When `preservingMaterializedChipsIn` is provided, any `.skill` token whose exact plain-text
    /// range is already represented by a materialized `KotoInlineChipAttachment` is NEVER reverted
    /// to plain text due to caret adjacency (preserving atomic arrow navigation and Backspace deletion).
    public static func resolvedSegments(
        from plainText: String,
        availableSkillNames: Set<String>,
        deferSkillTokenTouchingCaretUTF16Offset: Int? = nil,
        preservingMaterializedChipsIn existingAttributedString: NSAttributedString? = nil
    ) -> [KotoComposerInlineSegment] {
        let parsed = KotoComposerInlineParser.parse(plainText, availableSkillNames: availableSkillNames)
        guard let caret = deferSkillTokenTouchingCaretUTF16Offset else {
            return parsed
        }

        let materializedRanges = existingAttributedString.map(materializedChipPlainRanges(in:)) ?? []
        var result: [KotoComposerInlineSegment] = []
        var plainCursor = 0

        for segment in parsed {
            let tokenLength = (segment.plainText as NSString).length
            let segStart = plainCursor
            let segEnd = segStart + tokenLength
            plainCursor = segEnd

            switch segment {
            case .text(let value):
                appendText(value, to: &result)
            case .file:
                result.append(segment)
            case .skill:
                let segRange = NSRange(location: segStart, length: tokenLength)
                let isAlreadyMaterialized = materializedRanges.contains(segRange)
                if !isAlreadyMaterialized && caret > segStart && caret <= segEnd {
                    appendText(segment.plainText, to: &result)
                } else {
                    result.append(segment)
                }
            }
        }

        return result
    }

    /// Extracts the current sequence of inline segments represented by `attributedString`.
    public static func currentSegments(in attributedString: NSAttributedString) -> [KotoComposerInlineSegment] {
        guard attributedString.length > 0 else { return [] }
        let fullRange = NSRange(location: 0, length: attributedString.length)
        let nsString = attributedString.string as NSString
        var result: [KotoComposerInlineSegment] = []

        attributedString.enumerateAttribute(.attachment, in: fullRange, options: []) { value, range, _ in
            if let chip = value as? KotoInlineChipAttachment {
                for _ in 0..<range.length {
                    result.append(chip.segment)
                }
            } else {
                appendText(nsString.substring(with: range), to: &result)
            }
        }

        return result
    }

    /// Builds an `NSAttributedString` projecting file/image/skill segments into `KotoInlineChipAttachment`s
    /// with uniform line height and `.toolTip` set to `relativePath` on file/image chips.
    public static func attributedString(
        from plainText: String,
        availableSkillNames: Set<String>,
        deferSkillTokenTouchingCaretUTF16Offset: Int? = nil,
        style: KotoInlineChipStyle = .standard,
        metrics: KotoInlineChipMetrics = .composer,
        textFont: NSFont? = nil,
        textColor: NSColor = .labelColor,
        appearance: NSAppearance? = nil,
        thumbnailLookup: ((String) -> NSImage?)? = nil,
        onMissingThumbnail: ((String) -> Void)? = nil
    ) -> NSAttributedString {
        let segments = resolvedSegments(
            from: plainText,
            availableSkillNames: availableSkillNames,
            deferSkillTokenTouchingCaretUTF16Offset: deferSkillTokenTouchingCaretUTF16Offset
        )
        return attributedString(
            from: segments,
            style: style,
            metrics: metrics,
            textFont: textFont,
            textColor: textColor,
            appearance: appearance,
            thumbnailLookup: thumbnailLookup,
            onMissingThumbnail: onMissingThumbnail
        )
    }

    /// Builds an `NSAttributedString` from pre-resolved segments.
    public static func attributedString(
        from segments: [KotoComposerInlineSegment],
        style: KotoInlineChipStyle = .standard,
        metrics: KotoInlineChipMetrics = .composer,
        textFont: NSFont? = nil,
        textColor: NSColor = .labelColor,
        appearance: NSAppearance? = nil,
        thumbnailLookup: ((String) -> NSImage?)? = nil,
        onMissingThumbnail: ((String) -> Void)? = nil
    ) -> NSAttributedString {
        let resolvedFont = textFont ?? NSFont.systemFont(ofSize: metrics.fontSize, weight: .regular)
        let baseAttributes = textAttributes(font: resolvedFont, textColor: textColor, metrics: metrics)
        let output = NSMutableAttributedString()

        for segment in segments {
            switch segment.displaySegment {
            case .text(let value):
                output.append(NSAttributedString(string: value, attributes: baseAttributes))

            case .file(_, let relativePath, let isImage):
                var thumb: NSImage?
                if isImage {
                    thumb = thumbnailLookup?(relativePath)
                    if thumb == nil {
                        onMissingThumbnail?(relativePath)
                    }
                }
                let attachment = KotoInlineChipAttachment(
                    segment: segment,
                    thumbnail: thumb,
                    style: style,
                    metrics: metrics,
                    textFont: resolvedFont,
                    appearance: appearance
                )
                let attachmentString = NSMutableAttributedString(attachment: attachment)
                var chipAttributes = baseAttributes
                chipAttributes[.toolTip] = relativePath
                attachmentString.addAttributes(
                    chipAttributes,
                    range: NSRange(location: 0, length: attachmentString.length)
                )
                output.append(attachmentString)

            case .skill:
                let attachment = KotoInlineChipAttachment(
                    segment: segment,
                    thumbnail: nil,
                    style: style,
                    metrics: metrics,
                    textFont: resolvedFont,
                    appearance: appearance
                )
                let attachmentString = NSMutableAttributedString(attachment: attachment)
                attachmentString.addAttributes(
                    baseAttributes,
                    range: NSRange(location: 0, length: attachmentString.length)
                )
                output.append(attachmentString)
            }
        }

        return output
    }

    /// Reconstructs lossless plain-text Markdown (`[basename](relativePath)` and `$skill-name`)
    /// from an `NSAttributedString` (never emitting `U+FFFC` for chip attachments).
    public static func plainText(
        from attributedString: NSAttributedString,
        in range: NSRange? = nil
    ) -> String {
        let totalLength = attributedString.length
        guard totalLength > 0 else { return "" }

        let effectiveRange: NSRange
        if let range {
            let loc = min(max(0, range.location), totalLength)
            let len = min(max(0, range.length), totalLength - loc)
            effectiveRange = NSRange(location: loc, length: len)
        } else {
            effectiveRange = NSRange(location: 0, length: totalLength)
        }
        guard effectiveRange.length > 0 else { return "" }

        let nsString = attributedString.string as NSString
        var output = ""
        output.reserveCapacity(effectiveRange.length)

        attributedString.enumerateAttribute(.attachment, in: effectiveRange, options: []) { value, subrange, _ in
            if let chip = value as? KotoInlineChipAttachment {
                for _ in 0..<subrange.length {
                    output.append(chip.plainTextRepresentation)
                }
            } else {
                output.append(nsString.substring(with: subrange))
            }
        }

        return output
    }

    /// Serializes selected `NSTextView` ranges into lossless plain-text Markdown for clipboard copy/cut.
    public static func plainText(
        forSelectedRanges ranges: [NSValue],
        in attributedString: NSAttributedString
    ) -> String {
        let nonEmpty = ranges
            .map(\.rangeValue)
            .filter { $0.length > 0 }
        guard !nonEmpty.isEmpty else { return "" }
        return nonEmpty
            .map { plainText(from: attributedString, in: $0) }
            .joined(separator: "\n")
    }

    /// Writes the selected ranges in `storage` as lossless plain-text Markdown to `pboard`.
    public static func writeSelection(
        selectedRanges: [NSValue],
        in storage: NSTextStorage,
        to pboard: NSPasteboard
    ) -> Bool {
        let markdown = plainText(forSelectedRanges: selectedRanges, in: storage)
        guard !markdown.isEmpty else { return false }
        pboard.clearContents()
        return pboard.setString(markdown, forType: .string)
    }

    /// Writes the selected ranges in `storage` for a single pasteboard `type`.
    /// Returns `nil` when `type != .string` so callers can delegate to `super`.
    public static func writeSelection(
        selectedRanges: [NSValue],
        in storage: NSTextStorage,
        to pboard: NSPasteboard,
        type: NSPasteboard.PasteboardType
    ) -> Bool? {
        guard type == .string else { return nil }
        let markdown = plainText(forSelectedRanges: selectedRanges, in: storage)
        guard !markdown.isEmpty else { return false }
        return pboard.setString(markdown, forType: .string)
    }

    /// Maps a UTF-16 offset in `NSTextStorage` (where each chip is 1 `U+FFFC`) to the corresponding
    /// UTF-16 offset in the lossless plain-text Markdown string.
    public static func plainUTF16Offset(
        forStorageOffset storageOffset: Int,
        in attributedString: NSAttributedString
    ) -> Int {
        let clamped = min(max(0, storageOffset), attributedString.length)
        guard clamped > 0 else { return 0 }

        var plainOffset = 0
        let prefixRange = NSRange(location: 0, length: clamped)
        attributedString.enumerateAttribute(.attachment, in: prefixRange, options: []) { value, subrange, _ in
            if let chip = value as? KotoInlineChipAttachment {
                plainOffset += (chip.plainTextRepresentation as NSString).length * subrange.length
            } else {
                plainOffset += subrange.length
            }
        }
        return plainOffset
    }

    /// Maps a UTF-16 offset in the plain-text Markdown string back to the corresponding UTF-16 offset
    /// in `NSTextStorage`. If `plainOffset` falls inside an atomic chip token, returns the offset
    /// immediately after the chip.
    public static func storageUTF16Offset(
        forPlainOffset plainOffset: Int,
        in attributedString: NSAttributedString
    ) -> Int {
        guard plainOffset > 0, attributedString.length > 0 else { return 0 }

        var plainAcc = 0
        var resolvedStorageOffset: Int?
        let fullRange = NSRange(location: 0, length: attributedString.length)

        attributedString.enumerateAttribute(.attachment, in: fullRange, options: []) { value, subrange, stop in
            if let chip = value as? KotoInlineChipAttachment {
                let tokenLength = (chip.plainTextRepresentation as NSString).length
                for i in 0..<subrange.length {
                    if plainOffset <= plainAcc {
                        resolvedStorageOffset = subrange.location + i
                        stop.pointee = true
                        return
                    }
                    if plainOffset < plainAcc + tokenLength {
                        resolvedStorageOffset = subrange.location + i + 1
                        stop.pointee = true
                        return
                    }
                    plainAcc += tokenLength
                }
            } else {
                let endPlain = plainAcc + subrange.length
                if plainOffset <= endPlain {
                    resolvedStorageOffset = subrange.location + (plainOffset - plainAcc)
                    stop.pointee = true
                    return
                }
                plainAcc = endPlain
            }
        }

        return resolvedStorageOffset ?? attributedString.length
    }

    /// Re-renders existing `KotoInlineChipAttachment` images in-place (for async image thumbnail updates
    /// or Light/Dark appearance switches) without mutating characters or disturbing caret/selection.
    @discardableResult
    public static func refreshChipAttachments(
        in textStorage: NSTextStorage,
        layoutManager: NSLayoutManager?,
        style: KotoInlineChipStyle,
        metrics: KotoInlineChipMetrics,
        appearance: NSAppearance?,
        thumbnailLookup: ((String) -> NSImage?)? = nil,
        onMissingThumbnail: ((String) -> Void)? = nil
    ) -> Bool {
        guard textStorage.length > 0 else { return false }
        let fullRange = NSRange(location: 0, length: textStorage.length)
        var updatedRanges: [NSRange] = []

        textStorage.enumerateAttribute(.attachment, in: fullRange, options: []) { value, range, _ in
            guard let chip = value as? KotoInlineChipAttachment else { return }
            var thumb: NSImage?
            if case .file(_, let relativePath, let isImage) = chip.segment.displaySegment, isImage {
                thumb = thumbnailLookup?(relativePath)
                if thumb == nil {
                    onMissingThumbnail?(relativePath)
                }
            }
            chip.image = KotoInlineChipRenderer.renderChipImage(
                for: chip.segment,
                thumbnail: thumb,
                style: style,
                metrics: metrics,
                appearance: appearance,
                textFont: chip.textFont
            )
            updatedRanges.append(range)
        }

        guard !updatedRanges.isEmpty else { return false }
        if let layoutManager {
            for range in updatedRanges {
                layoutManager.invalidateLayout(forCharacterRange: range, actualCharacterRange: nil)
                layoutManager.invalidateDisplay(forCharacterRange: range)
            }
        }
        return true
    }
}

// MARK: - Read-Only Selectable Inline Chip Message View (macOS User Message Bubble)

/// Read-only, selectable `NSTextView` wrapper rendering inline file/image/skill chips with
/// uniform line height, hover tooltips (`relativePath`), async thumbnail refresh, and lossless `⌘C` copy.
public struct KotoInlineChipMessageTextView: NSViewRepresentable {
    public let text: String
    public let availableSkillNames: Set<String>
    public let style: KotoInlineChipStyle
    public let metrics: KotoInlineChipMetrics
    public let textColor: NSColor
    public let maxWidth: CGFloat
    public let thumbnailRevision: Int
    public let thumbnailLookup: (String) -> NSImage?

    public init(
        text: String,
        availableSkillNames: Set<String>,
        style: KotoInlineChipStyle = .onAccentBubble,
        metrics: KotoInlineChipMetrics = .userMessage,
        textColor: NSColor = KotoDesignTokens.Colors.adaptiveNSColor(KotoGeneratedTokens.Text.onPrimary),
        maxWidth: CGFloat = 536,
        thumbnailRevision: Int = 0,
        thumbnailLookup: @escaping (String) -> NSImage? = { _ in nil }
    ) {
        self.text = text
        self.availableSkillNames = availableSkillNames
        self.style = style
        self.metrics = metrics
        self.textColor = textColor
        self.maxWidth = maxWidth
        self.thumbnailRevision = thumbnailRevision
        self.thumbnailLookup = thumbnailLookup
    }

    public func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    public func makeNSView(context: Context) -> KotoReadOnlyInlineChipNSTextView {
        let textView = KotoReadOnlyInlineChipNSTextView.makeTextKit1(maxWidth: maxWidth)
        textView.isEditable = false
        textView.isSelectable = true
        textView.isRichText = true
        textView.importsGraphics = false
        textView.drawsBackground = false
        textView.isVerticallyResizable = false
        textView.isHorizontallyResizable = false
        textView.textContainerInset = .zero
        textView.textContainer?.lineFragmentPadding = 0
        textView.textContainer?.widthTracksTextView = false
        textView.textContainer?.containerSize = NSSize(width: maxWidth, height: CGFloat.greatestFiniteMagnitude)
        applyContent(to: textView, coordinator: context.coordinator)
        return textView
    }

    public func updateNSView(_ textView: KotoReadOnlyInlineChipNSTextView, context: Context) {
        applyContent(to: textView, coordinator: context.coordinator)
    }

    public func sizeThatFits(
        _ proposal: ProposedViewSize,
        nsView: KotoReadOnlyInlineChipNSTextView,
        context: Context
    ) -> CGSize? {
        let proposedWidth: CGFloat
        if let width = proposal.width, width.isFinite, width > 0 {
            proposedWidth = min(width, maxWidth)
        } else {
            proposedWidth = maxWidth
        }

        return nsView.measureTightSize(maxWidth: proposedWidth, minLineHeight: metrics.lineHeight)
    }

    private func applyContent(
        to textView: KotoReadOnlyInlineChipNSTextView,
        coordinator: Coordinator
    ) {
        textView.chipStyle = style
        textView.chipMetrics = metrics
        textView.thumbnailLookup = thumbnailLookup

        let needsFullRebuild = coordinator.lastText != text
            || coordinator.lastSkillNames != availableSkillNames
            || coordinator.lastStyle != style
            || coordinator.lastMetrics != metrics

        if needsFullRebuild {
            let attributed = KotoInlineChipDocument.attributedString(
                from: text,
                availableSkillNames: availableSkillNames,
                deferSkillTokenTouchingCaretUTF16Offset: nil,
                style: style,
                metrics: metrics,
                textColor: textColor,
                appearance: textView.effectiveAppearance,
                thumbnailLookup: thumbnailLookup
            )
            textView.textStorage?.setAttributedString(attributed)
            coordinator.lastText = text
            coordinator.lastSkillNames = availableSkillNames
            coordinator.lastStyle = style
            coordinator.lastMetrics = metrics
            coordinator.lastThumbnailRevision = thumbnailRevision
            textView.invalidateIntrinsicContentSize()
        } else if coordinator.lastThumbnailRevision != thumbnailRevision {
            coordinator.lastThumbnailRevision = thumbnailRevision
            if let storage = textView.textStorage {
                KotoInlineChipDocument.refreshChipAttachments(
                    in: storage,
                    layoutManager: textView.layoutManager,
                    style: style,
                    metrics: metrics,
                    appearance: textView.effectiveAppearance,
                    thumbnailLookup: thumbnailLookup
                )
            }
            textView.needsDisplay = true
        }
    }

    @MainActor
    public final class Coordinator {
        var lastText: String?
        var lastSkillNames: Set<String>?
        var lastStyle: KotoInlineChipStyle?
        var lastMetrics: KotoInlineChipMetrics?
        var lastThumbnailRevision: Int = -1
    }
}

/// Read-only `NSTextView` subclass that preserves lossless Markdown copy on selection,
/// re-renders chips on appearance changes, and yields cursor rects when a floating menu is open.
public final class KotoReadOnlyInlineChipNSTextView: NSTextView {
    var chipStyle: KotoInlineChipStyle = .onAccentBubble
    var chipMetrics: KotoInlineChipMetrics = .userMessage
    var thumbnailLookup: ((String) -> NSImage?)?

    /// Constructs a TextKit 1 `KotoReadOnlyInlineChipNSTextView` with an explicit `NSTextStorage`,
    /// `NSLayoutManager`, and `NSTextContainer` so `layoutManager` is always available for tight
    /// bubble sizing and attachment rendering.
    public static func makeTextKit1(maxWidth: CGFloat) -> KotoReadOnlyInlineChipNSTextView {
        let storage = NSTextStorage()
        let layoutManager = NSLayoutManager()
        let container = NSTextContainer(size: NSSize(width: maxWidth, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = false
        layoutManager.addTextContainer(container)
        storage.addLayoutManager(layoutManager)
        return KotoReadOnlyInlineChipNSTextView(frame: .zero, textContainer: container)
    }

    /// Measures the tight content size of all laid-out line fragments up to `maxWidth`, so short
    /// user bubbles hug their chips and text rather than expanding to `maxWidth`.
    public func measureTightSize(maxWidth: CGFloat, minLineHeight: CGFloat) -> CGSize {
        guard let layoutManager, let textContainer else {
            return CGSize(width: 1, height: ceil(minLineHeight))
        }
        let clampedMaxWidth = max(maxWidth, 1)
        textContainer.containerSize = NSSize(width: clampedMaxWidth, height: CGFloat.greatestFiniteMagnitude)
        layoutManager.ensureLayout(for: textContainer)
        let glyphRange = layoutManager.glyphRange(for: textContainer)
        guard glyphRange.length > 0 else {
            return CGSize(width: 1, height: ceil(minLineHeight))
        }
        var tightWidth: CGFloat = 0
        var totalHeight: CGFloat = 0
        layoutManager.enumerateLineFragments(forGlyphRange: glyphRange) { _, usedRect, _, _, _ in
            tightWidth = max(tightWidth, usedRect.maxX)
            totalHeight = max(totalHeight, usedRect.maxY)
        }
        if tightWidth <= 0 {
            let fallback = layoutManager.usedRect(for: textContainer)
            tightWidth = fallback.width
            totalHeight = max(totalHeight, fallback.height)
        }
        // Add a small 2pt horizontal breathing margin to avoid subpixel glyph clipping on wrap boundaries.
        let width = ceil(min(max(tightWidth + 2, 1), clampedMaxWidth))
        let height = ceil(max(minLineHeight, totalHeight))
        return CGSize(width: width, height: height)
    }

    public override func layout() {
        super.layout()
        let targetWidth = max(bounds.width, 1)
        if let textContainer, abs(textContainer.containerSize.width - targetWidth) > 0.5 {
            textContainer.containerSize = NSSize(width: targetWidth, height: CGFloat.greatestFiniteMagnitude)
        }
    }

    public override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        guard let storage = textStorage else { return }
        KotoInlineChipDocument.refreshChipAttachments(
            in: storage,
            layoutManager: layoutManager,
            style: chipStyle,
            metrics: chipMetrics,
            appearance: effectiveAppearance,
            thumbnailLookup: thumbnailLookup
        )
        needsDisplay = true
    }

    public override func writeSelection(
        to pboard: NSPasteboard,
        types: [NSPasteboard.PasteboardType]
    ) -> Bool {
        guard let storage = textStorage else {
            return super.writeSelection(to: pboard, types: types)
        }
        return KotoInlineChipDocument.writeSelection(
            selectedRanges: selectedRanges,
            in: storage,
            to: pboard
        )
    }

    public override func writeSelection(
        to pboard: NSPasteboard,
        type: NSPasteboard.PasteboardType
    ) -> Bool {
        guard let storage = textStorage,
              let handled = KotoInlineChipDocument.writeSelection(
                  selectedRanges: selectedRanges,
                  in: storage,
                  to: pboard,
                  type: type
              ) else {
            return super.writeSelection(to: pboard, type: type)
        }
        return handled
    }

    public override func resetCursorRects() {
        if KotoFloatingMenuHost.shared.isMenuPresented {
            discardCursorRects()
            return
        }
        super.resetCursorRects()
    }

    public override func mouseMoved(with event: NSEvent) {
        if KotoFloatingMenuHost.shared.isMenuPresented {
            return
        }
        super.mouseMoved(with: event)
    }

    public override func cursorUpdate(with event: NSEvent) {
        if KotoFloatingMenuHost.shared.isMenuPresented {
            return
        }
        super.cursorUpdate(with: event)
    }
}
#endif
