import KotoCore
import KotoDesign
import SwiftUI

/// Main single-machine ADE workbench layout for KotoMac.
/// Solid-surface sidebar on the left, solid-surface high-whitespace conversation canvas on the right.
struct KotoMacWorkbenchView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        HStack(spacing: 0) {
            KotoSidebarView(model: model)
                .frame(width: 276)

            KotoConversationCanvasView(model: model)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(KotoDesignTokens.Colors.canvasBackground)
        .task {
            model.start()
        }
    }
}
