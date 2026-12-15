import Foundation
import Testing
@testable import KotoDesign

@MainActor
struct DocumentPreviewTests {
    @Test func markdownPreservesAltTextWithoutNetworkOrSiblingFileAccess() throws {
        let parsed = try KotoPreviewMarkdownParser().attributedString(for: """
        ![相邻文件](../secret.png) ![远程图片](https://example.org/logo.png)
        [打开](file:///tmp/private) ![本机](file:///tmp/image.png)
        """)
        #expect(String(parsed.characters).contains("相邻文件"))
        #expect(parsed.runs.allSatisfy { $0.link == nil && $0.imageURL == nil })
    }
}

#if os(macOS)
import PDFKit
import AppKit

extension DocumentPreviewTests {
    @Test func svgIsOnlyAnInertImageWithNoBaseURL() throws {
        let input = #"<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script><image href="../secret.png"/></svg>"#
        let html = try #require(KotoSVGDocument.html(Data(input.utf8)))
        #expect(!html.contains("secret.png"))
        #expect(!html.contains("<script"))
        #expect(html.contains("default-src 'none'; img-src data:"))
        #expect(KotoSVGDocument.html(Data("<svg>".utf8)) == nil)
        #expect(KotoSVGDocument.html(Data("<!DOCTYPE svg SYSTEM 'file:///tmp/foo'><svg/>".utf8)) == nil)
    }

    @Test func nativeReadersValidateContentsBeforeDisplay() throws {
        let image = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { rect in
            NSColor.red.setFill()
            rect.fill()
            return true
        }
        let data = try #require(image.tiffRepresentation)
        #expect(KotoDocumentPreview.raster(data) != nil)
        #expect(KotoDocumentPreview.pdf(data) == nil)
        let pdf = PDFDocument()
        for index in 0..<2 { pdf.insert(try #require(PDFPage(image: image)), at: index) }
        let bytes = try #require(pdf.dataRepresentation())
        #expect(KotoDocumentPreview.pdf(bytes)?.pageCount == 2)
        #expect(KotoDocumentPreview.raster(bytes) == nil)
        #expect(KotoDocumentPreview.raster(Data("broken".utf8)) == nil)
    }
}
#endif
