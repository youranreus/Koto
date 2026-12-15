#if os(macOS)
import ImageIO
import KotoCore
import PDFKit
import SwiftUI

/// Receives bytes only. The renderer never learns the local or remote workspace URL.
public struct KotoDocumentPreview: View {
    private enum Content {
        case markdown(String)
        case svg(NSImage)
        case image(CGImage)
        case pdf(PDFDocument)
        case damaged
    }

    private let content: Content
    private var initialY = 0
    private var onScroll: (Int) -> Void = { _ in }
    @State private var position = ScrollPosition()

    public func restoringScroll(_ y: Int, onScroll: @escaping (Int) -> Void) -> Self {
        var copy = self
        copy.initialY = y
        copy.onScroll = onScroll
        return copy
    }

    public init(format: KotoDocumentFormat, data: Data) {
        switch format {
        case .markdown:
            content = data.contains(0) ? .damaged : String(data: data, encoding: .utf8).map(Content.markdown) ?? .damaged
        case .svg: content = KotoSVGDocument.image(data).map(Content.svg) ?? .damaged
        case .image: content = Self.raster(data).map(Content.image) ?? .damaged
        case .pdf: content = Self.pdf(data).map(Content.pdf) ?? .damaged
        }
    }

    public var body: some View {
        switch content {
        case .markdown(let text):
            ScrollView {
                KotoStreamingMarkdownView(markdown: text, isolatedPreview: true)
                    .padding(.vertical, KotoDesignTokens.Spacing.sm)
            }
            .scrollPosition($position)
            .onAppear { position.scrollTo(y: CGFloat(initialY)) }
            .onScrollGeometryChange(for: Int.self) { geometry in
                max(0, Int(geometry.contentOffset.y.rounded()))
            } action: { _, y in
                if position.isPositionedByUser { onScroll(y) }
            }
        case .svg(let image): Image(nsImage: image).resizable().scaledToFit()
        case .image(let image): RasterPreview(image: image)
        case .pdf(let document): PDFPreview(document: document)
        case .damaged:
            Text("文件已损坏或格式不受支持，无法预览")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
    }

    static func pdf(_ data: Data) -> PDFDocument? {
        guard let document = PDFDocument(data: data), !document.isLocked,
              document.pageCount > 0, document.page(at: 0) != nil else { return nil }
        return document
    }

    static func raster(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              ["public.png", "public.jpeg", "com.compuserve.gif", "org.webmproject.webp",
               "public.heic", "public.heif", "public.tiff", "com.microsoft.bmp", "public.avif"].contains(type),
              CGImageSourceGetStatus(source) == .statusComplete else { return nil }
        // Bound decoded memory independently of the compressed file size.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 4096
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
}

private struct RasterPreview: View {
    let image: CGImage
    @State private var scale: CGFloat?

    var body: some View {
        GeometryReader { geometry in
            let width = CGFloat(image.width)
            let height = CGFloat(image.height)
            let fit = min(geometry.size.width / width, geometry.size.height / height)
            let zoom = scale ?? fit
            ScrollView([.horizontal, .vertical]) {
                Image(decorative: image, scale: 1)
                    .resizable()
                    .frame(width: width * zoom, height: height * zoom)
                    .frame(minWidth: geometry.size.width, minHeight: geometry.size.height)
            }
            .overlay(alignment: .bottom) {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    KotoIconButton(.circleMinus, size: .xs, accessibilityLabel: "缩小") { scale = zoom / 1.25 }
                        .disabled(zoom <= 0.01)
                    Button(Double(zoom).formatted(.percent.precision(.fractionLength(0)))) { scale = 1 }
                        .monospacedDigit().help("原始大小").kotoPointerCursor()
                    KotoIconButton(.circlePlus, size: .xs, accessibilityLabel: "放大") { scale = zoom * 1.25 }
                        .disabled(zoom >= 16)
                    Button("适应窗口") { scale = nil }.kotoPointerCursor()
                }
                .buttonStyle(.plain)
                .padding(KotoDesignTokens.Spacing.sm)
                .kotoFloatingControlGlass()
                .padding(.bottom, KotoDesignTokens.Spacing.sm)
            }
        }
    }
}

private struct PDFPreview: NSViewRepresentable {
    final class Reader: PDFView {
        override func perform(_ action: PDFAction) {
            if action is PDFActionGoTo { super.perform(action) }
        }
    }

    func makeNSView(context: Context) -> Reader {
        let view = Reader()
        view.document = document
        view.displayMode = .singlePageContinuous
        view.autoScales = true
        return view
    }

    let document: PDFDocument
    func updateNSView(_ view: Reader, context: Context) {}
}

/// Pass only a static SVG subtree to AppKit. No document URL, processing
/// instructions, active elements, external stylesheets or resource references.
enum KotoSVGDocument {
    private static let elements: Set<String> = [
        "svg", "g", "defs", "path", "rect", "circle", "ellipse", "line", "polygon",
        "polyline", "text", "tspan", "title", "desc", "use", "symbol", "clipPath",
        "mask", "pattern", "linearGradient", "radialGradient", "stop", "marker", "style"
    ]

    static func image(_ data: Data) -> NSImage? {
        guard let text = String(data: data, encoding: .utf8),
              !text.contains("<!DOCTYPE"), !text.contains("\0"),
              let document = try? XMLDocument(xmlString: text, options: [.nodeLoadExternalEntitiesNever]),
              let root = document.rootElement(), root.name == "svg", isStatic(root) else { return nil }
        return NSImage(data: Data(root.xmlString.utf8))
    }

    private static func isStatic(_ element: XMLElement) -> Bool {
        guard let name = element.name, elements.contains(name) else { return false }
        for attribute in element.attributes ?? [] {
            guard let key = attribute.localName?.lowercased(), let value = attribute.stringValue,
                  !key.hasPrefix("on"), key != "base", key != "src",
                  key != "href" || value.hasPrefix("#"), safeStyle(value) else { return false }
        }
        if name == "style", !safeStyle(element.stringValue ?? "") { return false }
        return (element.children ?? []).allSatisfy { child in
            if let nested = child as? XMLElement { return isStatic(nested) }
            return child.kind == .text || child.kind == .comment
        }
    }

    /// Permit paint servers inside this image, without CSS escapes or imports.
    private static func safeStyle(_ value: String) -> Bool {
        let css = value.lowercased()
        guard !css.contains("@"), !css.contains("\\"), !css.contains("/*") else { return false }
        return !css.replacingOccurrences(of: "url(#", with: "").contains("url")
    }
}
#endif
