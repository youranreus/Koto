import Foundation
import Testing
@testable import KotoDesign

@Suite("Assistant reading position")
struct KotoIOSMessageLayoutTests {
    @Test func prependWhileStreaming() {
        var layout = KotoIOSMessageLayout()
        let history: KotoIOSMessageLayout.Row = .message("history")
        let reading: KotoIOSMessageLayout.Row = .message("reading")
        var sizes: [KotoIOSMessageLayout.Row: CGFloat] = [reading: 1300, .footer: 100]
        _ = layout.update(messageIDs: ["reading"], heights: sizes, readingLine: 0)
        let line: CGFloat = 827
        let before = line - layout.tops[layout.index(at: line)]
        sizes[.footer] = 380
        let delta = layout.update(messageIDs: ["history", "reading"], heights: sizes, readingLine: line)
        #expect(delta == 194)
        sizes[history] = 60
        let adjustment = layout.update(messageIDs: nil, heights: sizes, readingLine: line + delta)
        #expect(adjustment == -120)
        let after = line + delta + adjustment
        #expect(layout.rows[layout.index(at: after)] == reading)
        #expect(after - layout.tops[layout.index(at: after)] == before)
    }

    @Test func changingTailAndFollowingRowsLeavesReaderAlone() {
        var layout = KotoIOSMessageLayout()
        _ = layout.update(messageIDs: ["a", "b"], heights: [:], readingLine: 0)
        let delta = layout.update(
            messageIDs: ["a", "b", "c"], heights: [.message("b"): 720, .footer: 240], readingLine: 50
        )
        #expect(delta == 0)
        #expect(layout.index(at: 6) == 1)
        #expect(layout.index(at: -40) == 0)
        #expect(layout.index(at: layout.height + 1) == layout.rows.count - 1)
    }

    @Test func prependWhilePulledPastTop() {
        var layout = KotoIOSMessageLayout()
        _ = layout.update(messageIDs: ["first"], heights: [:], readingLine: 0)
        let delta = layout.update(
            messageIDs: ["older", "first"], heights: [.message("older"): 100], readingLine: -20
        )
        #expect(delta == 114)
    }

    @Test func cachedRichTextKeepsMarkdownStructure() throws {
        let cache = KotoBubbleMarkdownCache()
        let text = "**hello**\n\n| Title | Value |\n| --- | --- |\n| name | 1 |"
        let parsed = try cache.attributedString(for: text)
        #expect(parsed.runs.contains { $0.presentationIntent != nil })
        #expect(try cache.attributedString(for: text) == parsed)
        #expect(try cache.attributedString(for: "updated") != parsed)
    }
}
