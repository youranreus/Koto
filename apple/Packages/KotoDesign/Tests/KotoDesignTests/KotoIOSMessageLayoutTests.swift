import Foundation
import Testing
@testable import KotoDesign

@Suite("Assistant reading position")
struct KotoIOSMessageLayoutTests {
    @Test func changingCodingSessionStartsAtLatestPageEvenWithSharedEntryIDs() {
        var history = KotoIOSMessageHistory()
        let ids = (0..<60).map(String.init)
        history.update(ids, session: "a")
        history.update(ids, session: "a", earlier: true)
        #expect(history.start(in: ids, session: "a") == 20)
        #expect(history.start(in: ids, session: "b") == 40)
    }

    @Test func historyOnlyExpandsOnRequestAndRetainsNewMessages() {
        var history = KotoIOSMessageHistory()
        var ids = (0..<45).map(String.init)
        history.update(ids)
        #expect(history.start(in: ids) == 25)
        ids.append("live")
        history.update(ids)
        #expect(history.start(in: ids) == 25)
        history.update(ids, earlier: true)
        #expect(history.start(in: ids) == 5)
        history.update(ids, earlier: true)
        #expect(history.start(in: ids) == 0)
        history.update([])
        #expect(history.start(in: ids) == 26)
    }

    @Test func historyPrependPreservesFirstReplyThroughMultipleMeasurements() {
        var layout = KotoIOSMessageLayout()
        var sizes: [KotoIOSMessageLayout.Row: CGFloat] = [.header: 44, .message("current"): 380]
        _ = layout.update(messageIDs: ["current"], heights: sizes, readingLine: 0)
        let y = layout.tops[1]
        var line = layout.update(messageIDs: ["a", "b", "current"], heights: sizes, readingLine: 0, anchorID: "current")
        for (row, height) in [(KotoIOSMessageLayout.Row.message("b"), 1118), (.message("a"), 48), (.header, 0)] {
            sizes[row] = CGFloat(height)
            line += layout.update(messageIDs: nil, heights: sizes, readingLine: line, anchorID: "current")
            #expect(layout.tops[3] - line == y)
        }
    }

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

    @Test func customSpacingBetweenGroupedRowsTightensConsecutiveGap() {
        var layout = KotoIOSMessageLayout()
        let sizes: [KotoIOSMessageLayout.Row: CGFloat] = [
            .message("u1"): 40,
            .message("a1"): 44,
            .message("mind-waiting"): 36,
        ]
        _ = layout.update(
            messageIDs: ["u1", "a1", "mind-waiting"],
            heights: sizes,
            readingLine: 0,
            spacing: 14,
            spacingBetween: { prev, next in
                prev == .message("a1") && next == .message("mind-waiting") ? 2 : 14
            }
        )
        // tops: [.header=6, u1=6, a1=6+40+14=60, mind-waiting=60+44+2=106, .footer=106+36+14=156]
        #expect(layout.tops[1] == 6)
        #expect(layout.tops[2] == 60)
        #expect(layout.tops[3] == 106)
    }

    @Test func liveAppendWithZeroDefaultHeightDoesNotOvershootBeforeMeasurement() {
        var layout = KotoIOSMessageLayout()
        let sizes: [KotoIOSMessageLayout.Row: CGFloat] = [
            .message("u1"): 50,
            .message("a1"): 80,
        ]
        _ = layout.update(messageIDs: ["u1", "a1"], heights: sizes, readingLine: 0)
        let beforeHeight = layout.height

        _ = layout.update(
            messageIDs: ["u1", "a1", "u2", "mind-waiting"],
            heights: sizes,
            readingLine: 0,
            defaultHeight: 0
        )
        #expect(layout.height == beforeHeight)
    }

    @Test func tailReplacementFallbackHeightKeepsHeightStableAcrossIdSwap() {
        var layout = KotoIOSMessageLayout()
        var sizes: [KotoIOSMessageLayout.Row: CGFloat] = [
            .message("u1"): 50,
            .message("ade-turn-pending:u1"): 26,
        ]
        _ = layout.update(messageIDs: ["u1", "ade-turn-pending:u1"], heights: sizes, readingLine: 0)
        let beforeHeight = layout.height

        sizes[.message("ade-turn-pending:u1")] = nil
        _ = layout.update(
            messageIDs: ["u1", "ade-turn-real-1"],
            heights: sizes,
            readingLine: 0,
            defaultHeight: 0,
            fallbackHeights: [.message("ade-turn-real-1"): 26]
        )
        #expect(layout.height == beforeHeight)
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
