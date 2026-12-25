import KotoCore
import KotoProtocol
import SwiftUI
import Textual

// MARK: - Grok Build ADE Document Style for Textual `StructuredText`

/// Heading scale calibrated to 15pt transcript base:
/// H1 22/28, H2 19/26, H3 17/24, H4 15/24, H5/H6 13/18 (all Semibold 600, no GitHub bottom rules).
public struct KotoADEHeadingStyle: StructuredText.HeadingStyle {
    private static let fontScales: [CGFloat] = [
        22.0 / 15.0,
        19.0 / 15.0,
        17.0 / 15.0,
        15.0 / 15.0,
        13.0 / 15.0,
        13.0 / 15.0,
    ]

    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        let level = min(max(configuration.headingLevel, 1), 6)
        let scale = Self.fontScales[level - 1]
        let topSpacing: CGFloat = level == 1 ? 28 : 24
        let bottomSpacing: CGFloat = level <= 2 ? 12 : 6

        configuration.label
            .textual.fontScale(scale)
            .textual.lineSpacing(.fontScaled(0.22))
            .fontWeight(.semibold)
            .foregroundStyle(
                level >= 5
                    ? KotoDesignTokens.Colors.textSecondary
                    : KotoDesignTokens.Colors.textPrimary
            )
            .textual.blockSpacing(.init(top: topSpacing, bottom: bottomSpacing))
    }
}

/// Paragraph style calibrated to 15/24 (1.6×) rhythm and 12pt vertical spacing.
public struct KotoADEParagraphStyle: StructuredText.ParagraphStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .textual.lineSpacing(.fontScaled(0.38))
            .textual.blockSpacing(.init(top: 0, bottom: KotoDesignTokens.ADE.paragraphGap))
    }
}

/// The desktop RichMarkdown hierarchy, scaled relative to the mobile body font.
public struct KotoBubbleHeadingStyle: StructuredText.HeadingStyle {
    public func makeBody(configuration: Configuration) -> some View {
        let level = min(max(configuration.headingLevel, 1), 6)
        let sizes: [CGFloat] = [22, 20, 18, 17, 15, 15]
        configuration.label
            .textual.fontScale(sizes[level - 1] / 17)
            .fontWeight(.semibold)
            .foregroundStyle(level >= 5 ? KotoDesignTokens.Colors.textSecondary : KotoDesignTokens.Colors.textPrimary)
            .textual.blockSpacing(.init(top: level <= 2 ? 14 : 12, bottom: 10))
    }
}

public struct KotoBubbleQuoteStyle: StructuredText.BlockQuoteStyle {
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .padding(.leading, KotoDesignTokens.Spacing.md)
            .overlay(alignment: .leading) {
                Capsule()
                    .fill(KotoDesignTokens.Colors.borderPrimary)
                    .frame(width: KotoDesignTokens.ADE.blockquoteBarWidth)
            }
            .padding(.vertical, 2)
            .textual.blockSpacing(.init(top: 10, bottom: 10))
    }
}

public struct KotoBubbleListItemStyle: StructuredText.ListItemStyle {
    public func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            configuration.marker
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .monospacedDigit()
                .frame(minWidth: KotoDesignTokens.ADE.listIndent - 6, alignment: .trailing)
            configuration.block
        }
        .padding(.vertical, KotoDesignTokens.ADE.listItemGap / 2)
    }
}

/// Match the desktop RichMarkdown block gap while scaling with the iOS body font.
public struct KotoBubbleParagraphStyle: StructuredText.ParagraphStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .textual.lineSpacing(.fontScaled(0.26))
            .textual.blockSpacing(.init(top: 0, bottom: 10))
    }
}

/// Blockquote style with a 3pt full-pill leading bar (`borderSecondary`), 24pt leading indent, and `textSecondary` text.
public struct KotoADEBlockQuoteStyle: StructuredText.BlockQuoteStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 0) {
            Capsule(style: .continuous)
                .fill(KotoDesignTokens.Colors.borderSecondary)
                .frame(width: KotoDesignTokens.ADE.blockquoteBarWidth)

            configuration.label
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.leading, KotoDesignTokens.ADE.listIndent - KotoDesignTokens.ADE.blockquoteBarWidth)
        }
        .textual.blockSpacing(.init(top: 8, bottom: 20))
    }
}

/// List item style applying muted `textTertiary` markers and 6pt ADE vertical rhythm.
public struct KotoADEListItemStyle: StructuredText.ListItemStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            configuration.marker
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .monospacedDigit()
            configuration.block
        }
        .padding(.bottom, KotoDesignTokens.ADE.listItemGap)
    }
}

/// Table style with 8pt continuous corner radius, 1pt `borderSecondary` grid, and `fillQuaternary` header background.
public struct KotoADETableStyle: StructuredText.TableStyle {
    private static let borderWidth: CGFloat = KotoDesignTokens.hairlineWidth

    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
        Overflow { state in
            configuration.label
                .background(KotoDesignTokens.Colors.paneBackground)
                .textual.tableBackground { layout in
                    Canvas { context, _ in
                        if let firstRow = layout.rowIndices.first {
                            let headerRect = layout.rowBounds(firstRow)
                            context.fill(
                                Path(headerRect.integral),
                                with: .style(KotoDesignTokens.Colors.fillQuaternary)
                            )
                        }
                    }
                }
                .textual.tableOverlay { layout in
                    Canvas { context, _ in
                        for divider in layout.horizontalDividers() {
                            context.fill(
                                Path(CGRect(x: divider.minX, y: divider.midY, width: divider.width, height: Self.borderWidth)),
                                with: .style(KotoDesignTokens.Colors.borderSecondary)
                            )
                        }
                    }
                }
                .clipShape(shape)
                .overlay(
                    shape.strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: Self.borderWidth)
                )
                .frame(minWidth: state.containerWidth, alignment: .leading)
        }
        .textual.tableCellSpacing(horizontal: Self.borderWidth, vertical: Self.borderWidth)
        .textual.blockSpacing(.init(top: 8, bottom: 20))
    }
}

public struct KotoADETableCellStyle: StructuredText.TableCellStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 14).monospacedDigit())
            .fontWeight(configuration.row == 0 ? .semibold : .regular)
            .fixedSize(horizontal: true, vertical: false)
            .foregroundStyle(
                configuration.row == 0
                    ? KotoDesignTokens.Colors.textSecondary
                    : KotoDesignTokens.Colors.textPrimary
            )
            .padding(.vertical, 8)
            .padding(.horizontal, 12)
            .textual.lineSpacing(.fontScaled(0.22))
    }
}

public struct KotoADEThematicBreakStyle: StructuredText.ThematicBreakStyle {
    public init() {}

    public func makeBody(configuration _: Configuration) -> some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderTertiary)
            .frame(height: KotoDesignTokens.hairlineWidth)
            .textual.blockSpacing(.init(top: 20, bottom: 20))
    }
}

/// Solid-surface ADE code block style (12/20pt, 8pt radius, 1pt `borderSecondary`).
/// Pure language code blocks omit any persistent top header bar and instead present a top-right
/// 20×20pt icon-only copy button (hover-revealed on macOS, subtly always-visible on iOS).
public struct KotoCodeBlockStyle: StructuredText.CodeBlockStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        KotoADECodeBlockBodyView(configuration: configuration)
    }
}

private struct KotoADECodeBlockBodyView: View {
    let configuration: StructuredText.CodeBlockStyleConfiguration
    @State private var isHovered = false
    @Environment(\.kotoCopyFeedback) private var copyFeedback
    @State private var isCopied = false
    @State private var resetTask: Task<Void, Never>?

    private var showsCopyButton: Bool {
        #if os(iOS)
        return true
        #else
        return isHovered || isCopied
        #endif
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)

        ZStack(alignment: .topTrailing) {
            Overflow {
                configuration.label
                    .textual.fontScale(12.0 / 15.0)
                    .textual.lineSpacing(.fontScaled(0.42))
                    .fixedSize(horizontal: false, vertical: true)
                    .monospaced()
                    .padding(.horizontal, KotoDesignTokens.ADE.codeBlockPaddingInline)
                    .padding(.vertical, KotoDesignTokens.ADE.codeBlockPaddingBlock)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            Button {
                guard !isCopied else { return }
                configuration.codeBlock.copyToPasteboard()
                triggerCopiedFeedback()
            } label: {
                KotoIcon(
                    isCopied ? .check : .copy,
                    trigger: isCopied,
                    size: 12
                )
                .foregroundStyle(
                    isCopied
                        ? KotoDesignTokens.Colors.iconSecondary
                        : KotoDesignTokens.Colors.iconTertiary
                )
                .frame(
                    width: KotoDesignTokens.ADE.codeBlockCopySize,
                    height: KotoDesignTokens.ADE.codeBlockCopySize
                )
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                        .fill(KotoDesignTokens.Colors.codeBlockBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
                )
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help(isCopied ? "已复制" : "复制代码")
            .padding(.top, 8)
            .padding(.trailing, 8)
            .opacity(showsCopyButton ? 1.0 : 0.0)
            .allowsHitTesting(showsCopyButton)
            .animation(.easeInOut(duration: 0.12), value: showsCopyButton)
        }
        .background(shape.fill(KotoDesignTokens.Colors.codeBlockBackground))
        .overlay(shape.strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth))
        .textual.blockSpacing(.init(top: 8, bottom: 20))
        .onHover { hovering in
            isHovered = hovering
        }
        .onDisappear {
            resetTask?.cancel()
            resetTask = nil
        }
    }

    private func triggerCopiedFeedback() {
        if let copyFeedback {
            copyFeedback()
            return
        }
        resetTask?.cancel()
        withAnimation(.easeInOut(duration: 0.12)) {
            isCopied = true
        }
        let durationMs = KotoDesignTokens.ADE.copyFeedbackDurationMs
        resetTask = Task {
            try? await Task.sleep(for: .milliseconds(durationMs))
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.14)) {
                isCopied = false
            }
        }
    }
}

/// Complete Grok Build ADE StructuredText document style.
public struct KotoADEDocumentStyle: StructuredText.Style {
    public let inlineStyle: InlineStyle = InlineStyle()
        .code(
            .monospaced,
            .fontScale(13.0 / 15.0),
            .backgroundColor(KotoDesignTokens.Colors.inlineCodeBackground)
        )
        .strong(.fontWeight(.semibold))
        .strikethrough(
            .strikethroughStyle(.single),
            .foregroundColor(KotoDesignTokens.Colors.textTertiary)
        )
        .link(.foregroundColor(KotoDesignTokens.Colors.accentText))

    public let headingStyle = KotoADEHeadingStyle()
    public let paragraphStyle = KotoADEParagraphStyle()
    public let blockQuoteStyle = KotoADEBlockQuoteStyle()
    public let codeBlockStyle = KotoCodeBlockStyle()
    public let listItemStyle = KotoADEListItemStyle()
    public let unorderedListMarker: StructuredText.HierarchicalSymbolListMarker = .hierarchical(.disc, .circle, .square)
    public let orderedListMarker: StructuredText.DecimalListMarker = .decimal
    public let tableStyle = KotoADETableStyle()
    public let tableCellStyle = KotoADETableCellStyle()
    public let thematicBreakStyle = KotoADEThematicBreakStyle()

    public init() {}
}

/// Compact bubble StructuredText document style for Mind Session assistant bubbles.
public struct KotoBubbleDocumentStyle: StructuredText.Style {
    public let inlineStyle: InlineStyle = InlineStyle()
        .code(
            .monospaced,
            .fontScale(13.5 / 17.0),
            .backgroundColor(KotoDesignTokens.Colors.inlineCodeBackground.opacity(0.85))
        )
        .strong(.fontWeight(.semibold))
        .strikethrough(
            .strikethroughStyle(.single),
            .foregroundColor(KotoDesignTokens.Colors.textTertiary)
        )
        .link(.foregroundColor(KotoDesignTokens.Colors.accentText))

    public let headingStyle = KotoBubbleHeadingStyle()
    public let paragraphStyle = KotoBubbleParagraphStyle()
    public let blockQuoteStyle = KotoBubbleQuoteStyle()
    public let codeBlockStyle = KotoCodeBlockStyle()
    public let listItemStyle = KotoBubbleListItemStyle()
    public let unorderedListMarker: StructuredText.HierarchicalSymbolListMarker = .hierarchical(.disc, .circle, .square)
    public let orderedListMarker: StructuredText.DecimalListMarker = .decimal
    public let tableStyle = KotoADETableStyle()
    public let tableCellStyle = KotoADETableCellStyle()
    public let thematicBreakStyle = KotoADEThematicBreakStyle()

    public init() {}
}

// MARK: - Streaming Markdown View

private struct SessionFileAttachment: Textual.Attachment {
    let path: String
    var description: String { "" }
    var selectionStyle: AttachmentSelectionStyle { .text }

    var body: some View {
        KotoFileIcon(path: path).padding(.trailing, KotoDesignTokens.Spacing.xxs)
    }

    #if os(iOS)
    func baselineOffset(in environment: TextEnvironmentValues) -> CGFloat {
        let capHeight = UIFont.systemFont(ofSize: KotoInlineChipMetrics.userMessage.fontSize).capHeight
        return (capHeight - KotoDesignTokens.Icon.Size.base) / 2
    }
    #endif

    func sizeThatFits(_ proposal: ProposedViewSize, in environment: TextEnvironmentValues) -> CGSize {
        let side = KotoDesignTokens.Icon.Size.base
        return CGSize(width: side + KotoDesignTokens.Spacing.xxs, height: side)
    }
}

/// Converts workspace destinations to in-app URLs, including inline file and line references.
/// Operates on parsed runs so fenced code and ordinary web links stay unchanged.
struct KotoSessionPathMarkdownParser: MarkupParser {
    let cwd: String
    var cache: KotoBubbleMarkdownCache? = nil

    func attributedString(for input: String) throws -> AttributedString {
        var result = try cache?.attributedString(for: input) ?? AttributedStringMarkdownParser.markdown().attributedString(for: input)
        var hasFileLinks = false
        for run in Array(result.runs) {
            let location: KotoSessionFileLocation?
            if let link = run.link {
                location = KotoSessionFileLocation(url: link, cwd: cwd)
            } else if run.inlinePresentationIntent?.contains(.code) == true {
                let text = String(result[run.range].characters)
                guard !text.contains(where: \.isNewline), let url = URL(string: text),
                      let target = KotoSessionFileLocation(url: url, cwd: cwd), target.lines != nil else { continue }
                location = target
            } else {
                continue
            }
            if let url = location?.previewURL {
                result[run.range].link = url
                hasFileLinks = true
            }
        }
        guard hasFileLinks else { return result }
        // Group across inline emphasis so one destination receives one icon.
        var decorated = AttributedString()
        for (link, range) in result.runs[\.link] {
            let label = result[range]
            if let link, link.scheme == KotoSessionFileLocation.previewURLScheme,
               let location = KotoSessionFileLocation(url: link, cwd: cwd),
               let attributes = label.runs.first?.attributes {
                var icon = AttributedString("\u{FFFC}", attributes: attributes)
                icon.textual.attachment = AnyAttachment(SessionFileAttachment(path: location.path))
                decorated.append(icon)
                if let lines = location.lines, String(label.characters) == (location.path as NSString).lastPathComponent {
                    decorated.append(AttributedString(label))
                    let suffix = lines.lowerBound == lines.upperBound
                        ? ":\(lines.lowerBound)" : ":\(lines.lowerBound)–\(lines.upperBound)"
                    decorated.append(AttributedString(suffix, attributes: attributes))
                    continue
                }
            }
            decorated.append(AttributedString(label))
        }
        return decorated
    }
}

/// Keep formatted text and image descriptions, but never grant a document
/// access to adjacent files, network resources, or application URL handlers.
struct KotoPreviewMarkdownParser: MarkupParser {
    func attributedString(for input: String) throws -> AttributedString {
        var document = try AttributedStringMarkdownParser.markdown().attributedString(for: input)
        document.imageURL = nil
        document.textual.emojiURL = nil
        document.link = nil
        return document
    }
}

/// Owned by one conversation. NSCache synchronizes access and each miss uses a
/// fresh Foundation parse with Textual's default attributes and no extensions.
/// This keeps background work independent of Textual's main-actor view parser.
nonisolated public final class KotoBubbleMarkdownCache: MarkupParser, @unchecked Sendable, Equatable {
    private final class Document {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private let documents = NSCache<NSString, Document>()

    public init() {
        documents.countLimit = 128
        documents.totalCostLimit = 2 * 1024 * 1024
    }

    public static func == (lhs: KotoBubbleMarkdownCache, rhs: KotoBubbleMarkdownCache) -> Bool {
        lhs === rhs
    }

    public func attributedString(for input: String) throws -> AttributedString {
        let key = input as NSString
        if let hit = documents.object(forKey: key) { return hit.value }
        let result = try AttributedString(markdown: input, including: AttributeScopes.TextualAttributes.self)
        documents.setObject(Document(result), forKey: key, cost: input.utf8.count)
        return result
    }
}

/// Streaming Markdown rendered using the ADE document or compact bubble typography.
public struct KotoStreamingMarkdownView: View, Equatable {
    private let markdown: String
    private let isStreaming: Bool
    private let hugging: Bool
    private let sessionCwd: String?
    private let isolatedPreview: Bool
    private let bubbleCache: KotoBubbleMarkdownCache?

    public init(
        markdown: String, isStreaming: Bool = false, hugging: Bool = false,
        sessionCwd: String? = nil, isolatedPreview: Bool = false,
        bubbleCache: KotoBubbleMarkdownCache? = nil
    ) {
        self.bubbleCache = bubbleCache
        self.markdown = markdown
        self.isStreaming = isStreaming
        self.hugging = hugging
        self.sessionCwd = sessionCwd
        self.isolatedPreview = isolatedPreview
    }

    public var body: some View {
        if hugging {
            bubbleContent
        } else {
            documentContent
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var documentParser: any MarkupParser {
        if isolatedPreview { return KotoPreviewMarkdownParser() }
        if let sessionCwd { return KotoSessionPathMarkdownParser(cwd: sessionCwd, cache: isStreaming ? nil : bubbleCache) }
        if !isStreaming, let bubbleCache { return bubbleCache }
        return AttributedStringMarkdownParser.markdown()
    }

    @ViewBuilder
    private var documentContent: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            if !markdown.isEmpty {
                StructuredText(markdown, parser: documentParser)
                    .font(KotoDesignTokens.Typography.transcriptBody)
                    .lineSpacing(KotoDesignTokens.Typography.LineSpacing.transcript)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .textual.structuredTextStyle(KotoADEDocumentStyle())
                    .textual.overflowMode(.scroll)
                    .textual.textSelection(.enabled)
                    .tint(KotoDesignTokens.Colors.accentText)
            }

            if isStreaming && markdown.isEmpty {
                KotoStreamingPulseIndicator()
            }
        }
    }

    private var bubbleParser: any MarkupParser {
        if !isStreaming, let bubbleCache { return bubbleCache }
        return AttributedStringMarkdownParser.markdown()
    }

    @ViewBuilder
    private var bubbleContent: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xxs) {
            if !markdown.isEmpty {
                StructuredText(markdown, parser: bubbleParser)
                    .font(.body)
                    .lineSpacing(KotoDesignTokens.Typography.LineSpacing.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .textual.structuredTextStyle(KotoBubbleDocumentStyle())
                    .textual.overflowMode(.scroll)
                    .textual.textSelection(.enabled)
                    .tint(KotoDesignTokens.Colors.accentText)
            }

            if isStreaming && markdown.isEmpty {
                KotoStreamingPulseIndicator()
            }
        }
    }
}

/// Show a single planning status until visible output takes over.
/// Automatically disables pulsing animation when `accessibilityReduceMotion` is active.
public struct KotoStreamingPulseIndicator: View {
    public init() {}

    public var body: some View {
        Text("正在规划下一步")
            .font(KotoDesignTokens.Typography.transcriptBody)
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary.opacity(0.6))
            .modifier(KotoADEShimmerModifier(isActive: true))
    }
}

#if os(iOS)
private struct PromptReference: Textual.Attachment {
    let segment: KotoComposerInlineSegment
    var description: String { segment.plainText }
    var selectionStyle: AttachmentSelectionStyle { .text }

    var body: some View {
        KotoInlineChipView(segment: segment, style: .inlineReference, metrics: .inlineReference)
            .frame(width: chipSize.width, height: chipSize.height)
    }

    func baselineOffset(in environment: TextEnvironmentValues) -> CGFloat { -4 }

    func sizeThatFits(_ proposal: ProposedViewSize, in environment: TextEnvironmentValues) -> CGSize {
        chipSize
    }

    private var chipSize: CGSize {
        let metrics = KotoInlineChipMetrics.inlineReference
        let label: String
        switch segment.displaySegment {
        case .file(let name, _, _), .skill(let name): label = name
        case .text(let value): label = value
        }
        let width = (label as NSString).size(withAttributes: [
            .font: UIFont.systemFont(ofSize: metrics.fontSize)
        ]).width
        return CGSize(width: min(ceil(width) + metrics.iconSize + metrics.iconLabelSpacing + 4,
                                 metrics.maxChipWidth),
                      height: metrics.chipHeight)
    }
}

private struct PromptParser: MarkupParser, Hashable {
    let files: [String]
    let attachmentIDs: [String]
    let images: Set<Int>
    let skills: Set<String>

    func attributedString(for input: String) throws -> AttributedString {
        var result = AttributedString()
        for part in SentPromptPart.layout(input, skills: skills, files: files, attachmentIDs: attachmentIDs) {
            let segment = part.segment
            if case .text(let value) = segment {
                result.append(AttributedString(value))
            } else {
                var reference = AttributedString("\u{FFFC}")
                reference.textual.attachment = AnyAttachment(PromptReference(segment: segment))
                if let index = part.attachmentIndex, images.contains(index) || part.opensAttachment {
                    reference.link = URL(string: "koto-sent-attachment://preview/\(index)")
                } else if case .file(_, let path, _) = segment.displaySegment, !path.hasSuffix("/"),
                   let url = URL(string: path), let location = KotoSessionFileLocation(url: url, cwd: "") {
                    reference.link = location.previewURL
                }
                result.append(reference)
            }
        }
        return result
    }
}

public struct KotoSentPrompt: View {
    let text: String
    private let parser: PromptParser
    private let openAttachment: (Int) -> Void
    @Environment(\.openURL) private var openURL

    public init(
        text: String,
        skills: Set<String>,
        attachments: [KotoAttachmentMetadata] = [],
        openAttachment: @escaping (Int) -> Void = { _ in }
    ) {
        self.text = text
        self.parser = PromptParser(
            files: attachments.map(\.filename),
            attachmentIDs: attachments.map(\.attachmentId),
            images: Set(attachments.indices.filter { attachments[$0].kind == .image }),
            skills: skills
        )
        self.openAttachment = openAttachment
    }

    public var body: some View {
        StructuredText(text, parser: parser)
            .id(parser)
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == "koto-sent-attachment" else {
                    openURL(url)
                    return .handled
                }
                guard let index = Int(url.lastPathComponent), parser.files.indices.contains(index) else {
                    return .discarded
                }
                openAttachment(index)
                return .handled
            })
            .textual.textSelection(.enabled)
            .contextMenu {
                Button { UIPasteboard.general.string = text } label: {
                    KotoIconLabel("复制消息", icon: .copy)
                }
            }
    }
}
#endif
