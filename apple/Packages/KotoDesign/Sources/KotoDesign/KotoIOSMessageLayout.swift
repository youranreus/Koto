import CoreGraphics

/// Geometry of a conversation, including the optional banners and live tail.
/// Only views near the viewport need to exist. Positions use content coordinates.
public struct KotoIOSMessageLayout {
    public enum Row: Hashable, Sendable {
        case header, message(String), footer
    }

    public private(set) var rows: [Row] = []
    public private(set) var tops: [CGFloat] = []
    public private(set) var height: CGFloat = 0

    public init() {}

    public func index(at y: CGFloat) -> Int {
        var low = 0, high = tops.count
        while low < high {
            let mid = (low + high) / 2
            if tops[mid] <= y { low = mid + 1 } else { high = mid }
        }
        return max(0, low - 1)
    }

    /// Preserve the row crossing the reading line, including the part already
    /// scrolled offscreen. Simultaneous changes below that row do not contribute.
    public mutating func update(
        messageIDs: [String]?, heights: [Row: CGFloat], readingLine: CGFloat, spacing: CGFloat = 14
    ) -> CGFloat {
        // During a pull past the top the reading line can be above the first
        // message. A header is not a stable anchor for a prepend below it.
        let first = rows.count > 2 ? max(1, index(at: readingLine)) : 0
        let anchor = rows.isEmpty ? nil : rows[first]
        let oldTop = tops.isEmpty ? 0 : tops[first]
        if let messageIDs {
            rows = [.header] + messageIDs.map(Row.message) + [.footer]
        }
        var correction: CGFloat = 0
        var y: CGFloat = 6
        tops.removeAll(keepingCapacity: true)
        for key in rows {
            if key == anchor { correction = y - oldTop }
            tops.append(y)
            let h = heights[key] ?? (key == .header || key == .footer ? 0 : 180)
            if h > 0 { y += h + spacing }
        }
        height = y + 16
        return correction
    }
}
