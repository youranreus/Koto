import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import ImageIO

struct KotoIOSCodingSessionDetailView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: KotoIOSModel
    var routeId: String = ""

    private var isNewSessionMode: Bool {
        routeId == KotoIOSModel.newRoute && model.activeCodingSessionId == nil
    }

    private var timelineIdentity: String {
        routeId == KotoIOSModel.newRoute ? KotoIOSModel.newRoute : (model.activeCodingSessionId ?? routeId)
    }

    private var readTarget: VisibleReadTarget? {
        guard scenePhase == .active, !isNewSessionMode, !model.isCodingDiffViewActive, !showFiles, !showInfo, !showChildren, !showSideChats, model.selectedTab == .sessions,
              !model.isSessionSettingsSheetPresented, !model.isApprovalSheetPresented,
              !model.isHandoffSheetPresented, fileReference == nil, selectedChild == nil,
              let id = model.activeCodingSessionId else { return nil }
        return model.store.visibleReadTarget(id)
    }

    @State private var children: [KotoSubagentSummary] = []
    @State private var historyProjection = CodingHistoryProjection()
    @State private var availableHeight: CGFloat = 0
    @Namespace private var childTransition
    @State private var selectedChild: KotoSubagentSummary?
    @State private var childCache = ChildSessionCache()
    @State private var childOwner: ChildTarget?

    private var childTarget: ChildTarget? {
        guard !isNewSessionMode, let session = model.activeCodingSession else { return nil }
        return ChildTarget(machine: session.machineId, session: session.sessionId)
    }

    private func refreshChildren() async {
        let target = childTarget
        if childOwner != target {
            children = []
            selectedChild = nil
            childCache = ChildSessionCache()
            childFile = nil
            childOwner = target
        }
        guard let target, let session = model.activeCodingSession, scenePhase == .active else { return }
        while !Task.isCancelled {
            if let list = try? await model.store.subagents(in: session) {
                guard !Task.isCancelled, childTarget == target else { return }
                if children != list { children = list }
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    private var readingKey: String { model.activeCodingSessionId ?? routeId }
    @State private var selected: Preview?

    private struct Preview: Identifiable {
        let id: String
        let files: [KotoAttachmentMetadata]
        let ids: [String]
        let target: KotoAttachmentTarget
    }

    @State private var scrollControls = ConversationScrollControls()
    @State private var scrollToBottomToken = 0
    @State private var reopening = false
    @State private var showInfo = false
    @State private var showChildren = false
    @State private var showFiles = false
    @State private var showSideChats = false
    @State private var nextChat: String?
    @State private var nextChild: KotoSubagentSummary?
    @State private var diffFile: FileReference?
    @State private var browserFile: FileReference?
    @Namespace private var fileTransition
    @Namespace private var infoTransition
    @State private var fileReference: FileReference?
    @State private var developmentPage: DevelopmentPage?
    @State private var childFile: FileReference?
    @State private var confirmReturnUnknownEntryId: String?
    @State private var newCreationSentISO = ISO8601DateFormatter().string(from: Date())

    private struct CodingRowContext: Hashable {
        let footers: [String: ReplyFooter]
        let skills: Set<String>
        let workingContext: KotoCodingWorkingStateContext
        let isWritable: Bool
        let isNewSessionMode: Bool
        let canRetryNewCreation: Bool
    }

    private struct FileReference: Identifiable {
        let id = UUID()
        let sessionID: String
        let location: KotoSessionFileLocation
    }
    private func fileSelection(_ selection: Binding<FileReference?>, html: Bool) -> Binding<FileReference?> {
        Binding(get: {
            guard let file = selection.wrappedValue, file.location.previewHTML == html else { return nil }
            return file
        }, set: { file in
            if file != nil || selection.wrappedValue?.location.previewHTML == html { selection.wrappedValue = file }
        })
    }

    private func htmlFile(_ file: FileReference) -> some View {
        HTMLPanel(source: .file(ReaderMedia(store: model.store, sessionID: file.sessionID), file.location.path))
            .id(file.id)
    }

    private var skillNames: Set<String> {
        guard let source = skillSource else { return [] }
        return Set(model.store.cachedHarnessSkills(
            machineId: source.machine, harnessId: source.harness, cwd: source.cwd
        ).map(\.name))
    }

    private struct SkillSource: Equatable {
        let machine: String
        let harness: KotoHarnessId
        let cwd: String
        let online: Bool
    }

    private var skillSource: SkillSource? {
        if isNewSessionMode {
            guard let target = model.newDraft.target,
                  let project = model.store.projectsById[target.project] else { return nil }
            return SkillSource(
                machine: target.machine,
                harness: target.harness,
                cwd: project.rootPath,
                online: model.store.isMachineWritable(target.machine)
            )
        }
        guard let session = model.activeCodingSession else { return nil }
        return SkillSource(machine: session.machineId, harness: session.harnessId,
                           cwd: session.cwd, online: model.store.isMachineWritable(session.machineId))
    }

    var body: some View { panels(sessionPage) }

    private var sessionPage: some View {
        ZStack(alignment: .top) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            sessionTimelineView
                .environment(\.openURL, OpenURLAction { url in
                    if KotoDevService.isLoopback(url) {
                        guard let session = model.activeCodingSession else { return .discarded }
                        developmentPage = DevelopmentPage(url, owner: .init(store: model.store, sessionID: session.sessionId))
                        return .handled
                    }
                    guard url.scheme == KotoSessionFileLocation.previewURLScheme else { return .systemAction }
                    guard let session = model.activeCodingSession,
                          let location = KotoSessionFileLocation(readerLink: url.absoluteString, cwd: session.cwd) else { return .discarded }
                    fileReference = FileReference(sessionID: session.sessionId, location: location)
                    return .handled
                })
        }
        .task(id: readTarget == scrollControls.displayedReply ? readTarget : nil) {
            guard let target = readTarget, target == scrollControls.displayedReply else { return }
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            guard target == readTarget, target == scrollControls.displayedReply else { return }
            await model.store.markReplyRead(target)
        }
        .task(id: skillSource) {
            guard let source = skillSource, source.online else { return }
            _ = await model.store.fetchHarnessSkills(
                machineId: source.machine, harnessId: source.harness, cwd: source.cwd
            )
        }
        .task(id: scenePhase == .active ? childTarget : nil) { await refreshChildren() }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { availableHeight = $0 }
        .sheet(item: $selectedChild) { child in
            if let session = model.activeCodingSession, childOwner == childTarget, session.sessionId == child.sessionId {
                ChildSheet(availableHeight: availableHeight, store: model.store, session: session, root: child, summaries: $children, cache: childCache, covered: childFile != nil) { location in
                    childFile = FileReference(sessionID: session.sessionId, location: location)
                }
                .navigationTransition(.zoom(sourceID: child.id, in: childTransition))
                .fullScreenCover(item: fileSelection($childFile, html: true)) { htmlFile($0) }
                .sheet(item: fileSelection($childFile, html: false)) { filePreview($0, selection: $childFile) }
            }
        }
        .fullScreenCover(item: $developmentPage) { DevServicePreview(page: $0) }
        .fullScreenCover(item: fileSelection($fileReference, html: true)) { htmlFile($0) }
        .fullScreenCover(item: fileSelection($fileReference, html: false)) { reference in
            filePreview(reference, selection: $fileReference)
        }
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(model.activeCodingSession?.sideChat != nil)
        .toolbar(.visible, for: .navigationBar)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            if let parent = model.activeCodingSession?.sideChat?.parentSessionId {
                ToolbarItem(placement: .topBarLeading) {
                    Button { model.openCodingSession(parent) } label: { KotoIcon(.undo2) }
                        .accessibilityLabel("返回主会话")
                }
            }
            ToolbarItem(placement: .principal) {
                if isNewSessionMode {
                    NewCodingHeaderTitle(model: model)
                } else {
                    Button { showInfo = true } label: { sessionTitle }
                        .buttonStyle(.plain)
                        .accessibilityHint("查看会话信息")
                        .matchedTransitionSource(id: "info", in: infoTransition)
                }
            }
            .sharedBackgroundVisibility(.hidden)
            ToolbarItem(placement: .topBarTrailing) {
                if !isNewSessionMode {
                    sessionMenu
                }
            }
        }
        .safeAreaBar(edge: .top, spacing: 0) {
            Color.clear.frame(height: 16)
                .background {
                    // Cover the navigation and status bars together, including during a push.
                    CodingEdgeBackground(edge: .top)
                        .ignoresSafeArea(.container, edges: .top)
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                if isNewSessionMode {
                    NewCodingComposerInset(model: model, skills: skillNames) {
                        newCreationSentISO = ISO8601DateFormatter().string(from: Date())
                    }
                } else {
                    bottomComposerInset
                }
            }
            .frame(maxWidth: .infinity)
            .background {
                CodingEdgeBackground(edge: .bottom)
                    .ignoresSafeArea(.container, edges: .bottom)
                    .allowsHitTesting(false)
            }
        }
        .scrollEdgeEffectHidden(true, for: .vertical)
        .sheet(
            isPresented: $model.isSessionSettingsSheetPresented,
            onDismiss: {
                model.handleSessionSettingsSheetDismissed()
            }
        ) {
            KotoIOSSessionSettingsSheet(model: model)
        }
        .sheet(isPresented: $model.isHandoffSheetPresented) {
            KotoIOSHandoffSheet(model: model)
        }
        .task(id: scenePhase == .active && model.isCodingDiffViewActive ? model.activeCodingSessionId : nil) {
            guard scenePhase == .active, model.isCodingDiffViewActive, let id = model.activeCodingSessionId else { return }
            while !Task.isCancelled {
                await model.store.waitForWorkspaceChange(sessionID: id)
                guard !Task.isCancelled, id == model.activeCodingSessionId else { return }
                if model.store.isSessionWritable(id), !model.isLoadingCodingDiffSummary {
                    _ = try? await model.store.refreshSessionDiffSummary(sessionId: id)
                }
            }
        }
        .onChange(of: model.notificationScrollToken) { _, _ in
            scrollToBottomToken += 1
        }
        .onChange(of: model.activeCodingSessionDetail?.latestDiff?.diffHash) { _, _ in
            Task {
                await model.refreshActiveCodingDiffSummary()
            }
        }
        .onChange(of: model.isActiveCodingTurnRunning) { _, _ in
            model.syncStoppingCodingTurnState()
        }
        .onChange(of: model.activeCodingSessionDetail?.activeTurn?.turnId) { _, _ in
            model.syncStoppingCodingTurnState()
        }
        .kotoConfirmReturnUnknownAlert(
            isPresented: Binding(
                get: { confirmReturnUnknownEntryId != nil },
                set: { if !$0 { confirmReturnUnknownEntryId = nil } }
            )
        ) {
            if let entryId = confirmReturnUnknownEntryId {
                confirmReturnUnknownEntryId = nil
                if isNewSessionMode {
                    if let id = model.newDraft.pendingID, KotoStore.actionEntryId(id) == entryId {
                        model.returnPendingCreationToDraft()
                    }
                } else {
                    model.returnUnconfirmedMessage(entryId: entryId, mind: false)
                }
            }
        }
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.isCodingDiffViewActive)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.lastNotice)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.transientFeedback)
        .sensoryFeedback(.selection, trigger: model.isCodingDiffViewActive)
    }

    private func filePreview(_ reference: FileReference, selection: Binding<FileReference?>) -> some View {
        let pane = model.store.sessionFilePanes[reference.sessionID]
        let location = reference.location
        let binary = location.lines == nil ? KotoMediaKind(source: location.path) : nil
        return NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    KotoFileIcon(path: location.path)
                    Text(location.path).font(.footnote).textSelection(.enabled)
                    Spacer()
                    KotoADEIconCopyButton(payload: location.path)
                }
                if let binary, let source = location.previewURL?.absoluteString {
                    ReaderBinary(source: source, kind: binary,
                                 owner: ReaderMedia(store: model.store, sessionID: reference.sessionID),
                                 title: location.path).id(reference.id)
                } else if let tab = pane?.selectedTab, tab.path == location.path, pane?.failure == nil || pane?.failure == .offline,
                   pane?.pendingLocation == nil, tab.targetLines == location.lines, !tab.snapshot.content.isEmpty {
                    if location.lines == nil && ["md", "markdown", "mdown"].contains((location.path as NSString).pathExtension.lowercased()) {
                        ReaderPreview(text: tab.snapshot.content, cwd: model.activeCodingSession?.cwd ?? "",
                                      media: ReaderMedia(store: model.store, sessionID: reference.sessionID, document: location.path)) { target in
                            guard model.activeCodingSessionId == reference.sessionID else { return }
                            selection.wrappedValue = FileReference(sessionID: reference.sessionID, location: target)
                        }
                    } else {
                        ScrollView([.horizontal, .vertical]) {
                            LazyVStack(alignment: .leading, spacing: 5) {
                                ForEach(tab.lines.enumerated(), id: \.offset) { index, line in
                                    let number = tab.snapshot.startLine + index
                                    HStack(alignment: .firstTextBaseline) {
                                        Button {
                                            model.store.selectSessionFileLine(number, extending: tab.selection?.count == 1, sessionID: reference.sessionID)
                                        } label: {
                                            Text(String(number)).frame(minWidth: 40)
                                        }
                                        .accessibilityLabel("选择第\(number)行")
                                        .foregroundStyle(tab.selection?.contains(number) == true ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary)
                                        Text(verbatim: line).textSelection(.enabled)
                                    }
                                    .background(location.lines?.contains(number) == true
                                        ? KotoDesignTokens.accentColor.opacity(0.14) : Color.clear)
                                }
                            }
                            .font(KotoDesignTokens.Typography.codeBlock.monospacedDigit())
                        }
                    }
                } else if pane?.pendingLocation != nil || pane == nil {
                    ProgressView()
                } else {
                    Text("暂时无法预览此文件").foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Button("重试") { selection.wrappedValue = FileReference(sessionID: reference.sessionID, location: location) }
                }
                Spacer(minLength: 0)
            }
            .padding()
            .safeAreaInset(edge: .bottom) {
                if reference.sessionID == model.activeCodingSessionId, !location.path.hasPrefix("/") {
                    HStack {
                        if !model.isCodingDiffViewActive,
                           let file = model.activeCodingDiffPresentation.files.first(where: { $0.path == location.path }) {
                            NavigationLink("查看变更") {
                                ScrollView { expandableDiffFileCard(file).padding() }
                                    .navigationTitle("变更审阅")
                                    .onAppear {
                                        if !model.expandedDiffFilePaths.contains(file.path) { model.toggleDiffFileExpanded(file) }
                                    }
                            }
                        }
                        if let tab = pane?.selectedTab, tab.path == location.path, let quote = tab.codeSelection {
                            Button("引用第\(quote.lines.lowerBound)–\(quote.lines.upperBound)行") {
                                if model.store.quoteSessionFileSelection(sessionID: reference.sessionID) {
                                    selection.wrappedValue = nil
                                    model.showFeedback("已引用到输入框")
                                }
                            }
                        } else {
                            Button("引用文件") {
                                if model.store.appendWorkspaceReference(path: location.path, sessionID: reference.sessionID) {
                                    selection.wrappedValue = nil
                                    model.showFeedback("已引用到输入框")
                                }
                            }
                        }
                    }.buttonStyle(.bordered)
                }
            }
            .overlay(alignment: .top) { KotoTopFeedback(model: model) }
            .navigationTitle("文件预览")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button { selection.wrappedValue = nil } label: { KotoIcon(.x) }
                        .accessibilityLabel("关闭")
                }
            }
        }
        .task(id: reference.id) {
            guard binary == nil else { return }
            model.store.revealWorkbench(sessionID: reference.sessionID)
            await model.store.openSessionFile(location, sessionID: reference.sessionID)
        }
        .task(id: scenePhase == .active ? reference.id : nil) {
            guard binary == nil, scenePhase == .active else { return }
            while !Task.isCancelled {
                await model.store.waitForWorkspaceChange(sessionID: reference.sessionID)
                guard !Task.isCancelled else { return }
                await model.store.refreshOpenFile(sessionID: reference.sessionID)
            }
        }
    }

    private var sessionTitle: some View {
        let session = model.activeCodingSession
        let titleText = (session?.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? session!.title
            : "会话"
        return VStack(alignment: .center, spacing: 1) {
            HStack(spacing: 4) {
                Text(titleText).font(.subheadline.weight(.semibold))
                KotoIcon(.chevronDown, size: 12)
            }
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                let detail = model.activeCodingSessionDetail
                if let label = detail?.waitingLabel { Text(label) }
                else if let fraction = detail?.contextFraction, fraction >= 0.95 {
                    Text("上下文已用 " + fraction.formatted(.percent))
                } else if let value = detail?.liveSpeed {
                    Text("生成中 · \(Int(value.tps.rounded())) Token/秒").monospacedDigit()
                } else if let parent = session?.sideChat?.parentSessionId {
                    Text("侧聊 · " + (model.store.sessionsById[parent]?.title ?? "主会话"))
                } else { Text(model.activeCodingSubtitle) }
            }
                .font(.caption2.weight(.medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 44)
        .kotoFloatingControlGlass(interactive: false)
    }

    private var sessionMenu: some View {
        let count = model.activeCodingDiffPresentation.files.count
        let chats = model.store.sessions.filter { $0.sideChat?.parentSessionId == model.activeCodingSessionId && $0.sideChat != nil }
        return Menu {
            Section {
                Button { model.toggleCodingDiffView() } label: {
                    KotoIconLabel(count > 0 ? "变更审阅（\(count)）" : "变更审阅", icon: .diff)
                }
                Button { showFiles = true } label: { KotoIconLabel("浏览文件", icon: .folder) }
            }
            Section {
                Button { showInfo = true } label: { KotoIconLabel("会话信息", icon: .info) }
                Button { showChildren = true } label: {
                    KotoIconLabel(children.isEmpty ? "子会话" : "子会话（\(children.count)）", icon: .network)
                }
                if let parent = model.activeCodingSession?.sideChat?.parentSessionId {
                    Button { model.openCodingSession(parent) } label: { KotoIconLabel("返回主会话", icon: .undo2) }
                } else {
                    Button { showSideChats = true } label: {
                        KotoIconLabel(chats.isEmpty ? "侧聊" : "侧聊（\(chats.count)）", icon: .messages)
                    }
                }
            }
            Section {
                Button { model.openSessionSettingsSheet() } label: { KotoIconLabel("会话设置", icon: .settings) }
            }
        } label: {
            // The toolbar owns the glass and its expansion into the system menu.
            KotoIcon(.moreHorizontal, size: KotoDesignTokens.Icon.Size.xl)
                .foregroundStyle(.primary)
        }
        .badge(count)
        .accessibilityLabel("会话操作")
    }

    private func panels(_ content: some View) -> some View {
        content
            .sheet(isPresented: $showInfo, onDismiss: {
                if let nextChild { selectedChild = nextChild; self.nextChild = nil }
            }) {
                if let session = model.activeCodingSession {
                    CodingSessionInfo(model: model, session: session, children: children) { child in
                        nextChild = child
                        showInfo = false
                    }
                    .navigationTransition(.zoom(sourceID: "info", in: infoTransition))
                }
            }
            .sheet(isPresented: $showChildren, onDismiss: {
                if let nextChild { selectedChild = nextChild; self.nextChild = nil }
            }) {
                NavigationStack {
                    List {
                        ChildSessionRows(children: children) { child in
                            nextChild = child
                            showChildren = false
                        }
                    }
                    .overlay {
                        if children.isEmpty { Text("暂无子会话").foregroundStyle(.secondary) }
                    }
                    .contentMargins(.top, 10, for: .scrollContent)
                    .navigationTitle("子会话")
                    .navigationBarTitleDisplayMode(.inline)
                }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $showSideChats, onDismiss: {
                if let nextChat { model.openCodingSession(nextChat); self.nextChat = nil }
            }) {
                if let session = model.activeCodingSession {
                    SideChatList(model: model, parent: session) { id in
                        nextChat = id
                        showSideChats = false
                    }.presentationDetents([.medium, .large])
                }
            }
            .navigationDestination(isPresented: $model.isCodingDiffViewActive) {
                simplifiedReadOnlyDiffView
                    .navigationTitle("变更审阅")
                    .navigationBarTitleDisplayMode(.inline)
                    .safeAreaInset(edge: .top) { pendingAction }
                    .fullScreenCover(item: fileSelection($diffFile, html: false)) { filePreview($0, selection: $diffFile) }
                    .fullScreenCover(item: fileSelection($diffFile, html: true)) { htmlFile($0) }
            }
            .navigationDestination(isPresented: $showFiles) {
                if let session = model.activeCodingSession {
                    SessionDirectory(model: model, session: session, path: ".", transition: fileTransition) { path in
                        if let location = KotoSessionFileLocation(path: path) {
                            browserFile = FileReference(sessionID: session.sessionId, location: location)
                        }
                    }
                    .safeAreaInset(edge: .top) { pendingAction }
                    .fullScreenCover(item: fileSelection($browserFile, html: false)) { file in
                        filePreview(file, selection: $browserFile)
                            .navigationTransition(.zoom(sourceID: file.location.path, in: fileTransition))
                    }
                    .fullScreenCover(item: fileSelection($browserFile, html: true)) { htmlFile($0) }
                }
            }
    }

    @ViewBuilder private var pendingAction: some View {
        if let label = model.activeCodingSessionDetail?.waitingLabel {
            Button { model.isApprovalSheetPresented = true } label: {
                KotoIconLabel(label, icon: .clockAlert).padding(.horizontal, 18).frame(minHeight: 48)
                    .kotoFloatingControlGlass()
            }.buttonStyle(.plain)
        }
    }

    private var sessionTimelineView: some View {
        let session = isNewSessionMode ? nil : model.activeCodingSession
        let detail = isNewSessionMode ? nil : model.activeTimelineDetail
        let requests = detail?.pendingRuntimeRequests ?? []
        let input = CodingHistoryInput(detail: detail, session: session, children: childOwner == childTarget ? children : [])
        let history = isNewSessionMode ? nil : historyProjection.output(for: input)
        let isMindOrigin = session?.origin == .mind
        let firstUserEntryId = history?.firstUserID

        let newProjection = isNewSessionMode
            ? NewCodingTimelineProjection.build(model: model, sentTimestampISO: newCreationSentISO)
            : nil
        let all = newProjection?.segments ?? history?.segments ?? []
        let ids = history?.ids ?? all.map(\.id)
        let sessionID = model.activeCodingSessionId
        let opening = model.sessionTransition.opening
        let start = isNewSessionMode ? 0 : model.codingHistory[readingKey, default: KotoIOSMessageHistory()].start(in: ids, session: sessionID)
        let segments = Array(all.dropFirst(start))
        let isTargetMachineOnline = model.activeCodingMachine?.status == .online
        var workingContextByTurnId: [String: KotoCodingWorkingStateContext] = newProjection?.workingContextByTurnId ?? [:]
        var activeWorkingContext = newProjection?.activeWorkingContext ?? KotoCodingWorkingStateContext.idle
        if !isNewSessionMode {
            for segment in segments {
                guard case .assistantTurn(let turn) = segment, turn.isRunning else { continue }
                let ctx = KotoCodingWorkingStateContext.resolve(
                    for: turn,
                    in: segments,
                    session: session,
                    harnessDisplayName: model.activeCodingHarnessDisplayName,
                    isStopping: model.isStoppingActiveCodingTurn,
                    isHubConnected: model.store.isHubConnected,
                    isTargetMachineOnline: isTargetMachineOnline,
                    pendingRuntimeRequests: requests
                )
                workingContextByTurnId[turn.id] = ctx
                activeWorkingContext = ctx
            }
        }
        let footers = history?.footers ?? ReplyFooter.project(all, activeID: nil)
        let skills = skillNames
        let sortedSkills = skills.sorted()
        let rowContext = CodingRowContext(
            footers: footers,
            skills: skills,
            workingContext: activeWorkingContext,
            isWritable: model.isActiveCodingSessionWritable,
            isNewSessionMode: isNewSessionMode,
            canRetryNewCreation: model.newDraft.canSend(using: model.store)
        )
        return GeometryReader { geometry in
            ConversationTimeline(
                insets: geometry.safeAreaInsets, horizontalInset: 16, spacing: KotoDesignTokens.ADE.rowGap,
                entries: segments, bottomToken: scrollToBottomToken, controls: scrollControls,
                localSendID: model.lastCodingSendID, sendAttempt: model.codingSendAttempt, flights: model.codingFlights,
                isRejected: { row in
                    guard case .userMessage(let entry) = row,
                          case .userMessage(_, _, _, let state, _) = entry.kind,
                          case .failed(let error) = state else { return false }
                    return !error.isUnknownSendOutcome
                },
                header: AnyView(VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                    if !isNewSessionMode {
                        if start > 0 {
                            Button("加载更早的消息") {
                                model.codingHistory[readingKey, default: KotoIOSMessageHistory()].update(ids, session: sessionID, earlier: true)
                            }
                            .font(.subheadline)
                            .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        if let error = model.codingInlineErrorMessage, !error.isEmpty { inlineErrorCard(error) }
                        if let session, let sourceID = session.handoffFromSessionId {
                            handoffLineageBanner(session: session, sourceSessionId: sourceID)
                        }
                        if segments.isEmpty && requests.isEmpty && history != nil && model.loadingCodingSessionID != sessionID {
                            emptySessionTimelinePlaceholder(session: session)
                        }
                    }
                }),
                footer: AnyView(VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                    ForEach(requests.filter { $0.questionGroup == nil }, id: \.requestId) { request in
                        KotoIOSRuntimeRequestCardView(
                            request: request,
                            contextTitle: nil,
                            contextSubtitle: nil,
                            harnessId: session?.harnessId,
                            isTargetMachineOnline: model.isActiveCodingSessionWritable,
                            isHubConnected: model.store.isHubConnected,
                            isSubmitting: model.inFlightRuntimeRequestIds.contains(request.requestId),
                            errorMessage: model.runtimeRequestErrorById[request.requestId],
                            onRespond: { decision, optionId, payload in
                                model.respondToRuntimeRequest(
                                    request,
                                    decision: decision,
                                    selectedOptionId: optionId,
                                    responsePayload: payload
                                )
                            },
                            onJumpToSession: nil
                        )
                    }
                }),
                reading: model.codingReading[readingKey],
                showsEdgeEffects: false,
                rowContext: rowContext,
                readTarget: readTarget,
                cwd: session?.cwd ?? "",
                openReview: { model.toggleCodingDiffView() },
                openAttachment: { segment, id in
                    guard let sessionID, sessionID == model.activeCodingSessionId else { return }
                    if case .assistantTurn(let turn) = segment {
                        let files = ReaderRow.coding(turn).items.flatMap { turn.replyImages[$0.id] ?? [] }.map(\.file)
                        let ids = files.map(\.attachmentId)
                        guard ids.contains(id) else { return }
                        selected = Preview(id: id, files: files, ids: ids,
                            target: model.store.attachmentTarget(forSessionId: sessionID))
                        return
                    }
                    guard case .userMessage(let entry) = segment,
                          case .userMessage(let text, let files, _, _, _) = entry.kind,
                          files.contains(where: { $0.attachmentId == id }) else { return }
                    let images = files.filter { $0.kind == .image }.map(\.attachmentId)
                    selected = Preview(id: id, files: files,
                        ids: messageGalleryIDs(selected: id, text: text, images: images),
                        target: model.store.attachmentTarget(forSessionId: sessionID))
                },
                loadReplyImage: { segment, id in
                    guard let sessionID, sessionID == model.activeCodingSessionId else { return nil }
                    let attachment: KotoAttachmentMetadata? = switch segment {
                    case .assistantTurn(let turn):
                        turn.replyImages.values.joined().first(where: { $0.file.attachmentId == id })?.file
                    case .userMessage(let entry):
                        if case .userMessage(_, let files, _, _, _) = entry.kind {
                            files.first(where: { $0.attachmentId == id })
                        } else { nil }
                    default: nil
                    }
                    guard let file = attachment, file.kind == .image, file.sizeBytes <= 64 * 1024 * 1024 else { return nil }
                    let target = model.store.attachmentTarget(forSessionId: sessionID)
                    let result = try? await model.store.fetchAttachmentData(for: file, target: target)
                    if result?.isExpired == true { return "expired" }
                    let rotated = (file.imageOrientation ?? 1) >= 5
                    let width = Double((rotated ? file.pixelHeight : file.pixelWidth) ?? 1)
                    let height = Double((rotated ? file.pixelWidth : file.pixelHeight) ?? 1)
                    // Keep text in tall screenshots legible without decoding an unbounded bitmap.
                    let longEdge = Int(min(4096, 1280 * max(1, height / max(1, width))))
                    guard !Task.isCancelled, case .available(let data, _) = result,
                          let image = await scaledImage(data, maxPixel: longEdge),
                          sessionID == model.activeCodingSessionId else { return nil }
                    return await Task.detached(priority: .utility) {
                        UIImage(cgImage: image).pngData().map { "data:image/png;base64," + $0.base64EncodedString() }
                    }.value
                },
                media: sessionID.map { ReaderMedia(store: model.store, sessionID: $0) },
                pagedHistory: true,
                onInitialPaint: opening.map { token in
                    { model.sessionTransition.reveal(token) }
                },
                receiptActions: { segment in
                    guard case .userMessage(let entry) = segment,
                          case .userMessage(_, _, let action, let delivery, _) = entry.kind,
                          delivery.awaitingReceipt else { return nil }
                    if isNewSessionMode {
                        guard !model.creating, !model.newDraft.waitingForConnection,
                              let action, action == model.newDraft.pendingID else { return nil }
                    } else {
                        guard case .failed = delivery else { return nil }
                    }
                    return ReceiptActions(check: {
                        if isNewSessionMode { model.checkPendingCreationResult() }
                        else { model.reconcileUnknownCodingUserMessage(entryId: entry.id) }
                    }, requestEdit: { confirmReturnUnknownEntryId = entry.id })
                },
                hasNativeFooter: { segment in
                    guard case .userMessage(let entry) = segment,
                          case .userMessage(_, _, _, let delivery, _) = entry.kind else { return false }
                    if case .failed(let error) = delivery, !error.isUnknownSendOutcome { return true }
                    return isMindOrigin && entry.id == firstUserEntryId
                },
                webRow: { segment in
                    switch segment {
                    case .assistantTurn(let turn):
                        var row = ReaderRow.coding(turn)
                        row.footerMarkdown = footers[turn.id]?.markdown
                        if let ctx = workingContextByTurnId[turn.id] {
                            row.startingLabel = ctx.startingLabel
                            row.stopping = ctx.isStopping ? true : nil
                            row.reconnecting = ctx.isReconnecting ? true : nil
                            row.pendingApprovalTitle = ctx.pendingApprovalTitle
                            row.pendingQuestionTitle = ctx.pendingQuestionTitle
                        }
                        return row
                    case .userMessage(let entry):
                        guard case .userMessage(let text, let files, _, _, let steered) = entry.kind else { return nil }
                        return ReaderRow(id: entry.id, mode: .coding, text: text, user: true,
                            steered: steered ? true : nil,
                            timestamp: KotoADETimestampFormatter.parseISO8601(entry.timestamp).map { $0.timeIntervalSince1970 * 1000 },
                            skills: sortedSkills, attachments: files.map {
                                .init(id: $0.attachmentId, name: $0.filename, kind: $0.kind == .image ? "image" : "file")
                            })
                    default: return nil
                    }
                },
                row: { index, cache in
                    let segment = segments[index]
                    return AnyView(adeSegmentRow(
                        segment, markdownCache: cache, footer: footers[segment.id],
                        annotateAsMindDispatched: isMindOrigin && segment.id == firstUserEntryId,
                        sourceMindSessionId: session?.sourceMindSessionId
                    ))
                }
            )
            .id(timelineIdentity)
            // Appending messages does not move the leading edge of a loaded page.
            .onChange(of: segments.first?.id, initial: true) { _, firstID in
                guard !isNewSessionMode, history != nil,
                      model.codingHistory[readingKey]?.firstID != firstID else { return }
                model.codingHistory[readingKey, default: KotoIOSMessageHistory()].update(ids, session: sessionID)
            }
            .sheet(item: $selected) { item in
                MessageGallery(selected: item.id, ids: item.ids) { id in
                    if let file = item.files.first(where: { $0.attachmentId == id }) {
                        if file.kind == .image {
                            CodingImagePreview(attachment: file, store: model.store, target: item.target)
                        } else if let kind = KotoMediaKind(source: file.filename), kind != .image {
                            ReaderBinary(source: file.filename, kind: kind, owner: nil, title: file.filename,
                                         attachment: { try await model.store.fetchAttachmentData(for: file, target: item.target) })
                        } else {
                            ScrollView {
                                Text(file.textPreview ?? file.filename).textSelection(.enabled).padding()
                            }
                        }
                    }
                }
            }

            // The timeline applies geometry.safeAreaInsets itself. Shrinking its
            // bounds for the keyboard as well would count the keyboard twice.
            .ignoresSafeArea(.all, edges: .vertical)
        }
        .overlay(alignment: .bottomTrailing) {
            ConversationBottomButton(controls: scrollControls) { scrollToBottomToken += 1 }
        }
    }

    @ViewBuilder
    private func adeSegmentRow(
        _ segment: KotoADETimelineSegment,
        markdownCache: KotoBubbleMarkdownCache,
        footer: ReplyFooter?,
        annotateAsMindDispatched: Bool,
        sourceMindSessionId: String?
    ) -> some View {
        switch segment {
        case .subagent(let child):
            VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                ChildCard(summary: child, summaries: $children, transition: childTransition) { selectedChild = $0 }
                if let footer, !footer.markdown.isEmpty {
                    footer.view
                }
            }
        case .userMessage(let entry):
            if case .userMessage(_, _, _, let deliveryState, _) = entry.kind {
                userMessageBubble(
                    entryId: entry.id,
                    deliveryState: deliveryState,
                    annotateAsMindDispatched: annotateAsMindDispatched,
                    sourceMindSessionId: sourceMindSessionId
                )
            }

        case .assistantTurn(let turn):
            KotoADEAssistantTurnView(turn: turn, sessionCwd: model.activeCodingSession?.cwd, markdownCache: markdownCache)

        case .turnStatus(let entry):
            if case .turnStatus(let status, let stopReason, let errorMessage) = entry.kind {
                turnStatusRow(status: status, stopReason: stopReason, errorMessage: errorMessage)
            }

        case .handoffReceived(let entry):
            if case .handoffReceived(let brief) = entry.kind {
                handoffBriefCard(brief)
            }
        }
    }

    private func userMessageBubble(
        entryId: String,
        deliveryState: TranscriptDeliveryState,
        annotateAsMindDispatched: Bool,
        sourceMindSessionId: String?
    ) -> some View {
        HStack {
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 6) {
                if annotateAsMindDispatched {
                    Button {
                        if let sourceMindSessionId {
                            model.jumpToSourceMindSession(sourceMindSessionId)
                        }
                    } label: {
                        HStack(spacing: 4) {
                            KotoIcon(.sparkles, size: 11)
                            Text("由\(model.assistantDisplayName)派发")
                                .font(.system(size: 11, weight: .semibold))
                            if sourceMindSessionId != nil {
                                KotoIcon(.arrowUpRight, size: 10)
                            }
                        }
                        .foregroundStyle(KotoDesignTokens.accentColor)
                    }
                    .buttonStyle(.plain)
                    .disabled(sourceMindSessionId == nil)
                }

                switch deliveryState {
                case .failed(let error) where !error.isUnknownSendOutcome:
                    KotoIOSCodingDeliveryFooter(
                        message: error.message,
                        canRetry: isNewSessionMode ? model.newDraft.canSend(using: model.store) : model.isActiveCodingSessionWritable,
                        onRetry: {
                            if isNewSessionMode { model.sendFirstMessage() }
                            else { model.retryFailedCodingUserMessage(entryId: entryId) }
                        },
                        onEditFailed: {
                            if isNewSessionMode { model.editFailedNewCreation() }
                            else { model.editFailedCodingUserMessage(entryId: entryId) }
                        }
                    )
                case .failed: EmptyView()
                case .pending, .confirmed:
                    EmptyView()
                }
            }
            .modifier(ProjectBubbleWidth())
        }
    }


    @ViewBuilder
    private func turnStatusRow(status: KotoTurnStatus, stopReason: String?, errorMessage: String?) -> some View {
        switch status {
        case .failed:
            HStack(spacing: 6) {
                KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
                Text(errorMessage ?? stopReason ?? "本轮执行失败")
                    .font(.system(size: 12))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.08))
            )
        case .cancelled:
            Text("已停止生成")
                .font(KotoDesignTokens.Typography.transcriptBody)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .interrupted:
            HStack(spacing: 6) {
                KotoIcon(.circleStop, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.statusAttention)
                Text("本轮已中断")
                    .font(.system(size: 12))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
        default:
            EmptyView()
        }
    }

    private func handoffLineageBanner(session: KotoCodingSession, sourceSessionId: String) -> some View {
        Button {
            model.openCodingSession(sourceSessionId, refreshDirectoryIfMissing: true)
        } label: {
            HStack(spacing: 6) {
                KotoIcon(.arrowLeftRight, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.statusAttention)
                Text("交接自 \(model.store.handoffSourceMachineName(for: session) ?? "前序会话")")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text("查看源会话")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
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
        .buttonStyle(.plain)
    }

    private func handoffBriefCard(_ brief: KotoHandoffBrief) -> some View {
        let previewText = (brief.note?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? brief.note!
            : brief.renderedPrompt
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                KotoIcon(.fileText, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.statusAttention)
                Text("交接摘要 · \(brief.sourceTitle)")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
            }
            Text(previewText)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .lineSpacing(KotoDesignTokens.Typography.LineSpacing.compact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(4)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
        )
    }

    private func emptySessionTimelinePlaceholder(session: KotoCodingSession?) -> some View {
        VStack(spacing: 8) {
            if let harnessId = session?.harnessId {
                KotoHarnessBadge(harnessId: harnessId, showsLabel: true, iconSize: 18)
            }
            Text(model.isActiveCodingSessionWritable ? "会话已就绪" : "当前离线")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text(
                model.isActiveCodingSessionWritable
                    ? "输入指令即可继续对话，点击右下角智能体图标可调整模型、思考深度与执行策略。"
                    : "可以查看已保存的记录，也可以先写好消息。"
            )
            .font(KotoDesignTokens.Typography.bodyCompact)
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .padding(.horizontal, 20)
    }

    private func inlineErrorCard(_ message: String) -> some View {
        HStack(spacing: 8) {
            KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button {
                model.codingInlineErrorMessage = nil
            } label: {
                KotoIcon(.x, size: 11, color: KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.4), lineWidth: 0.75)
        )
    }

    // MARK: - Simplified Read-Only Per-File Unified Diff View (Zero Write Actions)

    private var simplifiedReadOnlyDiffView: some View {
        let diff = model.activeCodingDiffPresentation

        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                // Compact summary header (solid surface)
                HStack(spacing: 8) {
                    Text("变更审阅（只读）")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    if let branch = diff.branch, !branch.isEmpty {
                        Text(branch)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 4)

                    if !diff.isEmpty {
                        HStack(spacing: 5) {
                            Text("\(diff.files.count) 文件")
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            Text("+\(diff.totalAdditions)")
                                .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                            Text("-\(diff.totalDeletions)")
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        }
                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                    }

                    if model.isLoadingCodingDiffSummary {
                        ProgressView()
                            .controlSize(.mini)
                    } else if model.isActiveCodingSessionWritable {
                        Button {
                            Task {
                                await model.refreshActiveCodingDiffSummary()
                            }
                        } label: {
                            KotoIcon(.rotateCw, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.textSecondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("刷新 Diff")
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )

                if diff.isOfflineIndexOnly {
                    HStack(spacing: 6) {
                        KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs)
                        Text("目标设备离线 · 仅展示只读变更索引与本地已缓存补丁")
                            .font(.system(size: 11.5))
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    .padding(.horizontal, 4)
                }

                if let errorMsg = model.codingDiffErrorMessage, !errorMsg.isEmpty {
                    Text(errorMsg)
                        .font(.system(size: 12))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .padding(.horizontal, 4)
                }

                if !diff.isGitRepository {
                    diffEmptyCard(
                        icon: .folderSearch,
                        title: "非 Git 工作区",
                        subtitle: "当前会话工作目录未初始化为 Git 仓库。"
                    )
                } else if diff.isEmpty {
                    diffEmptyCard(
                        icon: .circleCheck,
                        title: model.isLoadingCodingDiffSummary ? "正在读取工作区变更…" : "当前工作区无未提交变更",
                        subtitle: "有代码更改后，点击文件名即可按需展开只读变更详情。"
                    )
                } else {
                    LazyVStack(spacing: 10) {
                        ForEach(diff.files) { file in
                            expandableDiffFileCard(file)
                        }
                    }
                }
            }
            .padding(.top, 12)
            .padding(.horizontal, 16)
            .padding(.bottom, 28)
        }
        .refreshable {
            await model.refreshActiveCodingDiffSummary()
        }
    }

    private func expandableDiffFileCard(_ file: KotoIOSDiffFileRow) -> some View {
        let isExpanded = model.expandedDiffFilePaths.contains(file.path)
        let isLoading = model.loadingDiffFilePaths.contains(file.path)
        let patchResult = model.cachedDiffPatch(for: file)
        let fileError = model.diffFileErrorByPath[file.path]
        let patchTaskKey = DiffFilePatchTaskKey(
            sessionId: model.activeCodingSessionId,
            path: file.path,
            diffHash: model.effectiveDiffHash(for: file)
        )

        return VStack(alignment: .leading, spacing: 0) {
            Button {
                model.toggleDiffFileExpanded(file)
            } label: {
                HStack(spacing: 8) {
                    Text(file.statusBadge)
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(file.statusTint)
                        .frame(width: 20, height: 20)
                        .background(
                            RoundedRectangle(cornerRadius: 5, style: .continuous)
                                .fill(file.statusTint.opacity(0.14))
                        )

                    Text(file.path)
                        .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)

                    Spacer(minLength: 6)

                    HStack(spacing: 4) {
                        if file.additions > 0 {
                            Text("+\(file.additions)")
                                .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                        }
                        if file.deletions > 0 {
                            Text("-\(file.deletions)")
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        }
                    }
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))

                    KotoIcon(
                        isExpanded ? .chevronDown : .chevronRight,
                        size: 11,
                        color: KotoDesignTokens.Colors.textTertiary
                    )
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 11)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if isExpanded {
                if let id = model.activeCodingSessionId, model.isCodingDiffViewActive {
                    HStack {
                        if file.status != .deleted {
                            Button("查看完整文件") {
                                if let location = KotoSessionFileLocation(path: file.path) {
                                    diffFile = FileReference(sessionID: id, location: location)
                                }
                            }
                        }
                        Spacer()
                        Button("引用文件") {
                            if model.store.appendWorkspaceReference(path: file.path, sessionID: id) {
                                model.isCodingDiffViewActive = false
                            }
                        }
                    }.font(.subheadline).padding(.horizontal, 12).frame(minHeight: 44)
                }
                Divider()
                    .overlay(KotoDesignTokens.Colors.borderSubtle)

                Group {
                    if isLoading {
                        HStack(spacing: 8) {
                            ProgressView()
                                .controlSize(.small)
                            Text("正在加载变更补丁…")
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                    } else if let fileError {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(fileError)
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                            if model.isActiveCodingSessionWritable {
                                Button {
                                    model.loadDiffPatchIfNeeded(for: file, forceReload: true)
                                } label: {
                                    HStack(spacing: 5) {
                                        KotoIcon(.rotateCw, size: KotoDesignTokens.Icon.Size.xs)
                                        Text("重新加载变更")
                                    }
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.accentColor)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                    } else if let patchResult {
                        if patchResult.isBinary || file.isBinary {
                            Text("二进制文件，暂不支持文本 Diff 预览。")
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .padding(12)
                        } else if patchResult.patch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Text("该文件当前无文本差异。")
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .padding(12)
                        } else {
                            VStack(alignment: .leading, spacing: 6) {
                                if patchResult.truncated {
                                    Text("补丁体积较大，已按协议上限安全截断显示。")
                                        .font(.system(size: 11))
                                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                        .padding(.horizontal, 10)
                                        .padding(.top, 8)
                                }
                                KotoIOSReadOnlyDiffWebView(
                                    patch: patchResult.patch,
                                    path: patchResult.path ?? file.path,
                                    diffHash: patchResult.diffHash,
                                    onQuote: { selection in
                                        guard let id = patchTaskKey.sessionId, id == model.activeCodingSessionId,
                                              selection.path == file.path || selection.path == file.previousPath,
                                              model.store.appendDiffSelection(selection, sessionID: id) else { return }
                                        browserFile = nil
                                        fileReference = nil
                                        model.isCodingDiffViewActive = false
                                        model.showFeedback("已引用到输入框")
                                    },
                                    onRenderError: { msg in
                                        model.diffFileErrorByPath[file.path] = msg
                                    }
                                )
                                .padding(6)
                            }
                        }
                    } else {
                        Button {
                            model.loadDiffPatchIfNeeded(for: file, forceReload: true)
                        } label: {
                            HStack(spacing: 5) {
                                KotoIcon(.rotateCw, size: KotoDesignTokens.Icon.Size.xs)
                                Text("重新加载变更")
                            }
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                        }
                        .buttonStyle(.plain)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                    }
                }
                .task(id: patchTaskKey) {
                    if model.cachedDiffPatch(for: file) == nil && !model.loadingDiffFilePaths.contains(file.path) {
                        model.loadDiffPatchIfNeeded(for: file)
                    }
                }
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
        )
    }

    private func diffEmptyCard(icon: KotoIconName, title: String, subtitle: String) -> some View {
        VStack(spacing: 8) {
            KotoIcon(icon, size: KotoDesignTokens.Icon.Size.xl, color: KotoDesignTokens.Colors.textTertiary)
            Text(title)
                .font(.system(size: 14.5, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text(subtitle)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 36)
        .padding(.horizontal, 20)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
        )
    }

    // MARK: - Bottom Floating Liquid Glass Composer Inset

    private var bottomComposerInset: some View {
        VStack(spacing: 8) {
            if let request = model.activeCodingSessionDetail?.pendingRuntimeRequests.first(where: {
                $0.status == .pending && $0.questionGroup != nil
            }), let group = request.questionGroup {
                let key = QuestionKey(request)
                KotoIOSQuestionCard(
                    request: request, group: group,
                    state: Binding(
                        get: { model.questionCards[key] ?? QuestionCardState() },
                        set: { model.questionCards[key] = $0 }
                    ),
                    writable: model.isActiveCodingSessionWritable && model.store.isHubConnected
                        && model.activeCodingSessionDetail?.isStale == false,
                    submitting: model.inFlightRuntimeRequestIds.contains(request.requestId),
                    error: model.runtimeRequestErrorById[request.requestId]
                ) { decision, payload in
                    model.respondToRuntimeRequest(request, decision: decision,
                                                  selectedOptionId: nil, responsePayload: payload)
                }
                .id(key)
                .padding(.horizontal, 16)
            }
            if let session = model.activeCodingSession, session.status == .settled {
                HStack {
                    Text("此会话已标记为完成")
                    Spacer()
                    Button {
                        reopening = true
                        Task {
                            defer { reopening = false }
                            do {
                                try await model.store.reopenSession(sessionId: session.sessionId)
                            } catch {
                                guard model.activeCodingSessionId == session.sessionId else { return }
                                model.codingInlineErrorMessage = "无法重新打开会话，请稍后再试"
                            }
                        }
                    } label: {
                        KotoIconLabel("重新打开", icon: .undo2)
                    }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .background(KotoDesignTokens.Colors.surfaceElevated, in: Capsule())
                    .disabled(reopening || !model.isActiveCodingSessionWritable)
                }
                .padding(.horizontal, 16)
                .padding(.top, 30)
                .padding(.bottom, 6)
            } else {
                KotoIOSCodingFloatingComposer(model: model, skills: skillNames)
                    .padding(.horizontal, 19)
                    .padding(.bottom, 6)
            }
        }
        .padding(.top, 6)
    }
}

// Compare only fields used to build rows. Rate samples, quotas and other sessions
// change frequently, but do not change the conversation's ordered content.
private struct CodingHistoryInput: Equatable, Sendable {
    let detail: SessionDetailState
    let session: KotoCodingSession?
    let children: [KotoSubagentSummary]

    init(detail: SessionDetailState?, session: KotoCodingSession?, children: [KotoSubagentSummary]) {
        self.session = session
        self.children = children
        self.detail = SessionDetailState(
            sessionId: detail?.sessionId ?? session?.sessionId ?? "", epochId: detail?.epochId,
            activeTurn: detail?.activeTurn, transcript: detail?.transcript ?? [], activeDraft: detail?.activeDraft
        )
    }

    var needsBackgroundWork: Bool { detail.transcript.count > 64 }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.session?.status == rhs.session?.status && lhs.session?.activeTurnId == rhs.session?.activeTurnId &&
            lhs.children == rhs.children && lhs.detail == rhs.detail
    }
}

private struct CodingHistoryRows: Sendable {
    let sessionID: String
    let epoch: String?
    let firstUserID: String?
    let segments: [KotoADETimelineSegment]
    let ids: [String]
    let footers: [String: ReplyFooter]

    init(_ input: CodingHistoryInput) {
        sessionID = input.detail.sessionId
        epoch = input.detail.epochId
        let timeline = KotoTimelinePresentation.build(from: input.detail, session: input.session, subagents: input.children)
        firstUserID = timeline.entries.first {
            if case .userMessage = $0.kind { return true }
            return false
        }?.id
        segments = timeline.adeSegments
        ids = segments.map(\.id)
        footers = ReplyFooter.project(segments, activeID: input.detail.activeTurn?.turnId ?? input.session?.activeTurnId)
    }
}

@MainActor @Observable
private final class CodingHistoryProjection {
    // Lookups may occur more than once per frame. Only publishing a completed
    // background result invalidates the view, never a lookup or a cache hit.
    private var completed: CodingHistoryRows?
    @ObservationIgnored private var latest: CodingHistoryInput?
    @ObservationIgnored private var immediate: CodingHistoryRows?
    @ObservationIgnored private var worker: Task<Void, Never>?

    func output(for input: CodingHistoryInput) -> CodingHistoryRows? {
        if latest != input {
            latest = input
            if input.needsBackgroundWork {
                immediate = nil
                if worker == nil { start(input) }
            } else {
                worker?.cancel()
                worker = nil
                immediate = CodingHistoryRows(input)
            }
        }
        if let immediate { return immediate }
        guard completed?.sessionID == input.detail.sessionId, completed?.epoch == input.detail.epochId else { return nil }
        return completed
    }

    // A busy stream replaces the queued snapshot, not the work in progress.
    // Restarting on every delta could starve the initial render.
    private func start(_ input: CodingHistoryInput) {
        worker = Task { [weak self] in
            guard !Task.isCancelled else { return }
            let result = await Task.detached(priority: .userInitiated) { CodingHistoryRows(input) }.value
            guard let self, !Task.isCancelled, let latest else { return }
            worker = nil
            if latest.detail.sessionId == result.sessionID && latest.detail.epochId == result.epoch {
                completed = result
            }
            if latest != input { start(latest) }
        }
    }
}

private struct ProjectBubbleWidth: ViewModifier {
    @Environment(\.conversationBubbleWidth) private var width

    func body(content: Content) -> some View {
        content.frame(width: width, alignment: .trailing)
    }
}

private struct DiffFilePatchTaskKey: Hashable {
    let sessionId: String?
    let path: String
    let diffHash: String?
}

// MARK: - Floating Liquid Glass Composer for Coding Session

struct ComposerModelButton: View {
    let harness: KotoHarnessId
    let name: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                KotoHarnessBadge(harnessId: harness, iconSize: KotoDesignTokens.Icon.Size.base)
                Text(name ?? "选择模型")
                    .font(.footnote.weight(.medium))
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 128)
                    .fixedSize(horizontal: true, vertical: false)
                KotoIcon(.chevronDown, size: KotoDesignTokens.Icon.Size.xs)
            }
            .foregroundStyle(.primary)
            .frame(minHeight: 40)
            .padding(.horizontal, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("模型设置，" + (name ?? "选择模型"))
    }
}

private struct KotoIOSCodingFloatingComposer: View {
    @Bindable var model: KotoIOSModel
    let skills: Set<String>

    @State private var composing = false
    @State private var selection = ComposerSelection()

    var body: some View {
        let gate = model.activeCodingComposerGate
        let actionState = model.activeCodingActionButtonState

        VStack(alignment: .leading, spacing: 6) {
            PendingTexts(model: model, session: model.activeCodingSessionId, mind: false)
            ComposerUploadStatus(model: model, uploads: model.activeCodingUploads)
            if let turns = model.activeCodingSessionDetail?.queuedTurns, !turns.isEmpty {
                QueuedCodingMessages(model: model, turns: turns)
            }
            if let offlineNotice = gate.offlineNotice, gate.isReadOnly {
                HStack(spacing: 5) {
                    KotoIcon(.wifiOff, size: 11)
                    Text(offlineNotice)
                        .font(.system(size: 11, weight: .medium))
                        .lineLimit(1)
                }
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                .padding(.horizontal, 10)
            }

            KotoIOSComposerInput(
                model: model, destination: .coding, focus: $composing, selection: selection, skills: skills,
                placeholder: gate.isReadOnly ? gate.placeholder : "发送消息",
                readOnly: gate.isReadOnly
            ) {
                if case .send = actionState, composing && model.isActiveCodingTurnRunning {
                    smartActionButton(.interrupt(isEnabled: !model.isStoppingActiveCodingTurn && model.isActiveCodingSessionWritable))
                }
                smartActionButton(actionState)
            }
            .background { ConversationFlightLayer(flights: model.codingFlights) }
        }
        .overlay(alignment: .top) {
            if let session = model.activeCodingSession, !gate.isReadOnly {
                SessionCommandOverlay(model: model, machine: session.machineId, harness: session.harnessId,
                                      cwd: session.cwd, session: session, selection: selection)
                    .id(session.sessionId)
            }
        }
    }

    @ViewBuilder
    private func smartActionButton(_ state: KotoIOSCodingComposerActionButtonState) -> some View {
        switch state {
        case .interrupt(let isEnabled):
            Button {
                model.interruptActiveCodingTurn()
            } label: {
                KotoIOSComposerIcon(.stop)
            }
            .buttonStyle(.plain)
            .disabled(!isEnabled)
            .accessibilityLabel(state.accessibilityLabel)

        case .send(let mode, let isEnabled):
            if mode == .steer, let turn = model.activeCodingSessionDetail?.activeTurn?.turnId, !model.waitingForHub {
                Menu {
                    Button("立即引导") { model.sendCodingPrompt(delivery: .steer, expectedTurn: turn) }
                    Button("排队发送") { model.sendCodingPrompt(delivery: .queue) }
                } label: {
                    KotoIOSComposerIcon(.arrowUp)
                }
                .disabled(!isEnabled)
                .accessibilityLabel("选择发送方式")
            } else {
                Button {
                    model.sendCodingPrompt(delivery: mode == .queue ? .queue : .auto)
                } label: { KotoIOSComposerIcon(.arrowUp) }
                .buttonStyle(.plain)
                .disabled(!isEnabled)
                .accessibilityLabel(state.accessibilityLabel)
            }
        }
    }
}

func scaledImage(_ data: Data, maxPixel: Int) async -> CGImage? {
    guard !Task.isCancelled else { return nil }
    let bytes: Data
    if String(decoding: data.prefix(4096), as: UTF8.self).contains("<svg") {
        guard let png = try? await KotoReaderSVG.bitmap(data, maxPixel: maxPixel) else { return nil }
        bytes = png
    } else {
        bytes = data
    }
    return await Task.detached(priority: .utility) {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int, width > 0,
              let height = properties[kCGImagePropertyPixelHeight] as? Int, height > 0,
              width <= 100_000_000 / height else { return nil as CGImage? }
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                       kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceThumbnailMaxPixelSize: maxPixel,
                       kCGImageSourceShouldCacheImmediately: true] as CFDictionary
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
    }.value
}

struct LocalImagePreview: View {
    let file: URL
    @State private var preview: CGImage?
    var body: some View {
        Color.clear.frame(width: 30, height: 30).overlay {
            if let preview { Image(decorative: preview, scale: 1).resizable().scaledToFit() }
        }.task(id: file) {
            preview = await Self.thumbnail(file)
        }
    }

    static func thumbnail(_ url: URL) async -> CGImage? {
        await Task.detached(priority: .utility) {
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil as CGImage? }
            let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                           kCGImageSourceCreateThumbnailWithTransform: true,
                           kCGImageSourceThumbnailMaxPixelSize: 90] as CFDictionary
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
        }.value
    }
}

private struct CodingImagePreview: View {
    let attachment: KotoAttachmentMetadata
    let store: KotoStore
    let target: KotoAttachmentTarget
    @State private var preview: CGImage?
    @State private var original: CGImage?
    @State private var unavailable = false
    @State private var expired = false
    @State private var retry = 0

    var body: some View {
        VStack {
            if attachment.isExpired || expired {
                Text("图片已过期")
            } else {
                if let image = original ?? preview {
                    ReaderPhotoScroll(image: image, title: attachment.filename)
                        .accessibilityLabel(attachment.filename)
                }
                if unavailable {
                    Text("图片暂不可用")
                    Button("重试") { unavailable = false; retry += 1 }
                } else if original == nil {
                    ProgressView("正在加载原图")
                }
            }
        }
        .task {
            guard !attachment.isExpired, attachment.thumbnailId != nil else { return }
            preview = await load(thumbnail: true)
        }
        .task(id: retry) {
            guard !attachment.isExpired else { return }
            original = await load(thumbnail: false)
            unavailable = original == nil
        }
    }

    private func load(thumbnail: Bool) async -> CGImage? {
        guard thumbnail || attachment.sizeBytes <= 64 * 1024 * 1024 else { return nil }
        let result = try? await store.fetchAttachmentData(for: attachment, target: target, thumbnail: thumbnail)
        if !thumbnail && result?.isExpired == true { expired = true }
        guard !Task.isCancelled, case .available(let data, _) = result, !Task.isCancelled else { return nil }
        return await scaledImage(data, maxPixel: thumbnail ? 480 : 3072)
    }
}

struct ComposerUploadStatus: View {
    let model: KotoIOSModel
    let uploads: [KotoIOSModel.PendingUpload]

    var body: some View {
        let failures = uploads.filter { $0.failed && $0.staged }
        if failures.count == 1, let failed = failures.first {
            Button("重试") { model.retryUpload(failed.id) }
                .font(.footnote)
                .accessibilityLabel("重试上传" + failed.filename)
        } else if failures.count > 1 {
            Menu("重试") {
                ForEach(failures) { upload in
                    Button(upload.filename) { model.retryUpload(upload.id) }
                }
            }
            .font(.footnote)
        }
    }
}

private struct ChildTarget: Hashable {
    let machine: String
    let session: String
}

struct ChildBranch {
    let direct: [KotoSubagentSummary]
    var running: Int { direct.filter { $0.status == "running" }.count }

    init(parent: KotoSubagentSummary, summaries: [KotoSubagentSummary]) {
        direct = summaries.filter {
            $0.sessionId == parent.sessionId && $0.parentThreadId == parent.id && $0.id != parent.id
        }
    }
}

// The reader renders each side of a native card separately. Only the final
// segment owns the footer, even when earlier segments are outside the viewport.
struct ReplyFooter: Hashable {
    let markdown: String
    var date: Date?

    @MainActor var view: some View {
        KotoADEFooterView(copyableMarkdown: markdown, completedAt: date, workDurationMs: nil,
                          isLatestCompletedTurn: false, isTurnHovered: false)
    }

    static func project(_ segments: [KotoADETimelineSegment], activeID: String?) -> [String: Self] {
        var groups: [String: [KotoADETimelineSegment]] = [:]
        var fallback = ""
        for segment in segments {
            switch segment {
            case .userMessage: fallback = segment.id
            case .assistantTurn(let turn):
                groups[turn.turnId ?? fallback, default: []].append(segment)
            case .subagent(let child):
                groups[child.turnId, default: []].append(segment)
            default: break
            }
        }
        var result: [String: Self] = [:]
        for (id, parts) in groups where parts.count > 1 || id == activeID {
            var prose: [String] = []
            var date: Date?
            var running = id == activeID
            for part in parts {
                guard case .assistantTurn(let turn) = part else { continue }
                result[part.id] = Self(markdown: "")
                running = running || turn.isRunning
                date = turn.completedAt ?? date
                for item in turn.workGroup?.items ?? turn.unwrappedWorkItems {
                    if case .intermediateMarkdown(_, let text) = item { prose.append(text) }
                }
                prose += turn.markdownSegments
            }
            if !running, let last = parts.last, !prose.isEmpty {
                result[last.id] = Self(markdown: prose.joined(separator: "\n\n"), date: date)
            }
        }
        return result
    }
}

private struct ChildCard: View {
    let summary: KotoSubagentSummary
    @Binding var summaries: [KotoSubagentSummary]
    let transition: Namespace.ID
    let open: (KotoSubagentSummary) -> Void
    @State private var expanded = false

    var body: some View {
        let branch = ChildBranch(parent: summary, summaries: summaries)
        let count = max(branch.direct.count, summary.childCount ?? 0)
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            link(summary)
            if count > 0 {
                Divider()
                Button {
                    expanded.toggle()
                } label: {
                    HStack {
                        Text("含 \(count) 个子会话")
                        if branch.running > 0 { Text("\(branch.running) 个运行中") }
                        Spacer(minLength: 0)
                        KotoIcon(.chevronRight, size: 13)
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                            .accessibilityHidden(true)
                    }
                    .monospacedDigit()
                    .font(.footnote)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityValue(expanded ? "已展开" : "已收起")
                .accessibilityHint(expanded ? "收起子会话" : "展开子会话")
                if expanded {
                    VStack(spacing: 0) {
                        ForEach(branch.direct) { child in
                            Divider()
                            link(child)
                        }
                        if count > branch.direct.count {
                            Text("部分子会话暂无记录").font(.footnote).foregroundStyle(.secondary)
                                .frame(minHeight: 44)
                        }
                    }
                    .padding(.leading, 12)
                }
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .background(KotoDesignTokens.Colors.surfaceElevated, in: shape)
        .overlay(shape.strokeBorder(summary.status == "running" ? KotoDesignTokens.accentColor :
            KotoDesignTokens.Colors.borderSubtle, lineWidth: KotoDesignTokens.hairlineWidth))
    }

    private func link(_ child: KotoSubagentSummary) -> some View {
        Button { open(child) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    ViewThatFits(in: .horizontal) {
                        HStack {
                            Text(child.title).fontWeight(.medium)
                            Spacer()
                            ChildStatus(summary: child)
                        }.fixedSize(horizontal: true, vertical: false)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(child.title).fontWeight(.medium)
                            ChildStatus(summary: child)
                        }
                    }
                    if let preview = child.preview, !preview.isEmpty {
                        Text(preview).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
                KotoIcon(.chevronRight, size: 13).accessibilityHidden(true)
            }
            .font(.subheadline)
            .padding(.vertical, 10)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .modifier(ConversationZoomSource(id: child.id, namespace: transition))
        .accessibilityHint("查看子会话详情")
    }
}

private struct ChildStatus: View {
    let summary: KotoSubagentSummary
    private var label: String {
        switch summary.status {
        case "running": "运行中"
        case "completed": "已完成"
        case "failed": "失败"
        case "interrupted": "已中断"
        default: "状态未知"
        }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: summary.endedAt == nil ? 1 : 3600)) { context in
            let start = KotoADETimestampFormatter.parseISO8601(summary.startedAt)
            let end = summary.endedAt.flatMap { KotoADETimestampFormatter.parseISO8601($0) } ?? context.date
            let duration = KotoADEDurationFormatter.formatNarrow(durationMs: start.map { end.timeIntervalSince($0) * 1000 })
            Text([label, duration].compactMap { $0 }.joined(separator: " · "))
                .font(.caption.monospacedDigit())
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
    }
}

enum ChildEntry: Identifiable, Equatable {
    case message(ReaderRow)
    case child(KotoSubagentSummary, footer: String = "")

    var webRow: ReaderRow? {
        if case .message(let row) = self { return row }
        return nil
    }

    var id: String {
        switch self {
        case .message(let row): row.id
        case .child(let child, _): "child:" + child.id
        }
    }

    // A launch interrupts the current reply. Keep adjacent steps together so
    // the same WebKit work group can stream, collapse and expand as in chat.
    static func timeline(description: String?, items: [KotoSubagentItem], running: Bool,
                         children: [KotoSubagentSummary]) -> [Self] {
        var result = [Self]()
        var work = [ReaderRow.Item]()
        var seen = Set<String>()
        let prose = items.filter { $0.kind == "text" }.map(\.text).joined(separator: "\n\n")
        func flush(live: Bool) {
            guard let first = work.first else { return }
            result.append(.message(ReaderRow(id: "body:" + first.id, mode: .coding, items: work, running: live,
                                               footerMarkdown: "")))
            work = []
        }
        if let description, !description.isEmpty {
            result.append(.message(ReaderRow(id: "task", mode: .coding, text: description, user: true)))
        }
        for item in items {
            switch item.kind {
            case "child":
                guard let child = children.first(where: { $0.id == item.threadId }),
                      seen.insert(child.id).inserted else { continue }
                flush(live: false)
                result.append(.child(child))
            case "thinking":
                work.append(.init(id: item.id, kind: .thinking, text: item.text))
            case "tool", "diff":
                let tool: KotoToolCallSummary
                if let page = item.publishedPage {
                    var fields: [String: KotoJSONValue] = ["snapshotId": .string(page.snapshotId), "title": .string(page.title)]
                    if let height = page.height { fields["height"] = .int(height) }
                    tool = .init(toolCallId: "html:" + page.snapshotId, title: page.title, kind: "html_render",
                                 status: .completed, rawOutput: .object(fields))
                } else {
                    tool = .init(toolCallId: item.id, title: item.title ?? (item.kind == "diff" ? "文件变更" : "工具调用"),
                                 status: .completed, rawOutput: .object(["output": .string(item.text)]))
                }
                work.append(.init(id: item.id, kind: .tool, tool: tool))
            default:
                work.append(.init(id: item.id, kind: .markdown, text: item.text))
            }
        }
        flush(live: running)
        // A partial recording may lack the launch event.
        for child in children where seen.insert(child.id).inserted { result.append(.child(child)) }
        if !running, !prose.isEmpty, let last = result.popLast() {
            switch last {
            case .message(var row):
                row.footerMarkdown = prose
                result.append(.message(row))
            case .child(let child, _):
                result.append(.child(child, footer: prose))
            }
        }
        return result
    }
}

// Scoped to a single machine/session by the presenting view. A new selection
// invalidates earlier requests even on an A → B → A round trip.
@MainActor @Observable
final class ChildSessionCache {
    private var details: [String: KotoSubagentDetail] = [:]
    @ObservationIgnored private var bookmarks: [String: ConversationReadingState] = [:]
    @ObservationIgnored private var recent: [String] = []

    func reading(for target: KotoSubagentSummary) -> ConversationReadingState {
        if let saved = bookmarks[target.id] { return saved }
        let state = ConversationReadingState()
        bookmarks[target.id] = state
        return state
    }

    private var active: (id: String, session: String, generation: UUID)?

    func select(_ target: KotoSubagentSummary, ancestors: [KotoSubagentSummary] = []) -> UUID {
        let generation = UUID()
        active = (target.id, target.sessionId, generation)
        recent.removeAll { $0 == target.id }
        recent.append(target.id)
        // A deep stack must keep its ancestors available for interactive back navigation.
        let path = Set(ancestors.map(\.id) + [target.id])
        while recent.count > 8, let index = recent.firstIndex(where: { !path.contains($0) }) {
            let evicted = recent.remove(at: index)
            details[evicted] = nil
            bookmarks[evicted] = nil
        }
        return generation
    }

    func pause() { active = nil }

    func detail(for target: KotoSubagentSummary) -> KotoSubagentDetail? {
        details[target.id]
    }

    func accept(_ detail: KotoSubagentDetail, for generation: UUID) -> Bool {
        guard let active, active.generation == generation, active.id == detail.summary.id,
              active.session == detail.summary.sessionId else { return false }
        if details[active.id] != detail { details[active.id] = detail }
        return true
    }
}

private struct ChildPreviewDetent: CustomPresentationDetent {
    static func height(in context: Context) -> CGFloat? { context.maxDetentValue / 2 }
}

private struct ChildSheet: View {
    let availableHeight: CGFloat
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    let store: KotoStore
    let session: KotoCodingSession
    let root: KotoSubagentSummary
    @Binding var summaries: [KotoSubagentSummary]
    let cache: ChildSessionCache
    let covered: Bool
    let navigate: (KotoSessionFileLocation) -> Void
    @Namespace private var nestedTransition
    @State private var contentHeight: CGFloat = 0
    @State private var expanded = false
    @State private var path: [KotoSubagentSummary] = []
    @State private var failed = false
    @State private var syncing = true
    @State private var retry = 0

    private var selected: KotoSubagentSummary { path.last ?? root }
    private var online: Bool {
        store.isHubConnected && store.machinesById[session.machineId]?.status == .online
    }

    var body: some View {
        let compact = PresentationDetent.custom(ChildPreviewDetent.self)
        let preview = contentHeight > 0 ? PresentationDetent.height(contentHeight + 72) : compact
        let small = contentHeight > 0 && contentHeight + 72 < availableHeight / 2 ? preview : compact
        NavigationStack(path: $path) {
            page(root)
                .navigationDestination(for: KotoSubagentSummary.self) { child in
                    page(child).navigationTransition(.zoom(sourceID: child.id, in: nestedTransition))
                }
        }
        .presentationDetents([small, .large], selection: Binding(
            get: { expanded ? .large : small },
            set: { expanded = $0 == .large }
        ))
        .presentationDragIndicator(.visible)
        .presentationContentInteraction(.resizes)
        .task(id: [selected.id, String(retry), String(scenePhase == .active), String(online), String(covered)]) {
            let target = selected
            let generation = cache.select(target, ancestors: Array(([root] + path).dropLast()))
            guard scenePhase == .active, online, !covered else { cache.pause(); return }
            syncing = true
            failed = false
            while !Task.isCancelled {
                do {
                    let previous = cache.detail(for: target) ?? .init(summary: target)
                    let detail = try await store.subagentDetail(in: session, previous: previous)
                    guard !Task.isCancelled, target.id == selected.id,
                          cache.accept(detail, for: generation) else { return }
                    syncing = false
                    failed = false
                } catch {
                    guard !Task.isCancelled, target.id == selected.id else { return }
                    failed = true
                    syncing = false
                }
                try? await Task.sleep(for: .milliseconds(failed ? 3000 : 400))
            }
        }
    }

    private func page(_ child: KotoSubagentSummary) -> some View {
        let detail = cache.detail(for: child)
        let summary = detail?.summary ?? summaries.first(where: { $0.id == child.id }) ?? child
        let branch = ChildBranch(parent: summary, summaries: summaries)
        let entries = ChildEntry.timeline(description: detail?.description, items: detail?.items ?? [],
                                          running: summary.status == "running", children: branch.direct)
        return ChildTranscript(session: session, store: store, entries: entries, summaries: $summaries,
                               reading: cache.reading(for: child),
                               header: AnyView(VStack(alignment: .leading, spacing: 8) {
            ChildStatus(summary: summary)
            if !online {
                Text("设备已离线").foregroundStyle(.secondary)
            } else if failed {
                Button("重试") { retry += 1 }.frame(minHeight: 44)
            } else if syncing {
                ChildSyncStatus().id(child.id)
            }
            if detail?.gap == true {
                Text("部分执行记录缺失")
            } else if detail?.partial == true, summary.status == "completed", detail?.items.isEmpty == false {
                Text("部分历史记录不可用").font(.caption).foregroundStyle(.tertiary)
            } else if detail?.partial == true, summary.status != "running" {
                Text("执行记录不完整").foregroundStyle(.secondary)
            } else if online, !failed, detail?.items.isEmpty == true {
                Text(summary.status == "running" ? "正在处理…" : "暂无执行记录").foregroundStyle(.secondary)
            }
        }), onHeight: { height in
            guard selected.id == child.id, height > 0, height != contentHeight else { return }
            contentHeight = height
        }, transition: nestedTransition) { nested in
            guard selected.id == child.id, root.id != nested.id,
                  !path.contains(where: { $0.id == nested.id }) else { return }
            path.append(nested)
        }
        .id(child.id)
        .environment(\.openURL, OpenURLAction { url in
            guard url.scheme == KotoSessionFileLocation.previewURLScheme else { return .systemAction }
            guard let location = KotoSessionFileLocation(readerLink: url.absoluteString, cwd: session.cwd) else { return .discarded }
            navigate(location)
            return .handled
        })
        .navigationTitle(summary.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { dismiss() } label: { KotoIcon(.x, size: 18, label: "关闭") }
                    .buttonBorderShape(.circle)
            }
        }
    }
}

private struct ChildTranscript: View {
    let session: KotoCodingSession
    let store: KotoStore
    let entries: [ChildEntry]
    @Binding var summaries: [KotoSubagentSummary]
    let reading: ConversationReadingState
    let header: AnyView
    let onHeight: (CGFloat) -> Void
    let transition: Namespace.ID
    let open: (KotoSubagentSummary) -> Void
    @State private var controls = ConversationScrollControls()
    @State private var bottomToken = 0

    var body: some View {
        GeometryReader { box in
            ConversationTimeline(
                insets: box.safeAreaInsets, horizontalInset: 16, spacing: KotoDesignTokens.ADE.rowGap,
                entries: entries, bottomToken: bottomToken, controls: controls,
                header: header, footer: AnyView(EmptyView()), reading: reading, onContentHeight: onHeight, cwd: session.cwd,
                media: .init(store: store, sessionID: session.sessionId),
                webRow: { $0.webRow },
                row: { index, _ in
                    guard case .child(let nested, let markdown) = entries[index] else { return AnyView(EmptyView()) }
                    return AnyView(VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                        ChildCard(summary: nested, summaries: $summaries, transition: transition, open: open)
                        if !markdown.isEmpty { ReplyFooter(markdown: markdown).view }
                    })
                }
            )
            .ignoresSafeArea()
        }
        .overlay(alignment: .bottomTrailing) {
            ConversationBottomButton(controls: controls) { bottomToken += 1 }
        }
    }
}

private struct ChildSyncStatus: View {
    @State private var visible = false
    var body: some View {
        VStack {
            if visible { ProgressView("正在同步") }
        }
        .task {
            try? await Task.sleep(for: .milliseconds(200))
            if !Task.isCancelled { visible = true }
        }
    }
}

private struct CodingEdgeBackground: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    let edge: VerticalEdge

    var body: some View {
        let canvas = KotoDesignTokens.Colors.canvasBackground
        if reduceTransparency {
            canvas
        } else {
            LinearGradient(
                stops: [
                    .init(color: canvas.opacity(0), location: 0),
                    .init(color: canvas.opacity(edge == .top ? 0.68 : 0.82), location: 0.32),
                    .init(color: canvas.opacity(0.98), location: 1)
                ],
                startPoint: edge == .top ? .bottom : .top,
                endPoint: edge == .top ? .top : .bottom
            )
        }
    }
}
