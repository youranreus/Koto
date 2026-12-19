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
    @State private var scrollFollowState = KotoStreamScrollFollowState()
    @State private var isUserScrollDragging = false
    @State private var scrollToBottomToken = 0

    var body: some View {
        mindTimelineScrollView
            .sheet(isPresented: $model.isMindSessionSwitcherPresented) {
                KotoIOSMindSessionSwitcherSheet(model: model)
            }
            .sheet(isPresented: $model.isReferencePickerPresented) {
                KotoIOSReferencePickerSheet(model: model)
            }
    }

    private var mindTimelineScrollView: some View {
        let detail = model.activeMindSessionDetail
        let entries = detail?.transcript ?? []
        let activeDraft = detail?.activeDraft
        let isRunning = model.isActiveMindSessionRunning
        let unknownBanner = model.activeMindUnknownTurnPresentation
        let proposals = model.activeMindSessionDispatchProposals
        let pendingProposals = proposals.filter { $0.status == .pending }
        let historicalProposals = proposals.filter { $0.status != .pending }

        let streamSignature = [
            model.activeMindSessionId ?? "none",
            "\(entries.count)",
            "\(proposals.count)",
            "\(activeDraft?.text.count ?? 0)",
            "\(activeDraft?.reasoning.count ?? 0)",
            "\(activeDraft?.toolProgress.count ?? 0)",
            unknownBanner?.admissionId ?? "",
        ].joined(separator: "|")

        return ScrollViewReader { proxy in
            ScrollView {
                mindTimelineContent(
                    entries: entries,
                    activeDraft: activeDraft,
                    isRunning: isRunning,
                    unknownBanner: unknownBanner,
                    historicalProposals: historicalProposals,
                    pendingProposals: pendingProposals
                )
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: KotoScrollGeometrySnapshot.self) { geometry in
                KotoScrollGeometrySnapshot(
                    contentOffsetY: geometry.contentOffset.y,
                    contentHeight: geometry.contentSize.height,
                    visibleHeight: geometry.containerSize.height,
                    topInset: geometry.contentInsets.top,
                    bottomInset: geometry.contentInsets.bottom
                )
            } action: { previous, newSnapshot in
                if scrollFollowState.isPinnedToBottom, !isUserScrollDragging,
                   previous.visibleHeight != newSnapshot.visibleHeight || previous.bottomInset != newSnapshot.bottomInset {
                    proxy.scrollTo("ios-mind-bottom", anchor: .bottom)
                }
                scrollFollowState.handleGeometryChange(newSnapshot, isUserDragging: isUserScrollDragging)
            }
            .onScrollPhaseChange { _, newPhase in
                isUserScrollDragging = (newPhase == .interacting || newPhase == .decelerating)
            }
            .onChange(of: model.activeMindSessionId) { _, _ in
                scrollFollowState.resetForSessionSwitch()
                proxy.scrollTo("ios-mind-bottom", anchor: .bottom)
            }
            .onChange(of: entries.count) { oldCount, newCount in
                handleEntriesCountChange(oldCount: oldCount, newCount: newCount, entries: entries, proxy: proxy)
            }
            .onChange(of: streamSignature) { _, _ in
                guard scrollFollowState.isPinnedToBottom else { return }
                proxy.scrollTo("ios-mind-bottom", anchor: .bottom)
            }
            .onChange(of: scrollToBottomToken) { _, _ in
                withAnimation(.easeOut(duration: 0.18)) {
                    proxy.scrollTo("ios-mind-bottom", anchor: .bottom)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if scrollFollowState.showsScrollToBottomButton {
                    scrollToBottomButton
                }
            }
        }
    }

    private func mindTimelineContent(
        entries: [MindTranscriptEntry],
        activeDraft: MindActiveTurnDraft?,
        isRunning: Bool,
        unknownBanner: KotoMindUnknownTurnPresentation?,
        historicalProposals: [KotoDispatchProposal],
        pendingProposals: [KotoDispatchProposal]
    ) -> some View {
        let topPadding: CGFloat = 12
        let isEmpty = entries.isEmpty
            && historicalProposals.isEmpty
            && pendingProposals.isEmpty
            && activeDraft == nil
            && !isRunning

        return VStack(alignment: .leading, spacing: 14) {
            if !model.activeMindPinnedFocus.isEmpty {
                pinnedFocusStrip
            }

            if let unknownBanner {
                unknownTurnRecoveryCard(unknownBanner)
            }

            if let inlineError = model.mindInlineErrorMessage, !inlineError.isEmpty {
                inlineErrorCard(inlineError)
            }

            if isEmpty {
                mindEmptyHero
                    .containerRelativeFrame(.vertical) { length, _ in max(0, length - 60) }
            } else {
                ForEach(entries.enumerated(), id: \.element.id) { index, entry in
                    if let date = KotoADETimestampFormatter.parseISO8601(entry.timestamp),
                       index == 0 || KotoADETimestampFormatter.parseISO8601(entries[index - 1].timestamp)
                        .map({ date.timeIntervalSince($0) >= 300 }) == true {
                        Text(date, format: .dateTime.month().day().hour().minute())
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .frame(maxWidth: .infinity)
                    }
                    transcriptRow(entry)
                }

                ForEach(historicalProposals, id: \.proposalId) { proposal in
                    dispatchProposalCard(proposal)
                }

                if let draft = activeDraft {
                    activeStreamingBlock(draft: draft, isRunning: isRunning)
                        .assistantBubble()
                } else if isRunning {
                    KotoStreamingPulseIndicator()
                        .padding(.vertical, 4)
                }

                ForEach(pendingProposals, id: \.proposalId) { proposal in
                    dispatchProposalCard(proposal)
                }
            }

            Color.clear
                .frame(height: 12)
                .id("ios-mind-bottom")
        }
        .padding(.top, topPadding)
        .padding(.bottom, 16)
        .padding(.horizontal, 19)
    }

    private var scrollToBottomButton: some View {
        Button {
            scrollFollowState.userDidTapScrollToBottom()
            scrollToBottomToken += 1
        } label: {
            KotoIcon(.arrowDown, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.Colors.textPrimary)
                .frame(width: 36, height: 36)
        }
        .buttonStyle(.plain)
        .kotoFloatingOrbGlass(interactive: true)
        .padding(.trailing, 16)
        .padding(.bottom, 10)
        .transition(.scale(scale: 0.85).combined(with: .opacity))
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
                    let chip = resolveChip(uri: pin.uri, explicitLabel: pin.label)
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

        case .assistantMessage(let text, let reasoning, _):
            VStack(alignment: .leading, spacing: 6) {
                if let reasoning, !reasoning.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    KotoThinkingDisclosure(text: reasoning, isStreaming: false)
                }
                if !text.isEmpty {
                    KotoStreamingMarkdownView(markdown: text, isStreaming: false, hugging: true)
                    let inlineURIs = KotoMindReferenceParser.extractReferenceURIs(from: text)
                    if !inlineURIs.isEmpty {
                        referenceChipsRow(uris: inlineURIs, labelsByURI: [:], resolvedByURI: [:])
                    }
                }
            }
            .assistantBubble()

        case .toolMessage(let toolName, let toolCallId, let text):
            let summary = KotoMindToolDisclosureMapper.mapToolMessage(
                entryId: entry.id,
                toolName: toolName,
                toolCallId: toolCallId,
                text: text
            )
            KotoToolCallDisclosure(toolCall: summary)

        case .systemMessage(let text):
            Text(text)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .padding(.vertical, 2)
        }
    }

    private func handleEntriesCountChange(
        oldCount: Int,
        newCount: Int,
        entries: [MindTranscriptEntry],
        proxy: ScrollViewProxy
    ) {
        if newCount > oldCount, let last = entries.last, case .userMessage = last.kind {
            scrollFollowState.userDidSendMessage()
        }
        if scrollFollowState.isPinnedToBottom {
            withAnimation(.easeOut(duration: 0.14)) {
                proxy.scrollTo("ios-mind-bottom", anchor: .bottom)
            }
        }
    }

    private func userBubble(
        text: String,
        references: [KotoMindContextReferenceInput],
        resolvedReferences: [KotoMindResolvedReference],
        deliveryState: TranscriptDeliveryState
    ) -> some View {
        let inlineURIs = KotoMindReferenceParser.extractReferenceURIs(from: text)
        var allURIs: [String] = []
        var seen = Set<String>()
        var labelsByURI: [String: String] = [:]
        for ref in references {
            if seen.insert(ref.uri).inserted { allURIs.append(ref.uri) }
            if let label = ref.label { labelsByURI[ref.uri] = label }
        }
        for uri in inlineURIs where seen.insert(uri).inserted {
            allURIs.append(uri)
        }
        let resolvedByURI = Dictionary(uniqueKeysWithValues: resolvedReferences.map { ($0.uri, $0) })

        return HStack {
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 6) {
                if !allURIs.isEmpty {
                    referenceChipsRow(uris: allURIs, labelsByURI: labelsByURI, resolvedByURI: resolvedByURI)
                }

                Text(text)
                    .font(.body)
                    .lineSpacing(KotoDesignTokens.Typography.LineSpacing.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .textSelection(.enabled)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 9)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                    )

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
            .containerRelativeFrame(.horizontal, alignment: .trailing) { width, _ in (width - 38) * 0.86 }
        }
    }

    private func activeStreamingBlock(draft: MindActiveTurnDraft, isRunning: Bool) -> some View {
        let toolSummaries = draft.toolProgress.enumerated().map { idx, payload in
            KotoMindToolDisclosureMapper.mapProgress(payload, index: idx)
        }

        return VStack(alignment: .leading, spacing: 8) {
            if !draft.reasoning.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                KotoThinkingDisclosure(text: draft.reasoning, isStreaming: isRunning)
            }
            if !toolSummaries.isEmpty {
                if toolSummaries.count == 1, let first = toolSummaries.first {
                    KotoToolCallDisclosure(toolCall: first)
                } else {
                    KotoToolCallGroupDisclosure(toolCalls: toolSummaries)
                }
            }
            if !draft.text.isEmpty || isRunning {
                KotoStreamingMarkdownView(markdown: draft.text, isStreaming: isRunning, hugging: true)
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
                let chip = resolveChip(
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

    private func resolveChip(
        uri: String,
        explicitLabel: String? = nil,
        resolved: KotoMindResolvedReference? = nil
    ) -> KotoMindReferenceChipPresentation {
        KotoMindReferenceParser.resolveChipPresentation(
            uri: uri,
            explicitLabel: explicitLabel,
            resolved: resolved,
            machinesById: model.store.machinesById,
            projectsById: model.store.projectsById,
            sessionsById: model.store.sessionsById,
            tasksById: model.store.kanbanTasksById
        )
    }

    private func dispatchProposalCard(_ proposal: KotoDispatchProposal) -> some View {
        KotoIOSBoundDispatchProposalCardView(model: model, proposal: proposal)
    }
}

// MARK: - Bottom Floating Liquid Glass Mind Composer

struct KotoIOSMindFloatingComposer: View {
    @Bindable var model: KotoIOSModel
    let focus: FocusState<Bool>.Binding

    var body: some View {
        let gate = model.mindComposerGate
        let stagedRefs = model.currentMindStagedReferences
        let attachments = model.currentMindPendingAttachments
        let mentionCandidates = model.mindMentionCandidates

        VStack(alignment: .leading, spacing: 6) {
            if !mentionCandidates.isEmpty {
                mentionAutocompleteBar(mentionCandidates)
            }

            VStack(alignment: .leading, spacing: 8) {
                if !stagedRefs.isEmpty || !attachments.isEmpty {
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
                        }
                    }
                }

                HStack(alignment: .bottom, spacing: 8) {
                    KotoIOSComposerInput(
                        model: model, destination: .mind, focus: focus,
                        placeholder: gate.isReadOnly ? gate.placeholder : "给\(model.assistantDisplayName)发消息",
                        readOnly: gate.isReadOnly
                    )

                    // Send or Stop button
                    if model.isActiveMindSessionRunning && model.store.isHubConnected {
                        Button {
                            model.interruptActiveMindSession()
                        } label: {
                            KotoIcon(.stop, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: .white)
                                .frame(width: 32, height: 32)
                                .background(Circle().fill(KotoDesignTokens.Colors.statusDanger))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("停止\(model.assistantDisplayName)回复")
                    } else if model.currentMindDraftText.isEmpty && attachments.isEmpty && stagedRefs.isEmpty {
                        Button { model.isReferencePickerPresented = true } label: {
                            KotoIcon(.atSign).frame(width: 32, height: 32)
                        }
                        .accessibilityLabel("添加引用")
                        .disabled(gate.isReadOnly)
                    } else {
                        Button {
                            model.sendMindMessage()
                        } label: {
                            KotoIcon(.arrowUp, size: KotoDesignTokens.Icon.Size.sm, color: .white)
                                .frame(width: 32, height: 32)
                                .background(
                                    Circle()
                                        .fill(
                                            gate.canSend
                                                ? KotoDesignTokens.accentColor
                                                : KotoDesignTokens.Colors.textTertiary.opacity(0.45)
                                        )
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(!gate.canSend)
                        .accessibilityLabel("发送给\(model.assistantDisplayName)")
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .kotoFloatingComposerGlass(cornerRadius: 24)
        }
    }

    private func mentionAutocompleteBar(_ candidates: [KotoMindMentionCandidate]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(candidates) { candidate in
                    Button {
                        model.stageReference(candidate, removeInlineTrigger: true)
                    } label: {
                        HStack(spacing: 5) {
                            KotoIcon(candidate.icon, size: 11, color: KotoDesignTokens.accentColor)
                            Text(candidate.title)
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            Capsule()
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                        .overlay(
                            Capsule()
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 2)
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

private extension View {
    func assistantBubble() -> some View {
        padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(KotoDesignTokens.Colors.bubbleAgent, in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.bubble, style: .continuous))
            .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in (width - 38) * 0.86 }
    }
}

struct KotoIOSComposerInput: View {
    enum Destination { case mind, coding }
    @Bindable var model: KotoIOSModel
    let destination: Destination
    let focus: FocusState<Bool>.Binding
    let placeholder: String
    let readOnly: Bool
    @State private var choosingFileReference = false
    @State private var isFileImporterPresented = false
    @State private var isPhotosPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?

    private var draft: Binding<String> {
        switch destination {
        case .mind:
            Binding(get: { model.currentMindDraftText }, set: { model.handleMindDraftChange($0) })
        case .coding:
            Binding(get: { model.activeCodingDraftText }, set: { model.handleCodingDraftChange($0) })
        }
    }

    var body: some View {
        Menu {
            Button { isPhotosPickerPresented = true } label: {
                KotoIconLabel("照片与截图", icon: .image)
            }
            Button { isFileImporterPresented = true } label: {
                KotoIconLabel("选择文件", icon: .file)
            }
            Button {
                if destination == .mind {
                    model.isReferencePickerPresented = true
                } else {
                    choosingFileReference = true
                }
            } label: {
                KotoIconLabel("添加引用", icon: .atSign)
            }
        } label: {
            KotoIcon(.plus).frame(width: 32, height: 32)
        }
        .disabled(readOnly)
        .accessibilityLabel("添加附件或引用")
        .sheet(isPresented: $choosingFileReference) {
            if let session = model.activeCodingSession {
                ProjectReferenceSheet(model: model, session: session)
            }
        }
        .fileImporter(
            isPresented: $isFileImporterPresented,
            allowedContentTypes: [.data, .image, .plainText, .pdf],
            allowsMultipleSelection: false
        ) { result in
            guard case .success(let urls) = result, let url = urls.first else { return }
            let didAccess = url.startAccessingSecurityScopedResource()
            defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { return }
            let mimeType = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            upload(data: data, filename: url.lastPathComponent, mimeType: mimeType)
        }
        .photosPicker(
            isPresented: $isPhotosPickerPresented,
            selection: $selectedPhotoItem,
            matching: .images
        )
        .onChange(of: selectedPhotoItem) { _, newItem in
            guard let newItem else { return }
            Task {
                if let data = try? await newItem.loadTransferable(type: Data.self) {
                    upload(data: data, filename: "photo.jpg", mimeType: "image/jpeg")
                }
                selectedPhotoItem = nil
            }
        }

        TextField(placeholder, text: draft, axis: .vertical)
            .focused(focus)
            .multilineTextAlignment(draft.wrappedValue.isEmpty && !focus.wrappedValue ? .center : .leading)
            .font(.body)
            .lineLimit(1...5)
            .padding(.vertical, 5)
    }

    private func upload(data: Data, filename: String, mimeType: String) {
        switch destination {
        case .mind: model.uploadMindAttachment(data: data, filename: filename, mimeType: mimeType)
        case .coding: model.uploadCodingAttachment(data: data, filename: filename, mimeType: mimeType)
        }
    }
}

private struct ProjectReferenceSheet: View {
    @Environment(\.dismiss) private var dismiss
    let model: KotoIOSModel
    let session: KotoCodingSession
    @State private var query = ""
    @State private var results: [KotoProjectFileSearchEntry] = []

    var body: some View {
        NavigationStack {
            List(results, id: \.relativePath) { file in
                Button {
                    guard model.activeCodingSessionId == session.sessionId else { return }
                    let token = KotoComposerPickerItem.file(
                        relativePath: file.relativePath, basename: file.basename, directory: file.directory,
                        isImage: file.isImage, fileExtension: file.fileExtension ?? ""
                    ).insertionToken
                    model.handleCodingDraftChange(model.activeCodingDraftText + token + " ")
                    dismiss()
                } label: {
                    HStack {
                        if file.isDirectory == true {
                            KotoIcon(.folder)
                        } else {
                            KotoFileIcon(path: file.relativePath)
                        }
                        Text(file.relativePath)
                    }
                }
                .buttonStyle(.plain)
            }
            .navigationTitle("引用项目文件")
            .searchable(text: $query, prompt: "搜索文件或文件夹")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
            }
            .task(id: query) {
                guard let cwd = session.worktreePath ?? model.store.projectsById[session.projectId]?.rootPath else { return }
                let files = await model.store.searchProjectFiles(machineId: session.machineId, cwd: cwd, query: query)
                guard !Task.isCancelled else { return }
                results = files
            }
        }
    }
}
