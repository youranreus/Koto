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
    @Test func macReadersDecodeTheSameSnapshotsAsMachineAndHub() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../../tests/fixtures/preview")
        func bytes(_ ext: String) throws -> Data {
            try Data(contentsOf: root.appending(path: "example." + ext))
        }
        let text = String(decoding: try bytes("md"), as: UTF8.self)
        let parsed = try KotoPreviewMarkdownParser().attributedString(for: text)
        #expect(String(parsed.characters).contains("Report"))
        let vector = try #require(KotoSVGDocument.image(try bytes("svg")))
        #expect(vector.tiffRepresentation != nil)
        #expect(KotoDocumentPreview.raster(try bytes("png"))?.width == 16)
        let pdf = try #require(KotoDocumentPreview.pdf(try bytes("pdf")))
        #expect(pdf.pageCount == 2)
        #expect(pdf.page(at: 1)?.thumbnail(of: NSSize(width: 40, height: 40), for: .mediaBox).isValid == true)
    }

    @Test func noExternalReferencesReachTheNativeSVGDecoder() throws {
        for markup in [
            #"<script>bad()</script>"#, #"<image href="../secret.png"/>"#,
            #"<use href="file:///tmp/private.svg"/>"#, #"<style>@import 'https://example.org/test.css'</style>"#,
            #"<path fill="url(https://example.org/pattern)"/>"#, #"<rect onclick="bad()"/>"#,
            ##"<g xml:base="file:///tmp/"><use href="#object"/></g>"##
        ] {
            let source = "<svg xmlns=\"http://www.w3.org/2000/svg\">\(markup)</svg>"
            #expect(KotoSVGDocument.image(Data(source.utf8)) == nil)
        }
        #expect(KotoSVGDocument.image(Data("<svg>".utf8)) == nil)
        #expect(KotoSVGDocument.image(Data("<!DOCTYPE svg SYSTEM 'file:///tmp/foo'><svg/>".utf8)) == nil)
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
