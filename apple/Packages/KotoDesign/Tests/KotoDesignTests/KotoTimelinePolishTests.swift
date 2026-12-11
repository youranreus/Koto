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

@Test func streamScrollFollowStaysPinnedWhenContentGrowsAndUnpinsImmediatelyOnSmallUpwardScroll() {
    var state = KotoStreamScrollFollowState()
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // Initial bottom resting position (content 1200, viewport 600, bottomInset 150 => maxOffsetY = 750)
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 750,
            contentHeight: 1200,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // Streaming chunk arrives and increases contentHeight by 160pt before scrollTo runs:
    // offset hasn't moved upward, so must remain pinned (no false unpin!)
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 750,
            contentHeight: 1360,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // After scrollTo catches up to new bottom (maxOffsetY = 910), user scrolls up by just 20pt
    // (still inside the 48pt pinThreshold): must unpin IMMEDIATELY so streaming never fights scroll!
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 910,
            contentHeight: 1360,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)

    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 890,
            contentHeight: 1360,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: true
    )
    #expect(state.isPinnedToBottom == false)
    #expect(state.showsScrollToBottomButton == false)

    // Continuing upward beyond buttonRevealThreshold (64pt) reveals the floating button
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 690,
            contentHeight: 1360,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: true
    )
    #expect(state.isPinnedToBottom == false)
    #expect(state.showsScrollToBottomButton == true)

    // More streaming chunks arrive while user is reading history -> stays unpinned!
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 690,
            contentHeight: 1500,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == false)
    #expect(state.showsScrollToBottomButton == true)

    // User scrolls back down near bottom (maxOffsetY = 1050, offset = 1020 => distance = 30 <= 48)
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 1020,
            contentHeight: 1500,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)
}

@Test func streamScrollFollowResetsOnSessionSwitchAndTapToBottom() {
    var state = KotoStreamScrollFollowState()

    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 750,
            contentHeight: 1200,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 400,
            contentHeight: 1200,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: true
    )
    #expect(state.isPinnedToBottom == false)
    #expect(state.showsScrollToBottomButton == true)

    state.userDidTapScrollToBottom()
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // Unpin again, then switch session
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 300,
            contentHeight: 1200,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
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
        KotoScrollGeometrySnapshot(
            contentOffsetY: 0,
            contentHeight: 240,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)
}

@Test func streamScrollFollowDoesNotFalselyUnpinWhenContentShrinksDuringTurnTransition() {
    var state = KotoStreamScrollFollowState()

    // Pinned at bottom of a tall streaming response (maxOffsetY = 4200 + 150 - 600 = 3750)
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 3750,
            contentHeight: 4200,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)

    // Turn completes: active stream collapses briefly while committed StructuredText parses,
    // shrinking contentHeight and clamping contentOffsetY downward without user dragging.
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 500,
            contentHeight: 1200,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)

    // Committed StructuredText expands back to 4200pt -> still pinned so caller can scroll to bottom!
    state.handleGeometryChange(
        KotoScrollGeometrySnapshot(
            contentOffsetY: 500,
            contentHeight: 4200,
            visibleHeight: 600,
            topInset: 0,
            bottomInset: 150
        ),
        isUserDragging: false
    )
    #expect(state.isPinnedToBottom == true)
    #expect(state.showsScrollToBottomButton == false)
}

@Test func flowLayoutWrapsItemsWithinNarrowWidthAndHandlesZeroWidthProbe() {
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

    // Zero-width probe (SwiftUI ProposedViewSize.zero) stacks items one per row rather than reporting unwrapped sum
    let zeroProbe = KotoFlowLayoutMetrics.arrange(
        sizes: sizes,
        maxWidth: 0,
        horizontalSpacing: 8,
        verticalSpacing: 6
    )
    #expect(zeroProbe.size.width == 110)
    #expect(zeroProbe.size.height == 130)
}
