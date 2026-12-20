import Foundation
import Testing
@testable import KotoDesign
#if os(macOS)
import AppKit

@Suite("Inline Chip Document Projection & Mapping")
@MainActor
struct KotoInlineChipDocumentTests {
    @Test func referenceLabelsInheritRegularWeightWithoutChangingLegacyChips() {
        let skill = KotoComposerInlineSegment.skill(name: "ask-matt")
        let file = KotoComposerInlineSegment.file(basename: "a.md", relativePath: "a.md", isImage: false)
        #expect(!KotoInlineChipStyle.inlineReference.usesBoldLabel(for: skill))
        #expect(!KotoInlineChipStyle.inlineReference.usesBoldLabel(for: file))
        #expect(KotoInlineChipStyle.onAccentBubble.usesBoldLabel(for: skill))
        #expect(KotoInlineChipStyle.standard.usesBoldLabel(for: skill))
        #expect(KotoInlineChipStyle.onAccentBubble.usesBoldLabel(for: file))
        #expect(KotoInlineChipStyle.standard.usesBoldLabel(for: file))
    }

    @Test func composerBaselineStaysPutWhenAddingChips() {
        func baseline(_ segments: [KotoComposerInlineSegment]) -> CGFloat {
            let storage = NSTextStorage(attributedString: KotoInlineChipDocument.attributedString(from: segments))
            let layout = NSLayoutManager()
            let container = NSTextContainer(size: NSSize(width: 600, height: 200))
            storage.addLayoutManager(layout)
            layout.addTextContainer(container)
            layout.ensureLayout(for: container)
            return layout.location(forGlyphAt: 0).y
        }
        let text = KotoComposerInlineSegment.text("测试 Text ")
        #expect(baseline([text]) == baseline([text, .skill(name: "example")]))
        #expect(baseline([text]) == baseline([text, .file(basename: "file.md", relativePath: "file.md", isImage: false)]))
    }

    @Test func sentMessageTextCentersInSelectionOnPlainAndChipLines() throws {
        let metrics = KotoInlineChipMetrics.userMessage
        let view = KotoReadOnlyInlineChipNSTextView.makeTextKit1(maxWidth: 500)
        let storage = try #require(view.textStorage)
        let layout = try #require(view.layoutManager)
        let container = try #require(view.textContainer)
        let text = "测试 Text"
        storage.setAttributedString(KotoInlineChipDocument.attributedString(
            from: [.text(text + "\n"), .skill(name: "example"), .text(text + "\n"), .text(text)],
            metrics: metrics
        ))
        layout.ensureLayout(for: container)
        let length = (text as NSString).length
        let indexes = [0, length + 2, length * 2 + 3]
        let font = NSFont.systemFont(ofSize: metrics.fontSize)
        var textBaselines: [CGFloat] = []
        for index in indexes {
            let glyph = layout.glyphIndexForCharacter(at: index)
            let fragment = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
            let baseline = layout.location(forGlyphAt: glyph).y
            textBaselines.append(baseline)
            let range = NSRange(location: glyph, length: 1)
            var count = 0
            let selection = try #require(layout.rectArray(
                forGlyphRange: range, withinSelectedGlyphRange: range, in: container, rectCount: &count
            ))
            try #require(count == 1)
            let fontCenter = fragment.minY + baseline - (font.ascender + font.descender) / 2
            #expect(abs(fontCenter - selection[0].midY) < 0.75)
            #expect(selection[0].height == metrics.lineHeight)
        }
        #expect(textBaselines[0] == textBaselines[1])
        #expect(textBaselines[1] == textBaselines[2])
        #expect(KotoInlineChipMetrics.composer.iconSize == metrics.iconSize)
    }

    @Test(arguments: [KotoInlineChipMetrics.composer, .userMessage])
    func inlineAttachmentArtworkCentersOnBodyFont(_ metrics: KotoInlineChipMetrics) throws {
        let font = NSFont.systemFont(ofSize: metrics.fontSize)
        let thumbnail = NSImage(size: NSSize(width: 20, height: 20), flipped: false) { rect in
            NSColor.white.setFill()
            rect.fill()
            return true
        }
        let attachment = KotoInlineChipAttachment(
            segment: .file(basename: "截图.png", relativePath: "截图.png", isImage: true),
            thumbnail: thumbnail, metrics: metrics, textFont: font
        )
        let image = try #require(attachment.image)
        let tiff = try #require(image.tiffRepresentation)
        let bitmap = try #require(NSBitmapImageRep(data: tiff))
        let x = Int(metrics.iconSize / 2 / image.size.width * CGFloat(bitmap.pixelsWide))
        let paintedRows = (0..<bitmap.pixelsHigh).filter { (bitmap.colorAt(x: x, y: $0)?.alphaComponent ?? 0) > 0.5 }
        let top = try #require(paintedRows.first)
        let bottom = try #require(paintedRows.last)
        let imageCenterY = (1 - CGFloat(top + bottom + 1) / (2 * CGFloat(bitmap.pixelsHigh))) * image.size.height
        let bounds = attachment.attachmentBounds(for: nil, proposedLineFragment: .zero,
                                                 glyphPosition: .zero, characterIndex: 0)
        #expect(abs(bounds.minY + imageCenterY - (font.ascender + font.descender) / 2) < 0.75)
    }

    @Test func localFilesOutsideWorkspaceUseAbsoluteReferences() throws {
        let root = URL(fileURLWithPath: "/Users/example/project")
        let file = URL(fileURLWithPath: "/Users/example/project-other/文档 (1).pdf")
        let reference = KotoInlineChipDocument.finderReference
        let markdown = try #require(reference(file, true, root, false))
        #expect(markdown == "[文档 (1).pdf](/Users/example/project-other/文档 (1).pdf)")
        #expect(reference(file, true, nil, false) == markdown)
        #expect(reference(file, false, root, false) == nil)
        #expect(reference(file.deletingLastPathComponent(), true, root, true) == nil)
        #expect(reference(root.appendingPathComponent("a.md"), true, root, false) == "[a.md](a.md)")
        let projected = KotoInlineChipDocument.attributedString(from: markdown, availableSkillNames: [])
        #expect(projected.length == 1)
        #expect(KotoInlineChipDocument.plainText(from: projected) == markdown)
    }

    @Test func finderReferencesRespectWorkspaceAndTarget() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let folder = root.appendingPathComponent("设计 文档")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = folder.appendingPathComponent("A (1).md")
        let reference = KotoInlineChipDocument.workspaceReference
        #expect(reference(file, root, false) == "[A (1).md](设计 文档/A (1).md)")
        #expect(reference(file, nil, false) == nil)
        #expect(reference(URL(fileURLWithPath: root.path + "-other/test"), root, false) == nil)
        let link = root.appendingPathComponent("external")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: root.deletingLastPathComponent())
        #expect(reference(link, root, true) == nil)
        let markdown = try #require(reference(folder, root, true))
        #expect(markdown == "[设计 文档](设计 文档/)")
        let projected = KotoInlineChipDocument.attributedString(from: markdown, availableSkillNames: [])
        #expect(projected.length == 1)
        #expect(KotoInlineChipDocument.plainText(from: projected) == markdown)
    }

    @Test func encodedWorkspaceReferencesShowTheOriginalPathAndCopyLosslessly() {
        let markdown = #"[part#1)\[x\]%.png](<./a%20b/part%231%29%5Bx%5D%25.png>)"#
        var thumbnails: [String] = []
        let projected = KotoInlineChipDocument.attributedString(
            from: markdown, availableSkillNames: [], onMissingThumbnail: { thumbnails.append($0) }
        )
        #expect(projected.length == 1)
        #expect(thumbnails == ["a b/part#1)[x]%.png"])
        #expect(projected.attribute(.toolTip, at: 0, effectiveRange: nil) as? String == "a b/part#1)[x]%.png")
        #expect(KotoInlineChipDocument.plainText(from: projected) == markdown)
    }

    @Test func directoryAndSourceLinksKeepTheirIdentityWithoutFetchingThumbnails() {
        let markdown = "[a #.png](<./dir/a%20%23.png/>) [a #.png#L2](<./dir/a%20%23.png#L2>) [literal](a%20b)"
        let segments = KotoComposerInlineParser.parse(markdown, availableSkillNames: [])
        #expect(segments.map(\.displaySegment) == [
            .file(basename: "a #.png", relativePath: "dir/a #.png/", isImage: false),
            .text(" "),
            .file(basename: "a #.png#L2", relativePath: "dir/a #.png#L2", isImage: false),
            .text(" "),
            .file(basename: "literal", relativePath: "a%20b", isImage: false)
        ])
        #expect(segments.toPlainText() == markdown)
    }

    @Test func projectsFilesImagesAndSkillsWithLosslessRoundTripAndTooltips() {
        let plain = "Inspect [App.swift](src/App.swift) and [logo.png](assets/logo.png) using $tdd please"
        let skills: Set<String> = ["tdd", "code-review"]
        var missingThumbnails: [String] = []

        let attributed = KotoInlineChipDocument.attributedString(
            from: plain,
            availableSkillNames: skills,
            style: .standard,
            metrics: .composer,
            onMissingThumbnail: { missingThumbnails.append($0) }
        )

        #expect(missingThumbnails == ["assets/logo.png"])
        #expect(KotoInlineChipDocument.plainText(from: attributed) == plain)
        #expect(!KotoInlineChipDocument.plainText(from: attributed).contains("\u{FFFC}"))

        // Verify attachments and tooltips
        var chips: [(segment: KotoComposerInlineSegment, tooltip: String?, lineHeight: CGFloat?)] = []
        attributed.enumerateAttributes(
            in: NSRange(location: 0, length: attributed.length),
            options: []
        ) { attrs, _, _ in
            if let attachment = attrs[.attachment] as? KotoInlineChipAttachment {
                let style = attrs[.paragraphStyle] as? NSParagraphStyle
                chips.append((attachment.segment, attrs[.toolTip] as? String, style?.minimumLineHeight))
            }
        }

        #expect(chips.count == 3)
        #expect(chips[0].segment == .file(basename: "App.swift", relativePath: "src/App.swift", isImage: false))
        #expect(chips[0].tooltip == "src/App.swift")
        #expect(chips[0].lineHeight == KotoInlineChipMetrics.composer.lineHeight)

        #expect(chips[1].segment == .file(basename: "logo.png", relativePath: "assets/logo.png", isImage: true))
        #expect(chips[1].tooltip == "assets/logo.png")

        #expect(chips[2].segment == .skill(name: "tdd"))
        #expect(chips[2].tooltip == nil)
    }

    @Test func defersSkillChipProjectionWhileCaretTouchesSkillToken() {
        let plain = "Run $tdd"
        let skills: Set<String> = ["tdd", "tdd-strict"]

        // Caret at end of `$tdd` (offset 8) -> keep as plain text so user can keep typing `-strict`
        let whileTyping = KotoInlineChipDocument.resolvedSegments(
            from: plain,
            availableSkillNames: skills,
            deferSkillTokenTouchingCaretUTF16Offset: (plain as NSString).length
        )
        #expect(whileTyping == [.text("Run $tdd")])

        // Once trailing space is typed (caret at 9) -> projects immediately into chip
        let afterSpace = "Run $tdd "
        let delimited = KotoInlineChipDocument.resolvedSegments(
            from: afterSpace,
            availableSkillNames: skills,
            deferSkillTokenTouchingCaretUTF16Offset: (afterSpace as NSString).length
        )
        #expect(delimited == [.text("Run "), .skill(name: "tdd"), .text(" ")])

        // When caret moves before `$` (offset 0) -> projects into chip
        let caretMovedAway = KotoInlineChipDocument.resolvedSegments(
            from: plain,
            availableSkillNames: skills,
            deferSkillTokenTouchingCaretUTF16Offset: 0
        )
        #expect(caretMovedAway == [.text("Run "), .skill(name: "tdd")])
    }

    @Test func preservesMaterializedSkillChipWhenCaretMovesAdjacentOrDeletesTrailingSpace() {
        let plainWithSpace = "Run $tdd "
        let skills: Set<String> = ["tdd", "tdd-strict"]

        // Materialize `$tdd` as an atomic KotoInlineChipAttachment
        let materialized = KotoInlineChipDocument.attributedString(
            from: plainWithSpace,
            availableSkillNames: skills,
            deferSkillTokenTouchingCaretUTF16Offset: nil,
            style: .standard,
            metrics: .composer
        )
        #expect(KotoInlineChipDocument.currentSegments(in: materialized) == [.text("Run "), .skill(name: "tdd"), .text(" ")])

        // 1. Pressing Left Arrow onto the chip's right edge (plain offset 8 == segEnd) must NOT explode the chip
        let rightEdgePlainOffset = ("Run $tdd" as NSString).length
        let segmentsAtRightEdge = KotoInlineChipDocument.resolvedSegments(
            from: plainWithSpace,
            availableSkillNames: skills,
            deferSkillTokenTouchingCaretUTF16Offset: rightEdgePlainOffset,
            preservingMaterializedChipsIn: materialized
        )
        #expect(segmentsAtRightEdge == [.text("Run "), .skill(name: "tdd"), .text(" ")])

        // 2. Pressing Backspace to delete the trailing space leaves `[attachment($tdd)]` with caret at segEnd.
        //    The already-materialized chip MUST stay atomic so the next Backspace deletes it in one keystroke.
        let afterDeletingSpace = NSMutableAttributedString(attributedString: materialized)
        afterDeletingSpace.deleteCharacters(in: NSRange(location: afterDeletingSpace.length - 1, length: 1))
        let plainAfterDelete = KotoInlineChipDocument.plainText(from: afterDeletingSpace)
        #expect(plainAfterDelete == "Run $tdd")
        let segmentsAfterSpaceDelete = KotoInlineChipDocument.resolvedSegments(
            from: plainAfterDelete,
            availableSkillNames: skills,
            deferSkillTokenTouchingCaretUTF16Offset: (plainAfterDelete as NSString).length,
            preservingMaterializedChipsIn: afterDeletingSpace
        )
        #expect(segmentsAfterSpaceDelete == [.text("Run "), .skill(name: "tdd")])

        // 3. Meanwhile, a newly typed plain-text `$tdd` (NOT yet materialized in storage) is still deferred
        let unmaterialized = NSAttributedString(string: "Run $tdd")
        let segmentsWhileTyping = KotoInlineChipDocument.resolvedSegments(
            from: "Run $tdd",
            availableSkillNames: skills,
            deferSkillTokenTouchingCaretUTF16Offset: ("Run $tdd" as NSString).length,
            preservingMaterializedChipsIn: unmaterialized
        )
        #expect(segmentsWhileTyping == [.text("Run $tdd")])
    }

    @Test func mapsUTF16OffsetsAccuratelyAcrossMultipleChipsAndCJKText() {
        let plain = "查看 [App.swift](src/App.swift) 和 $tdd 然后 @Rea"
        let skills: Set<String> = ["tdd"]
        let attributed = KotoInlineChipDocument.attributedString(
            from: plain,
            availableSkillNames: skills,
            style: .standard,
            metrics: .composer
        )

        // End of storage maps to exact end of plain text
        let endPlain = KotoInlineChipDocument.plainUTF16Offset(
            forStorageOffset: attributed.length,
            in: attributed
        )
        #expect(endPlain == (plain as NSString).length)

        // Trigger detection at end of storage sees `@Rea` even after 2 chips!
        let trigger = KotoComposerMentionEngine.detectActiveTrigger(
            in: plain,
            cursorUTF16Offset: endPlain,
            hasMarkedText: false
        )
        #expect(trigger?.kind == .file)
        #expect(trigger?.query == "Rea")

        // Round-trip plain offset -> storage offset -> plain offset for every boundary outside chips
        let afterFirstChipPlain = ("查看 [App.swift](src/App.swift)" as NSString).length
        let afterFirstChipStorage = KotoInlineChipDocument.storageUTF16Offset(
            forPlainOffset: afterFirstChipPlain,
            in: attributed
        )
        // "查看 " (3 UTF-16) + 1 attachment = 4
        #expect(afterFirstChipStorage == 4)
        #expect(
            KotoInlineChipDocument.plainUTF16Offset(
                forStorageOffset: afterFirstChipStorage,
                in: attributed
            ) == afterFirstChipPlain
        )
    }

    @Test func editorCutAndPasteRoundTripSupportsUndo() throws {
        final class Editor: NSTextView {
            let edits = UndoManager()
            override var undoManager: UndoManager? { edits }
        }
        let editor = Editor(frame: NSRect(x: 0, y: 0, width: 420, height: 60))
        editor.isRichText = true
        editor.allowsUndo = true
        editor.edits.groupsByEvent = false
        let storage = try #require(editor.textStorage)
        let markdown = "[文件.md](src/文件.md)"
        storage.setAttributedString(KotoInlineChipDocument.attributedString(
            from: markdown, availableSkillNames: []
        ))
        editor.setSelectedRange(NSRange(location: 0, length: 1))
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        #expect(KotoInlineChipDocument.writeSelection(
            selectedRanges: editor.selectedRanges, in: storage, to: board
        ))
        let copied = try #require(board.string(forType: .string))
        #expect(copied == markdown)
        editor.edits.beginUndoGrouping()
        editor.delete(nil)
        editor.edits.endUndoGrouping()
        #expect(storage.length == 0)
        editor.edits.beginUndoGrouping()
        editor.insertText(KotoInlineChipDocument.attributedString(
            from: copied, availableSkillNames: []
        ), replacementRange: editor.selectedRange())
        editor.edits.endUndoGrouping()
        #expect(storage.length == 1)
        #expect(KotoInlineChipDocument.plainText(from: storage) == markdown)
        editor.edits.undo()
        #expect(storage.length == 0)
        editor.edits.undo()
        #expect(KotoInlineChipDocument.plainText(from: storage) == markdown)
    }

    @Test func partialRangeCopyProducesLosslessMarkdown() {
        let plain = "Check [App.swift](src/App.swift) with $tdd now"
        let attributed = KotoInlineChipDocument.attributedString(
            from: plain,
            availableSkillNames: ["tdd"],
            style: .onAccentBubble,
            metrics: .userMessage
        )

        // "Check " = 6, chip = 1, " with " = 6, chip = 1 -> range (6, 8) spans `[App.swift](src/App.swift) with $tdd`
        let slice = KotoInlineChipDocument.plainText(
            from: attributed,
            in: NSRange(location: 6, length: 8)
        )
        #expect(slice == "[App.swift](src/App.swift) with $tdd")
        #expect(!slice.contains("\u{FFFC}"))
    }

    @Test func readOnlyMessageViewHugsShortChipContentWidthInsteadOfStretchingToMaxWidth() {
        let textView = KotoReadOnlyInlineChipNSTextView.makeTextKit1(maxWidth: 536)
        let attributed = KotoInlineChipDocument.attributedString(
            from: "$ask-matt 你好",
            availableSkillNames: ["ask-matt"],
            style: .onAccentBubble,
            metrics: .userMessage
        )
        textView.textStorage?.setAttributedString(attributed)

        let shortSize = textView.measureTightSize(maxWidth: 536, minLineHeight: KotoInlineChipMetrics.userMessage.lineHeight)
        #expect(shortSize.width > 80)
        #expect(shortSize.width < 220)
        #expect(shortSize.height >= KotoInlineChipMetrics.userMessage.lineHeight)
        #expect(shortSize.height <= KotoInlineChipMetrics.userMessage.lineHeight + 4)

        let longText = "$ask-matt " + String(repeating: "这是一段较长的测试消息内容用于验证气泡自动换行。", count: 5)
        let longAttributed = KotoInlineChipDocument.attributedString(
            from: longText,
            availableSkillNames: ["ask-matt"],
            style: .onAccentBubble,
            metrics: .userMessage
        )
        textView.textStorage?.setAttributedString(longAttributed)

        let longSize = textView.measureTightSize(maxWidth: 320, minLineHeight: KotoInlineChipMetrics.userMessage.lineHeight)
        #expect(longSize.width <= 320)
        #expect(longSize.height > KotoInlineChipMetrics.userMessage.lineHeight * 2)
    }
}
#endif
