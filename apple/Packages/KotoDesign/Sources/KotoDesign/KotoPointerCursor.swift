#if os(macOS)
import AppKit
#endif
import SwiftUI

public extension View {
    /// Displays a pointing-hand link cursor on macOS hover using native SwiftUI `.pointerStyle(.link)`
    /// paired with a stack-safe `NSCursor.pointingHand.set()` override so lingering AppKit `NSTextView`
    /// I-beam cursors inside Liquid Glass containers are immediately cleared.
    /// No-op on iOS.
    @ViewBuilder
    func kotoPointerCursor(_ enabled: Bool = true) -> some View {
        #if os(macOS)
        if enabled {
            self
                .pointerStyle(.link)
                .onHover { hovering in
                    if hovering {
                        NSCursor.pointingHand.set()
                    } else {
                        NSCursor.arrow.set()
                    }
                }
        } else {
            self
        }
        #else
        self
        #endif
    }
}
