import CoreGraphics
import KotoCore
import SwiftUI

public enum KotoDesignTokens: Sendable {
    public static let accentHex: String = "#1680F3"
    public static let cornerRadii: [CGFloat] = [2, 4, 6, 8, 12, 14, 16, 20]

    public static var accentColor: Color {
        Color(red: 0x16 / 255.0, green: 0x80 / 255.0, blue: 0xF3 / 255.0)
    }

    public static func defaultClientBootstrap() -> KotoClientBootstrap {
        KotoClientBootstrap()
    }
}
