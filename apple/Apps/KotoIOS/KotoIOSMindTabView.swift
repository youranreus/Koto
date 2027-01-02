import KotoCore
import KotoDesign
import KotoProtocol
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Full native iOS 26 Mind conversation tab.
/// Content stream remains strictly solid opaque (§5.3); only the floating composer & switcher chrome use Liquid Glass / Sheets.
struct KotoIOSMindTabView: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var scrollControls = ConversationScrollControls()
    @State private var preview: MindAttachment?
    @State private var history = KotoIOSMessageHistory()
    @State private var historySession: String?
    @State private var timelineIdentity: String
    @State private var lastTimelineSessionId: String?
    @State private var scrollToBottomToken = 0
    @State private var confirmReturnUnknownEntryId: String?

    init(model: KotoIOSModel) {
        self.model = model
        let initialSession = model.activeMindSessionId
        _timelineIdentity = State(initialValue: initialSession ?? "__new__")
        _lastTimelineSessionId = State(initialValue: initialSession)
        _historySession = State(initialValue: initialSession)
    }

    private struct MindTimelineRowContext: Hashable {
        let isHubConnected: Bool
        let isSubmitting: Bool
        let reconcilingIds: Set<String>
        let reconciledIds: Set<String>
        let assistantDisplayName: String
    }

    private var visibleReply: String? {
        guard scenePhase == .active, model.selectedTab == .mind, model.codingPath.isEmpty,
              model.store.isHubConnected, !scrollControls.showsBottomButton,
              !model.isMindSessionSwitcherPresented, !model.isReferencePickerPresented, preview == nil,
              let binding = model.store.mindBinding, let detail = model.activeMindSessionDetail,
              detail.sessionId == binding.sessionId,
              let reply = detail.messages.last(where: {
                  $0.role == .assistant && $0.status == .complete && !$0.text.isEmpty && $0.questionRequest == nil
              }), reply.messageId != binding.lastViewedReply else { return nil }
        return reply.messageId
    }

    var body: some View {
        mindTimelineScrollView
            .task(id: visibleReply) {
                guard let id = visibleReply, let bindingId = model.store.mindBinding?.bindingId else { return }
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, visibleReply == id, model.store.mindBinding?.bindingId == bindingId else { return }
                try? await model.store.updateMindAccess(.init(lastViewedReply: id, bindingId: bindingId))
            }
            .sheet(isPresented: $model.isMindSessionSwitcherPresented) {
                KotoIOSMindSessionSwitcherSheet(model: model)
                    .overlay(alignment: .top) { KotoTopFeedback(model: model) }
            }
            .sheet(isPresented: $model.isReferencePickerPresented, onDismiss: model.referencePickerDidDismiss) {
                KotoIOSReferencePickerSheet(model: model)
            }
            .kotoConfirmReturnUnknownAlert(
                isPresented: Binding(
                    get: { confirmReturnUnknownEntryId != nil },
                    set: { if !$0 { confirmReturnUnknownEntryId = nil } }
                )
            ) {
                if let entryId = confirmReturnUnknownEntryId {
                    confirmReturnUnknownEntryId = nil
                    model.returnUnconfirmedMessage(entryId: entryId, mind: true)
                }
            }
    }

    private var mindTimelineScrollView: some View {
        let session = model.activeMindSessionId
        let previous = model.recovery?.mindID == session ? model.recovery?.mind : nil
        let detail = previous ?? model.activeMindSessionDetail
        let conversation = KotoIOSMindConversation(
            transcript: session.map { model.store.mindTimelineEntries(sessionId: $0, transcript: detail?.transcript ?? []) }
                ?? detail?.transcript ?? [],
            draft: detail?.activeDraft,
            pendingEntry: session == nil ? model.pendingNewMindEntry : nil
        )
        let isRunning = model.isActiveMindSessionRunning || model.isMindSubmitting ||
            model.store.outbox.contains { $0.sessionId == session && $0.waitingForMindReply }
        var allRows = conversation.timelineRows(isRunning: isRunning)
        for proposal in model.activeMindSessionDispatchProposals {
            let id = "proposal:" + proposal.proposalId
            let row = MindTranscriptEntry(id: id, timestamp: proposal.createdAt, kind: .systemMessage(text: proposal.updatedAt))
            let index = allRows.firstIndex {
                guard case .message(let entry) = $0.kind else { return true }
                return entry.timestamp > proposal.createdAt
            }
            allRows.insert(.init(id: id, kind: .message(row)), at: index ?? allRows.endIndex)
        }
        let ids = allRows.map(\.id)
        let page = historySession == session ? history : KotoIOSMessageHistory()
        let start = page.start(in: ids)
        let entries = Array(allRows.dropFirst(start))
        let unknownBanner = model.activeMindUnknownTurnPresentation
        let rowContext = MindTimelineRowContext(
            isHubConnected: model.store.isHubConnected,
            isSubmitting: model.isMindSubmitting,
            reconcilingIds: model.reconcilingMindEntryIds,
            reconciledIds: model.reconciledMindEntryIds,
            assistantDisplayName: model.assistantDisplayName
        )

        let isEmpty = entries.isEmpty
        return GeometryReader { geometry in
            ConversationTimeline(
                insets: geometry.safeAreaInsets,
                horizontalInset: 19, spacing: 14, entries: entries, bottomToken: scrollToBottomToken,
                controls: scrollControls, localSendID: model.lastMindSendID, flights: model.mindFlights,
                isRejected: { row in
                    guard case .message(let entry) = row.kind,
                          case .userMessage(_, _, _, _, let state) = entry.kind,
                          case .failed(let error) = state else { return false }
                    return !error.isUnknownSendOutcome
                },
                header: AnyView(VStack(alignment: .leading, spacing: 14) {
                    if start > 0 {
                        Button("加载更早的消息") {
                            history.update(ids, earlier: true)
                        }
                        .font(.subheadline)
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    if !model.activeMindPinnedFocus.isEmpty { pinnedFocusStrip }
                    if let unknownBanner { unknownTurnRecoveryCard(unknownBanner) }
                    if let error = model.mindInlineErrorMessage, !error.isEmpty { inlineErrorCard(error) }
                }),
                footer: AnyView(EmptyView()),
                rowContext: AnyHashable(rowContext),
                openAttachment: { row, id in
                    guard case .message(let entry) = row.kind,
                          case .userMessage(let text, _, _, _, _) = entry.kind else { return }
                    let readerRow = ReaderRow.mindUser(id: entry.id, text: text, timestamp: nil)
                    let images = readerRow.attachments.filter {
                        $0.kind == "image" || UTType(filenameExtension: ($0.name as NSString).pathExtension)?.conforms(to: .image) == true
                    }
                    preview = MindAttachment(id: id, files: readerRow.attachments,
                        ids: messageGalleryIDs(selected: id, text: readerRow.text ?? "", images: images.map(\.id)))
                },
                loadReplyImage: { _, id in
                    guard session == model.activeMindSessionId else { return nil }
                    switch try? await model.store.fetchMindAttachment(id: id) {
                    case .available(let data, _):
                        guard !Task.isCancelled, session == model.activeMindSessionId,
                              let image = await scaledImage(data, maxPixel: 2048) else { return nil }
                        return await Task.detached(priority: .utility) {
                            UIImage(cgImage: image).pngData().map { "data:image/png;base64," + $0.base64EncodedString() }
                        }.value
                    case .expired: return "expired"
                    default: return nil
                    }
                },
                assistantHTML: session.map { ReaderMedia(store: model.store, sessionID: $0, assistant: true) },
                pagedHistory: true,
                spacingBetween: { prev, next in
                    (prev.groupedWithNext && next.groupedWithPrevious) ? 2 : 14
                },
                receiptActions: { row in
                    guard case .message(let entry) = row.kind,
                          case .userMessage(_, _, _, _, .failed(let error)) = entry.kind,
                          error.isUnknownSendOutcome else { return nil }
                    return ReceiptActions(check: {
                        model.reconcileUnknownMindUserMessage(entryId: entry.id)
                    }, requestEdit: { confirmReturnUnknownEntryId = entry.id })
                },
                hasNativeFooter: { row in
                    guard case .message(let entry) = row.kind else { return false }
                    if entry.questionHistory != nil { return true }
                    if entry.inputStatus == .queued || entry.inputStatus == .steered || entry.inputStatus == .error { return true }
                    guard case .userMessage(_, let references, _, _, let delivery) = entry.kind else { return false }
                    if case .failed(let error) = delivery, !error.isUnknownSendOutcome { return true }
                    return !references.isEmpty
                },
                webRow: { row in
                    switch row.kind {
                    case .waiting:
                        return ReaderRow(id: row.id, mode: .assistant, waiting: .working)
                    case .message(let entry):
                        let date = KotoADETimestampFormatter.parseISO8601(entry.timestamp).map { $0.timeIntervalSince1970 * 1000 }
                        switch entry.kind {
                        case .assistantMessage(let text, _, let status):
                            if entry.approval != nil { return nil }
                            if entry.questionHistory != nil && text.isEmpty { return nil }
                            let stopped = status == .interrupted
                            let errorMessage: String? = switch status {
                            case .unknownOutcome: "本次回复状态未知，请核对记录后决定下一步"
                            case .error: "回复未完成，请稍后重试"
                            default: nil
                            }
                            return ReaderRow(id: entry.id, mode: .assistant, text: text,
                                             running: isRunning && (entry.id == KotoIOSMindConversation.liveReplyEntryId || conversation.streamingEntryId == entry.id),
                                             contPrev: row.groupedWithPrevious ? true : nil,
                                             contNext: row.groupedWithNext ? true : nil,
                                             stopped: stopped ? true : nil,
                                             errorMessage: errorMessage,
                                             timestamp: date, htmlSnapshot: entry.htmlSnapshot)
                        case .userMessage(let text, _, _, _, _):
                            var userRow = ReaderRow.mindUser(id: entry.id, text: text, timestamp: date)
                            userRow.contPrev = row.groupedWithPrevious ? true : nil
                            userRow.contNext = row.groupedWithNext ? true : nil
                            return userRow
                        default: return nil
                        }
                    }
                },
                row: { index, _ in
                    if case .message(let entry) = entries[index].kind {
                        if entry.id.hasPrefix("proposal:"),
                           let p = model.store.dispatchProposalsById[String(entry.id.dropFirst("proposal:".count))] {
                            return AnyView(DispatchReview(model: model, proposal: p, compact: true))
                        }
                        if let a = entry.approval { return AnyView(MindReview(model: model, request: a, compact: true)) }
                        if let request = entry.questionHistory {
                            return AnyView(KotoADEWorkItemView(item: .requestHistory(request)))
                        }
                        return AnyView(MindMessageActions(model: model, entry: entry))
                    }
                    return AnyView(EmptyView())
                }
            )
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == "koto" else { return .systemAction }
                guard let target = KotoMindReferenceParser.parse(uri: url.absoluteString) else { return .discarded }
                model.navigateToContextReference(target)
                return .handled
            })
            .id(timelineIdentity)
            .sheet(item: $preview) { item in
                MessageGallery(selected: item.id, ids: item.ids) { id in
                    if let file = item.files.first(where: { $0.id == id }) {
                        MindAttachmentPreview(item: file, store: model.store)
                    }
                }
            }
            .onChange(of: session, initial: true) { _, nextSession in
                if lastTimelineSessionId == nil,
                   let nextSession,
                   model.seamlessNewMindSessionId == nextSession {
                    historySession = nextSession
                    model.seamlessNewMindSessionId = nil
                } else if lastTimelineSessionId != nextSession {
                    timelineIdentity = nextSession ?? "__new__"
                }
                lastTimelineSessionId = nextSession
            }
            .onChange(of: ids, initial: true) { _, ids in
                if historySession != session {
                    history = KotoIOSMessageHistory()
                    historySession = session
                }
                history.update(ids)
            }
            .ignoresSafeArea(.all, edges: .vertical)
        }
        .overlay {
            if isEmpty {
                if model.store.mindBinding?.status == "unpaired" {
                    Button("前往设置，生成配对命令") {
                        model.settingsPath = [.assistant]
                        model.isSettingsSheetPresented = true
                    }
                } else { mindEmptyHero.allowsHitTesting(false) }
            }
        }
        .onChange(of: model.notificationScrollToken) { _, _ in
            scrollToBottomToken += 1
        }
        .overlay(alignment: .bottomTrailing) {
            ConversationBottomButton(controls: scrollControls) { scrollToBottomToken += 1 }
        }
    }

    // MARK: - Empty Hero & Pinned Focus

    private var mindEmptyHero: some View {
        Text("有什么可以帮你？")
            .font(.title2.weight(.medium))
            .frame(maxWidth: .infinity)
    }

    private var pinnedFocusStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                KotoIcon(.pin, size: 11, color: KotoDesignTokens.accentColor)
                ForEach(model.activeMindPinnedFocus, id: \.uri) { pin in
                    let chip = model.resolveChip(uri: pin.uri, explicitLabel: pin.label)
                    HStack(spacing: 5) {
                        Button {
                            if let target = chip.target {
                                model.navigateToContextReference(target)
                            }
                        } label: {
                            HStack(spacing: 4) {
                                KotoIcon(chip.icon, size: 11)
                                Text(chip.title)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(KotoDesignTokens.accentColor)
                        }
                        .buttonStyle(.plain)

                        if model.store.isHubConnected {
                            Button {
                                model.unpinReferenceFromActiveMindSession(uri: pin.uri)
                            } label: {
                                KotoIcon(.x, size: 10, color: KotoDesignTokens.Colors.textTertiary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        Capsule()
                            .fill(KotoDesignTokens.accentColor.opacity(0.11))
                    )
                }
            }
        }
    }

    // MARK: - prompt.resolve_unknown Inline Recovery Banner

    private func unknownTurnRecoveryCard(_ presentation: KotoMindUnknownTurnPresentation) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.sm, variant: .fill, color: KotoDesignTokens.Colors.statusAttention)
                Text(presentation.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            }

            Text(presentation.detailText)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            Text(presentation.metadataText)
                .font(.system(size: 10.5, design: .monospaced))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            if let errorMessage = presentation.errorMessage, !errorMessage.isEmpty {
                Text(errorMessage)
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            }

            Button {
                model.resolveUnknownMindTurn()
            } label: {
                HStack(spacing: 6) {
                    if presentation.isResolving {
                        ProgressView()
                            .controlSize(.small)
                    }
                    Text(presentation.confirmButtonTitle)
                        .font(.system(size: 13, weight: .semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(KotoDesignTokens.Colors.statusAttention)
            .disabled(!presentation.canConfirm)
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.45), lineWidth: 1.0)
        )
    }

    private func inlineErrorCard(_ message: String) -> some View {
        HStack(spacing: 8) {
            KotoIcon(.circleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button {
                model.mindInlineErrorMessage = nil
            } label: {
                KotoIcon(.x, size: 10, color: KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
    }


}

// MARK: - Mind transcript

private extension KotoIOSModel {
    func resolveChip(
        uri: String,
        explicitLabel: String? = nil,
        resolved: KotoMindResolvedReference? = nil
    ) -> KotoMindReferenceChipPresentation {
        KotoMindReferenceParser.resolveChipPresentation(
            uri: uri,
            explicitLabel: explicitLabel,
            resolved: resolved,
            machinesById: store.machinesById,
            projectsById: store.projectsById,
            sessionsById: store.sessionsById,
            tasksById: store.kanbanTasksById
        )
    }
}

private struct MindMessageActions: View {
    @Environment(\.conversationBubbleWidth) private var bubbleWidth
    let model: KotoIOSModel
    let entry: MindTranscriptEntry

    var body: some View {
        if case .userMessage(let text, let references, let resolved, _, let delivery) = entry.kind {
            userBubble(text: text, references: references, resolvedReferences: resolved, deliveryState: delivery)
        }
    }

    private func deliveryActionCapsuleButton(
        title: String,
        icon: KotoIconName,
        isSecondary: Bool = false,
        isEnabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                KotoIcon(icon, size: 11)
                Text(title)
            }
            .font(.footnote.weight(.medium))
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .foregroundStyle(isSecondary ? KotoDesignTokens.Colors.textSecondary : KotoDesignTokens.Colors.textPrimary)
            .background(
                Capsule()
                    .fill(KotoDesignTokens.Colors.surfaceElevated)
            )
            .overlay(
                Capsule()
                    .strokeBorder(
                        isSecondary ? KotoDesignTokens.Colors.borderTertiary : KotoDesignTokens.Colors.borderSecondary,
                        lineWidth: KotoDesignTokens.hairlineWidth
                    )
            )
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.45)
    }

    private func userBubble(
        text: String,
        references: [KotoMindContextReferenceInput],
        resolvedReferences: [KotoMindResolvedReference],
        deliveryState: TranscriptDeliveryState
    ) -> some View {
        let parts = KotoMindReferenceParser.inlineContent(text, additionalURIs: references.map(\.uri))
        var labelsByURI: [String: String] = [:]
        var resolvedByURI: [String: KotoMindResolvedReference] = [:]
        for ref in resolvedReferences {
            resolvedByURI[KotoURIParser.canonicalizeContextReferenceURI(ref.uri) ?? ref.uri] = ref
        }
        for ref in references {
            let uri = KotoURIParser.canonicalizeContextReferenceURI(ref.uri) ?? ref.uri
            if let label = ref.label { labelsByURI[uri] = label }
        }

        return HStack {
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 6) {
                KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
                    ForEach(parts.indices, id: \.self) { index in
                        switch parts[index] {
                        case .attachment: EmptyView()
                        case .reference(let uri, let label):
                            if !text.contains("](\(uri))") {
                                let chip = model.resolveChip(uri: uri, explicitLabel: labelsByURI[uri] ?? label, resolved: resolvedByURI[uri])
                                Button {
                                    if let target = chip.target { model.navigateToContextReference(target) }
                                } label: {
                                    KotoIconLabel(chip.title, icon: chip.icon)
                                }
                            }
                        case .text: EmptyView()
                        }
                    }
                }
                .buttonStyle(.plain)

                if entry.inputStatus == .queued || entry.inputStatus == .steered || entry.inputStatus == .error {
                    Text(entry.inputStatus == .queued ? "排队中" : entry.inputStatus == .steered ? "已补充到当前任务" : "未能送达")
                        .font(.caption).foregroundStyle(.secondary)
                }
                switch deliveryState {
                case .failed(let err) where !err.isUnknownSendOutcome:
                    let failure = KotoMindDeliveryFailurePresentation.build(
                        error: err,
                        isReconciling: model.reconcilingMindEntryIds.contains(entry.id),
                        hasReconciled: model.reconciledMindEntryIds.contains(entry.id),
                        isHubConnected: model.store.isHubConnected,
                        assistantDisplayName: model.assistantDisplayName
                    )
                    let tint = KotoDesignTokens.Colors.statusDanger
                    VStack(alignment: .trailing, spacing: 6) {
                        HStack(spacing: 4) {
                            KotoIcon(
                                .circleAlert,
                                size: KotoDesignTokens.Icon.Size.xs,
                                variant: .fill,
                                color: tint
                            )
                            Text(failure.message)
                                .font(.caption)
                                .foregroundStyle(tint)
                                .multilineTextAlignment(.trailing)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        HStack(spacing: 8) {
                            if failure.showsRetryAction {
                                deliveryActionCapsuleButton(
                                    title: failure.retryButtonTitle,
                                    icon: .rotateCw,
                                    isEnabled: failure.canRetry && !model.isMindSubmitting
                                ) {
                                    model.retryFailedMindUserMessage(entryId: entry.id)
                                }
                            }

                            if failure.showsEditBackAction {
                                deliveryActionCapsuleButton(
                                    title: failure.editBackButtonTitle,
                                    icon: .pencil,
                                    isSecondary: true,
                                    isEnabled: failure.canEditBack
                                ) {
                                    model.editFailedMindUserMessage(entryId: entry.id)
                                }
                            }
                        }
                    }
                    .padding(.top, 4)
                case .pending, .confirmed, .failed:
                    EmptyView()
                }
            }
            .frame(width: bubbleWidth, alignment: .trailing)
        }
    }
}

private struct MindAttachment: Identifiable {
    let id: String
    let files: [ReaderRow.Attachment]
    let ids: [String]
}

private struct MindAttachmentPreview: View {
    let item: ReaderRow.Attachment
    let store: KotoStore
    @State private var retry = 0
    @State private var failed = false
    @State private var image: CGImage?
    @State private var text: String?

    var body: some View {
        Group {
            if let kind = KotoMediaKind(source: item.name), kind != .image {
                ReaderBinary(source: item.name, kind: kind, owner: nil, title: item.name,
                             attachment: { try await store.fetchMindAttachment(id: item.id) })
            } else if let image {
                ReaderPhotoScroll(image: image, title: item.name)
                    .accessibilityLabel(item.name)
            } else if let text {
                ScrollView { Text(text).textSelection(.enabled).padding() }
            } else {
                ProgressView()
            }
        }
        .overlay(alignment: .bottom) {
            if failed { Button("重试") { failed = false; text = nil; retry += 1 }.padding() }
        }
        .task(id: retry) {
            if let kind = KotoMediaKind(source: item.name), kind != .image { return }
            switch try? await store.fetchMindAttachment(id: item.id) {
            case .available(let data, _):
                if let decoded = await scaledImage(data, maxPixel: 3072) {
                    image = decoded
                } else {
                    text = String(data: data.prefix(64 * 1024), encoding: .utf8) ?? "附件暂不可用"
                }
            case .expired: text = "附件已过期"
            default: text = "附件暂不可用"; failed = true
            }
        }
    }
}

// MARK: - Bottom Floating Liquid Glass Mind Composer

struct KotoIOSMindFloatingComposer: View {
    @Bindable var model: KotoIOSModel
    let focus: Binding<Bool>
    private var selection: ComposerSelection { model.mindSelection }

    var body: some View {
        let gate = model.mindComposerGate
        let stagedRefs = model.currentMindStagedReferences
        let attachments = model.currentMindPendingAttachments
        let mentionCandidates = selection.trigger.flatMap { trigger in
            trigger.kind == .file ? model.referencePickerCandidates(query: trigger.query) : nil
        } ?? []

        VStack(alignment: .leading, spacing: 8) {

            if model.isActiveMindSessionRunning && gate.canSend && model.store.isMindOnline {
                HStack {
                    Text("发送后排队").foregroundStyle(.secondary)
                    Spacer()
                    if let id = model.activeMindSessionDetail?.activeDraft?.turnId,
                       model.store.mindBinding?.capabilities.contains("steer") == true,
                       !model.currentMindDraftText.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/"),
                       attachments.isEmpty && stagedRefs.isEmpty && model.activeMindUploads.isEmpty {
                        Button("立即补充") { model.sendMindMessage(steerTurn: id) }.frame(minHeight: 44)
                    }
                }.font(.footnote).padding(.horizontal, 14)
            }
            PendingTexts(model: model, session: model.activeMindSessionId, mind: true)
            HStack(alignment: .bottom, spacing: 2) {
                KotoIOSComposerInput(
                    model: model, destination: .mind, focus: focus, selection: selection, skills: nil,
                    placeholder: gate.isReadOnly ? gate.placeholder : "给\(model.assistantDisplayName)发消息",
                    readOnly: gate.isReadOnly
                ) { EmptyView() }

                // Send or Stop button
                if !gate.canSend && model.isActiveMindSessionRunning && model.store.isMindOnline && model.store.mindBinding?.capabilities.contains("interrupt") == true {
                    Button {
                        model.interruptActiveMindSession()
                    } label: {
                        KotoIOSComposerIcon(.stop)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("停止\(model.assistantDisplayName)回复")
                } else if model.currentMindDraftText.isEmpty && attachments.isEmpty && model.activeMindUploads.isEmpty && stagedRefs.isEmpty && model.store.mindBinding?.capabilities.contains(where: { $0 == "context" || $0 == "kanban" }) == true {
                    Button { model.isReferencePickerPresented = true } label: {
                        KotoIOSComposerIcon(.atSign)
                    }
                    .accessibilityLabel("添加引用")
                    .disabled(gate.isReadOnly)
                } else {
                    Button {
                        model.sendMindMessage()
                    } label: {
                        KotoIOSComposerIcon(.arrowUp)
                    }
                    .buttonStyle(.plain)
                    .disabled(!gate.canSend)
                    .accessibilityLabel("发送给\(model.assistantDisplayName)")
                }
            }
        }
        .padding(3)
        .kotoFloatingComposerGlass(cornerRadius: 23)
        .background { ConversationFlightLayer(flights: model.mindFlights) }
        .overlay(alignment: .top) {
            if !gate.isReadOnly, model.store.isMindOnline,
               let trigger = selection.trigger, trigger.kind == .slash,
               NSMaxRange(trigger.replaceUTF16Range) == model.currentMindDraftText.utf16.count,
               model.currentMindDraftText.drop(while: { $0.isWhitespace }) == "/" + trigger.query {
                MindCommands(model: model, trigger: trigger)
                    .id(model.activeMindSessionId)
            } else if !mentionCandidates.isEmpty {
                mentionAutocompleteBar(mentionCandidates)
            }
        }
    }

    private func mentionAutocompleteBar(_ candidates: [KotoMindMentionCandidate]) -> some View {
        ComposerSuggestions(items: candidates) { candidate in
            model.stageReference(candidate, replaceTrigger: true)
        } row: { candidate in
            KotoIcon(candidate.icon, color: KotoDesignTokens.accentColor)
            ComposerSuggestionLabel(title: candidate.title, detail: candidate.subtitle)
        }
    }
}

// MARK: - Mind Session Switcher Sheet (Create / Switch / Rename / Delete)

struct KotoIOSMindSessionSwitcherSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("会话") {
                    if model.store.mindSessions.isEmpty {
                        Text("接入后即可查看会话。")
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    } else {
                        ForEach(model.store.mindSessions, id: \.sessionId) { session in
                            let isSelected = (session.sessionId == model.activeMindSessionId)
                            Button {
                                model.selectMindSession(session.sessionId)
                                dismiss()
                            } label: {
                                HStack(spacing: 12) {
                                    KotoIcon(
                                        isSelected ? .sparkles : .messageSquare,
                                        size: 20,
                                        color: isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary
                                    )
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(session.title)
                                            .font(.body.weight(isSelected ? .semibold : .regular))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                        Text("\(session.messageCount) 条消息 · \(session.status == .unknownTurn ? "需恢复确认" : (session.status == .running ? "回复中" : "就绪"))")
                                            .font(.caption)
                                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    }
                                    Spacer()
                                    if isSelected {
                                        KotoIcon(.check, size: 20, color: KotoDesignTokens.accentColor)
                                    }
                                }
                                .padding(.vertical, 4)
                            }
                            .accessibilityAddTraits(isSelected ? .isSelected : [])
                        }
                    }
                }
            }
            .modifier(SettingsSurface())
            .navigationTitle("\(model.assistantDisplayName)会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    SheetCloseButton()
                }
            }
        }
        .modifier(SettingsSheetPresentation())
    }
}

// MARK: - @koto:// Context Reference Picker Sheet

struct KotoIOSReferencePickerSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss
    @State private var searchQuery: String = ""

    private var candidates: [KotoMindMentionCandidate] {
        if searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return model.allReferencePickerCandidates
        }
        return model.referencePickerCandidates(query: searchQuery)
    }

    var body: some View {
        NavigationStack {
            List {
                if candidates.isEmpty {
                    Text("没有可引用的设备、项目、会话或任务")
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                } else {
                    ForEach(candidates) { candidate in
                        HStack(spacing: 10) {
                            KotoIcon(candidate.icon, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.accentColor)
                                .frame(width: 22)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(candidate.title)
                                    .font(.system(size: 14, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                Text(candidate.uri)
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Button("引用") {
                                model.stageReference(candidate)
                                dismiss()
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)

                            if model.store.isHubConnected && model.activeMindSessionId != nil {
                                Button {
                                    model.pinReferenceToActiveMindSession(uri: candidate.uri, label: candidate.title)
                                    dismiss()
                                } label: {
                                    KotoIcon(.pin, size: KotoDesignTokens.Icon.Size.sm)
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                            }
                        }
                    }
                }
            }
            .searchable(text: $searchQuery, prompt: "搜索设备 / 项目 / 会话 / 任务")
            .navigationTitle("引用跨设备上下文")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}

struct KotoIOSComposerIcon: View {
    let icon: KotoIconName
    @Environment(\.isEnabled) private var isEnabled

    init(_ icon: KotoIconName) {
        self.icon = icon
    }

    var body: some View {
        let filled = icon == .arrowUp || icon == .stop
        let foreground = KotoDesignTokens.Colors.textPrimary
        KotoIcon(
            icon, size: 22, variant: icon == .stop ? .fill : .outline,
            color: filled ? KotoDesignTokens.Colors.canvasBackground : foreground
        )
        .frame(width: 34, height: 34)
        .background(filled ? foreground : Color.clear, in: Circle())
        .frame(width: 40, height: 40)
        .contentShape(Rectangle())
        .opacity(isEnabled ? 1 : 0.4)
    }
}

struct KotoIOSComposerInput<Actions: View>: View {
    enum Destination { case mind, coding, newCoding }
    @Bindable var model: KotoIOSModel
    let destination: Destination
    let focus: Binding<Bool>
    let selection: ComposerSelection
    let skills: Set<String>?
    let placeholder: String
    let readOnly: Bool
    var newUploadIDs: Set<UUID> = []
    @ViewBuilder let actions: () -> Actions
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @ScaledMetric(relativeTo: .body) private var lineHeight: CGFloat = 21
    @State private var heightAdjustment: CGFloat = 0
    @GestureState private var drag: CGFloat = 0
    @State private var isFileImporterPresented = false
    @State private var isPhotosPickerPresented = false
    @State private var showCamera = false
    @State private var pickerKey: String?
    @State private var selectedPhotos: [PhotosPickerItem] = []

    private var draftKey: String? {
        if destination == .newCoding { return KotoIOSModel.newRoute }
        return destination == .mind ? model.activeMindDraftKey : model.activeCodingSessionId
    }

    private var draft: Binding<String> {
        switch destination {
        case .mind:
            Binding(get: { model.currentMindDraftText }, set: { model.handleMindDraftChange($0) })
        case .newCoding:
            Binding(get: { model.newDraft.text }, set: { model.changeNewText($0) })
        case .coding:
            Binding(get: { model.activeCodingDraftText }, set: { model.handleCodingDraftChange($0) })
        }
    }

    var body: some View {
        if destination == .mind {
            attachmentMenu
            ComposerUploadStatus(model: model, uploads: model.activeMindUploads)
            editor
        } else {
            codingSurface
        }
    }

    private var expanded: Bool { focus.wrappedValue }
    private var compact: Bool { verticalSizeClass == .compact }
    private var limit: CGFloat { compact ? 24 : 56 }
    private var editorHeight: CGFloat {
        let single = max(40, lineHeight + 16)
        guard expanded else { return single }
        let adjustment = min(limit, max(-limit, heightAdjustment + drag))
        return max(single, (compact ? 64 : 108) + adjustment)
    }

    // Keep the same UITextView mounted during the keyboard transition and resizing.
    private var codingSurface: some View {
        ZStack(alignment: .bottomTrailing) {
            editor
                .padding(.leading, 14)
                .padding(.trailing, expanded ? 14 : 46)
                .padding(.top, expanded ? 20 : 0)
                .padding(.bottom, expanded ? 44 : 0)
            HStack(spacing: 2) {
                if expanded { modelButton }
                Spacer(minLength: 0)
                attachmentMenu
                    .opacity(expanded ? 1 : 0)
                    .accessibilityHidden(!expanded)
                    .allowsHitTesting(expanded)
                actions()
            }.buttonStyle(.plain)
        }
        .overlay(alignment: .top) {
            if expanded { resizeHandle }
        }
        .padding(3)
        .kotoFloatingComposerGlass(cornerRadius: 23)
        .interactiveDismissDisabled(expanded)
        .animation(reduceMotion ? nil : .snappy(duration: 0.26, extraBounce: 0), value: expanded)
    }

    @ViewBuilder private var modelButton: some View {
        if destination == .newCoding, let target = model.newDraft.target {
            ComposerModelButton(harness: target.harness, name: model.newDraft.model ?? model.draftAgent?.defaultModel) {
                model.choosingTarget = true
            }.disabled(model.newDraft.importingPhoto)
        } else if let session = model.activeCodingSession {
            ComposerModelButton(harness: session.harnessId,
                                name: session.model ?? model.activeSessionModelPickerPresentation?.activeModelId) {
                model.openSessionSettingsSheet()
            }
        }
    }

    private var resizeHandle: some View {
        Capsule()
            .fill(.secondary.opacity(0.45))
            .frame(width: 36, height: 5)
            .frame(maxWidth: .infinity, minHeight: 22)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 3, coordinateSpace: .global)
                .updating($drag) { value, state, _ in state = -value.translation.height }
                .onEnded { value in
                    heightAdjustment = min(limit, max(-limit, heightAdjustment - value.translation.height))
                })
            .accessibilityLabel("调整输入框高度")
            .accessibilityAdjustableAction { direction in
                let delta: CGFloat = direction == .increment ? 20 : -20
                heightAdjustment = min(limit, max(-limit, heightAdjustment + delta))
            }
            .accessibilityAction(.escape) { focus.wrappedValue = false }
    }

    private var attachmentMenu: some View {
        Menu {
            Group {
                if destination != .mind, UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { pickerKey = draftKey; showCamera = true } label: {
                        KotoIconLabel("拍照", icon: .camera)
                    }
                }
                Button { pickerKey = draftKey; isPhotosPickerPresented = true } label: {
                    KotoIconLabel("照片与截图", icon: .image, size: KotoDesignTokens.Icon.Size.lg)
                }
                Button { pickerKey = draftKey; isFileImporterPresented = true } label: {
                    KotoIconLabel("选择文件", icon: .file, size: KotoDesignTokens.Icon.Size.lg)
                }
                if destination != .newCoding {
                    Button {
                        if destination == .mind {
                            model.isReferencePickerPresented = true
                        } else {
                            selection.startFileSearch()
                        }
                    } label: {
                        KotoIconLabel("添加引用", icon: .atSign, size: KotoDesignTokens.Icon.Size.lg)
                    }
                }
            }
            .disabled(readOnly)
            if destination != .mind {
                Section {
                    Button { selection.startTrigger("$") } label: { KotoIconLabel("使用技能", icon: .sparkles) }
                    Button { selection.startTrigger("/") } label: { KotoIconLabel("更多命令", icon: .terminal) }
                }.disabled(readOnly)
            }
        } label: {
            KotoIOSComposerIcon(.plus)
        }
        .disabled(readOnly && destination == .mind)
        .accessibilityLabel("添加附件或引用")
        .fullScreenCover(isPresented: $showCamera) {
            ComposerCamera { image in
                showCamera = false
                guard pickerKey == draftKey, let image else { return }
                add([KotoAttachmentImport(filename: "photo.jpg", mime: "image/jpeg") { url in
                    guard let bytes = image.jpegData(compressionQuality: 0.9) else { throw CocoaError(.fileWriteUnknown) }
                    try bytes.write(to: url, options: .atomic)
                }])
            }.ignoresSafeArea()
        }
        .fileImporter(
            isPresented: $isFileImporterPresented,
            allowedContentTypes: [.data, .image, .plainText, .pdf],
            allowsMultipleSelection: true
        ) { result in
            guard pickerKey == draftKey, case .success(let urls) = result else { return }
            add(urls.map { url in
                KotoAttachmentImport(url: url, mime: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream")
            })
        }
        .photosPicker(
            isPresented: $isPhotosPickerPresented,
            selection: $selectedPhotos,
            maxSelectionCount: nil,
            selectionBehavior: .ordered,
            matching: .images,
            preferredItemEncoding: .current
        )
        .onChange(of: selectedPhotos) { _, items in
            guard !items.isEmpty else { return }
            selectedPhotos = []
            guard pickerKey == draftKey else { return }
            add(items.enumerated().map { index, item in
                let type = item.supportedContentTypes.first { $0.conforms(to: .image) && $0.preferredFilenameExtension != nil } ?? .jpeg
                return KotoAttachmentImport(
                    filename: "photo-\(index + 1).\(type.preferredFilenameExtension ?? "jpg")",
                    mime: type.preferredMIMEType ?? "image/jpeg"
                ) { destination in
                    guard let data = try await item.loadTransferable(type: Data.self) else {
                        throw CocoaError(.fileReadUnknown)
                    }
                    try await Task.detached(priority: .utility) { try data.write(to: destination, options: .atomic) }.value
                }
            })
        }
    }

    private var editor: some View {
        let uploads = destination == .mind ? model.activeMindUploads : model.activeCodingUploads
        return KotoIOSComposerEditor(draft: draft, focus: focus, selection: selection, skills: skills,
                              mindReferences: referenceLabels, placeholder: placeholder,
                              uploading: destination == .newCoding ? newUploadIDs : Set(uploads.compactMap {
                                  !$0.failed && $0.receipt == nil ? $0.id : nil
                              }),
                              pasteAttachments: add,
                              viewportHeight: destination == .mind ? nil : editorHeight)
            .id(draftKey)
            .modifier(ComposerReferenceSheet(model: model, selection: selection, skills: skills))
            .frame(minHeight: 40)
    }

    private var referenceLabels: [String: KotoMindReferenceChipPresentation]? {
        guard destination == .mind else { return nil }
        var refs: [String: KotoMindReferenceChipPresentation] = [:]
        for uri in KotoMindReferenceParser.extractReferenceURIs(from: model.currentMindDraftText) {
            refs[uri] = KotoMindReferenceParser.resolveChipPresentation(
                uri: uri, explicitLabel: model.currentMindStagedReferences.first { $0.uri == uri }?.label,
                machinesById: model.store.machinesById, projectsById: model.store.projectsById,
                sessionsById: model.store.sessionsById, tasksById: model.store.kanbanTasksById
            )
        }
        return refs
    }

    private func add(_ items: [KotoAttachmentImport]) {
        guard !readOnly, !items.isEmpty, !model.creating || destination != .newCoding else { return }
        let tags = items.map { $0.token.markdown }.joined(separator: " ") + " "
        guard destination != .newCoding || model.newDraft.target != nil else { return }
        if !selection.insertAtCaret(tags) { draft.wrappedValue += tags }
        if destination == .newCoding {
            guard !model.creating, let token = model.newDraft.beginPhotoImport() else { return }
            Task {
                let failed = await model.newDraft.importFiles(items, token: token, inline: true)
                if !failed.isEmpty { model.draftError = "部分附件无法读取，请重新选择" }
            }
        } else {
            model.stageAttachments(items, mind: destination == .mind)
        }
    }
}

private struct MindCommands: View {
    let model: KotoIOSModel
    let trigger: KotoComposerActiveTrigger
    @State private var skills: [KotoMindSkill]?
    @State private var failed = false
    private var builtins: [KotoMindSkill] {
        guard model.store.mindBinding?.capabilities.contains("commands") == true else { return [] }
        return [.init(name: "new", description: "开始新上下文，保留历史消息"),
                .init(name: "compress", description: "压缩当前上下文"),
                .init(name: "status", description: "查看会话状态"),
                .init(name: "context", description: "查看上下文占用"),
                .init(name: "usage", description: "查看用量")]
    }

    var body: some View {
        let session = model.store.mindBinding?.capabilities.contains("skills") == true ? model.activeMindSessionId : nil
        let choices = (builtins + (skills ?? [])).filter { $0.name.hasPrefix(trigger.query) }.map {
            KotoComposerPickerItem.command(id: $0.name, title: "/" + $0.name, subtitle: $0.description ?? "")
        }
        ComposerCompletionPicker(
            trigger: trigger, selection: model.mindSelection, choices: choices,
            emptyLabel: skills == nil && session != nil ? nil : "没有匹配项",
            notice: failed ? "未能加载技能" : nil
        ) { item in
            guard case .command(let name, _, _) = item, model.mindSelection.trigger == trigger else { return }
            _ = model.mindSelection.insert("/" + name + " ")
        }
        .task(id: session) { await loadSkills(session) }
    }

    private func loadSkills(_ session: String?) async {
        skills = nil
        failed = false
        guard let id = session else { return }
        do {
            let result = try await model.store.mindSkills(sessionId: id)
            guard !Task.isCancelled else { return }
            let reserved: Set<String> = ["new", "compress", "status", "context", "usage"]
            skills = result.filter { !reserved.contains($0.name) }
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}

private struct ComposerCamera: UIViewControllerRepresentable {
    let finish: (UIImage?) -> Void
    func makeCoordinator() -> Delegate { Delegate(finish) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}
    final class Delegate: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let finish: (UIImage?) -> Void
        init(_ finish: @escaping (UIImage?) -> Void) { self.finish = finish }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }
        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finish(info[.originalImage] as? UIImage)
        }
    }
}

struct ComposerReferenceSheet: ViewModifier {
    let model: KotoIOSModel
    let selection: ComposerSelection
    let skills: Set<String>?

    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { selection.reference != nil }, set: { if !$0 { selection.reference = nil } })) {
            NavigationStack {
                if let source = selection.reference {
                    List {
                        switch InlineDraftPart.parse(source, skills: skills, mind: false).first?.file {
                        case .file(let name, let path, _):
                            Text(name).font(.headline)
                            if !path.hasPrefix("koto-attachment://") { Text(path).textSelection(.enabled) }
                        case .skill(let name):
                            Text(name).font(.headline)
                            if let session = model.activeCodingSession,
                               let entry = model.store.cachedHarnessSkills(machineId: session.machineId, harnessId: session.harnessId,
                                                                            cwd: session.cwd).first(where: { $0.name == name }) {
                                Text(entry.description)
                                Text(entry.path).font(.footnote).textSelection(.enabled)
                            }
                        default: Text(source).textSelection(.enabled)
                        }
                    }
                    .contentMargins(.top, 10, for: .scrollContent)
                    .navigationTitle("引用详情")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("完成") { selection.reference = nil } }
                }
            }.presentationDetents([.medium, .large])
        }
    }
}
