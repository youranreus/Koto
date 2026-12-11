import KotoCore
import KotoDesign
import SwiftUI

/// Main single-machine ADE workbench layout for KotoMac.
/// Solid-surface sidebar on the left, solid-surface high-whitespace Coding Session canvas on the right.
struct KotoMacWorkbenchView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        HStack(spacing: 0) {
            KotoSidebarView(model: model)
                .frame(width: 268)

            VStack(spacing: 0) {
                KotoSessionCanvasView(model: model)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                if model.isTerminalDrawerOpen, let session = model.selectedSession {
                    KotoTerminalDrawerView(model: model, session: session)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .animation(.easeInOut(duration: 0.2), value: model.isTerminalDrawerOpen)

            if model.isDiffSidebarOpen, model.selectedSession != nil {
                KotoDiffSidebarView(model: model)
                    .frame(minWidth: 420, idealWidth: 520, maxWidth: 680)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.2), value: model.isDiffSidebarOpen)
        .ignoresSafeArea(.container, edges: .top)
        .background(KotoDesignTokens.Colors.canvasBackground)
        .task {
            model.start()
        }
    }
}
