import KotoCore
import KotoDesign
import SwiftUI

/// Main single-machine ADE workbench layout for KotoMac.
/// Solid-surface sidebar on the left, solid-surface high-whitespace Coding Session canvas on the right.
struct KotoMacWorkbenchView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                KotoSidebarView(model: model)
                    .frame(width: 268)

                VStack(spacing: 0) {
                    KotoSessionCanvasView(model: model)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)

                    if model.isTerminalDrawerOpen,
                       model.canShowTerminalForSelectedSession,
                       let session = model.selectedSession {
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

            if model.isSettingsPresented {
                KotoSettingsModalView(model: model)
                    .transition(.opacity)
                    .zIndex(20)
            }

            if model.isOnboardingPresented {
                KotoOnboardingView(model: model)
                    .transition(.opacity)
                    .zIndex(30)
            }
        }
        .animation(.easeInOut(duration: 0.16), value: model.isSettingsPresented)
        .animation(.easeInOut(duration: 0.18), value: model.isOnboardingPresented)
        .ignoresSafeArea(.container, edges: .top)
        .background(KotoDesignTokens.Colors.canvasBackground)
        .task {
            model.start()
            model.syncDraftHarnessDefaultsIfNeeded()
            model.evaluateAutoOnboardingIfNeeded()
        }
        .onChange(of: model.store.connectionState) { _, _ in
            model.evaluateAutoOnboardingIfNeeded()
        }
        .onChange(of: model.store.harnessCatalog?.updatedAt) { _, _ in
            model.syncDraftHarnessDefaultsIfNeeded()
            model.evaluateAutoOnboardingIfNeeded()
        }
    }
}
