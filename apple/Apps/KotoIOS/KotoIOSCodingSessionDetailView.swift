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

    private var canCheckNewCreationOutcome: Bool {
        guard model.store.isHubConnected, let machine = model.newDraft.target?.machine else { return false }
        return model.store.machinesById[machine]?.status == .online && !model.isReconcilingNewCreation
    }

    private var readTarget: VisibleReadTarget? {
        guard scenePhase == .active, !isNewSessionMode, !model.isCodingDiffViewActive, model.selectedTab == .sessions,
              !model.isSessionSettingsSheetPresented, !model.isApprovalSheetPresented,
              !model.isHandoffSheetPresented, fileReference == nil,
              let id = model.activeCodingSessionId else { return nil }
        return model.store.visibleReadTarget(id)
    }

    @State private var children: [KotoSubagentSummary] = []
    @State private var selectedChild: KotoSubagentSummary?
    @State private var childCache: [String: KotoSubagentDetail] = [:]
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
            childCache = [:]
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

    @State private var history = KotoIOSMessageHistory()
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
    @State private var fileReference: FileReference?
    @State private var developmentPage: DevelopmentPage?
    @State private var childFile: FileReference?
    @State private var confirmReturnUnknownEntryId: String?
    @State private var newCreationSentISO = ISO8601DateFormatter().string(from: Date())

    private struct CodingRowContext: Hashable {
        let skills: Set<String>
        let workingContext: KotoCodingWorkingStateContext
        let reconcilingEntryIds: Set<String>
        let isWritable: Bool
        let isNewSessionMode: Bool
        let canRetryNewCreation: Bool
        let canCheckNewCreationOutcome: Bool
        let isReconcilingNewCreation: Bool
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

    var body: some View {
        ZStack(alignment: .top) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            if model.isCodingDiffViewActive {
                simplifiedReadOnlyDiffView
            } else {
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
        .sheet(item: $selectedChild) { child in
            if let session = model.activeCodingSession, childOwner == childTarget, session.sessionId == child.sessionId {
                ChildSheet(store: model.store, session: session, root: child, summaries: children, cache: $childCache) { location in
                    childFile = FileReference(sessionID: session.sessionId, location: location)
                }
                .fullScreenCover(item: fileSelection($childFile, html: true)) { htmlFile($0) }
                .sheet(item: fileSelection($childFile, html: false)) { filePreview($0, selection: $childFile) }
            }
        }
        .fullScreenCover(item: $developmentPage) { DevServicePreview(page: $0) }
        .fullScreenCover(item: fileSelection($fileReference, html: true)) { htmlFile($0) }
        .sheet(item: fileSelection($fileReference, html: false)) { reference in
            filePreview(reference, selection: $fileReference)
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if isNewSessionMode {
                    NewCodingHeaderTitle(model: model)
                } else {
                    sessionTitle
                }
            }
            .sharedBackgroundVisibility(.hidden)
            ToolbarItem(placement: .topBarTrailing) {
                if !isNewSessionMode {
                    diffToggle
                }
            }
            .sharedBackgroundVisibility(.hidden)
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
            if isNewSessionMode || !model.isCodingDiffViewActive {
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
                    model.returnPendingCreationToDraft()
                } else {
                    model.editFailedCodingUserMessage(entryId: entryId)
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
                                        Text(String(number)).foregroundStyle(KotoDesignTokens.Colors.textTertiary)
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
            Text(titleText)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
            Text(model.activeCodingSubtitle)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 44)
        .kotoFloatingControlGlass(interactive: false)
    }

    private var diffToggle: some View {
        let diffFileCount = model.activeCodingDiffPresentation.files.count
        return Button {
            model.toggleCodingDiffView()
        } label: {
            KotoIcon(
                model.isCodingDiffViewActive ? .messages : .diff,
                size: 23,
                color: model.isCodingDiffViewActive ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textPrimary
            )
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .kotoFloatingOrbGlass()
        .overlay(alignment: .topTrailing) {
            if !model.isCodingDiffViewActive && diffFileCount > 0 {
                Text(diffFileCount > 99 ? "99+" : "\(diffFileCount)")
                    .font(.system(size: 10, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                    .padding(.horizontal, 4)
                    .frame(minWidth: 16, minHeight: 16)
                    .background(KotoDesignTokens.accentColor, in: Capsule())
                    .offset(x: 3, y: -2)
                    .allowsHitTesting(false)
            }
        }
        .accessibilityLabel(model.isCodingDiffViewActive ? "返回会话" : "查看变更")
    }

    // MARK: - Session Timeline (Solid Opaque Content Surface)

    private var sessionTimelineView: some View {
        let session = isNewSessionMode ? nil : model.activeCodingSession
        let timeline = isNewSessionMode
            ? KotoTimelinePresentation.build(from: nil, session: nil)
            : model.activeCodingTimeline
        let isMindOrigin = (session?.origin == .mind)
        let firstUserEntryId: String? = timeline.items.first(where: { item in
            if case .entry(let entry) = item, case .userMessage = entry.kind {
                return true
            }
            return false
        })?.id

        let newProjection = isNewSessionMode
            ? NewCodingTimelineProjection.build(model: model, sentTimestampISO: newCreationSentISO)
            : nil
        let all = newProjection?.segments ?? (children.isEmpty || childOwner != childTarget ? timeline.adeSegments :
            KotoADETimelineBuilder.build(entries: timeline.entries, activeStream: timeline.activeStream,
                turns: [model.activeCodingSessionDetail?.activeTurn].compactMap { $0 }, subagents: children))
        let ids = all.map(\.id)
        let sessionID = model.activeCodingSessionId
        let start = isNewSessionMode ? 0 : history.start(in: ids, session: sessionID)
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
                    pendingRuntimeRequests: timeline.pendingRuntimeRequests
                )
                workingContextByTurnId[turn.id] = ctx
                activeWorkingContext = ctx
            }
        }
        let rowContext = CodingRowContext(
            skills: skillNames,
            workingContext: activeWorkingContext,
            reconcilingEntryIds: model.reconcilingCodingEntryIds,
            isWritable: model.isActiveCodingSessionWritable,
            isNewSessionMode: isNewSessionMode,
            canRetryNewCreation: model.newDraft.canSend(using: model.store),
            canCheckNewCreationOutcome: canCheckNewCreationOutcome,
            isReconcilingNewCreation: model.isReconcilingNewCreation
        )
        return GeometryReader { geometry in
            ConversationTimeline(
                insets: geometry.safeAreaInsets, horizontalInset: 16, spacing: KotoDesignTokens.ADE.rowGap,
                entries: segments, bottomToken: scrollToBottomToken, controls: scrollControls,
                localSendID: model.lastCodingSendID, flights: model.codingFlights,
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
                                history.update(ids, session: sessionID, earlier: true)
                            }
                            .font(.subheadline)
                            .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        if let error = model.codingInlineErrorMessage, !error.isEmpty { inlineErrorCard(error) }
                        if let session, let sourceID = session.handoffFromSessionId {
                            handoffLineageBanner(session: session, sourceSessionId: sourceID)
                        }
                        if segments.isEmpty && timeline.pendingRuntimeRequests.isEmpty {
                            emptySessionTimelinePlaceholder(session: session)
                        }
                    }
                }),
                footer: AnyView(VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                    ForEach(timeline.pendingRuntimeRequests.filter { $0.questionGroup == nil }, id: \.requestId) { request in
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
                hasNativeFooter: { segment in
                    guard case .userMessage(let entry) = segment,
                          case .userMessage(_, _, _, let delivery, _) = entry.kind else { return false }
                    if case .failed = delivery { return true }
                    return isMindOrigin && entry.id == firstUserEntryId
                },
                webRow: { segment in
                    switch segment {
                    case .assistantTurn(let turn):
                        var row = ReaderRow.coding(turn)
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
                            skills: skillNames.sorted(), attachments: files.map {
                                .init(id: $0.attachmentId, name: $0.filename, kind: $0.kind == .image ? "image" : "file")
                            })
                    default: return nil
                    }
                },
                row: { index, cache in
                    let segment = segments[index]
                    return AnyView(adeSegmentRow(
                        segment, markdownCache: cache,
                        annotateAsMindDispatched: isMindOrigin && segment.id == firstUserEntryId,
                        sourceMindSessionId: session?.sourceMindSessionId
                    ))
                }
            )
            .id(timelineIdentity)
            .onChange(of: ids, initial: true) { _, ids in
                if !isNewSessionMode {
                    history.update(ids, session: sessionID)
                }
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
        annotateAsMindDispatched: Bool,
        sourceMindSessionId: String?
    ) -> some View {
        switch segment {
        case .subagent(let child):
            ChildCard(summary: child) { selectedChild = child }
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
                case .failed(let error):
                    if isNewSessionMode {
                        KotoIOSCodingDeliveryFooter(
                            mode: error.isUnknownSendOutcome ? .unknown(message: error.message) : .failed(message: error.message),
                            canRetry: model.newDraft.canSend(using: model.store),
                            canCheckOutcome: canCheckNewCreationOutcome,
                            isReconciling: model.isReconcilingNewCreation,
                            onRetry: { model.sendFirstMessage() },
                            onEditFailed: { model.editFailedNewCreation() },
                            onCheckOutcome: { model.checkPendingCreationResult() },
                            onRequestReturnUnknown: { confirmReturnUnknownEntryId = entryId }
                        )
                    } else {
                        let isReconciling = model.reconcilingCodingEntryIds.contains(entryId)
                        KotoIOSCodingDeliveryFooter(
                            mode: error.isUnknownSendOutcome ? .unknown(message: error.message) : .failed(message: error.message),
                            canRetry: model.isActiveCodingSessionWritable,
                            canCheckOutcome: model.isActiveCodingSessionWritable && !isReconciling,
                            isReconciling: isReconciling,
                            onRetry: { model.retryFailedCodingUserMessage(entryId: entryId) },
                            onEditFailed: { model.editFailedCodingUserMessage(entryId: entryId) },
                            onCheckOutcome: { model.reconcileUnknownCodingUserMessage(entryId: entryId) },
                            onRequestReturnUnknown: { confirmReturnUnknownEntryId = entryId }
                        )
                    }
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

private struct KotoIOSCodingFloatingComposer: View {
    @Bindable var model: KotoIOSModel
    let skills: Set<String>

    @State private var composing = false
    @State private var selection = ComposerSelection()

    var body: some View {
        let gate = model.activeCodingComposerGate
        let actionState = model.activeCodingActionButtonState
        let pendingAttachments = model.activeCodingPendingAttachments

        VStack(alignment: .leading, spacing: 6) {
            PendingTexts(model: model, session: model.activeCodingSessionId, mind: false)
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

            VStack(alignment: .leading, spacing: 8) {

                HStack(alignment: .bottom, spacing: 2) {
                    KotoIOSComposerInput(
                        model: model, destination: .coding, focus: $composing, selection: selection, skills: skills,
                        placeholder: gate.isReadOnly ? gate.placeholder : "发送消息",
                        readOnly: gate.isReadOnly
                    )

                    // Smart Send / Interrupt button
                    if case .interrupt = actionState {
                        smartActionButton(actionState)
                    } else if !model.activeCodingDraftText.isEmpty || !pendingAttachments.isEmpty || !model.activeCodingUploads.isEmpty {
                        smartActionButton(actionState)
                    } else {
                        Button { selection.startFileSearch() } label: {
                            KotoIOSComposerIcon(.atSign)
                        }
                        .accessibilityLabel("添加引用")
                        .disabled(gate.isReadOnly)
                    }
                }
            }
            .padding(3)
            .kotoFloatingComposerGlass(cornerRadius: 23)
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

        case .send(_, let isEnabled):
            Button {
                model.sendCodingPrompt()
            } label: {
                KotoIOSComposerIcon(.arrowUp)
            }
            .buttonStyle(.plain)
            .disabled(!isEnabled)
            .accessibilityLabel(state.accessibilityLabel)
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

private struct ChildCard: View {
    let summary: KotoSubagentSummary
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(summary.title).lineLimit(1)
                Spacer()
                ChildStatus(summary: summary)
                KotoIcon(.chevronRight, size: 13)
            }
            .font(.subheadline)
            .padding(12)
            .overlay(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle))
        }
        .buttonStyle(.plain)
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

private struct ChildScrollFollow: ViewModifier {
    @State private var position = ScrollPosition(edge: .bottom)

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { previous, next in
                guard next.contentSize.height > previous.contentSize.height,
                      previous.visibleRect.maxY >= previous.contentSize.height - 12 else { return }
                position.scrollTo(edge: .bottom)
            }
    }
}

private struct ChildSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    let store: KotoStore
    let session: KotoCodingSession
    let root: KotoSubagentSummary
    let summaries: [KotoSubagentSummary]
    @Binding var cache: [String: KotoSubagentDetail]
    let navigate: (KotoSessionFileLocation) -> Void
    @State private var path: [KotoSubagentSummary] = []
    @State private var failed = false
    @State private var syncing = true
    @State private var retry = 0

    @State private var developmentPage: DevelopmentPage?
    private var selected: KotoSubagentSummary { path.last ?? root }
    private var online: Bool {
        store.isHubConnected && store.machinesById[session.machineId]?.status == .online
    }

    var body: some View {
        NavigationStack(path: $path) {
            page(root)
                .navigationDestination(for: KotoSubagentSummary.self) { child in page(child) }
        }
        .fullScreenCover(item: $developmentPage) { DevServicePreview(page: $0) }
        .task(id: [selected.id, String(retry), String(scenePhase == .active), String(online)]) {
            guard scenePhase == .active, online else { return }
            let target = selected
            syncing = true
            failed = false
            while !Task.isCancelled {
                do {
                    let previous = cache[target.id] ?? .init(summary: target)
                    let detail = try await store.subagentDetail(in: session, previous: previous)
                    guard !Task.isCancelled, target.id == selected.id else { return }
                    if cache.count >= 8, cache[target.id] == nil, let key = cache.keys.first {
                        cache.removeValue(forKey: key)
                    }
                    if cache[target.id] != detail { cache[target.id] = detail }
                    syncing = false
                    failed = false
                } catch {
                    guard !Task.isCancelled else { return }
                    failed = true
                    syncing = false
                }
                try? await Task.sleep(for: .milliseconds(failed ? 3000 : 400))
            }
        }
    }

    @ViewBuilder
    private func childText(_ text: String) -> some View {
        if text.contains("![") || text.contains("```") || text.contains("~~~") {
            ChildReader(text: text, session: session, store: store, running: selected.status == "running", navigate: navigate)
        } else {
            KotoStreamingMarkdownView(markdown: text, isStreaming: selected.status == "running", sessionCwd: session.cwd)
                .environment(\.openURL, OpenURLAction { url in
                    if KotoDevService.isLoopback(url) {
                        developmentPage = DevelopmentPage(url, owner: .init(store: store, sessionID: session.sessionId))
                        return .handled
                    }
                    if ["https", "http", "koto"].contains(url.scheme?.lowercased() ?? "") { return .systemAction }
                    guard let target = KotoSessionFileLocation(readerLink: url.absoluteString, cwd: session.cwd) else { return .discarded }
                    navigate(target)
                    return .handled
                })
        }
    }

    private func page(_ child: KotoSubagentSummary) -> some View {
        let detail = cache[child.id]
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                ChildStatus(summary: detail?.summary ?? child)
                if let description = detail?.description { Text(description).font(.headline) }
                if !online {
                    Text("设备已离线").foregroundStyle(.secondary)
                } else if failed {
                    Button("暂时无法同步，点此重试") { retry += 1 }
                } else if syncing {
                    ChildSyncStatus().id(child.id)
                }
                if detail?.partial == true {
                    Text("智能体只提供了部分执行记录。").foregroundStyle(.secondary)
                }
                ForEach(detail?.items ?? []) { item in
                    if item.kind == "child" {
                        if let nested = summaries.first(where: { $0.threadId == item.threadId && $0.parentThreadId == child.id }) {
                            ChildCard(summary: nested) { path.append(nested) }
                        }
                    } else if let reference = item.publishedPage {
                        HTMLPanel(source: .snapshot(.init(store: store, sessionID: child.sessionId),
                                                    reference, assistant: false), inline: true)
                            .id(reference.snapshotId)
                    } else if item.kind == "tool" || item.kind == "diff" {
                        DisclosureGroup(item.title ?? (item.kind == "diff" ? "文件变更" : "工具调用")) {
                            Text(item.text).font(.system(.footnote, design: .monospaced))
                        }
                    } else if item.kind == "thinking" {
                        DisclosureGroup("思考") {
                            childText(item.text)
                        }
                    } else if item.kind == "text" {
                        childText(item.text)
                    } else {
                        Text(item.text)
                    }
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .modifier(ChildScrollFollow())
        .navigationTitle(child.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("关闭") { dismiss() } }
        }
    }
}


private struct ChildReader: View {
    let text: String
    let session: KotoCodingSession
    let store: KotoStore
    let running: Bool
    let navigate: (KotoSessionFileLocation) -> Void
    @State private var height: CGFloat = 44

    var body: some View {
        ReaderPreview(text: text, cwd: session.cwd, media: .init(store: store, sessionID: session.sessionId),
                      running: running, measured: { height = max(44, $0) }, navigate: navigate)
            .frame(height: height)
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
