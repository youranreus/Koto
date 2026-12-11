import CoreGraphics
import SwiftUI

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

        let effectiveMaxWidth: CGFloat
        if !maxWidth.isFinite {
            effectiveMaxWidth = CGFloat.greatestFiniteMagnitude
        } else {
            effectiveMaxWidth = max(0, maxWidth)
        }

        var frames: [CGRect] = []
        frames.reserveCapacity(sizes.count)

        var cursorX: CGFloat = 0
        var cursorY: CGFloat = 0
        var rowHeight: CGFloat = 0
        var maxRowWidth: CGFloat = 0

        for size in sizes {
            let itemWidth = effectiveMaxWidth > 0 ? min(size.width, effectiveMaxWidth) : size.width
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
