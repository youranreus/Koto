#if os(macOS)
import ImageIO
import KotoCore
import PDFKit
import SwiftUI
import WebKit

/// Receives bytes only. The renderer never learns the local or remote workspace URL.
public struct KotoDocumentPreview: View {
    private enum Content {
        case markdown(String)
        case svg(String)
        case image(CGImage)
        case pdf(PDFDocument)
        case damaged
    }

    private let content: Content

    public init(format: KotoDocumentFormat, data: Data) {
        switch format {
        case .markdown: content = String(data: data, encoding: .utf8).map(Content.markdown) ?? .damaged
        case .svg: content = KotoSVGDocument.html(data).map(Content.svg) ?? .damaged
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
        case .svg(let html): KotoSVGDocument(html: html)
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
                        .monospacedDigit().help("原始大小")
                    KotoIconButton(.circlePlus, size: .xs, accessibilityLabel: "放大") { scale = zoom * 1.25 }
                        .disabled(zoom >= 16)
                    Button("适应窗口") { scale = nil }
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

/// Use SVG's restricted image mode. Never insert SVG markup into the DOM.
struct KotoSVGDocument: NSViewRepresentable {
    let html: String

    static func html(_ data: Data) -> String? {
        guard let text = String(data: data, encoding: .utf8),
              !text.contains("<!DOCTYPE"), !text.contains("\0"),
              let document = try? XMLDocument(data: data, options: [.nodeLoadExternalEntitiesNever]),
              document.rootElement()?.name == "svg" else { return nil }
        return """
        <!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:">
        <body marginwidth="0" marginheight="0"><img width="100%" height="100%" alt="图片已损坏，无法预览"
        src="data:image/svg+xml;base64,\(data.base64EncodedString())"></body>
        """
    }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.loadHTMLString(html, baseURL: nil)
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {}
}
#endif
