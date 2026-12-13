import Foundation
import Testing
@testable import KotoDesign
#if os(macOS)
import AppKit

@Suite("Inline Chip Document Projection & Mapping")
@MainActor
struct KotoInlineChipDocumentTests {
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
}
#endif
