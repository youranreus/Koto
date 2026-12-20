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
    @State private var scrollControls = ConversationScrollControls()
    @State private var scrollToBottomToken = 0

    var body: some View {
        mindTimelineScrollView
            .sheet(isPresented: $model.isMindSessionSwitcherPresented) {
                KotoIOSMindSessionSwitcherSheet(model: model)
            }
            .sheet(isPresented: $model.isReferencePickerPresented, onDismiss: model.referencePickerDidDismiss) {
                KotoIOSReferencePickerSheet(model: model)
            }
    }

    private var mindTimelineScrollView: some View {
        let detail = model.activeMindSessionDetail
        let conversation = KotoIOSMindConversation(
            transcript: detail?.transcript ?? [], draft: detail?.activeDraft
        )
        let entries = conversation.messages
        let isRunning = model.isActiveMindSessionRunning
        let unknownBanner = model.activeMindUnknownTurnPresentation
        let pendingProposals = model.activeMindSessionDispatchProposals.filter { $0.status == .pending }

        let isEmpty = entries.isEmpty && pendingProposals.isEmpty && conversation.streamingReply == nil && !isRunning
        return GeometryReader { geometry in
            ConversationTimeline(
                insets: geometry.safeAreaInsets,
                horizontalInset: 19, spacing: 14, entries: entries, bottomToken: scrollToBottomToken,
                controls: scrollControls,
                header: AnyView(VStack(alignment: .leading, spacing: 14) {
                    if !model.activeMindPinnedFocus.isEmpty { pinnedFocusStrip }
                    if let unknownBanner { unknownTurnRecoveryCard(unknownBanner) }
                    if let error = model.mindInlineErrorMessage, !error.isEmpty { inlineErrorCard(error) }
                }),
                footer: AnyView(VStack(alignment: .leading, spacing: 14) {
                    if let reply = conversation.streamingReply {
                        KotoStreamingMarkdownView(markdown: reply, isStreaming: isRunning, hugging: true)
                            .equatable()
                            .modifier(MindAssistantBubble())
                    } else if isRunning {
                        KotoStreamingPulseIndicator().padding(.vertical, 4)
                    }
                    ForEach(pendingProposals, id: \.proposalId) { dispatchProposalCard($0) }
                }),
                markdownTexts: { entry in
                    if case .assistantMessage(let text, _, _) = entry.kind { return [text] }
                    return []
                },
                row: { index, markdown in
                    AnyView(MindMessageRow(
                        model: model, markdown: markdown, entry: entries[index],
                        previousTimestamp: index == 0 ? nil : entries[index - 1].timestamp
                    ).equatable())
                }
            )
            .id(model.activeMindSessionId)
            .ignoresSafeArea(.container, edges: .vertical)
        }
        .overlay {
            if isEmpty { mindEmptyHero.allowsHitTesting(false) }
        }
        .onChange(of: model.isMindSubmitting) { _, sending in
            if sending { scrollToBottomToken += 1 }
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

    private func dispatchProposalCard(_ proposal: KotoDispatchProposal) -> some View {
        KotoIOSBoundDispatchProposalCardView(model: model, proposal: proposal)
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

private struct MindMessageRow: View, Equatable {
    @Environment(\.conversationBubbleWidth) private var bubbleWidth
    @ScaledMetric(relativeTo: .body) private var referenceIconSize: CGFloat = 16
    let model: KotoIOSModel
    let markdown: KotoBubbleMarkdownCache
    @State private var preview: MindAttachment?
    let entry: MindTranscriptEntry
    let previousTimestamp: String?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.model === rhs.model && lhs.entry == rhs.entry && lhs.previousTimestamp == rhs.previousTimestamp
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let date = KotoADETimestampFormatter.parseISO8601(entry.timestamp),
               previousTimestamp.flatMap(KotoADETimestampFormatter.parseISO8601)
                .map({ date.timeIntervalSince($0) >= 300 }) ?? true {
                Text(date, format: .dateTime.month().day().hour().minute())
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .frame(maxWidth: .infinity)
            }
            transcriptRow(entry)
        }
    }

    // MARK: - Transcript Rows (Solid Surface)

    @ViewBuilder
    private func transcriptRow(_ entry: MindTranscriptEntry) -> some View {
        switch entry.kind {
        case .userMessage(let text, let references, let resolvedReferences, _, let deliveryState):
            userBubble(
                text: text,
                references: references,
                resolvedReferences: resolvedReferences,
                deliveryState: deliveryState
            )

        case .assistantMessage(let text, _, _):
            VStack(alignment: .leading, spacing: 6) {
                KotoStreamingMarkdownView(markdown: text, hugging: true, bubbleCache: markdown)
                let inlineURIs = KotoMindReferenceParser.extractReferenceURIs(from: text)
                if !inlineURIs.isEmpty {
                    referenceChipsRow(uris: inlineURIs, labelsByURI: [:], resolvedByURI: [:])
                }
            }
            .modifier(MindAssistantBubble())

        case .toolMessage, .systemMessage:
            EmptyView()
        }
    }

    private func userBubble(
        text: String,
        references: [KotoMindContextReferenceInput],
        resolvedReferences: [KotoMindResolvedReference],
        deliveryState: TranscriptDeliveryState
    ) -> some View {
        let parts = KotoMindReferenceParser.inlineContent(text)
        var labelsByURI: [String: String] = [:]
        var resolvedByURI: [String: KotoMindResolvedReference] = [:]
        for ref in resolvedReferences {
            resolvedByURI[KotoURIParser.canonicalizeContextReferenceURI(ref.uri) ?? ref.uri] = ref
        }
        var seen = Set<String>()
        for case .reference(let uri, _) in parts { seen.insert(uri) }
        var separateURIs: [String] = []
        for ref in references {
            let uri = KotoURIParser.canonicalizeContextReferenceURI(ref.uri) ?? ref.uri
            if seen.insert(uri).inserted { separateURIs.append(uri) }
            if let label = ref.label { labelsByURI[uri] = label }
        }

        return HStack {
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 6) {
                if !separateURIs.isEmpty {
                    referenceChipsRow(uris: separateURIs, labelsByURI: labelsByURI, resolvedByURI: resolvedByURI)
                }

                inlineMessage(parts, labels: labelsByURI, resolved: resolvedByURI)
                    .tint(KotoDesignTokens.Colors.accentText)
                    .environment(\.openURL, OpenURLAction { url in
                        if url.scheme == "koto-attachment" {
                            for case .attachment(let id, let label) in parts
                                where url.absoluteString == "koto-attachment://file/\(id)" {
                                preview = MindAttachment(id: id, label: label)
                                return .handled
                            }
                            return .discarded
                        }
                        guard url.scheme?.lowercased() == "koto" else { return .systemAction }
                        guard let target = KotoMindReferenceParser.parse(uri: url.absoluteString) else { return .discarded }
                        model.navigateToContextReference(target)
                        return .handled
                    })
                    .textSelection(.enabled)
                    .kotoUserBubble(accented: false)
                    .sheet(item: $preview) { item in
                        MindAttachmentPreview(item: item, store: model.store)
                    }
                    .contextMenu {
                        Button { UIPasteboard.general.string = text } label: {
                            KotoIconLabel("复制消息", icon: .copy)
                        }
                    }

                switch deliveryState {
                case .pending:
                    Text("发送中…")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                case .failed(let err):
                    Text("发送失败：\(err.message)")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                case .confirmed:
                    EmptyView()
                }
            }
            .frame(width: bubbleWidth, alignment: .trailing)
        }
    }

    private func inlineMessage(
        _ parts: [KotoMindReferenceParser.InlineContent],
        labels: [String: String],
        resolved: [String: KotoMindResolvedReference]
    ) -> Text {
        parts.reduce(Text("")) { message, part in
            switch part {
            case .text(let content):
                return Text("\(message)\(Text(content))")
            case .attachment(let id, let label):
                let image = KotoIconImage.swiftUIImage(.paperclip, size: referenceIconSize)
                var title = AttributedString(label)
                title.link = URL(string: "koto-attachment://file/\(id)")
                let chip = Text("\(image) \(title)").fontWeight(.medium)
                    .foregroundStyle(KotoDesignTokens.Colors.accentText)
                return Text("\(message)\(chip)")
            case .reference(let uri, let label):
                let chip = model.resolveChip(uri: uri, explicitLabel: labels[uri] ?? label, resolved: resolved[uri])
                let image = KotoIconImage.swiftUIImage(chip.icon, size: referenceIconSize)
                let capHeight = UIFont.preferredFont(forTextStyle: .body).capHeight
                let icon = Text(image).baselineOffset((capHeight - referenceIconSize) / 2)
                var title = AttributedString(chip.title)
                title.link = URL(string: uri)
                let mention = Text("\(icon) \(title)").fontWeight(.medium)
                    .foregroundStyle(KotoDesignTokens.Colors.accentText)
                return Text("\(message)\(mention)")
            }
        }
    }

    private func referenceChipsRow(
        uris: [String],
        labelsByURI: [String: String],
        resolvedByURI: [String: KotoMindResolvedReference]
    ) -> some View {
        KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
            ForEach(uris, id: \.self) { uri in
                let chip = model.resolveChip(
                    uri: uri,
                    explicitLabel: labelsByURI[uri],
                    resolved: resolvedByURI[uri]
                )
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
                    .foregroundStyle(
                        chip.isUnavailable
                            ? KotoDesignTokens.Colors.textTertiary
                            : KotoDesignTokens.accentColor
                    )
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        Capsule()
                            .fill(KotoDesignTokens.accentColor.opacity(chip.isUnavailable ? 0.06 : 0.11))
                    )
                }
                .buttonStyle(.plain)
            }
        }
    }
}

private struct MindAttachment: Identifiable {
    let id: String
    let label: String
}

private struct MindAttachmentPreview: View {
    let item: MindAttachment
    let store: KotoStore
    @State private var image: CGImage?
    @State private var text: String?

    var body: some View {
        Group {
            if let image {
                Image(decorative: image, scale: 1).resizable().scaledToFit()
                    .accessibilityLabel(item.label)
            } else if let text {
                ScrollView { Text(text).textSelection(.enabled).padding() }
            } else {
                ProgressView()
            }
        }
        .task(id: item.id) {
            switch try? await store.fetchMindAttachment(id: item.id) {
            case .available(let data, _):
                if let decoded = await scaledImage(data, maxPixel: 3072) {
                    image = decoded
                } else {
                    text = String(data: data.prefix(64 * 1024), encoding: .utf8) ?? "附件暂不可用"
                }
            case .expired: text = "附件已过期"
            default: text = "附件暂不可用"
            }
        }
    }
}

// MARK: - Bottom Floating Liquid Glass Mind Composer

struct KotoIOSMindFloatingComposer: View {
    @Bindable var model: KotoIOSModel
    let focus: Binding<Bool>
    @State private var selection = ComposerSelection()

    var body: some View {
        let gate = model.mindComposerGate
        let stagedRefs = model.currentMindStagedReferences
        let attachments = model.currentMindPendingAttachments
        let mentionCandidates = selection.trigger.flatMap { trigger in
            trigger.kind == .file ? model.referencePickerCandidates(query: trigger.query) : nil
        } ?? []

        VStack(alignment: .leading, spacing: 8) {
            if !stagedRefs.isEmpty || !attachments.isEmpty || !model.activeMindUploads.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(stagedRefs, id: \.uri) { ref in
                            let chip = KotoMindReferenceParser.resolveChipPresentation(
                                uri: ref.uri,
                                explicitLabel: ref.label,
                                machinesById: model.store.machinesById,
                                projectsById: model.store.projectsById,
                                sessionsById: model.store.sessionsById,
                                tasksById: model.store.kanbanTasksById
                            )
                            HStack(spacing: 4) {
                                KotoIcon(chip.icon, size: 11)
                                Text(chip.title)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                                Button {
                                    model.removeStagedReference(uri: ref.uri)
                                } label: {
                                    KotoIcon(.x, size: 10)
                                }
                                .buttonStyle(.plain)
                            }
                            .foregroundStyle(KotoDesignTokens.accentColor)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Capsule().fill(KotoDesignTokens.accentColor.opacity(0.13)))
                        }

                        ForEach(attachments, id: \.attachmentId) { attachment in
                            HStack(spacing: 4) {
                                KotoIcon(attachment.kind == .image ? .image : .file, size: 11)
                                Text(attachment.filename)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                                Button {
                                    model.removePendingAttachment(attachmentId: attachment.attachmentId)
                                } label: {
                                    KotoIcon(.x, size: 10)
                                }
                                .buttonStyle(.plain)
                            }
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle))
                        }
                        PendingUploadChips(model: model, uploads: model.activeMindUploads)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.top, 6)
            }

            HStack(alignment: .bottom, spacing: 2) {
                KotoIOSComposerInput(
                    model: model, destination: .mind, focus: focus, selection: selection, skills: nil,
                    placeholder: gate.isReadOnly ? gate.placeholder : "给\(model.assistantDisplayName)发消息",
                    readOnly: gate.isReadOnly
                )

                // Send or Stop button
                if model.isActiveMindSessionRunning && model.store.isHubConnected {
                    Button {
                        model.interruptActiveMindSession()
                    } label: {
                        KotoIOSComposerIcon(.stop)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("停止\(model.assistantDisplayName)回复")
                } else if model.currentMindDraftText.isEmpty && attachments.isEmpty && stagedRefs.isEmpty {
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
        .overlay(alignment: .top) {
            if !mentionCandidates.isEmpty {
                mentionAutocompleteBar(mentionCandidates)
            }
        }
    }

    private func mentionAutocompleteBar(_ candidates: [KotoMindMentionCandidate]) -> some View {
        ComposerSuggestions(items: candidates) { candidate in
            model.stageReference(candidate) { selection.insert("") }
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
                        Text("还没有会话，点击右上角新建或直接发送消息自动创建。")
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    } else {
                        ForEach(model.store.mindSessions, id: \.sessionId) { session in
                            let isSelected = (session.sessionId == model.activeMindSessionId)
                            Button {
                                model.selectMindSession(session.sessionId)
                                dismiss()
                            } label: {
                                HStack(spacing: 10) {
                                    KotoIcon(
                                        isSelected ? .sparkles : .messageSquare,
                                        size: KotoDesignTokens.Icon.Size.base,
                                        color: isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary
                                    )
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(session.title)
                                            .font(.system(size: 14, weight: isSelected ? .semibold : .medium))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                        Text("\(session.messageCount) 条消息 · \(session.status == .unknownTurn ? "需恢复确认" : (session.status == .running ? "回复中" : "就绪"))")
                                            .font(.system(size: 11.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    }
                                    Spacer()
                                    if isSelected {
                                        KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
                                    }
                                }
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button(role: .destructive) {
                                    model.pendingMindSessionDeletion = session
                                } label: {
                                    KotoIconLabel("删除", icon: .trash, size: KotoDesignTokens.Icon.Size.base)
                                }
                                .disabled(!model.store.isHubConnected)

                                Button {
                                    model.beginRenamingMindSession(session)
                                } label: {
                                    KotoIconLabel("重命名", icon: .pencil, size: KotoDesignTokens.Icon.Size.base)
                                }
                                .tint(KotoDesignTokens.accentColor)
                                .disabled(!model.store.isHubConnected)
                            }
                        }
                    }
                }
            }
            .navigationTitle("\(model.assistantDisplayName)会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        model.createNewMindSession()
                        dismiss()
                    } label: {
                        KotoIconLabel("新建", icon: .plus, size: KotoDesignTokens.Icon.Size.base)
                    }
                    .disabled(!model.store.isHubConnected || model.isMutatingMindSession)
                }
            }
            .alert(
                "重命名会话",
                isPresented: Binding(
                    get: { model.renamingMindSession != nil },
                    set: { if !$0 { model.renamingMindSession = nil } }
                )
            ) {
                TextField("会话名称", text: $model.renameMindSessionDraft)
                Button("取消", role: .cancel) {
                    model.renamingMindSession = nil
                }
                Button("保存") {
                    model.commitRenameMindSession()
                }
            }
            .alert(
                "删除会话",
                isPresented: Binding(
                    get: { model.pendingMindSessionDeletion != nil },
                    set: { if !$0 { model.pendingMindSessionDeletion = nil } }
                ),
                presenting: model.pendingMindSessionDeletion
            ) { _ in
                Button("取消", role: .cancel) {
                    model.pendingMindSessionDeletion = nil
                }
                Button("删除", role: .destructive) {
                    model.confirmDeleteMindSession()
                }
            } message: { session in
                Text("确定永久删除「\(session.title)」？")
            }
        }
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

private struct MindAssistantBubble: ViewModifier {
    @Environment(\.conversationBubbleWidth) var width

    func body(content: Content) -> some View {
        content.kotoAssistantBubble().frame(width: width, alignment: .leading)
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

struct KotoIOSComposerInput: View {
    enum Destination { case mind, coding, newCoding }
    @Bindable var model: KotoIOSModel
    let destination: Destination
    let focus: Binding<Bool>
    let selection: ComposerSelection
    let skills: Set<String>?
    let placeholder: String
    let readOnly: Bool
    @State private var isFileImporterPresented = false
    @State private var isPhotosPickerPresented = false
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
        Menu {
            Group {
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
            if destination == .coding, model.activeCodingSession?.harnessId != nil {
                Button { model.openSessionSettingsSheet() } label: {
                    KotoIconLabel("会话设置", icon: .settings, size: KotoDesignTokens.Icon.Size.lg)
                }
            }
        } label: {
            KotoIOSComposerIcon(.plus)
        }
        .disabled(readOnly && destination == .mind)
        .accessibilityLabel("添加附件或引用")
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

        KotoIOSComposerEditor(draft: draft, focus: focus, selection: selection, skills: skills, placeholder: placeholder,
                              pasteAttachments: add)
            .id(draftKey)
            .frame(minHeight: 40)
            .overlay(alignment: focus.wrappedValue ? .leading : .center) {
                if draft.wrappedValue.isEmpty && !focus.wrappedValue {
                    Text(placeholder).foregroundStyle(.secondary).lineLimit(1).allowsHitTesting(false)
                }
            }
    }

    private func add(_ items: [KotoAttachmentImport]) {
        guard !readOnly, !items.isEmpty else { return }
        if destination == .newCoding {
            guard !model.creating, let token = model.newDraft.beginPhotoImport() else { return }
            Task {
                let failed = await model.newDraft.importFiles(items, token: token)
                if !failed.isEmpty { model.draftError = "部分附件无法读取，请重新选择" }
            }
        } else {
            model.stageAttachments(items, mind: destination == .mind)
        }
    }
}
