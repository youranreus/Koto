import CoreGraphics
import Foundation

/// Geometry snapshot reported by a scrollable Coding Session timeline.
public struct KotoScrollGeometrySnapshot: Sendable, Equatable {
    public let contentOffsetY: CGFloat
    public let contentHeight: CGFloat
    public let visibleHeight: CGFloat
    public let topInset: CGFloat
    public let bottomInset: CGFloat

    public init(
        contentOffsetY: CGFloat,
        contentHeight: CGFloat,
        visibleHeight: CGFloat,
        topInset: CGFloat,
        bottomInset: CGFloat
    ) {
        self.contentOffsetY = contentOffsetY
        self.contentHeight = contentHeight
        self.visibleHeight = visibleHeight
        self.topInset = topInset
        self.bottomInset = bottomInset
    }

    public var maxOffsetY: CGFloat {
        max(-topInset, contentHeight + bottomInset - visibleHeight)
    }

    public var distanceFromBottom: CGFloat {
        max(0, maxOffsetY - contentOffsetY)
    }
}

/// Pure, deterministic state machine governing smart bottom-follow scrolling in a streaming
/// session timeline.
///
/// Invariants:
/// - Starts pinned to bottom (`isPinnedToBottom == true`).
/// - Content height growing beneath the viewport while pinned does NOT falsely unpin.
/// - Non-user content height shrinkage (e.g. turn completion or disclosure collapse) clamping
///   `contentOffsetY` downward does NOT falsely unpin.
/// - Any genuine upward scroll gesture immediately unpins — even within `pinThreshold` — so
///   streaming tokens never fight a user scrolling up to read history.
/// - Scrolling back within `pinThreshold` of the bottom (without moving upward) re-pins.
/// - Switching sessions, sending a message, or tapping "scroll to bottom" explicitly re-pins.
public struct KotoStreamScrollFollowState: Sendable, Equatable {
    public let pinThreshold: CGFloat
    public let buttonRevealThreshold: CGFloat

    public private(set) var isPinnedToBottom: Bool = true
    public private(set) var showsScrollToBottomButton: Bool = false

    private var lastContentOffsetY: CGFloat?
    private var lastContentHeight: CGFloat?

    public init(pinThreshold: CGFloat = 48, buttonRevealThreshold: CGFloat = 64) {
        self.pinThreshold = pinThreshold
        self.buttonRevealThreshold = buttonRevealThreshold
    }

    public mutating func resetForSessionSwitch() {
        isPinnedToBottom = true
        showsScrollToBottomButton = false
        lastContentOffsetY = nil
        lastContentHeight = nil
    }

    public mutating func userDidSendMessage() {
        isPinnedToBottom = true
        showsScrollToBottomButton = false
    }

    public mutating func userDidTapScrollToBottom() {
        isPinnedToBottom = true
        showsScrollToBottomButton = false
    }

    public mutating func handleGeometryChange(
        _ snapshot: KotoScrollGeometrySnapshot,
        isUserDragging: Bool
    ) {
        let totalHeight = snapshot.contentHeight + snapshot.topInset + snapshot.bottomInset
        let isScrollable = totalHeight > snapshot.visibleHeight + 1

        guard isScrollable else {
            isPinnedToBottom = true
            showsScrollToBottomButton = false
            lastContentOffsetY = snapshot.contentOffsetY
            lastContentHeight = snapshot.contentHeight
            return
        }

        let distanceFromBottom = snapshot.distanceFromBottom
        let contentShrank = lastContentHeight.map { snapshot.contentHeight < $0 - 1 } ?? false
        let movedUpward = lastContentOffsetY.map { snapshot.contentOffsetY < $0 - 1.5 } ?? false
        let userMovedUpward = movedUpward && (isUserDragging || !contentShrank)

        if userMovedUpward && distanceFromBottom > 1 {
            isPinnedToBottom = false
            showsScrollToBottomButton = distanceFromBottom > buttonRevealThreshold
        } else if distanceFromBottom <= pinThreshold {
            isPinnedToBottom = true
            showsScrollToBottomButton = false
        } else if isUserDragging {
            isPinnedToBottom = false
            showsScrollToBottomButton = distanceFromBottom > buttonRevealThreshold
        } else if !isPinnedToBottom {
            showsScrollToBottomButton = distanceFromBottom > buttonRevealThreshold
        }

        lastContentOffsetY = snapshot.contentOffsetY
        lastContentHeight = snapshot.contentHeight
    }
}
