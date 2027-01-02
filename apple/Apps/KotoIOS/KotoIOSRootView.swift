import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import UIKit
import WebKit

// Cover the first layout pass and let UIKit finish a pop before releasing the detail.
@MainActor
final class SessionPageTransition {
    weak var listHost: UIViewController?
    private weak var navigation: UINavigationController?
    private weak var cover: UIView?
    private var timeout: Task<Void, Never>?
    private(set) var opening: UUID?

    func begin() {
        clear()
        guard let nav = listHost?.navigationController, nav.transitionCoordinator == nil,
              let container = nav.view.superview, nav.view.window != nil,
              let snapshot = nav.view.snapshotView(afterScreenUpdates: false) else { return }
        navigation = nav
        let token = UUID()
        opening = token
        snapshot.isUserInteractionEnabled = false
        snapshot.accessibilityElementsHidden = true
        snapshot.frame = nav.view.frame
        container.insertSubview(snapshot, aboveSubview: nav.view)
        cover = snapshot
        // A slow or unavailable remote session must not hold the list on screen.
        timeout = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            self?.reveal(token)
        }
    }

    func reveal(_ token: UUID) {
        guard opening == token else { return }
        opening = nil
        timeout?.cancel()
        timeout = nil
        guard let cover else { return }
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.12,
                       delay: 0, options: [.allowUserInteraction, .curveEaseOut]) {
            cover.alpha = 0
        } completion: { _ in cover.removeFromSuperview() }
    }

    func clear() {
        timeout?.cancel()
        timeout = nil
        opening = nil
        cover?.removeFromSuperview()
        cover = nil
    }

    func returnToList(_ finish: @escaping @MainActor () -> Void) {
        clear()
        if let coordinator = (navigation ?? listHost?.navigationController)?.transitionCoordinator,
           coordinator.animate(alongsideTransition: nil, completion: { context in
               if !context.isCancelled { finish() }
           }) { return }
        finish()
    }
}

private struct SessionListHost: UIViewControllerRepresentable {
    // UIKit can shift the outgoing principal item when hiding the navigation
    // bar. Keep its center fixed in bar coordinates as the gesture progresses.
    private final class ListController: UIViewController {
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            guard animated, let coordinator = transitionCoordinator,
                  let bar = navigationController?.navigationBar,
                  let title = coordinator.viewController(forKey: .from)?.navigationItem.titleView,
                  title.isDescendant(of: bar) else { return }
            let original = title.layer.sublayerTransform
            let center = title.convert(title.bounds, to: bar).midX
            coordinator.animate(alongsideTransition: { _ in
                bar.layoutIfNeeded()
                let delta = center - title.convert(title.bounds, to: bar).midX
                title.layer.sublayerTransform = CATransform3DTranslate(original, delta, 0, 0)
            }, completion: { _ in
                title.layer.sublayerTransform = original
            })
        }
    }

    let transition: SessionPageTransition
    func makeUIViewController(context: Context) -> UIViewController {
        let host = ListController()
        host.view.isUserInteractionEnabled = false
        host.view.backgroundColor = .clear
        transition.listHost = host
        return host
    }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

struct KotoIOSRootView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoIOSModel
    @State private var portrait = MindPortrait.cached()
    @State private var renderRequest: PortraitRequest?
    @State private var composing = false
    private static let tabHeight: CGFloat = 44
    @State private var conversationHeaderHeight: CGFloat = 0
    @State private var conversationComposerHeight: CGFloat = 0
    @State private var controlsHeight: CGFloat = 0
    @State private var pageProgress: CGFloat = 1
    @GestureState private var draggingTab = false
    @State private var draggedTabPosition: CGFloat?
    @State private var settlingTab: KotoIOSTab?

    var body: some View {
        Group {
            if model.showsUnpairedOnboarding {
                KotoIOSOnboardingView(model: model)
            } else {
                NavigationStack(path: $model.codingPath) {
                    mainShell
                        .toolbar(.hidden, for: .navigationBar)
                        .background(SessionListHost(transition: model.sessionTransition))
                        .navigationDestination(for: String.self) { sessionId in
                            KotoIOSCodingSessionDetailView(model: model, routeId: sessionId)
                                .id(sessionId)
                        }
                }
                .onChange(of: model.codingPath) { previous, path in
                    guard path.isEmpty, let route = previous.first else { return }
                    model.sessionTransition.returnToList {
                        guard model.codingPath.isEmpty else { return }
                        if route == KotoIOSModel.newRoute {
                            if !model.newDraft.hasContent { model.newDraft.discard() }
                            if let id = model.activeCodingSessionId { model.finishCodingNavigation(id) }
                        } else {
                            model.finishCodingNavigation(route)
                        }
                    }
                }
            }
        }
        .overlay(alignment: .top) {
            if !model.isSettingsSheetPresented && !model.isApprovalSheetPresented && !model.choosingTarget && !model.isPanicSheetPresented {
                KotoTopFeedback(model: model)
            }
        }
        .overlay(alignment: .top) {
            if showRecoveryTip && needsRecoveryTip && !model.store.isGlobalPanicActive && model.store.lastNotice == nil && model.transientFeedback == nil {
                connectionTip
                    .padding(.top, model.selectedTab == .mind ? conversationHeaderHeight : 6)
                    .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .onChange(of: model.store.hubCredential?.deviceId) { _, _ in
            clearPortrait()
        }
        .onChange(of: model.store.mindBinding?.status) { _, status in
            if status == "unpaired" { clearPortrait() }
        }
        .background {
            if let request = renderRequest {
                PortraitRenderer(request: request) { image in
                    guard request.revision == renderRequest?.revision,
                          request.scope == currentScope,
                          request.revision == model.store.mindBinding?.avatarRevision else { return }
                    if let image {
                        portrait = MindPortrait(scope: request.scope, revision: request.revision, image: image)
                        portrait?.cache()
                    }
                    renderRequest = nil
                }
                .id(request.revision)
                .frame(width: 260, height: 260)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
        .task(id: model.store.isHubConnected) {
            while model.store.isHubConnected && !Task.isCancelled {
                do {
                    try await model.store.refreshMindBinding()
                    if !Task.isCancelled { await loadPortrait() }
                } catch {
                    // Keep the last confirmed portrait during a transient disconnect.
                }
                try? await Task.sleep(for: .seconds(3))
            }
        }
        .onChange(of: model.store.mindBinding?.sessionId, initial: true) { _, id in
            model.isTaskBoardPresented = false
            if let id, model.selectedMindSessionId != id {
                model.selectedMindSessionId = id
                model.refreshMindAndKanbanState()
            }
        }
        .task(id: shouldCheckOutbox) {
            guard shouldCheckOutbox else { return }
            while !Task.isCancelled {
                await model.store.resumeOutbox()
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
            }
        }
        .task(id: needsRecoveryTip ? (model.waitingForHub ? 1 : 2) : 0) {
            showRecoveryTip = false
            prolongedInterruption = false
            guard needsRecoveryTip else { return }
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            showRecoveryTip = true
            do { try await Task.sleep(for: .seconds(25)) } catch { return }
            prolongedInterruption = true
        }
        .environment(\.kotoCopyFeedback, { model.showFeedback("已复制") })
        .task(id: shouldPrepareReader) {
            guard shouldPrepareReader else {
                if !model.codingPath.isEmpty { return }
                ReaderPage.discardPrepared()
                return
            }
            // Keep WebKit startup off the navigation animation.
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            if shouldPrepareReader { ReaderPage.prepare() }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            model.sessionTransition.clear()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            model.sessionTransition.clear()
            ReaderPage.discardPrepared()
        }
        .sensoryFeedback(.selection, trigger: model.selectedTab)
        .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.6), trigger: model.isApprovalSheetPresented)
        .sensoryFeedback(.warning, trigger: model.store.isGlobalPanicActive)
        .onChange(of: model.store.hubConnectionState) { _, newState in
            model.handleHubConnectionStateChange(newState)
        }
        .onAppear {
            model.syncFocusedSessionForNotifications()
        }
        .onChange(of: model.focusedNotificationSession) { _, _ in
            model.syncFocusedSessionForNotifications()
        }
        .sheet(isPresented: $model.isSettingsSheetPresented, onDismiss: {
            model.settingsPath = []
            model.clearPairingInput()
        }) {
            KotoIOSSettingsSheet(model: model)
        }
        .sheet(isPresented: $model.choosingTarget) {
            NewCodingTargetSheet(model: model)
                .overlay(alignment: .top) { KotoTopFeedback(model: model) }
        }
        .task(id: model.newDraft.pendingID) {
            await model.reconcileCreation()
        }
        .sheet(isPresented: $model.isPanicSheetPresented) {
            KotoIOSPanicStopSheet(model: model)
                .overlay(alignment: .top) { KotoTopFeedback(model: model) }
        }
        .sheet(isPresented: $model.isApprovalSheetPresented) {
            KotoIOSApprovalSheetView(model: model)
        }
        .environment(\.mindPortrait, visiblePortrait)

    }

    private var currentScope: PortraitScope? {
        guard let credential = model.store.hubCredential, let id = model.store.mindBinding?.bindingId else { return nil }
        return PortraitScope(hub: credential.hubId, device: credential.deviceId, binding: id)
    }

    private var shouldPrepareReader: Bool {
        model.lifecycleController.scenePhase == .active && !model.showsUnpairedOnboarding &&
            model.selectedTab == .sessions && model.codingPath.isEmpty
    }

    private var visiblePortrait: MindPortrait? {
        guard let portrait, let credential = model.store.hubCredential,
              portrait.scope.hub == credential.hubId, portrait.scope.device == credential.deviceId else { return nil }
        // Before the first successful poll only the local Hub enrollment is known.
        guard let binding = model.store.mindBinding else { return portrait }
        guard binding.status != "unpaired", currentScope == portrait.scope,
              binding.avatarRevision != nil || binding.avatar != nil else { return nil }
        return portrait
    }

    private func clearPortrait() {
        renderRequest = nil
        guard portrait != nil else { return }
        portrait = nil
        MindPortrait.clear()
    }

    private func loadPortrait() async {
        guard let binding = model.store.mindBinding else { return }
        guard let scope = currentScope, binding.status != "unpaired" else {
            clearPortrait()
            return
        }
        if let portrait, portrait.scope != scope { clearPortrait() }
        guard let revision = binding.avatarRevision else {
            renderRequest = nil
            guard let source = binding.avatar, let data = MindPortrait.jpeg(source) else {
                clearPortrait()
                return
            }
            if portrait?.revision == nil, portrait?.legacyJPEG == data { return }
            guard let image = UIImage(data: data) else { return }
            portrait = MindPortrait(scope: scope, revision: nil, image: image, photo: true, legacyJPEG: data)
            portrait?.cache()
            return
        }
        guard portrait?.revision != revision || portrait?.needsRefresh == true,
              renderRequest?.revision != revision else { return }
        let id = scope.binding
        guard let avatar = try? await model.store.mindAvatar(bindingId: id, revision: revision),
              !Task.isCancelled else { return }
        renderRequest = nil
        if avatar.mode == "upload", let upload = avatar.upload {
            guard let payload = upload.image.split(separator: ",").last,
                  let data = Data(base64Encoded: String(payload)), let image = UIImage(data: data) else { return }
            if upload.rows == 1 {
                portrait = MindPortrait(scope: scope, revision: revision, image: image, photo: true)
            } else if let sheet = image.cgImage, let frame = PetMotion.idle.frame(in: sheet, index: 0) {
                portrait = MindPortrait(scope: scope, revision: revision, image: frame, sheet: sheet, sheetData: data)
            }
            portrait?.cache()
        } else {
            renderRequest = PortraitRequest(scope: scope, revision: revision, avatar: avatar)
        }
    }

    private var mindConnectionTip: String? {
        guard model.selectedTab == .mind, model.codingPath.isEmpty, model.store.isHubConnected,
              model.recovery == nil, !model.isArchivedMindSession else { return nil }
        switch model.store.mindBinding?.status {
        case "online": return nil
        case "offline": return "\(model.assistantDisplayName)离线"
        case "unpaired": return "尚未接入助理"
        default: return "正在读取连接状态…"
        }
    }

    // MARK: - Main Tab Shell

    @State private var prolongedInterruption = false
    @State private var showRecoveryTip = false
    private var shouldCheckOutbox: Bool {
        model.lifecycleController.scenePhase == .active && !model.waitingForHub
            && !model.store.outbox.isEmpty
    }

    private var needsRecoveryTip: Bool {
        let mind = model.selectedTab == .mind
        let session = mind ? model.activeMindSessionId : model.activeCodingSessionId
        if model.store.outbox.contains(where: { $0.checking && $0.sessionId == session && $0.mind == mind }) { return false }
        if !mind && model.newDraft.pendingID != nil && model.codingPath == [KotoIOSModel.newRoute] { return false }
        return model.lifecycleController.scenePhase == .active && !model.showsUnpairedOnboarding &&
            (model.waitingForHub || mindConnectionTip != nil)
    }

    private var mainShell: some View {
        GeometryReader { geometry in
            if geometry.size.width > 0, geometry.size.height > 0 {
                pager(viewport: geometry.size)
            }
        }
        .overlay(alignment: .bottom) {
            bottomControls
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { controlsHeight = $0 }
        }
        .background(KotoDesignTokens.Colors.canvasBackground.ignoresSafeArea())
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.lastNotice)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.transientFeedback)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.isGlobalPanicActive)
    }

    private func pager(viewport: CGSize) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: 0) {
                ForEach(KotoIOSTab.allCases) { tab in
                    page(tab)
                        .frame(width: viewport.width, height: viewport.height)
                        .id(tab)
                }
            }
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden, axes: .horizontal)
        .scrollTargetBehavior(.paging)
        .defaultScrollAnchor(.center, for: .initialOffset)
        .scrollPosition(id: Binding<KotoIOSTab?>(
            get: { Optional(model.selectedTab) },
            set: { if let tab = $0 { model.selectedTab = tab } }
        ), anchor: .center)
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            let width = max(1, geometry.containerSize.width)
            return min(2, max(0, geometry.contentOffset.x / width))
        } action: { _, progress in
            pageProgress = progress
            if let settlingTab, let index = KotoIOSTab.allCases.firstIndex(of: settlingTab),
               abs(progress - CGFloat(index)) < 0.001 {
                self.settlingTab = nil
            }
        }
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { settlingTab = nil }
        }
        .onChange(of: model.selectedTab) { _, _ in composing = false }
    }

    private var bottomControls: some View {
        VStack(spacing: 8) {
            if !composing {
                bottomFloatingNavBar
            }
        }
    }

    @ViewBuilder
    private func page(_ tab: KotoIOSTab) -> some View {
        Group {
            switch tab {
            case .mind:
                KotoIOSMindTabView(model: model)
            case .sessions:
                KotoIOSSessionsTabView(model: model)
            case .status:
                statusPage
            }
        }
        .safeAreaBar(edge: .top, spacing: 0) {
            pageHeader(tab)
                .padding(.bottom, 16)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    if tab == .mind { conversationHeaderHeight = height }
                }
                .background { ConversationEdgeBackdrop() }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                if tab == .mind {
                    if let detail = model.activeMindSessionDetail,
                       let request = detail.pendingQuestions.first(where: { $0.requestId == model.selectedMindQuestionId }) ?? detail.pendingQuestions.first, let group = request.questionGroup {
                        let key = QuestionKey(request)
                        KotoIOSQuestionCard(
                            request: request, group: group,
                            state: Binding(
                                get: { model.questionCards[key] ?? QuestionCardState() },
                                set: { model.questionCards[key] = $0 }
                            ),
                            writable: model.store.isHubConnected && detail.isSubscribed && !detail.isStale
                                && !model.mindComposerGate.isReadOnly,
                            submitting: model.inFlightRuntimeRequestIds.contains(request.requestId),
                            error: model.runtimeRequestErrorById[request.requestId]
                        ) { decision, payload in
                            model.respondToMindQuestion(request, decision: decision, payload: payload)
                        }
                        .id(key)
                        .padding(.horizontal, 19)
                    }
                    if model.isArchivedMindSession {
                        Text("历史记录 · 仅供查看").font(.footnote).padding()
                    } else {
                    KotoIOSMindFloatingComposer(model: model, focus: $composing)
                        .padding(.horizontal, 19)
                        .padding(.vertical, 6)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { conversationComposerHeight = $0 }
                    }
                }
                Color.clear
                    .frame(maxWidth: .infinity)
                    // Match the timeline’s bottom inset even on pages without a composer.
                    .frame(height: controlsHeight + (tab == .mind ? 0 : conversationComposerHeight))
                    .allowsHitTesting(false)
            }
            .background {
                ConversationEdgeBackdrop(edge: .bottom)
                    .ignoresSafeArea(.container, edges: .bottom)
                    .allowsHitTesting(false)
            }
        }
        .scrollEdgeEffectHidden(false, for: .vertical)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
    }

    private func pageHeader(_ tab: KotoIOSTab) -> some View {
        VStack(spacing: 6) {
            header(tab)
            panicBanner
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity)
    }

    private var petMotion: PetMotion {
        guard visiblePortrait?.sheet != nil, model.store.isMindOnline,
              model.selectedTab == .mind, !model.isArchivedMindSession else { return .paused }
        let detail = model.activeMindSessionDetail
        if detail?.pendingQuestions.isEmpty == false ||
            model.activeMindSessionDispatchProposals.contains(where: { $0.status == .pending }) {
            return .paused
        }
        if model.activeMindUnknownTurn != nil || model.activeMindSession?.status == .error { return .error }
        guard model.isActiveMindSessionRunning || model.isMindSubmitting else { return .idle }
        if let draft = detail?.activeDraft {
            if let last = draft.timeline?.last, last.role == .tool, last.status == .streaming { return .work }
            if draft.timeline == nil, draft.toolProgress.last?.status == "running" { return .work }
            if !draft.text.isEmpty { return .speak }
        }
        return .think
    }

    @ViewBuilder
    private func header(_ tab: KotoIOSTab) -> some View {
        if tab == .mind {
            Button {
                model.isMindSessionSwitcherPresented = true
            } label: {
                VStack(spacing: -3) {
                    AssistantAvatar(
                        source: model.store.mindBinding?.avatar, size: 54, customSize: 58,
                        revision: model.store.mindBinding?.avatarRevision, motion: petMotion
                    ) {
                        AssistantRobot()
                    }
                    .id(model.activeMindSessionId)
                    Text(model.assistantDisplayName)
                        .font(.headline)
                        .lineLimit(1)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 5)
                        .kotoFloatingControlGlass()
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint("切换会话")
            .contextMenu {
                if model.store.mindBinding?.capabilities.contains("kanban") == true {
                    Button("任务看板") { model.isTaskBoardPresented = true }
                }
            }
            .sheet(isPresented: $model.isTaskBoardPresented) {
                NavigationStack {
                    KotoIOSTaskTabView(model: model)
                        .navigationTitle("任务看板")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar { Button("关闭") { model.isTaskBoardPresented = false } }
                        .onAppear { model.refreshKanbanBoard() }
                }
            }
        } else {
            HStack {
                Text(tab.headerTitle).font(.largeTitle.bold())
                Spacer()
                if tab == .sessions {
                    Button { model.beginNewSession() } label: {
                        KotoIcon(.plus, size: KotoDesignTokens.Icon.Size.xl)
                            .frame(width: 44, height: 44)
                    }
                    .kotoFloatingOrbGlass(interactive: true)
                    .accessibilityLabel("新建会话")
                    let approval = model.approvalOrbPresentation
                    Button { model.isApprovalSheetPresented = true } label: {
                        KotoIcon(
                            .bellDot, size: KotoDesignTokens.Icon.Size.xl,
                            color: approval.isHighlighted ? KotoDesignTokens.Colors.statusAttention : nil
                        )
                        .frame(width: 44, height: 44)
                    }
                    .kotoFloatingOrbGlass(interactive: true)
                    .accessibilityLabel(approval.accessibilityLabel)
                } else {
                    Button { model.isSettingsSheetPresented = true } label: {
                        KotoIcon(.settings, size: KotoDesignTokens.Icon.Size.xl)
                            .frame(width: 44, height: 44)
                    }
                    .kotoFloatingOrbGlass(interactive: true)
                    .accessibilityLabel("设置")
                }
            }
            .buttonStyle(.plain)
        }
    }

    private var statusPage: some View {
        let summary = KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)
        let devices = model.machinePostureItems
        return ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Button {
                    model.settingsPath = [.hub]
                    model.isSettingsSheetPresented = true
                } label: {
                    HStack(spacing: 12) {
                        KotoIcon(.network, size: 20)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Hub")
                            Text(model.hubHostLabel)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        ConnectionBadge(label: summary.label, tint: summary.tint)
                        KotoIcon(.chevronRight, size: 14)
                    }
                    .padding(.vertical, 15)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .statusCard()

                if !devices.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("设备").font(.subheadline.weight(.medium))
                            .foregroundStyle(.secondary).padding(.leading, 4)
                        VStack(spacing: 0) {
                            ForEach(devices) { machine in
                                if machine.id != devices.first?.id { Divider() }
                                HStack(spacing: 12) {
                                    KotoIcon(machine.deviceIcon, size: 20)
                                    Text(machine.name)
                                    Spacer()
                                    ConnectionBadge(
                                        label: machine.isPanicLocked ? "已紧急停止" : machine.statusLabel,
                                        tint: machine.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : machine.statusTint
                                    )
                                }
                                .padding(.vertical, 15)
                            }
                        }
                        .statusCard()
                    }
                }
                Button(role: .destructive) { model.isPanicSheetPresented = true } label: {
                    KotoIconLabel("紧急停止", icon: .octagonAlert, size: 20)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .tint(KotoDesignTokens.Colors.statusDanger)
            }
            .padding(19)
        }
        .sheet(isPresented: Binding(
            get: { !model.isTaskBoardPresented && model.selectedTaskForDetail != nil },
            set: { if !$0 { model.selectedTaskIdForDetail = nil } }
        )) {
            if let task = model.selectedTaskForDetail {
                KotoIOSTaskDetailSheet(model: model, task: task)
            }
        }
    }

    // MARK: - Connection and emergency status

    @ViewBuilder
    private var panicBanner: some View {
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
        }
    }

    private var connectionTip: some View {
        let state = model.store.hubConnectionState
        let recovering: Bool = switch state {
        case .connecting, .reconnecting, .disconnected: true
        default: false
        }
        let summary = KotoHubConnectionPresentation.summary(for: state)
        return HStack(spacing: 7) {
            if (recovering || model.lifecycleController.networkPath?.isSatisfied == false) && model.store.isHubConfigured {
                if prolongedInterruption {
                    Text("无法连接 Hub")
                    Button("重试") { model.lifecycleController.triggerManualReconnect() }
                } else {
                    ProgressView().controlSize(.small)
                    Text("正在恢复连接…")
                }
            } else if let message = mindConnectionTip {
                if model.store.mindBinding == nil { ProgressView().controlSize(.small) }
                Text(message).lineLimit(1)
                if model.store.mindBinding?.status == "unpaired" {
                    Button("设置") { model.isSettingsSheetPresented = true }
                }
            } else if state.isConnected {
                ProgressView().controlSize(.small)
                Text("正在同步会话…")
            } else {
                switch state {
                case .connecting, .reconnecting:
                    ProgressView().controlSize(.small)
                default:
                    KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.sm, color: summary.tint)
                }
                Text(summary.label)
                    .font(.subheadline.weight(.medium))
                    .accessibilityHint("本地内容只读，草稿已保留")
                if case .connecting = state {
                    EmptyView()
                } else if model.store.isHubConfigured {
                    Button("重连") { model.lifecycleController.triggerManualReconnect() }
                } else {
                    Button("配对") { model.isSettingsSheetPresented = true }
                }
            }
        }
        .font(.subheadline.weight(.semibold))
        .tint(KotoDesignTokens.accentColor)
        .padding(.horizontal, 14)
        .frame(minHeight: 34)
        .kotoFloatingControlGlass(interactive: false)
    }

    private var bottomFloatingNavBar: some View {
        let width: CGFloat = 66
        let gap: CGFloat = 26
        let tabs = KotoIOSTab.allCases
        let index = tabs.firstIndex(of: model.selectedTab) ?? 1
        let landing = settlingTab.flatMap { tabs.firstIndex(of: $0) }.map { CGFloat($0) }
        let preview = draggedTabPosition ?? landing ?? pageProgress
        let position = reduceMotion ? (draggedTabPosition?.rounded() ?? landing ?? CGFloat(index)) : preview
        let moving = draggedTabPosition != nil || abs(position - position.rounded()) > 0.004
        let magnify = moving && !reduceMotion
        let drag = DragGesture(minimumDistance: 4)
            .updating($draggingTab) { _, active, _ in active = true }
            .onChanged { value in
                draggedTabPosition = KotoIOSTab.position(at: value.location.x, width: width, gap: gap)
            }
            .onEnded { value in
                finishTabDrag(at: KotoIOSTab.position(at: value.location.x, width: width, gap: gap))
            }

        return HStack(spacing: gap) {
            ForEach(tabs.enumerated(), id: \.element) { offset, tab in
                let selected = Int(position.rounded()) == offset
                Button {
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.38)) {
                        settlingTab = nil
                        model.selectedTab = tab
                    }
                } label: {
                    AssistantAvatar(source: tab == .mind ? model.store.mindBinding?.avatar : nil, size: 24, customSize: 30, revision: tab == .mind ? model.store.mindBinding?.avatarRevision : nil, usePortrait: tab == .mind) {
                        KotoIcon(tab.icon, size: 24, variant: selected ? .fill : .outline)
                    }
                        .foregroundStyle(selected ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.iconSecondary)
                        .scaleEffect(magnify && selected ? 1.12 : 1)
                        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: magnify && selected)
                        .frame(width: width, height: Self.tabHeight)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.tabTitle(assistantDisplayName: model.assistantDisplayName))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .contentShape(Rectangle())
        .highPriorityGesture(drag)
        .onChange(of: draggingTab) { _, active in
            // A cancelled gesture has no onEnded callback.
            if !active { draggedTabPosition = nil }
        }
        .sensoryFeedback(.selection, trigger: Int(position.rounded())) { _, _ in
            draggedTabPosition != nil
        }
        .background(alignment: .leading) {
            Color.clear
                .frame(width: width, height: 38)
                .kotoTabSelectionGlass(moving: moving)
                .scaleEffect(x: magnify ? 1.33 : 1, y: magnify ? 1.08 : 1)
                .animation(reduceMotion ? nil : .spring(duration: moving ? 0.13 : 0.42, bounce: 0.18), value: moving)
                .offset(x: position * (width + gap))
                .allowsHitTesting(false)
        }
    }

    private func finishTabDrag(at position: CGFloat) {
        let tab = KotoIOSTab.allCases[Int(position.rounded())]
        // The pager animation can start after the selection transaction has
        // completed. Hand back to pageProgress only when it reaches this tab.
        settlingTab = abs(pageProgress - position.rounded()) < 0.001 ? nil : tab
        draggedTabPosition = nil
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.32)) {
            model.selectedTab = tab
        }
    }
}

struct KotoTopFeedback: View {
    let model: KotoIOSModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if let notice = model.store.lastNotice {
                KotoTransientNoticeToastView(notice: notice) {
                    if model.store.lastNotice == notice {
                        model.dismissTransientNotice()
                    }
                }
                .padding(.horizontal, 16)
                .transition(.opacity)
            } else if let feedback = model.transientFeedback {
                KotoFeedbackPill(message: feedback)
                    .padding(.horizontal, 16)
                    .transition(.opacity)
            }
        }
        .padding(.top, 8)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.lastNotice)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.transientFeedback)
    }
}

enum PetMotion: Int {
    case paused = -1, idle = 0, work = 1, done = 4, error = 5, speak = 7, think = 8

    var loops: Bool { self == .think || self == .speak || self == .work }

    var count: Int {
        switch self {
        case .work, .error: 8
        case .done: 5
        case .think, .speak: 6
        default: 1
        }
    }

    func frame(in sheet: CGImage, index: Int) -> UIImage? {
        let rect = CGRect(x: index * 192, y: max(0, rawValue) * 208, width: 192, height: 208)
        guard let image = sheet.cropping(to: rect) else { return nil }
        return UIImage(cgImage: image)
    }
}

private struct PetPortrait: View {
    let sheet: CGImage
    let poster: UIImage
    let motion: PetMotion
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var frame: UIImage?
    @State private var previous: PetMotion = .idle

    var body: some View {
        Image(uiImage: frame ?? poster).resizable().interpolation(.high).scaledToFit()
            .task(id: reduceMotion ? .paused : motion) {
                let next: PetMotion = reduceMotion ? .paused : motion
                let action: PetMotion = previous.loops && next == .idle ? .done : next
                previous = next
                frame = nil
                guard action.count > 1 else { return }
                repeat {
                    for index in 0..<action.count {
                        guard !Task.isCancelled else { return }
                        frame = action.frame(in: sheet, index: index)
                        try? await Task.sleep(for: .milliseconds(145))
                    }
                } while action.loops && !Task.isCancelled
                if !Task.isCancelled { frame = nil }
            }
    }
}

struct AssistantAvatar<Fallback: View>: View {
    let source: String?
    let size: CGFloat
    var customSize: CGFloat? = nil
    var revision: String? = nil
    var usePortrait = true
    var motion: PetMotion = .paused
    @ViewBuilder let fallback: () -> Fallback
    @State private var image: UIImage?
    @Environment(\.mindPortrait) private var portrait

    var body: some View {
        Group {
            if usePortrait, let portrait, !portrait.photo {
                let side = customSize ?? size
                Group {
                    if let sheet = portrait.sheet, size > 24 {
                        PetPortrait(sheet: sheet, poster: portrait.image, motion: motion)
                            .id(portrait.revision)
                    } else {
                        Image(uiImage: portrait.image).resizable().interpolation(.high).scaledToFit()
                    }
                }
                .frame(width: side, height: side)
                .accessibilityHidden(true)
            } else if let image = (usePortrait ? portrait?.image : nil) ?? image {
                let side = customSize ?? size
                Image(uiImage: image).resizable().scaledToFill()
                    .frame(width: side, height: side).clipShape(Circle())
                    .accessibilityHidden(true)
            } else {
                fallback()
            }
        }
        .task(id: revision ?? source) {
            image = revision == nil ? source.flatMap(MindPortrait.jpeg).flatMap { UIImage(data: $0) } : nil
        }
    }
}

private struct PortraitScope: Codable, Equatable {
    let hub: String
    let device: String
    let binding: String
}

private struct MindPortrait {
    let scope: PortraitScope
    let revision: String?
    let image: UIImage
    var photo = false
    var legacyJPEG: Data? = nil
    var sheet: CGImage? = nil
    var sheetData: Data? = nil
    var needsRefresh = false

    private struct Snapshot: Codable {
        let scope: PortraitScope
        let revision: String?
        let photo: Bool
        let isPet: Bool?
        let data: Data
    }

    private static var cacheURL: URL {
        URL.cachesDirectory.appending(path: "mind-portrait.plist")
    }

    static func jpeg(_ source: String) -> Data? {
        let prefix = "data:image/jpeg;base64,"
        guard source.hasPrefix(prefix), let bytes = Data(base64Encoded: String(source.dropFirst(prefix.count))),
              bytes.count <= 64 * 1024 else { return nil }
        return bytes
    }

    static func cached() -> Self? {
        guard let bytes = try? Data(contentsOf: cacheURL),
              let record = try? PropertyListDecoder().decode(Snapshot.self, from: bytes),
              let image = UIImage(data: record.data) else { return nil }
        if record.isPet == true {
            guard let sheet = image.cgImage, let frame = PetMotion.idle.frame(in: sheet, index: 0) else { return nil }
            return Self(scope: record.scope, revision: record.revision, image: frame, sheet: sheet, sheetData: record.data)
        }
        // Older snapshots contain only the first frame of an uploaded pet.
        return Self(scope: record.scope, revision: record.revision, image: image, photo: record.photo,
                    legacyJPEG: record.revision == nil ? record.data : nil,
                    needsRefresh: record.isPet == nil && !record.photo)
    }

    static func clear() { try? FileManager.default.removeItem(at: cacheURL) }

    func cache() {
        guard let data = sheetData ?? legacyJPEG ?? image.pngData(),
              let bytes = try? PropertyListEncoder().encode(Snapshot(scope: scope, revision: revision, photo: photo, isPet: sheet != nil, data: data)) else { return }
        try? bytes.write(to: Self.cacheURL, options: [.atomic, .completeFileProtection])
    }
}

private extension EnvironmentValues {
    @Entry var mindPortrait: MindPortrait? = nil
}

private struct PortraitRequest {
    let scope: PortraitScope
    let revision: String
    let avatar: KotoMindAvatar
}

// Render a single transparent frame per revision. No web view remains after capture.
private struct PortraitRenderer: UIViewRepresentable {
    let request: PortraitRequest
    let finish: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.loadHTMLString("""
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <body style="margin:0;opacity:0"></body>
        """, baseURL: nil)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        let parent: PortraitRenderer
        init(_ parent: PortraitRenderer) { self.parent = parent }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            let avatar = parent.request.avatar
            let design = avatar.design
            let options = avatar.mode == "robot" ? ["shell": avatar.shell] :
                ["shape": design.shape, "color": design.color, "expression": design.expression, "material": design.material]
            guard let data = NSDataAsset(name: "BloubPortrait")?.data,
                  let script = String(data: data, encoding: .utf8) else { parent.finish(nil); return }
            webView.callAsyncJavaScript(script + "\nreturn await window.renderPortrait(options);",
                                        arguments: ["options": options], in: nil, in: .page) { [parent] result in
                guard case .success(let value) = result, let url = value as? String,
                      let payload = url.split(separator: ",").last,
                      let bytes = Data(base64Encoded: String(payload)) else { parent.finish(nil); return }
                parent.finish(UIImage(data: bytes))
            }
        }
    }
}

struct AssistantRobot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Image("AssistantRobot")
            .resizable()
            .frame(width: 54, height: 54)
            .overlay {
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
            .accessibilityHidden(true)
    }
}

struct ConversationEdgeBackdrop: View {
    var edge: VerticalEdge = .top
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        if reduceTransparency {
            KotoDesignTokens.Colors.canvasBackground
        } else {
            ConversationEdgeBlur(edge: edge)
                .padding(.top, edge == .top ? -24 : 0)
                .overlay {
                    if edge == .bottom {
                        LinearGradient(
                            colors: [.clear, KotoDesignTokens.Colors.canvasBackground.opacity(0.72)],
                            startPoint: .top, endPoint: .bottom
                        )
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

private struct ConversationEdgeBlur: UIViewRepresentable {
    let edge: VerticalEdge
    func makeUIView(context: Context) -> BlurView { BlurView(edge: edge) }
    func updateUIView(_ uiView: BlurView, context: Context) {}
    static func dismantleUIView(_ uiView: BlurView, coordinator: ()) {
        uiView.stopBlur()
    }

    final class BlurView: UIView {
        private let blur = UIVisualEffectView()
        private let fade = CAGradientLayer()
        private var animator: UIViewPropertyAnimator?

        init(edge: VerticalEdge) {
            super.init(frame: .zero)
            addSubview(blur)
            if edge == .top {
                fade.colors = [UIColor.clear, .black, .black, .clear].map(\.cgColor)
                fade.locations = [0, 0.28, 0.66, 1]
            } else {
                fade.colors = [UIColor.clear, .black].map(\.cgColor)
                fade.locations = [0, 0.54]
            }
            blur.layer.mask = fade
        }

        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            blur.frame = bounds
            fade.frame = bounds
        }

        isolated deinit {
            animator?.stopAnimation(true)
        }

        func stopBlur() {
            animator?.stopAnimation(true)
            animator = nil
            blur.effect = nil
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            stopBlur()
            guard window != nil else { return }
            // Install after attachment so UIKit interpolates from an unblurred backdrop.
            DispatchQueue.main.async { [weak self] in
                guard let self, self.window != nil, self.animator == nil else { return }
                let animator = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak self] in
                    self?.blur.effect = UIBlurEffect(style: .regular)
                }
                animator.pausesOnCompletion = true
                animator.fractionComplete = 0.10
                self.animator = animator
            }
        }
    }
}

struct ConnectionBadge: View {
    let label: String
    let tint: Color

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(tint).frame(width: 8, height: 8)
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
        .fixedSize(horizontal: true, vertical: false)
    }
}

private extension View {
    func statusCard() -> some View {
        padding(.horizontal, 15)
            .background(KotoDesignTokens.Colors.surfaceElevated,
                        in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.settingsCard))
    }
}

struct PendingTexts: View {
    let model: KotoIOSModel
    let session: String?
    let mind: Bool

    var body: some View {
        let messages = model.store.outbox.filter { item in
            !item.checking && !item.showsMindRetry && item.sessionId == session && item.mind == mind && model.store.canReview(item)
        }
        if !messages.isEmpty {
            TimelineView(.periodic(from: .now, by: 1)) { tick in
                ScrollView {
                    ForEach(messages) { item in
                        let expired = item.requiresConfirmation(at: tick.date)
                        VStack(alignment: .leading) {
                            Text(DraftAttachmentToken.resolved(item.text, receipts: [:])).textSelection(.enabled)
                            let names = (item.files ?? []).map(\.filename) + (item.attachments ?? []).map(\.filename)
                            if !names.isEmpty { Text(names.joined(separator: "、")).font(.caption) }
                            if let count = item.references?.count, count > 0 { Text("已引用 \(count) 项").font(.caption) }
                            HStack {
                                if item.retainForEditing {
                                    Text("消息未发送")
                                    Button("退回编辑") {
                                        change { try model.editWaiting(item) }
                                    }
                                } else if expired {
                                    Button("确认发送") { change { try model.store.confirmText(item.id) } }
                                } else {
                                    Text("等待发送")
                                }
                                Spacer()
                                Button("取消") { change { try model.store.cancelText(item.id) } }
                            }.font(.caption)
                        }.padding(.horizontal, 12)
                    }
                }.frame(maxHeight: 104)
            }
        }
    }

    private func change(_ action: () throws -> Void) {
        do { try action() } catch { model.showFeedback("未能更新待发消息，请重试") }
    }
}
