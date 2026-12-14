import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Main multi-machine ADE & Mind workbench layout for KotoMac.
/// Solid-surface sidebar on the left; keeps both the high-whitespace Mind surface and the ADE Coding Session
/// canvas persistently mounted in a ZStack with a smooth crossfade and a shared morphing Liquid Glass header pill.
struct KotoMacWorkbenchView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoMacWorkbenchModel
    @Namespace private var headerMorphNamespace

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                KotoSidebarView(model: model)
                    .frame(width: 268)

                ZStack {
                    HStack(spacing: 0) {
                        // Persistent dual-canvas ZStack + shared morphing Liquid Glass header bar
                        ZStack(alignment: .top) {
                            // 1. Coding Session Canvas + Terminal Drawer (persistently mounted)
                            VStack(spacing: 0) {
                                KotoSessionCanvasView(model: model, showsTopHeader: false)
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
                            .opacity(model.isMindViewActive ? 0 : 1)
                            .allowsHitTesting(!model.isMindViewActive)
                            .zIndex(model.isMindViewActive ? 0 : 1)

                            // 2. Mind Canvas (persistently mounted)
                            KotoMindCanvasView(model: model, showsTopHeader: false)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .opacity(model.isMindViewActive ? 1 : 0)
                                .allowsHitTesting(model.isMindViewActive)
                                .zIndex(model.isMindViewActive ? 1 : 0)

                            // 3. Shared Morphing Liquid Glass Top Header Bar
                            KotoWorkbenchMorphingHeaderView(
                                model: model,
                                headerMorphNamespace: headerMorphNamespace
                            )
                            .zIndex(3)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: model.isMindViewActive)

                        // Right Drawer: Mind Drawer OR Diff Sidebar
                        if model.isMindViewActive && model.isMindDrawerOpen {
                            KotoMindDrawerView(model: model)
                                .frame(width: 360)
                                .transition(.move(edge: .trailing).combined(with: .opacity))
                        } else if !model.isMindViewActive, !model.isDiffSidebarOpen,
                                  let sessionID = model.selectedSession?.sessionId,
                                  let pane = model.store.sessionFilePanes[sessionID], pane.isVisible {
                            KotoSessionFilePaneView(store: model.store, sessionID: sessionID, pane: pane)
                                .frame(minWidth: 340, idealWidth: 460, maxWidth: 600)
                                .id(sessionID)
                                .transition(.opacity)
                        } else if !model.isMindViewActive && model.isDiffSidebarOpen && model.selectedSession != nil {
                            KotoDiffSidebarView(model: model)
                                .frame(minWidth: 420, idealWidth: 520, maxWidth: 680)
                                .transition(.move(edge: .trailing).combined(with: .opacity))
                        }
                    }
                    .opacity(model.isMindViewActive && model.isKanbanFullscreen ? 0 : 1)
                    .allowsHitTesting(!(model.isMindViewActive && model.isKanbanFullscreen))

                    if model.isMindViewActive && model.isKanbanFullscreen {
                        KotoKanbanFullscreenBoardView(model: model)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .transition(.opacity)
                            .zIndex(5)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .animation(KotoMotion.drawer(reduceMotion: reduceMotion), value: model.isDiffSidebarOpen)
            .animation(
                reduceMotion ? nil : .easeOut(duration: 0.14),
                value: model.selectedSession.flatMap { model.store.sessionFilePanes[$0.sessionId]?.isVisible }
            )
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

            KotoFloatingMenuOverlay()
                .zIndex(100)
        }
        .coordinateSpace(name: KotoFloatingMenuCoordinateSpace.name)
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
            model.triggerPendingOnboardingProbeIfNeeded()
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

// MARK: - Shared Morphing Liquid Glass Top Header Bar (ADE ↔ Mind)

private struct KotoWorkbenchMorphingHeaderView: View {
    private static let topbarCapsuleHeight: CGFloat = 38
    private static let morphPillId = "kotoHeaderIdentityPill"

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoMacWorkbenchModel
    let headerMorphNamespace: Namespace.ID

    private let avatarStore = KotoAssistantAvatarStore.shared
    @State private var isMindPillHovered = false

    var body: some View {
        ZStack(alignment: .top) {
            LinearGradient(
                stops: [
                    .init(color: KotoDesignTokens.Colors.canvasBackground, location: 0.0),
                    .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.92), location: 0.42),
                    .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.45), location: 0.72),
                    .init(color: Color.clear, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 64)
            .allowsHitTesting(false)

            Group {
                if model.isMindViewActive {
                    mindHeaderBar
                } else {
                    codingSessionHeaderBar
                }
            }
            .padding(.top, 10)
            .padding(.bottom, 6)
            .padding(.horizontal, 16)
            .animation(
                reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.86),
                value: model.isMindViewActive
            )
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    // MARK: - Mind Centered Identity Capsule

    private var mindHeaderBar: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)

            Button {
                withAnimation(KotoMotion.drawer(reduceMotion: reduceMotion)) {
                    model.toggleMindDrawer()
                }
            } label: {
                HStack(spacing: 8) {
                    KotoAssistantAvatarView(
                        displayName: model.assistantDisplayName,
                        config: avatarStore.config,
                        size: KotoAssistantAvatarView.StandardSize.header
                    )

                    Text(model.assistantDisplayName)
                        .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)

                    if isMindPillHovered {
                        KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm)
                            .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
                            .transition(.opacity.combined(with: .move(edge: .leading)))
                    }
                }
                .padding(.leading, 7)
                .padding(.trailing, isMindPillHovered ? 10 : 14)
                .frame(height: Self.topbarCapsuleHeight)
                .kotoFloatingControlGlass(interactive: true)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .matchedGeometryEffect(id: Self.morphPillId, in: headerMorphNamespace, properties: .position)
            .transition(.opacity)
            .onHover { hovering in
                withAnimation(.easeOut(duration: 0.16)) {
                    isMindPillHovered = hovering
                }
            }
            .help(model.isMindDrawerOpen ? "收起右侧抽屉" : "打开右侧抽屉")

            Spacer(minLength: 0)
        }
    }

    // MARK: - Coding Session Top-Left Identity Capsule + Top-Right Controls

    private var codingSessionHeaderBar: some View {
        KotoFloatingGlassGroup(spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                codingIdentityPill
                    .matchedGeometryEffect(id: Self.morphPillId, in: headerMorphNamespace, properties: .position)
                    .transition(.opacity)
                    .layoutPriority(1)

                if let session = model.selectedSession, session.origin == .mind {
                    mindProvenanceBadge(for: session)
                        .layoutPriority(0.6)
                        .transition(.opacity)
                }

                if let session = model.selectedSession,
                   let sourceSessionId = session.handoffFromSessionId {
                    handoffSourceBadge(for: session, sourceSessionId: sourceSessionId)
                        .layoutPriority(0.5)
                        .transition(.opacity)
                }

                if !model.selectedSessionDerivedHandoffs.isEmpty {
                    derivedHandoffsBadge(model.selectedSessionDerivedHandoffs)
                        .layoutPriority(0.5)
                        .transition(.opacity)
                }

                Spacer(minLength: 4)

                topRightThreeButtonControlGroup
                    .fixedSize(horizontal: true, vertical: false)
                    .layoutPriority(3)
                    .transition(.opacity)
            }
        }
    }

    private var codingIdentityPill: some View {
        let projectName = model.selectedProject?.name ?? "未选择项目"
        let isRemote = !model.isActiveTargetLocalMachine
        let remoteMachineName = model.activeTargetMachine?.name ?? model.activeTargetMachineId
        let canRenameTitle = model.selectedSession != nil && !model.isActiveTargetReadOnly

        return HStack(spacing: 8) {
            if isRemote, let remoteMachineName {
                HStack(spacing: 4) {
                    Circle()
                        .fill(model.isActiveTargetReadOnly ? KotoDesignTokens.Colors.statusOffline : KotoDesignTokens.Colors.statusOnline)
                        .frame(width: 5.5, height: 5.5)
                    Text(remoteMachineName)
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(
                    Capsule()
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
                .fixedSize()
            }

            Text(projectName)
                .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.tail)

            Text("/")
                .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                .foregroundStyle(KotoDesignTokens.Colors.textQuaternary)
                .fixedSize()

            if let session = model.selectedSession, model.isRenamingTopbarTitle {
                KotoInlineRenameField(
                    text: $model.renameDraftTitle,
                    font: KotoDesignTokens.Typography.headerCapsuleTitle,
                    horizontalPadding: 6,
                    onCommit: {
                        model.commitRename(forSessionId: session.sessionId)
                    },
                    onCancel: {
                        model.cancelRename()
                    }
                )
                .frame(minWidth: 100, idealWidth: 180, maxWidth: 280)
            } else {
                Text(headerSessionTitle)
                    .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .kotoPointerCursor(canRenameTitle)
                    .onTapGesture(count: 2) {
                        model.beginTopbarRename()
                    }
                    .help(
                        canRenameTitle
                            ? "双击重命名会话"
                            : headerSessionTitle
                    )
            }

            if model.isActiveTargetReadOnly {
                HStack(spacing: 4) {
                    Circle()
                        .fill(KotoDesignTokens.Colors.statusAttention)
                        .frame(width: 5.5, height: 5.5)
                    Text("只读")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(
                    Capsule()
                        .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.12))
                )
                .fixedSize()
            }
        }
        .padding(.horizontal, 14)
        .frame(height: Self.topbarCapsuleHeight)
        .kotoFloatingControlGlass(interactive: false)
    }

    private var topRightThreeButtonControlGroup: some View {
        let hasSession = model.selectedSession != nil
        let canUseTerminal = model.canShowTerminalForSelectedSession
        return HStack(spacing: 3) {
            KotoTopRightControlButton(
                icon: .layoutGrid,
                isActive: model.isProjectInfoPopoverOpen,
                isDisabled: false,
                badgeCount: nil,
                helpText: "项目与会话信息浮层"
            ) {
                model.toggleProjectInfoPopover()
            }

            if !hasSession || canUseTerminal {
                KotoTopRightControlButton(
                    icon: .terminal,
                    isActive: model.isTerminalDrawerOpen && canUseTerminal,
                    isDisabled: !canUseTerminal,
                    badgeCount: nil,
                    helpText: "底栏交互式终端"
                ) {
                    model.toggleTerminalDrawer()
                }
            }

            KotoTopRightControlButton(
                icon: .panelRight,
                isActive: model.isDiffSidebarOpen && hasSession,
                isDisabled: !hasSession,
                badgeCount: hasSession && model.activeDiffFileCount > 0 ? model.activeDiffFileCount : nil,
                helpText: "变更审阅"
            ) {
                model.toggleDiffSidebar()
            }
        }
        .padding(.horizontal, 5)
        .frame(height: Self.topbarCapsuleHeight)
        .kotoFloatingControlGlass(interactive: true)
    }

    private var headerSessionTitle: String {
        if let session = model.selectedSession {
            return session.title.isEmpty ? "未命名会话" : session.title
        }
        if let pending = model.pendingNewSessionLaunch {
            return pending.title
        }
        return "新建会话"
    }

    private func mindProvenanceBadge(for session: KotoCodingSession) -> some View {
        let sourceMindTitle: String? = session.sourceMindSessionId
            .flatMap { model.store.mindSessionsById[$0]?.title }
            .flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }

        return Button {
            model.jumpToMindSession(fromCodingSession: session)
        } label: {
            HStack(spacing: 5) {
                KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
                Text(sourceMindTitle != nil ? "\(model.assistantDisplayName)派发 · \(sourceMindTitle!)" : "\(model.assistantDisplayName)派发")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 180, alignment: .leading)
                KotoIcon(.arrowUpRight, size: 10, color: KotoDesignTokens.Colors.textTertiary)
            }
            .padding(.horizontal, 12)
            .frame(height: Self.topbarCapsuleHeight)
            .kotoFloatingControlGlass(interactive: true)
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .help(
            sourceMindTitle != nil
                ? "点击跳回源\(model.assistantDisplayName)会话：\(sourceMindTitle!)"
                : "由\(model.assistantDisplayName)派发创建，点击跳回源\(model.assistantDisplayName)会话"
        )
    }

    private func handoffSourceBadge(
        for session: KotoCodingSession,
        sourceSessionId: String
    ) -> some View {
        let sourceSession = model.selectedSessionHandoffSource
        let sourceTitle = sourceSession?.title ?? session.handoffSource?.title ?? "源会话"
        let sourceHarness = sourceSession?.harnessId ?? session.handoffSource?.harnessId
        let isCrossMachine = model.store.isCrossMachineHandoff(for: session)
        let sourceMachineName = model.store.handoffSourceMachineName(for: session)
        let labelText = isCrossMachine && sourceMachineName != nil
            ? "来自 \(sourceMachineName!) · \(sourceTitle)"
            : "来自 \(sourceTitle)"
        let canJump = sourceSession != nil

        return Button {
            guard canJump else { return }
            model.selectSession(sourceSessionId)
        } label: {
            HStack(spacing: 5) {
                KotoIcon(.cornerDownRight, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
                if let sourceHarness {
                    KotoHarnessBadge(harnessId: sourceHarness, showsLabel: false)
                }
                Text(labelText)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .padding(.horizontal, 12)
            .frame(height: Self.topbarCapsuleHeight)
            .kotoFloatingControlGlass(interactive: canJump)
        }
        .buttonStyle(.plain)
        .disabled(!canJump)
        .kotoPointerCursor(canJump)
        .help(canJump ? "点击跳回源会话：\(labelText)" : "源会话不在当前目录缓存中")
    }

    @ViewBuilder
    private func derivedHandoffsBadge(_ derived: [KotoCodingSession]) -> some View {
        if derived.count == 1, let child = derived.first {
            Button {
                model.selectSession(child.sessionId)
            } label: {
                HStack(spacing: 5) {
                    KotoIcon(.squareArrowUpRight, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
                    KotoHarnessBadge(harnessId: child.harnessId, showsLabel: false)
                    Text("下游交接")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .padding(.horizontal, 12)
                .frame(height: Self.topbarCapsuleHeight)
                .kotoFloatingControlGlass(interactive: true)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("跳转到下游交接会话：\(child.title)")
        } else {
            Menu {
                ForEach(derived, id: \.sessionId) { child in
                    Button {
                        model.selectSession(child.sessionId)
                    } label: {
                        Text("\(child.title) (\(KotoHarnessDescriptor.descriptor(for: child.harnessId).displayName))")
                    }
                }
            } label: {
                HStack(spacing: 5) {
                    KotoIcon(.squareArrowUpRight, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
                    Text("\(derived.count) 条交接")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .frame(height: Self.topbarCapsuleHeight)
                .kotoFloatingControlGlass(interactive: true)
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .kotoPointerCursor()
            .help("查看并跳转到从此会话衍生的下游交接会话")
        }
    }
}
