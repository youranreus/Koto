import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Root iOS 26 Liquid Glass shell for `KotoIOS` (docs/spec/koto-v1.md §5.2 / §5.3 & Issue #13).
///
/// Material discipline strictly enforced:
/// - Liquid Glass is applied ONLY to:
///   1. Top-left title capsule & top-right compact controls (Panic Stop shield + Status/Settings)
///   2. Bottom floating 3-tab capsule (`Mind` / `Task` / `会话`)
///   3. Standalone circular floating Approval Orb on the right of the bottom bar
///   4. Floating Mind composer shell & transient toast pill
/// - Content layers (Mind stream, Task board list, Coding Session list, inline Dispatch Proposal cards)
///   remain 100% solid opaque surfaces with zero card-in-card translucent nesting.
struct KotoIOSRootView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoIOSModel
    @Namespace private var tabSelectionNamespace

    var body: some View {
        Group {
            if model.showsUnpairedOnboarding {
                KotoIOSOnboardingView(model: model)
            } else if model.activeCodingSessionId != nil {
                KotoIOSCodingSessionDetailView(model: model)
                    .transition(.move(edge: .trailing))
            } else {
                mainShell
            }
        }
        .animation(KotoMotion.spring(reduceMotion: reduceMotion), value: model.activeCodingSessionId != nil)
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
        ZStack(alignment: .top) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            // Solid content layer per tab
            Group {
                switch model.selectedTab {
                case .mind:
                    KotoIOSMindTabView(model: model)
                case .task:
                    KotoIOSTaskTabView(model: model)
                case .sessions:
                    KotoIOSSessionsTabView(model: model)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            // Floating Liquid Glass Top Bar (Left title capsule + Right Panic Stop & Settings)
            VStack(spacing: 8) {
                topLiquidGlassBar

                if model.store.isGlobalPanicActive || !model.store.isHubConnected {
                    globalStatusBanner
                        .padding(.horizontal, 16)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
            }
            .padding(.top, 6)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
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

                if model.selectedTab == .mind {
                    KotoIOSMindFloatingComposer(model: model)
                        .padding(.horizontal, 12)
                }

                bottomFloatingNavBar
                    .padding(.horizontal, 16)
                    .padding(.bottom, 6)
            }
            .padding(.top, 6)
            .background {
                LinearGradient(
                    stops: [
                        .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0), location: 0.0),
                        .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.82), location: 0.42),
                        .init(color: KotoDesignTokens.Colors.canvasBackground, location: 0.85),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea(edges: .bottom)
                .allowsHitTesting(false)
            }
        }
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.lastNotice)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.transientFeedback)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.isGlobalPanicActive)
    }

    // MARK: - Top Left-Aligned Liquid Glass Header Capsule + Right Action Controls

    private var topLiquidGlassBar: some View {
        let hubSummary = KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)

        return HStack(spacing: 10) {
            // Left-aligned Liquid Glass title capsule (Issue #13 & §5.2)
            Button {
                handleHeaderCapsuleTap()
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: model.selectedTab.systemImage)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)

                    Text(model.selectedTab.headerTitle)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    if model.selectedTab == .mind {
                        if let title = model.activeMindSession?.title.trimmingCharacters(in: .whitespacesAndNewlines),
                           !title.isEmpty {
                            Text("·")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            Text(title)
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .frame(maxWidth: 118, alignment: .leading)
                        }
                        Image(systemName: "chevron.down")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    } else if model.selectedTab == .task {
                        let reviewCount = model.taskBoardPresentation.reviewCount
                        if reviewCount > 0 {
                            Text("\(reviewCount) 待复查")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.14))
                                )
                        }
                    } else if model.selectedTab == .sessions {
                        Text("\(model.onlineMachineCount)/\(model.store.machines.count) 在线")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
                .padding(.horizontal, 14)
                .frame(height: 40)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .kotoFloatingControlGlass(interactive: model.selectedTab == .mind)

            Spacer(minLength: 8)

            // Right-aligned compact Liquid Glass controls: Panic Stop Shield + Connection/Settings
            KotoFloatingGlassGroup(spacing: 8) {
                HStack(spacing: 8) {
                    Button {
                        model.isPanicSheetPresented = true
                    } label: {
                        Image(systemName: model.store.isGlobalPanicActive ? "shield.lefthalf.filled.badge.checkmark" : "exclamationmark.shield.fill")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(
                                model.store.isGlobalPanicActive
                                    ? KotoDesignTokens.Colors.statusDanger
                                    : KotoDesignTokens.Colors.textSecondary
                            )
                            .frame(width: 40, height: 40)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .kotoFloatingOrbGlass(
                        tint: model.store.isGlobalPanicActive ? KotoDesignTokens.Colors.statusDanger.opacity(0.28) : nil,
                        interactive: true
                    )
                    .accessibilityLabel("Panic Stop 紧急熔断")

                    Button {
                        model.isSettingsSheetPresented = true
                    } label: {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(hubSummary.tint)
                                .frame(width: 7, height: 7)
                            Image(systemName: "gearshape")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        }
                        .padding(.horizontal, 11)
                        .frame(height: 40)
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .kotoFloatingControlGlass(interactive: true)
                    .accessibilityLabel("Hub 连接状态与设置")
                }
            }
        }
        .padding(.horizontal, 16)
    }

    private func handleHeaderCapsuleTap() {
        switch model.selectedTab {
        case .mind:
            model.isMindSessionSwitcherPresented = true
        case .task:
            model.refreshKanbanBoard()
        case .sessions:
            Task {
                await model.refreshSessionsTab()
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
                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text("全局 Panic Stop 已激活 · 所有跨机派发已锁回只读")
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
                Image(systemName: "wifi.slash")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                Text("\(hubSummary.label) · 本地 GRDB 只读缓存（草稿已保留）")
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

    // MARK: - Bottom Floating Liquid Glass 3-Tab Capsule + Standalone Circular Approval Orb

    private var bottomFloatingNavBar: some View {
        let orb = model.approvalOrbPresentation

        return KotoFloatingGlassGroup(spacing: 12) {
            HStack(spacing: 12) {
                // Native floating Liquid Glass 3-tab capsule (`Mind` / `Task` / `会话`)
                HStack(spacing: 2) {
                    ForEach(KotoIOSTab.allCases) { tab in
                        tabCapsuleButton(tab)
                    }
                }
                .padding(4)
                .frame(maxWidth: .infinity)
                .frame(height: 54)
                .kotoFloatingControlGlass(interactive: true)

                // Separate circular floating Liquid Glass Approval Orb
                Button {
                    model.isApprovalSheetPresented = true
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: orb.isHighlighted ? "checkmark.shield.fill" : "checkmark.shield")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(
                                orb.isHighlighted
                                    ? KotoDesignTokens.Colors.statusAttention
                                    : KotoDesignTokens.Colors.textSecondary
                            )
                            .frame(width: 54, height: 54)
                            .contentShape(Circle())

                        if let badgeText = orb.badgeText {
                            Text(badgeText)
                                .font(.system(size: 11, weight: .bold, design: .rounded))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.statusDanger)
                                )
                                .offset(x: 4, y: -3)
                        }
                    }
                }
                .buttonStyle(.plain)
                .kotoFloatingOrbGlass(
                    tint: orb.isHighlighted ? KotoDesignTokens.Colors.statusAttention.opacity(0.24) : nil,
                    interactive: true
                )
                .accessibilityLabel(orb.accessibilityLabel)
            }
        }
    }

    private func tabCapsuleButton(_ tab: KotoIOSTab) -> some View {
        let isSelected = (model.selectedTab == tab)
        let showsReviewDot = (tab == .task && model.taskBoardPresentation.reviewCount > 0)

        return Button {
            withAnimation(KotoMotion.spring(reduceMotion: reduceMotion)) {
                model.selectedTab = tab
            }
        } label: {
            VStack(spacing: 2) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: tab.systemImage)
                        .font(.system(size: 16, weight: isSelected ? .semibold : .medium))
                    if showsReviewDot {
                        Circle()
                            .fill(KotoDesignTokens.Colors.statusAttention)
                            .frame(width: 6, height: 6)
                            .offset(x: 5, y: -2)
                    }
                }
                Text(tab.tabTitle)
                    .font(.system(size: 10.5, weight: isSelected ? .semibold : .medium))
            }
            .foregroundStyle(
                isSelected
                    ? KotoDesignTokens.accentColor
                    : KotoDesignTokens.Colors.textSecondary
            )
            .frame(maxWidth: .infinity)
            .frame(height: 46)
            .background {
                if isSelected {
                    Capsule()
                        .fill(KotoDesignTokens.accentColor.opacity(0.14))
                        .matchedGeometryEffect(id: "koto-ios-tab-pill", in: tabSelectionNamespace)
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private func feedbackPill(_ text: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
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
