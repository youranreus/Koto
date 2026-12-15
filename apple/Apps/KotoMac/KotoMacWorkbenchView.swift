import AppKit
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
    @AppStorage("workbench.panelWidth") private var panelWidth = 480.0
    @State private var dragWidth: CGFloat?

    private var maximized: Bool {
        !model.isMindViewActive && model.currentPane?.isVisible == true
            && model.maximizedSession == model.selectedSession?.sessionId
    }

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                KotoSidebarView(model: model)
                    .frame(width: 268)

                GeometryReader { geometry in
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
                                       let session = model.selectedSession,
                                       let controller = model.bottomTerminal(in: session.sessionId) {
                                        KotoTerminalDrawerView(model: model, session: session, controller: controller)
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

                            .frame(width: maximized ? 0 : nil)
                            .clipped()
                            .accessibilityHidden(maximized)
                            .allowsHitTesting(!maximized)

                            // Keep navigation visible while the tool panel fills the canvas.
                            if model.isMindViewActive && model.isMindDrawerOpen {
                                KotoMindDrawerView(model: model)
                                    .frame(width: 360)
                                    .transition(.move(edge: .trailing).combined(with: .opacity))
                            } else if !model.isMindViewActive, let session = model.selectedSession,
                                      let pane = model.currentPane, pane.isVisible {
                                let limit = max(340, geometry.size.width - 360)
                                let width = min(panelWidth, limit)
                                if !maximized {
                                    Rectangle()
                                        .fill(KotoDesignTokens.Colors.borderSecondary)
                                        .frame(width: KotoDesignTokens.hairlineWidth)
                                        .overlay {
                                            Color.clear
                                                .frame(width: KotoDesignTokens.hairlineWidth + 2 * KotoDesignTokens.Spacing.xxs)
                                                .contentShape(Rectangle())
                                                .onHover { inside in
                                                    if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
                                                }
                                                .gesture(DragGesture(coordinateSpace: .global)
                                                    .onChanged { value in
                                                        if dragWidth == nil { dragWidth = width }
                                                        panelWidth = min(limit, max(340, (dragWidth ?? width) - value.translation.width))
                                                    }
                                                    .onEnded { _ in dragWidth = nil })
                                        }
                                        .zIndex(1)
                                }
                                KotoWorkbenchPanel(model: model, session: session, pane: pane, maximized: maximized) {
                                    model.maximizedSession = maximized ? nil : session.sessionId
                                }
                                .frame(width: maximized ? geometry.size.width : width)
                                .id(session.sessionId)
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
            }
            .onChange(of: model.currentPane?.isVisible) { _, visible in
                if visible != true { model.maximizedSession = nil }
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
        .onChange(of: model.restorableTerminalSessions, initial: true) { _, _ in
            model.restoreTerminals()
        }
        .onChange(of: model.store.sessionsById.filter { KotoSessionSidebarGrouper.isSettled($0.value.status) }.keys.sorted()) { _, _ in
            model.releaseSettledTerminals()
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

            KotoTopRightControlButton(
                icon: .folder,
                isActive: model.currentPane?.isVisible == true,
                isDisabled: !hasSession,
                badgeCount: nil,
                helpText: "工作台"
            ) {
                model.toggleWorkbench()
            }

            if !hasSession || canUseTerminal {
                KotoTopRightControlButton(
                    icon: .terminal,
                    isActive: model.isTerminalVisible && canUseTerminal,
                    isDisabled: !canUseTerminal,
                    badgeCount: nil,
                    helpText: "终端"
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

private struct KotoWorkbenchPanel: View {
    let model: KotoMacWorkbenchModel
    let session: KotoCodingSession
    let pane: KotoSessionFilePane
    let maximized: Bool
    let toggleMaximize: () -> Void
    @State private var overlay: WorkbenchTreeKind?
    @State private var narrow = false
    @State private var showingMenu = false
    @State private var dragScope = UUID().uuidString

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: KotoDesignTokens.Spacing.xs) {
                ScrollViewReader { proxy in
                    ScrollView(.horizontal) {
                        HStack(spacing: KotoDesignTokens.Spacing.xxs) {
                            ForEach(pane.workbench.order, id: \.self) { tab in
                                tabButton(tab).id(tab)
                            }
                        }
                    }
                    .scrollIndicators(.hidden)
                    .onChange(of: pane.workbench.selected, initial: true) { _, selected in
                        if let selected { proxy.scrollTo(selected) }
                    }
                }
                KotoIconButton(.plus, size: .sm, accessibilityLabel: "打开工具") { showingMenu.toggle() }
                    .kotoFloatingMenu(isPresented: $showingMenu, edge: .bottom, alignment: .trailing) {
                        KotoMenuPopoverSurface { tools }
                    }
                KotoIconButton(maximized ? .minimize : .maximize, size: .sm,
                               accessibilityLabel: maximized ? "还原" : "最大化", action: toggleMaximize)
                KotoIconButton(.chevronRight, size: .sm, accessibilityLabel: "收起工作台") { model.toggleWorkbench() }
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.xs)
            .frame(height: KotoDesignTokens.Workbench.tabBarHeight)
            WorkbenchDivider()
            content
        }
        .background(KotoDesignTokens.Colors.workbenchBackground)
        .environment(\.workbenchNarrow, narrow)
        .environment(\.workbenchOverlay, $overlay)
        .onGeometryChange(for: Bool.self) { $0.size.width < 480 } action: {
            narrow = $0
            overlay = nil
        }
        .onChange(of: pane.workbench.selected) { overlay = nil }
    }

    @ViewBuilder private var content: some View {
        if pane.pendingLocation != nil || pane.failure != nil {
            files
        } else {
            switch pane.workbench.selected {
            case .file: files
            case .diff: KotoDiffSidebarView(model: model)
            case .terminal(let key):
                if model.canShowTerminalForSelectedSession, let controller = model.terminal(key, in: session.sessionId) {
                    KotoTerminalDrawerView(model: model, session: session, controller: controller, inSidebar: true)
                } else {
                    Text("当前会话无法使用终端").frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            case nil:
                VStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Text("打开工具").font(KotoDesignTokens.Typography.bodyCompact.weight(.semibold))
                    tools
                }
                .frame(maxWidth: 220)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private var files: some View {
        KotoSessionFilePaneView(model: model, sessionID: session.sessionId, pane: pane)
    }

    @ViewBuilder private var tools: some View {
        KotoMenuPopoverRow("文件", leadingIcon: .folder) {
            showingMenu = false
            model.showWorkbenchTab(.file(nil))
        }
        KotoMenuPopoverRow("变更审阅", leadingIcon: .layers) {
            showingMenu = false
            model.openDiffSidebar()
        }
        KotoMenuPopoverRow("终端", leadingIcon: .terminal) {
            showingMenu = false
            model.createTerminal(atBottom: false)
        }
        .disabled(!model.canShowTerminalForSelectedSession)
    }

    private func tabButton(_ tab: KotoWorkbenchTab) -> some View {
        let pinned = pane.workbench.pinned.contains(tab)
        let selected = pane.workbench.selected == tab
        return WorkbenchTabItem(selected: selected, preview: !pinned && isFile(tab)) {
            switch tab {
            case .file(let path?):
                KotoFileIcon(path: path).frame(width: 16, height: 16)
                Text(verbatim: pane.workbench.fileTitle(path)).help(path)
            case .file(nil):
                KotoIcon(.folder, size: 16)
                Text("文件")
            case .diff:
                KotoIcon(.layers, size: 16)
                Text("变更审阅")
            case .terminal(let key):
                KotoIcon(.terminal, size: 16)
                Text(verbatim: model.terminal(key, in: session.sessionId)?.name ?? "终端")
            }
        } select: {
            model.showWorkbenchTab(tab)
        } close: {
            model.closeWorkbenchTab(tab)
        }
        .simultaneousGesture(TapGesture(count: 2).onEnded {
            if isFile(tab), !pinned { model.store.toggleWorkbenchPin(tab, sessionID: session.sessionId) }
        })
        .contextMenu {
            if case .terminal(let key) = tab, let terminal = model.terminal(key, in: session.sessionId) {
                Button("清屏") { terminal.clearScreen() }
                Button("移到底部") { model.moveTerminal(terminal) }
                Divider()
            }
            if case .file(let path?) = tab {
                Button("复制路径") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(path, forType: .string)
                }
                Button(pinned ? "取消固定" : "固定页签") {
                    model.store.toggleWorkbenchPin(tab, sessionID: session.sessionId)
                }
                Divider()
            }
            Button("关闭其他页签") { close(.others, relativeTo: tab) }
            Button("关闭右侧页签") { close(.right, relativeTo: tab) }
            Button("关闭全部页签") { close(.all, relativeTo: tab) }
        }
        .draggable(dragScope + String(tab.hashValue))
        .dropDestination(for: String.self) { items, _ in
            guard let source = pane.workbench.order.first(where: { dragScope + String($0.hashValue) == items.first })
            else { return false }
            model.store.moveWorkbenchTab(source, to: tab, sessionID: session.sessionId)
            return true
        }
    }

    private func isFile(_ tab: KotoWorkbenchTab) -> Bool {
        if case .file(.some) = tab { return true }
        return false
    }

    private func close(_ action: KotoWorkbenchClose, relativeTo tab: KotoWorkbenchTab) {
        model.closeWorkbenchTabs(action, relativeTo: tab)
    }
}

struct WorkbenchDivider: View {
    var body: some View {
        Rectangle().fill(KotoDesignTokens.Colors.workbenchDivider).frame(height: KotoDesignTokens.hairlineWidth)
    }
}

struct WorkbenchTabItem<Label: View>: View {
    let selected: Bool
    var preview = false
    @ViewBuilder let label: () -> Label
    let select: () -> Void
    let close: () -> Void
    @State private var hovered = false

    var body: some View {
        HStack(spacing: KotoDesignTokens.Spacing.xxs) {
            Button(action: select) {
                HStack(spacing: KotoDesignTokens.Spacing.xxs) { label() }
                    .font(KotoDesignTokens.Typography.bodyCompact.weight(.regular))
                    .italic(preview)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(height: KotoDesignTokens.Workbench.tabHeight)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            KotoIconButton(.x, size: .xs, accessibilityLabel: "关闭页签", action: close)
                .opacity(hovered ? 1 : 0)
                .allowsHitTesting(hovered)
        }
        .padding(.leading, KotoDesignTokens.Spacing.sm)
        .padding(.trailing, KotoDesignTokens.Spacing.xxs)
        .frame(maxWidth: KotoDesignTokens.Workbench.tabMaxWidth)
        .fixedSize(horizontal: true, vertical: false)
        .background(selected ? KotoDesignTokens.Colors.workbenchSelected :
                    (hovered ? KotoDesignTokens.Colors.workbenchHover : .clear),
                    in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
        .contentShape(Rectangle())
        .onHover { hovered = $0 }
        .overlay { MiddleClickTarget(action: close) }
        .accessibilityAction(named: "关闭页签", close)
    }
}

private struct MiddleClickTarget: NSViewRepresentable {
    let action: () -> Void

    final class Target: NSView {
        var action: (() -> Void)?
        override func hitTest(_ point: NSPoint) -> NSView? {
            guard let event = NSApp.currentEvent, event.type == .otherMouseDown,
                  event.buttonNumber == 2 else { return nil }
            return super.hitTest(point)
        }
        override func otherMouseDown(with event: NSEvent) { action?() }
    }

    func makeNSView(context: Context) -> Target { Target() }
    func updateNSView(_ view: Target, context: Context) { view.action = action }
}

enum WorkbenchTreeKind: String {
    case files, changes

    var visibilityKey: String { "workbench.\(rawValue).visible" }
    var widthKey: String { "workbench.\(rawValue).width" }
}

extension EnvironmentValues {
    @Entry var workbenchNarrow = false
    @Entry var workbenchOverlay: Binding<WorkbenchTreeKind?> = .constant(nil)
}

struct WorkbenchTreeToggle: View {
    let kind: WorkbenchTreeKind
    @Environment(\.workbenchNarrow) private var narrow
    @Environment(\.workbenchOverlay) private var overlay
    @AppStorage private var visible: Bool

    init(kind: WorkbenchTreeKind) {
        self.kind = kind
        _visible = AppStorage(wrappedValue: true, kind.visibilityKey)
    }

    var body: some View {
        let active = narrow ? overlay.wrappedValue == kind : visible
        let title = kind == .files ? "文件目录" : "变更列表"
        let label = (active ? "隐藏" : "显示") + title
        KotoIconButton(.panelRight, size: .sm, isActive: active, accessibilityLabel: label) {
            if narrow { overlay.wrappedValue = active ? nil : kind }
            else { visible.toggle() }
        }
        .help(label)
    }
}

struct WorkbenchTreeSplit<Content: View, Tree: View>: View {
    let kind: WorkbenchTreeKind
    let content: Content
    let tree: Tree
    @Environment(\.workbenchNarrow) private var narrow
    @Environment(\.workbenchOverlay) private var overlay
    @AppStorage private var visible: Bool
    @AppStorage private var width: Double
    @State private var dragStart: CGFloat?

    init(kind: WorkbenchTreeKind, @ViewBuilder content: () -> Content, @ViewBuilder tree: () -> Tree) {
        self.kind = kind
        self.content = content()
        self.tree = tree()
        _visible = AppStorage(wrappedValue: true, kind.visibilityKey)
        _width = AppStorage(wrappedValue: Double(KotoDesignTokens.Workbench.treeWidth), kind.widthKey)
    }

    var body: some View {
        GeometryReader { geometry in
            let limit = max(128, geometry.size.width - 300)
            let actual = min(max(width, 128), limit)
            HStack(spacing: 0) {
                content.frame(maxWidth: .infinity, maxHeight: .infinity)
                if !narrow && visible {
                    tree.frame(width: actual)
                        .frame(maxHeight: .infinity, alignment: .top)
                        .overlay(alignment: .leading) { handle(actual, limit: limit) }
                }
            }
            .overlay(alignment: .trailing) {
                if narrow && overlay.wrappedValue == kind {
                    ZStack(alignment: .trailing) {
                        Color.clear.contentShape(Rectangle()).onTapGesture { overlay.wrappedValue = nil }
                        tree.frame(width: min(max(width, KotoDesignTokens.Workbench.treeWidth), geometry.size.width * 0.8))
                            .frame(maxHeight: .infinity, alignment: .top)
                            .background(KotoDesignTokens.Colors.workbenchBackground)
                            .kotoElevation(.popover)
                            .onExitCommand { overlay.wrappedValue = nil }
                    }
                }
            }
        }
    }

    private func handle(_ actual: CGFloat, limit: CGFloat) -> some View {
        Rectangle().fill(KotoDesignTokens.Colors.workbenchDivider)
            .frame(width: KotoDesignTokens.hairlineWidth)
            .padding(.horizontal, 4)
            .contentShape(Rectangle())
            .offset(x: -4)
            .onHover { inside in
                if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
            }
            .gesture(DragGesture(coordinateSpace: .global)
                .onChanged { value in
                    if dragStart == nil { dragStart = actual }
                    width = min(limit, max(128, (dragStart ?? actual) - value.translation.width))
                }
                .onEnded { _ in dragStart = nil })
    }
}
