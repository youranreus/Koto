import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

struct KotoIOSRootView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoIOSModel
    @FocusState private var composing: Bool
    @State private var pageProgress: CGFloat = 1

    var body: some View {
        Group {
            if model.showsUnpairedOnboarding {
                KotoIOSOnboardingView(model: model)
            } else {
                NavigationStack(path: $model.codingPath) {
                    mainShell
                        .toolbar(.hidden, for: .navigationBar)
                        .navigationDestination(for: String.self) { sessionId in
                            KotoIOSCodingSessionDetailView(model: model)
                                .id(sessionId)
                                .onDisappear { model.finishCodingNavigation(sessionId) }
                        }
                }
            }
        }
        .sensoryFeedback(.selection, trigger: model.selectedTab)
        .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.6), trigger: model.isApprovalSheetPresented)
        .sensoryFeedback(.warning, trigger: model.store.isGlobalPanicActive)
        .onChange(of: model.store.hubConnectionState) { _, newState in
            model.handleHubConnectionStateChange(newState)
        }
        .sheet(isPresented: $model.isSettingsSheetPresented) {
            KotoIOSSettingsSheet(model: model)
        }
        .sheet(isPresented: $model.isPanicSheetPresented) {
            KotoIOSPanicStopSheet(model: model)
        }
        .sheet(isPresented: $model.isApprovalSheetPresented) {
            KotoIOSApprovalSheetView(model: model)
        }
    }

    // MARK: - Main Tab Shell

    private var mainShell: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 0) {
                ForEach(KotoIOSTab.allCases) { tab in
                    page(tab)
                        .containerRelativeFrame([.horizontal, .vertical])
                        .id(tab)
                }
            }
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden, axes: .horizontal)
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: Binding<KotoIOSTab?>(
            get: { Optional(model.selectedTab) },
            set: { if let tab = $0 { model.selectedTab = tab } }
        ), anchor: .center)
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            let width = max(1, geometry.containerSize.width)
            return min(2, max(0, geometry.contentOffset.x / width))
        } action: { _, progress in
            pageProgress = progress
        }
        .onChange(of: model.selectedTab) { _, _ in composing = false }
        .background(KotoDesignTokens.Colors.canvasBackground.ignoresSafeArea())
        .safeAreaBar(edge: .bottom, spacing: 0) {
            VStack(spacing: 8) {
                if let notice = model.store.lastNotice {
                    KotoTransientNoticeToastView(notice: notice) {
                        if model.store.lastNotice == notice {
                            model.dismissTransientNotice()
                        }
                    }
                    .padding(.horizontal, 16)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                } else if let feedback = model.transientFeedback {
                    feedbackPill(feedback)
                        .padding(.horizontal, 16)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }

                if !composing {
                    bottomFloatingNavBar
                }
            }
        }
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.lastNotice)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.transientFeedback)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.isGlobalPanicActive)
    }

    @ViewBuilder
    private func page(_ tab: KotoIOSTab) -> some View {
        Group {
            switch tab {
            case .mind:
                KotoIOSMindTabView(model: model)
                    .safeAreaBar(edge: .bottom) {
                        KotoIOSMindFloatingComposer(model: model, focus: $composing)
                            .padding(.horizontal, 19)
                            .padding(.vertical, 6)
                    }
            case .sessions:
                KotoIOSSessionsTabView(model: model)
            case .status:
                statusPage
            }
        }
        .safeAreaBar(edge: .top, spacing: 0) {
            VStack(spacing: 6) {
                header(tab)
                globalStatusBanner
            }
            .padding(.horizontal, 16)
        }
    }

    @ViewBuilder
    private func header(_ tab: KotoIOSTab) -> some View {
        if tab == .mind {
            Button {
                model.isMindSessionSwitcherPresented = true
            } label: {
                VStack(spacing: -3) {
                    AssistantRobot()
                    Text(model.assistantDisplayName)
                        .font(.headline)
                        .lineLimit(1)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 5)
                        .kotoFloatingControlGlass()
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint("切换对话")
        } else {
            HStack {
                Text(tab.headerTitle).font(.largeTitle.bold())
                Spacer()
                if tab == .sessions {
                    let approval = model.approvalOrbPresentation
                    Button { model.isApprovalSheetPresented = true } label: {
                        KotoIcon(.bellDot, color: approval.isHighlighted ? KotoDesignTokens.Colors.statusAttention : nil)
                            .frame(width: 44, height: 44)
                    }
                    .kotoFloatingOrbGlass(interactive: true)
                    .accessibilityLabel(approval.accessibilityLabel)
                } else {
                    Button { model.isSettingsSheetPresented = true } label: {
                        KotoIcon(.settings).frame(width: 44, height: 44)
                    }
                    .kotoFloatingOrbGlass(interactive: true)
                    .accessibilityLabel("设置")
                }
            }
            .buttonStyle(.plain)
        }
    }

    private var statusPage: some View {
        ScrollView {
            VStack(spacing: 18) {
                Button { model.isSettingsSheetPresented = true } label: {
                    HStack {
                        KotoIcon(.monitorSmartphone)
                        Text("Hub")
                        Spacer()
                        Text(KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState).label)
                        KotoIcon(.chevronRight)
                    }
                }
                .buttonStyle(.plain)
                ForEach(model.machinePostureItems) { machine in
                    HStack {
                        KotoIcon(.monitorSmartphone)
                        Text(machine.name)
                        Spacer()
                        Text(machine.isPanicLocked ? "已紧急停止" : machine.statusLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
                Button("紧急停止", role: .destructive) { model.isPanicSheetPresented = true }
            }
            .padding(20)
        }
        .sheet(isPresented: Binding(
            get: { model.selectedTaskForDetail != nil },
            set: { if !$0 { model.selectedTaskIdForDetail = nil } }
        )) {
            if let task = model.selectedTaskForDetail {
                KotoIOSTaskDetailSheet(model: model, task: task)
            }
        }
    }

    // MARK: - Compact Solid Global Banner (Panic Stop / Offline Read-Only)

    @ViewBuilder
    private var globalStatusBanner: some View {
        if model.store.isGlobalPanicActive {
            Button {
                model.isPanicSheetPresented = true
            } label: {
                HStack(spacing: 8) {
                    KotoIcon(.shieldLock, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.statusDanger)
                    Text("全局紧急停止已激活 · 所有跨设备派发已锁回只读")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text("管理")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.4), lineWidth: 0.75)
                )
            }
            .buttonStyle(.plain)
        } else if !model.store.isHubConnected {
            let hubSummary = KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)
            HStack(spacing: 8) {
                KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.statusAttention)
                Text("\(hubSummary.label) · 本地只读缓存（草稿已保留）")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if model.store.isHubConfigured {
                    Button("重连") {
                        model.lifecycleController.triggerManualReconnect()
                    }
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                } else {
                    Button("配对") {
                        model.isSettingsSheetPresented = true
                    }
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
            )
        }
    }

    private var bottomFloatingNavBar: some View {
        HStack(spacing: 26) {
            ForEach(KotoIOSTab.allCases) { tab in
                let selected = model.selectedTab == tab
                Button {
                    withAnimation(reduceMotion ? nil : .snappy) { model.selectedTab = tab }
                } label: {
                    KotoIcon(tab.icon, size: 24)
                        .foregroundStyle(selected ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 66, height: 44)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.tabTitle(assistantDisplayName: model.assistantDisplayName))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .background(alignment: .leading) {
            let index = KotoIOSTab.allCases.firstIndex(of: model.selectedTab) ?? 1
            Capsule()
                .fill(KotoDesignTokens.Colors.surfaceElevated)
                .frame(width: 66, height: 44)
                .offset(x: (reduceMotion ? CGFloat(index) : pageProgress) * (66 + 26))
        }
    }

    private func feedbackPill(_ text: String) -> some View {
        HStack(spacing: 6) {
            KotoIcon(.circleCheck, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.accentColor)
            Text(text)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .kotoFloatingControlGlass(interactive: false)
    }
}

private struct AssistantRobot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        RoundedRectangle(cornerRadius: 19, style: .continuous)
            .fill(.linearGradient(colors: [Color(red: 1, green: 0.95, blue: 0.86),
                                          Color(red: 0.78, green: 0.69, blue: 0.58)],
                                  startPoint: .top, endPoint: .bottom))
            .frame(width: 51, height: 48)
            .overlay {
                RoundedRectangle(cornerRadius: 13, style: .continuous)
                    .fill(Color(red: 0.15, green: 0.17, blue: 0.22))
                    .frame(width: 41, height: 34)
                HStack(spacing: 15) {
                    Capsule()
                    Capsule()
                }
                .foregroundStyle(.white)
                .frame(width: 22, height: 8)
                .keyframeAnimator(initialValue: 1.0, repeating: !reduceMotion) { eyes, scale in
                    eyes.scaleEffect(x: 1, y: scale)
                } keyframes: { _ in
                    LinearKeyframe(1, duration: 4.2)
                    LinearKeyframe(0.12, duration: 0.09)
                    LinearKeyframe(1, duration: 0.12)
                }
            }
            .frame(width: 54, height: 54)
            .accessibilityHidden(true)
    }
}
