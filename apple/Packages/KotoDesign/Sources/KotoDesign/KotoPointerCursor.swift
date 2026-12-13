#if os(macOS)
import AppKit
#endif
import SwiftUI

#if os(macOS)
/// Transparent, hit-test-invisible AppKit view that registers a native `NSCursor.pointingHand`
/// cursor rect so pointer cursors work reliably even over Liquid Glass or near `NSTextView`s.
private final class KotoPointerCursorNSView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func resetCursorRects() {
        discardCursorRects()
        addCursorRect(bounds, cursor: .pointingHand)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        window?.invalidateCursorRects(for: self)
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        window?.invalidateCursorRects(for: self)
    }
}

private struct KotoPointerCursorRectOverlay: NSViewRepresentable {
    func makeNSView(context: Context) -> KotoPointerCursorNSView {
        KotoPointerCursorNSView(frame: .zero)
    }

    func updateNSView(_ nsView: KotoPointerCursorNSView, context: Context) {
        nsView.window?.invalidateCursorRects(for: nsView)
    }
}
#endif

public extension View {
    /// Displays a pointing-hand link cursor on macOS hover using native AppKit cursor rects
    /// paired with SwiftUI `.pointerStyle(.link)` so it is never overridden by nearby `NSTextView`s.
    /// No-op on iOS.
    @ViewBuilder
    func kotoPointerCursor(_ enabled: Bool = true) -> some View {
        #if os(macOS)
        if enabled {
            self
                .pointerStyle(.link)
                .background(KotoPointerCursorRectOverlay().allowsHitTesting(false))
        } else {
            self
        }
        #else
        self
        #endif
    }
}
