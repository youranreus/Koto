import SwiftUI
#if canImport(AppKit)
import AppKit
#endif

/// Visual surface style for inline mention & skill chips.
public enum KotoInlineChipStyle: Equatable, Hashable, Sendable {
    /// Standard blue/purple text on neutral composer or transcript surfaces.
    case standard
    /// Desktop inline references inherit the message weight and accent.
    case inlineReference
    /// High-contrast text on accented user message bubbles.
    case onAccentBubble

    func usesBoldLabel(for segment: KotoComposerInlineSegment) -> Bool {
        self != .inlineReference
    }
}

/// Fixed line-height and icon geometry metrics ensuring zero line-height jitter in mixed text + chips.
public struct KotoInlineChipMetrics: Equatable, Hashable, Sendable {
    public let fontSize: CGFloat
    public let chipHeight: CGFloat
    public let lineHeight: CGFloat
    public let cornerRadius: CGFloat
    public let horizontalPadding: CGFloat
    public let iconSize: CGFloat
    public let iconLabelSpacing: CGFloat
    public let maxChipWidth: CGFloat

    public init(
        fontSize: CGFloat,
        chipHeight: CGFloat,
        lineHeight: CGFloat,
        cornerRadius: CGFloat = KotoDesignTokens.Radius.md,
        horizontalPadding: CGFloat = 0,
        iconSize: CGFloat = 13,
        iconLabelSpacing: CGFloat = 4,
        maxChipWidth: CGFloat = 240
    ) {
        self.fontSize = fontSize
        self.chipHeight = chipHeight
        self.lineHeight = lineHeight
        self.cornerRadius = cornerRadius
        self.horizontalPadding = horizontalPadding
        self.iconSize = iconSize
        self.iconLabelSpacing = iconLabelSpacing
        self.maxChipWidth = maxChipWidth
    }

    /// Metrics calibrated for the Coding Session composer (`14pt` body, `22pt` fixed line height).
    public static let composer = KotoInlineChipMetrics(
        fontSize: KotoGeneratedTokens.TypographyScale.base.size,
        chipHeight: 17,
        lineHeight: 22,
        iconSize: 15
    )

    #if os(iOS)
    public static let inlineReference = KotoInlineChipMetrics(
        fontSize: 17, chipHeight: 21, lineHeight: 22, iconSize: 15
    )
    #endif

    /// Metrics calibrated for sent user message bubbles (`15pt` body, `24pt` fixed line height).
    public static let userMessage = KotoInlineChipMetrics(
        fontSize: KotoGeneratedTokens.TypographyScale.lg.size,
        chipHeight: 21,
        lineHeight: 24,
        iconSize: 15
    )

    #if os(macOS)
    /// Layout offset for TextKit. The artwork is centered independently inside these bounds.
    public func baselineOffset(for font: NSFont) -> CGFloat {
        let raw = ((font.ascender + font.descender) - chipHeight) / 2.0
        let centered = (raw * 2.0).rounded() / 2.0
        // Keep the attachment inside the font descent. Otherwise TextKit moves the
        // surrounding baseline when a materialized chip is inserted into a sent line.
        return max(ceil(font.descender), centered)
    }

    fileprivate func artworkCenterY(for font: NSFont) -> CGFloat {
        (font.ascender + font.descender) / 2 - baselineOffset(for: font)
    }
    #endif
}

/// SwiftUI inline chip view matching the `KotoInlineChipRenderer` appearance.
public struct KotoInlineChipView: View {
    private let segment: KotoComposerInlineSegment
    private let style: KotoInlineChipStyle
    private let metrics: KotoInlineChipMetrics

    public init(
        segment: KotoComposerInlineSegment,
        style: KotoInlineChipStyle = .standard,
        metrics: KotoInlineChipMetrics = .composer
    ) {
        self.segment = segment.displaySegment
        self.style = style
        self.metrics = metrics
    }

    public var body: some View {
        let tint: Color = {
            if style == .inlineReference { return KotoDesignTokens.Colors.accentText }
            if style == .onAccentBubble { return KotoDesignTokens.Colors.textOnPrimary }
            if case .skill = segment { return KotoDesignTokens.Colors.mentionSkillText }
            return KotoDesignTokens.Colors.mentionFileText
        }()

        HStack(spacing: metrics.iconLabelSpacing) {
            leadingIcon(tint: tint)
            Text(displayTitle)
                .font(.system(size: metrics.fontSize, weight: style.usesBoldLabel(for: segment) ? .bold : .regular))
                .foregroundStyle(tint)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(.horizontal, metrics.horizontalPadding)
        .frame(height: metrics.chipHeight)
        .frame(maxWidth: metrics.maxChipWidth, alignment: .leading)
    }

    private var displayTitle: String {
        switch segment {
        case .text(let value):
            return value
        case .file(let basename, _, _):
            return basename
        case .skill(let name):
            return name
        }
    }

    @ViewBuilder
    private func leadingIcon(tint: Color) -> some View {
        switch segment {
        case .file(_, let relativePath, _):
            if relativePath.hasSuffix("/") {
                KotoIcon(.folder, size: metrics.iconSize, color: KotoDesignTokens.Colors.iconSecondary)
            } else {
                KotoFileIcon(path: relativePath, size: metrics.iconSize)
            }
        case .skill:
            KotoIcon(.zap, size: metrics.iconSize)
                .foregroundStyle(tint)
        case .text:
            EmptyView()
        }
    }
}

#if os(macOS)
/// Offscreen Retina renderer producing equal-height `NSImage` labels for `NSTextAttachment` inline chips.
@MainActor
public enum KotoInlineChipRenderer {
    public static func renderChipImage(
        for segment: KotoComposerInlineSegment,
        thumbnail: NSImage? = nil,
        style: KotoInlineChipStyle = .standard,
        metrics: KotoInlineChipMetrics = .composer,
        appearance: NSAppearance? = nil,
        scale: CGFloat = 2.0,
        textFont: NSFont? = nil
    ) -> NSImage {
        let effectiveAppearance = appearance ?? NSApp?.effectiveAppearance ?? NSAppearance(named: .aqua)
        var rendered = NSImage(size: NSSize(width: metrics.chipHeight, height: metrics.chipHeight))

        let drawBlock = {
            rendered = drawChip(
                for: segment.displaySegment,
                thumbnail: thumbnail,
                style: style,
                metrics: metrics,
                scale: scale,
                textFont: textFont ?? NSFont.systemFont(ofSize: metrics.fontSize)
            )
        }

        if let effectiveAppearance {
            effectiveAppearance.performAsCurrentDrawingAppearance(drawBlock)
        } else {
            drawBlock()
        }

        return rendered
    }

    private static func tintTemplateImage(_ template: NSImage, color: NSColor, size: CGFloat) -> NSImage {
        let image = NSImage(size: NSSize(width: size, height: size))
        image.lockFocus()
        defer { image.unlockFocus() }
        let rect = NSRect(x: 0, y: 0, width: size, height: size)
        template.draw(in: rect)
        color.set()
        rect.fill(using: .sourceAtop)
        image.isTemplate = false
        return image
    }

    private static func drawChip(
        for segment: KotoComposerInlineSegment,
        thumbnail: NSImage?,
        style: KotoInlineChipStyle,
        metrics: KotoInlineChipMetrics,
        scale: CGFloat,
        textFont: NSFont
    ) -> NSImage {
        let tint: NSColor
        if style == .onAccentBubble {
            tint = KotoDesignTokens.Colors.adaptiveNSColor(KotoGeneratedTokens.Text.onPrimary)
        } else if case .skill = segment {
            tint = KotoDesignTokens.Colors.adaptiveNSColor(KotoGeneratedTokens.Mentions.skillText)
        } else {
            tint = KotoDesignTokens.Colors.adaptiveNSColor(KotoGeneratedTokens.Mentions.fileText)
        }
        let title: String
        switch segment {
        case .text(let value):
            title = value
        case .file(let basename, _, _):
            title = basename
        case .skill(let name):
            title = name
        }

        let labelFont = NSFont.systemFont(ofSize: metrics.fontSize, weight: style.usesBoldLabel(for: segment) ? .bold : .regular)
        let paragraphStyle = NSMutableParagraphStyle()
        paragraphStyle.lineBreakMode = .byTruncatingMiddle
        let textAttributes: [NSAttributedString.Key: Any] = [
            .font: labelFont,
            .foregroundColor: tint,
            .paragraphStyle: paragraphStyle,
        ]

        let rawTextSize = (title as NSString).size(withAttributes: textAttributes)
        let chromeWidth = metrics.horizontalPadding * 2 + metrics.iconSize + metrics.iconLabelSpacing
        let maxTextWidth = max(24, metrics.maxChipWidth - chromeWidth)
        let clampedTextWidth = ceil(min(rawTextSize.width, maxTextWidth))
        let totalWidth = ceil(chromeWidth + clampedTextWidth)
        let size = NSSize(width: totalWidth, height: metrics.chipHeight)

        let image = NSImage(size: size)
        image.lockFocus()
        defer { image.unlockFocus() }

        // Leading icon or rounded-square image thumbnail
        let artworkCenterY = metrics.artworkCenterY(for: textFont)
        let iconOriginY = artworkCenterY - metrics.iconSize / 2
        let iconRect = NSRect(
            x: metrics.horizontalPadding,
            y: iconOriginY,
            width: metrics.iconSize,
            height: metrics.iconSize
        )

        switch segment {
        case .file(_, let relativePath, let isImage):
            if isImage, let thumbnail {
                drawRoundedThumbnail(thumbnail, in: iconRect)
            } else if !relativePath.hasSuffix("/"),
                      let image = KotoFileIcon.image(
                        path: relativePath,
                        dark: NSAppearance.currentDrawing().bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
                      ) {
                NSImage(cgImage: image, size: iconRect.size).draw(in: iconRect)
            } else {
                let icon = KotoIconImage.nsImage(relativePath.hasSuffix("/") ? .folder : .file, size: metrics.iconSize, scale: scale)
                let neutral = KotoDesignTokens.Colors.adaptiveNSColor(KotoGeneratedTokens.Icons.secondary)
                tintTemplateImage(icon, color: neutral, size: metrics.iconSize).draw(in: iconRect)
            }
        case .skill:
            let template = KotoIconImage.nsImage(.bookOpen, size: metrics.iconSize, scale: scale)
            let tinted = tintTemplateImage(template, color: tint, size: metrics.iconSize)
            tinted.draw(in: iconRect)
        case .text:
            break
        }

        // Vertically centered label
        let textX = metrics.horizontalPadding + metrics.iconSize + metrics.iconLabelSpacing
        let textHeight = ceil(rawTextSize.height)
        let textY = artworkCenterY - textHeight / 2
        let textRect = NSRect(x: textX, y: textY, width: clampedTextWidth, height: textHeight)
        (title as NSString).draw(
            with: textRect,
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
            attributes: textAttributes
        )

        image.isTemplate = false
        return image
    }

    private static func drawRoundedThumbnail(_ thumbnail: NSImage, in rect: NSRect) {
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }

        let clipPath = NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3)
        clipPath.addClip()

        let srcSize = thumbnail.size
        if srcSize.width > 0, srcSize.height > 0 {
            let scaleX = rect.width / srcSize.width
            let scaleY = rect.height / srcSize.height
            let fillScale = max(scaleX, scaleY)
            let drawWidth = srcSize.width * fillScale
            let drawHeight = srcSize.height * fillScale
            let drawRect = NSRect(
                x: rect.midX - drawWidth / 2.0,
                y: rect.midY - drawHeight / 2.0,
                width: drawWidth,
                height: drawHeight
            )
            thumbnail.draw(in: drawRect, from: .zero, operation: .sourceOver, fraction: 1.0)
        } else {
            thumbnail.draw(in: rect)
        }
    }


}

/// `NSTextAttachment` carrying an inline file/image/skill chip image with exact baseline centering
/// and its lossless plain-text Markdown representation for copy/serialization.
public final class KotoInlineChipAttachment: NSTextAttachment {
    public let segment: KotoComposerInlineSegment
    public let plainTextRepresentation: String
    public let metrics: KotoInlineChipMetrics
    public let textFont: NSFont

    @MainActor
    public init(
        segment: KotoComposerInlineSegment,
        thumbnail: NSImage? = nil,
        style: KotoInlineChipStyle = .standard,
        metrics: KotoInlineChipMetrics = .composer,
        textFont: NSFont? = nil,
        appearance: NSAppearance? = nil
    ) {
        self.segment = segment
        self.plainTextRepresentation = segment.plainText
        self.metrics = metrics
        self.textFont = textFont ?? NSFont.systemFont(ofSize: metrics.fontSize, weight: .regular)
        super.init(data: nil, ofType: nil)
        self.image = KotoInlineChipRenderer.renderChipImage(
            for: segment,
            thumbnail: thumbnail,
            style: style,
            metrics: metrics,
            appearance: appearance,
            textFont: self.textFont
        )
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public override func attachmentBounds(
        for textContainer: NSTextContainer?,
        proposedLineFragment lineFrag: CGRect,
        glyphPosition position: CGPoint,
        characterIndex charIndex: Int
    ) -> CGRect {
        let width = image?.size.width ?? metrics.chipHeight
        let baselineY = metrics.baselineOffset(for: textFont)
        return CGRect(x: 0, y: baselineY, width: width, height: metrics.chipHeight)
    }
}
#endif
