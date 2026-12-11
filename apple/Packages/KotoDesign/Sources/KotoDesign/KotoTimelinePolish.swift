import CoreGraphics
import Foundation
import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

// MARK: - Smart Bottom-Follow State Machine

/// Pure, deterministic state machine governing smart bottom-follow scrolling in a streaming
/// conversation timeline.
///
/// Invariants:
/// - Starts pinned to bottom (`isPinnedToBottom == true`).
/// - Content height growing beneath the viewport while pinned does NOT falsely unpin.
/// - Any upward scroll gesture immediately unpins and reveals the floating "scroll to bottom" button
///   once distance exceeds `buttonRevealThreshold`.
/// - Scrolling back within `pinThreshold` of the bottom re-pins automatically.
/// - Switching sessions, sending a message, or tapping "scroll to bottom" explicitly re-pins.
public struct KotoStreamScrollFollowState: Sendable, Equatable {
    public let pinThreshold: CGFloat
    public let buttonRevealThreshold: CGFloat

    public private(set) var isPinnedToBottom: Bool = true
    public private(set) var showsScrollToBottomButton: Bool = false

    private var lastContentOffsetY: CGFloat?

    public init(pinThreshold: CGFloat = 48, buttonRevealThreshold: CGFloat = 64) {
        self.pinThreshold = pinThreshold
        self.buttonRevealThreshold = buttonRevealThreshold
    }

    public mutating func resetForSessionSwitch() {
        isPinnedToBottom = true
        showsScrollToBottomButton = false
        lastContentOffsetY = nil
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
        contentOffsetY: CGFloat,
        contentHeight: CGFloat,
        visibleHeight: CGFloat,
        topInset: CGFloat,
        bottomInset: CGFloat,
        isUserDragging: Bool
    ) {
        let totalHeight = contentHeight + topInset + bottomInset
        let isScrollable = totalHeight > visibleHeight + 1

        guard isScrollable else {
            isPinnedToBottom = true
            showsScrollToBottomButton = false
            lastContentOffsetY = contentOffsetY
            return
        }

        let maxOffsetY = max(-topInset, contentHeight + bottomInset - visibleHeight)
        let distanceFromBottom = max(0, maxOffsetY - contentOffsetY)
        let movedUpward = lastContentOffsetY.map { contentOffsetY < $0 - 1.5 } ?? false

        if distanceFromBottom <= pinThreshold {
            isPinnedToBottom = true
            showsScrollToBottomButton = false
        } else if movedUpward || isUserDragging {
            isPinnedToBottom = false
            showsScrollToBottomButton = distanceFromBottom > buttonRevealThreshold
        } else if !isPinnedToBottom {
            showsScrollToBottomButton = distanceFromBottom > buttonRevealThreshold
        }

        lastContentOffsetY = contentOffsetY
    }
}

// MARK: - Wrapping Flow Layout (Narrow-Width Cards & Option Chips)

public struct KotoFlowLayoutArrangement: Sendable, Equatable {
    public let size: CGSize
    public let frames: [CGRect]

    public init(size: CGSize, frames: [CGRect]) {
        self.size = size
        self.frames = frames
    }
}

public enum KotoFlowLayoutMetrics: Sendable {
    public static func arrange(
        sizes: [CGSize],
        maxWidth: CGFloat,
        horizontalSpacing: CGFloat,
        verticalSpacing: CGFloat
    ) -> KotoFlowLayoutArrangement {
        guard !sizes.isEmpty else {
            return KotoFlowLayoutArrangement(size: .zero, frames: [])
        }

        let effectiveMaxWidth = maxWidth.isFinite && maxWidth > 0 ? maxWidth : CGFloat.greatestFiniteMagnitude
        var frames: [CGRect] = []
        frames.reserveCapacity(sizes.count)

        var cursorX: CGFloat = 0
        var cursorY: CGFloat = 0
        var rowHeight: CGFloat = 0
        var maxRowWidth: CGFloat = 0

        for size in sizes {
            let itemWidth = min(size.width, effectiveMaxWidth)
            let itemHeight = size.height

            if cursorX > 0 && cursorX + itemWidth > effectiveMaxWidth {
                maxRowWidth = max(maxRowWidth, cursorX - horizontalSpacing)
                cursorX = 0
                cursorY += rowHeight + verticalSpacing
                rowHeight = 0
            }

            frames.append(CGRect(x: cursorX, y: cursorY, width: itemWidth, height: itemHeight))
            cursorX += itemWidth + horizontalSpacing
            rowHeight = max(rowHeight, itemHeight)
        }

        if cursorX > 0 {
            maxRowWidth = max(maxRowWidth, cursorX - horizontalSpacing)
        }
        let totalHeight = cursorY + rowHeight

        return KotoFlowLayoutArrangement(
            size: CGSize(width: maxRowWidth, height: totalHeight),
            frames: frames
        )
    }
}

/// Wrapping horizontal flow layout for narrow-width permission buttons and elicitation chips.
public struct KotoFlowLayout: Layout {
    public var horizontalSpacing: CGFloat
    public var verticalSpacing: CGFloat

    public init(
        horizontalSpacing: CGFloat = KotoDesignTokens.Spacing.sm,
        verticalSpacing: CGFloat = KotoDesignTokens.Spacing.xs
    ) {
        self.horizontalSpacing = horizontalSpacing
        self.verticalSpacing = verticalSpacing
    }

    public func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        let maxWidth = proposal.width ?? CGFloat.greatestFiniteMagnitude
        let subviewProposal = ProposedViewSize(width: proposal.width, height: nil)
        let sizes = subviews.map { $0.sizeThatFits(subviewProposal) }
        return KotoFlowLayoutMetrics.arrange(
            sizes: sizes,
            maxWidth: maxWidth,
            horizontalSpacing: horizontalSpacing,
            verticalSpacing: verticalSpacing
        ).size
    }

    public func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        let subviewProposal = ProposedViewSize(width: bounds.width, height: nil)
        let sizes = subviews.map { $0.sizeThatFits(subviewProposal) }
        let arrangement = KotoFlowLayoutMetrics.arrange(
            sizes: sizes,
            maxWidth: bounds.width,
            horizontalSpacing: horizontalSpacing,
            verticalSpacing: verticalSpacing
        )

        for (index, subview) in subviews.enumerated() where index < arrangement.frames.count {
            let frame = arrangement.frames[index]
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: frame.width, height: frame.height)
            )
        }
    }
}

// MARK: - Bounded Max-Height Scroll Container

/// Vertical scroll view that shrinks tightly to fit short content and enables internal
/// scrolling once content exceeds `maxHeight` (default 260pt).
public struct KotoMaxHeightScrollView<Content: View>: View {
    private let maxHeight: CGFloat
    private let content: Content
    @State private var measuredContentHeight: CGFloat = 0

    public init(maxHeight: CGFloat = 260, @ViewBuilder content: () -> Content) {
        self.maxHeight = maxHeight
        self.content = content()
    }

    public var body: some View {
        ScrollView(.vertical, showsIndicators: measuredContentHeight > maxHeight) {
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    if newHeight > 0, abs(newHeight - measuredContentHeight) > 0.5 {
                        measuredContentHeight = newHeight
                    }
                }
        }
        .frame(
            height: measuredContentHeight > 0 ? min(measuredContentHeight, maxHeight) : nil,
            alignment: .top
        )
        .frame(maxHeight: maxHeight)
    }
}

// MARK: - Instant-Feedback Copy Button

/// Shared restrained copy button with instant "已复制" checkmark feedback.
public struct KotoCopyFeedbackButton: View {
    private let label: String?
    private let copiedLabel: String
    private let helpText: String
    private let onCopy: () -> Void
    private let onCopiedStateChange: ((Bool) -> Void)?

    @State private var isCopied = false
    @State private var resetTask: Task<Void, Never>?

    public init(
        text: String,
        label: String? = nil,
        copiedLabel: String = "已复制",
        helpText: String = "复制",
        onCopiedStateChange: ((Bool) -> Void)? = nil
    ) {
        self.label = label
        self.copiedLabel = copiedLabel
        self.helpText = helpText
        self.onCopy = {
            Self.copyTextToPasteboard(text)
        }
        self.onCopiedStateChange = onCopiedStateChange
    }

    public init(
        label: String? = nil,
        copiedLabel: String = "已复制",
        helpText: String = "复制",
        onCopiedStateChange: ((Bool) -> Void)? = nil,
        action: @escaping () -> Void
    ) {
        self.label = label
        self.copiedLabel = copiedLabel
        self.helpText = helpText
        self.onCopy = action
        self.onCopiedStateChange = onCopiedStateChange
    }

    public var body: some View {
        Button {
            onCopy()
            triggerCopiedFeedback()
        } label: {
            HStack(spacing: 4) {
                Image(systemName: isCopied ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 10.5, weight: isCopied ? .semibold : .medium))
                if isCopied {
                    Text(copiedLabel)
                        .font(.system(size: 11, weight: .medium))
                } else if let label, !label.isEmpty {
                    Text(label)
                        .font(.system(size: 11, weight: .medium))
                }
            }
            .foregroundStyle(isCopied ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                    .fill(isCopied ? KotoDesignTokens.Colors.statusOnline.opacity(0.10) : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .help(isCopied ? copiedLabel : helpText)
        .onDisappear {
            resetTask?.cancel()
            resetTask = nil
        }
    }

    private func triggerCopiedFeedback() {
        resetTask?.cancel()
        withAnimation(.easeInOut(duration: 0.14)) {
            isCopied = true
        }
        onCopiedStateChange?(true)
        resetTask = Task {
            try? await Task.sleep(for: .seconds(1.8))
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.18)) {
                isCopied = false
            }
            onCopiedStateChange?(false)
        }
    }

    public static func copyTextToPasteboard(_ text: String) {
        #if canImport(AppKit)
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        #elseif canImport(UIKit)
        UIPasteboard.general.string = text
        #endif
    }
}
