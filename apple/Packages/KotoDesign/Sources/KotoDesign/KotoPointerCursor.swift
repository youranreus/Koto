import SwiftUI

public extension View {
    /// Displays a pointing-hand link cursor on macOS hover using native SwiftUI `.pointerStyle(.link)`.
    /// No-op on iOS.
    @ViewBuilder
    func kotoPointerCursor(_ enabled: Bool = true) -> some View {
        #if os(macOS)
        if enabled {
            self.pointerStyle(.link)
        } else {
            self
        }
        #else
        self
        #endif
    }
}
