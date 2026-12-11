import CoreGraphics
import Foundation
import KotoProtocol
import Testing
@testable import KotoDesign

@Test func jsonDisplayFormatterHasDisplayableContentMatchesFormatWithoutEncoding() {
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(nil) == false)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.null) == false)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.string("")) == false)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.string("   \n\t  ")) == false)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.string("ls -la")) == true)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.bool(false)) == true)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.int(0)) == true)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.double(1.5)) == true)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.array([])) == true)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.object([:])) == true)
    #expect(KotoJSONDisplayFormatter.hasDisplayableContent(.object(["path": .string("README.md")])) == true)
}

@Test func streamScrollFollowStaysPinnedWhenContentGrowsAndUnpinsWhenUserScrollsUp() {
    var state = KotoStreamScrollFollowState()
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // Initial bottom resting position (content 1200, viewport 600, bottomInset 150 => maxOffsetY = 750)
    state.handleGeometryChange(
        contentOffsetY: 750,
        contentHeight: 1200,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // Streaming chunk arrives and increases contentHeight by 160pt before scrollTo runs:
    // offset hasn't moved upward, so must remain pinned (no false unpin!)
    state.handleGeometryChange(
        contentOffsetY: 750,
        contentHeight: 1360,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // User manually scrolls up by 220pt to read history
    state.handleGeometryChange(
        contentOffsetY: 530,
        contentHeight: 1360,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: true
    )
    #expect(state.isPinnedToBottom == false)
    #expect(state.showsScrollToBottomButton == true)

    // More streaming chunks arrive while user is reading history -> stays unpinned!
    state.handleGeometryChange(
        contentOffsetY: 530,
        contentHeight: 1500,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == false)
    #expect(state.showsScrollToBottomButton == true)

    // User scrolls back near bottom (maxOffsetY = 1050, offset = 1020 => distance = 30 <= 48)
    state.handleGeometryChange(
        contentOffsetY: 1020,
        contentHeight: 1500,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)
}

@Test func streamScrollFollowResetsOnSessionSwitchAndTapToBottom() {
    var state = KotoStreamScrollFollowState()

    state.handleGeometryChange(
        contentOffsetY: 750,
        contentHeight: 1200,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: false
    )
    state.handleGeometryChange(
        contentOffsetY: 400,
        contentHeight: 1200,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: true
    )
    #expect(state.isPinnedToBottom == false)
    #expect(state.showsScrollToBottomButton == true)

    state.userDidTapScrollToBottom()
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // Unpin again, then switch session
    state.handleGeometryChange(
        contentOffsetY: 300,
        contentHeight: 1200,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: true
    )
    #expect(state.isPinnedToBottom == false)

    state.resetForSessionSwitch()
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)
}

@Test func streamScrollFollowHandlesShortNonScrollableContent() {
    var state = KotoStreamScrollFollowState()
    state.handleGeometryChange(
        contentOffsetY: 0,
        contentHeight: 240,
        visibleHeight: 600,
        topInset: 0,
        bottomInset: 150,
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)
}

@Test func flowLayoutWrapsItemsWithinNarrowWidthWithoutOverflow() {
    // 4 permission buttons of width 90, 110, 90, 60 with 8pt horizontal & 6pt vertical spacing
    // Inside a narrow 240pt container (e.g. when Diff sidebar is open):
    // Row 1: 90 + 8 + 110 = 208 (fits); adding 90 would be 306 > 240 -> wraps!
    // Row 2: 90 + 8 + 60 = 158 (fits)
    let sizes: [CGSize] = [
        CGSize(width: 90, height: 28),
        CGSize(width: 110, height: 28),
        CGSize(width: 90, height: 28),
        CGSize(width: 60, height: 28),
    ]
    let layout = KotoFlowLayoutMetrics.arrange(
        sizes: sizes,
        maxWidth: 240,
        horizontalSpacing: 8,
        verticalSpacing: 6
    )

    #expect(layout.frames.count == 4)
    #expect(layout.frames[0] == CGRect(x: 0, y: 0, width: 90, height: 28))
    #expect(layout.frames[1] == CGRect(x: 98, y: 0, width: 110, height: 28))
    #expect(layout.frames[2] == CGRect(x: 0, y: 34, width: 90, height: 28))
    #expect(layout.frames[3] == CGRect(x: 98, y: 34, width: 60, height: 28))
    #expect(layout.size.width <= 240)
    #expect(layout.size.height == 62)
}
