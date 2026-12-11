import SwiftUI
#if canImport(AppKit)
import AppKit
#endif

#if canImport(AppKit)
private struct KotoPointerCursorModifier: ViewModifier {
    let enabled: Bool
    @State private var isHovering = false

    func body(content: Content) -> some View {
        content
            .onHover { hovering in
                if hovering {
                    if enabled && !isHovering {
                        isHovering = true
                        NSCursor.pointingHand.push()
                    }
                } else if isHovering {
                    isHovering = false
                    NSCursor.pop()
                }
            }
            .onChange(of: enabled) { _, newEnabled in
                if !newEnabled && isHovering {
                    isHovering = false
                    NSCursor.pop()
                }
            }
            .onDisappear {
                if isHovering {
                    isHovering = false
                    NSCursor.pop()
                }
            }
    }
}
#endif

public extension View {
    /// Displays `NSCursor.pointingHand` on macOS hover while keeping the cursor stack balanced.
    /// No-op on iOS.
    @ViewBuilder
    func kotoPointerCursor(_ enabled: Bool = true) -> some View {
        #if canImport(AppKit)
        modifier(KotoPointerCursorModifier(enabled: enabled))
        #else
        self
        #endif
    }
}
