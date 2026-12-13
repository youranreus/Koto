import KotoCore
import KotoDesign
import SwiftUI

/// Main multi-machine ADE & Mind workbench layout for KotoMac.
/// Solid-surface sidebar on the left; switches cleanly between the high-whitespace Mind surface
/// (with sliding right Mind drawer or fullscreen 3-column Task Kanban) and the ADE Coding Session canvas.
struct KotoMacWorkbenchView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                KotoSidebarView(model: model)
                    .frame(width: 268)

                if model.isMindViewActive {
                    if model.isKanbanFullscreen {
                        KotoKanbanFullscreenBoardView(model: model)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .transition(.opacity)
                    } else {
                        KotoMindCanvasView(model: model)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)

                        if model.isMindDrawerOpen {
                            KotoMindDrawerView(model: model)
                                .frame(width: 360)
                                .transition(.move(edge: .trailing).combined(with: .opacity))
                        }
                    }
                } else {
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
                    .animation(KotoMotion.drawer(reduceMotion: reduceMotion), value: model.isTerminalDrawerOpen)

                    if model.isDiffSidebarOpen, model.selectedSession != nil {
                        KotoDiffSidebarView(model: model)
                            .frame(minWidth: 420, idealWidth: 520, maxWidth: 680)
                            .transition(.move(edge: .trailing).combined(with: .opacity))
                    }
                }
            }
            .animation(KotoMotion.drawer(reduceMotion: reduceMotion), value: model.isDiffSidebarOpen)
            .animation(KotoMotion.drawer(reduceMotion: reduceMotion), value: model.isMindDrawerOpen)
            .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.isKanbanFullscreen)

            if let feedback = model.globalTransientFeedback {
                VStack {
                    globalFeedbackPill(feedback)
                        .padding(.top, 56)
                        .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                    Spacer(minLength: 0)
                }
                .transition(.move(edge: .top).combined(with: .opacity))
                .zIndex(15)
            }

            if model.isSessionSearchPresented {
                KotoSessionSearchModalView(model: model)
                    .transition(.opacity)
                    .zIndex(18)
            }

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
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.globalTransientFeedback)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.isSessionSearchPresented)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.isSettingsPresented)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.isOnboardingPresented)
        .ignoresSafeArea(.container, edges: .top)
        .background(KotoDesignTokens.Colors.canvasBackground)
        .task {
            model.start()
            model.syncDraftHarnessDefaultsIfNeeded()
            model.evaluateAutoOnboardingIfNeeded()
        }
        .onChange(of: model.store.connectionState) { _, _ in
            model.refreshLocalMachineServiceStatus()
            model.evaluateAutoOnboardingIfNeeded()
        }
        .onChange(of: model.store.hubConnectionState.isConnected) { wasConnected, isConnected in
            if !wasConnected && isConnected {
                model.handleHubConnectedForMind()
            }
        }
        .onChange(of: model.store.harnessCatalog?.updatedAt) { _, _ in
            model.syncDraftHarnessDefaultsIfNeeded()
            model.evaluateAutoOnboardingIfNeeded()
        }
    }

    private func globalFeedbackPill(_ feedback: GlobalWorkbenchFeedback) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            KotoIcon(
                feedback.isError ? .triangleAlert : .info,
                size: KotoDesignTokens.Icon.Size.xs,
                variant: .fill
            )
            .foregroundStyle(feedback.isError ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.accentColor)
            Text(feedback.message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(2)
            Button {
                model.dismissGlobalFeedback()
            } label: {
                KotoIcon(.x, size: 10)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("关闭提示")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .kotoFloatingControlGlass(interactive: true)
    }
}
