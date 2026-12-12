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
            .alert(
                "重命名 Mind Session",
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
                "删除 Mind Session",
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
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: KotoScrollGeometrySnapshot.self) { geometry in
                KotoScrollGeometrySnapshot(
                    contentOffsetY: geometry.contentOffset.y,
                    contentHeight: geometry.contentSize.height,
                    visibleHeight: geometry.containerSize.height,
                    topInset: geometry.contentInsets.top,
                    bottomInset: geometry.contentInsets.bottom
                )
            } action: { _, newSnapshot in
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
        let topPadding: CGFloat = (model.store.isGlobalPanicActive || !model.store.isHubConnected) ? 104 : 60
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
            } else {
                ForEach(entries) { entry in
                    transcriptRow(entry)
                }

                ForEach(historicalProposals, id: \.proposalId) { proposal in
                    dispatchProposalCard(proposal)
                }

                if let draft = activeDraft {
                    activeStreamingBlock(draft: draft, isRunning: isRunning)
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
        .padding(.horizontal, 16)
    }

    private var scrollToBottomButton: some View {
        Button {
            scrollFollowState.userDidTapScrollToBottom()
            scrollToBottomToken += 1
        } label: {
            Image(systemName: "arrow.down")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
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
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                ZStack {
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.accentColor.opacity(0.12))
                        .frame(width: 40, height: 40)
                    Image(systemName: "sparkles")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Mind · 随身跨机大脑")
                        .font(KotoDesignTokens.Typography.pageTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("\(model.onlineMachineCount)/\(model.store.machines.count) 台 Machine 在线")
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
            }

            Text("随时查询各台 Machine 的编码进展、审批跨机派发提案，或在下方输入 `@` / 点击芯片引用任意 `koto://` 上下文。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 28)
    }

    private var pinnedFocusStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Image(systemName: "pin.fill")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                ForEach(model.activeMindPinnedFocus, id: \.uri) { pin in
                    let chip = resolveChip(uri: pin.uri, explicitLabel: pin.label)
                    HStack(spacing: 5) {
                        Button {
                            if let target = chip.target {
                                model.navigateToContextReference(target)
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: chip.symbolName)
                                    .font(.system(size: 10.5))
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
                                Image(systemName: "xmark")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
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
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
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
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button {
                model.mindInlineErrorMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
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
                    KotoStreamingMarkdownView(markdown: text, isStreaming: false)
                    let inlineURIs = KotoMindReferenceParser.extractReferenceURIs(from: text)
                    if !inlineURIs.isEmpty {
                        referenceChipsRow(uris: inlineURIs, labelsByURI: [:], resolvedByURI: [:])
                    }
                }
            }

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
            Spacer(minLength: 40)
            VStack(alignment: .trailing, spacing: 6) {
                if !allURIs.isEmpty {
                    referenceChipsRow(uris: allURIs, labelsByURI: labelsByURI, resolvedByURI: resolvedByURI)
                }

                Text(text)
                    .font(KotoDesignTokens.Typography.body)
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
                KotoStreamingMarkdownView(markdown: draft.text, isStreaming: isRunning)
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
                        Image(systemName: chip.symbolName)
                            .font(.system(size: 10.5, weight: .medium))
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
        KotoIOSDispatchProposalCardView(
            proposal: proposal,
            isHubConnected: model.store.isHubConnected,
            isTargetMachineOnline: model.store.isTargetMachineOnlineForDispatch(proposal.targetMachineId),
            isTargetMachinePanicLocked: model.store.isMachinePanicLocked(proposal.targetMachineId),
            worktreePath: model.resolvedWorktreePath(for: proposal),
            isSubmitting: model.inFlightDispatchProposalIds.contains(proposal.proposalId),
            errorMessage: model.dispatchProposalErrorById[proposal.proposalId],
            onApprove: { editedPrompt, runtimeMode, interactionMode in
                model.approveDispatchProposal(
                    proposal,
                    editedPrompt: editedPrompt,
                    runtimeMode: runtimeMode,
                    interactionMode: interactionMode
                )
            },
            onReject: {
                model.rejectDispatchProposal(proposal)
            },
            onJumpToSession: {
                model.jumpToSession(from: proposal)
            }
        )
    }
}

// MARK: - Bottom Floating Liquid Glass Mind Composer

struct KotoIOSMindFloatingComposer: View {
    @Bindable var model: KotoIOSModel
    @State private var isFileImporterPresented: Bool = false
    @State private var isPhotosPickerPresented: Bool = false
    @State private var selectedPhotoItem: PhotosPickerItem?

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
                                    Image(systemName: chip.symbolName)
                                        .font(.system(size: 10.5))
                                    Text(chip.title)
                                        .font(.system(size: 11.5, weight: .medium))
                                        .lineLimit(1)
                                    Button {
                                        model.removeStagedReference(uri: ref.uri)
                                    } label: {
                                        Image(systemName: "xmark")
                                            .font(.system(size: 9, weight: .bold))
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
                                    Image(systemName: attachment.kind == .image ? "photo" : "doc")
                                        .font(.system(size: 10.5))
                                    Text(attachment.filename)
                                        .font(.system(size: 11.5, weight: .medium))
                                        .lineLimit(1)
                                    Button {
                                        model.removePendingAttachment(attachmentId: attachment.attachmentId)
                                    } label: {
                                        Image(systemName: "xmark")
                                            .font(.system(size: 9, weight: .bold))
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
                    // + Attachment / Photo menu
                    Menu {
                        Button {
                            isPhotosPickerPresented = true
                        } label: {
                            Label("从相册选择图片", systemImage: "photo")
                        }
                        Button {
                            isFileImporterPresented = true
                        } label: {
                            Label("选择文件附件", systemImage: "doc")
                        }
                        Button {
                            model.isReferencePickerPresented = true
                        } label: {
                            Label("引用 @koto:// 上下文", systemImage: "at")
                        }
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(
                                gate.isReadOnly
                                    ? KotoDesignTokens.Colors.textTertiary
                                    : KotoDesignTokens.Colors.textPrimary
                            )
                            .frame(width: 32, height: 32)
                            .contentShape(Circle())
                    }
                    .disabled(gate.isReadOnly)

                    // Direct @koto:// focus reference picker shortcut
                    Button {
                        model.isReferencePickerPresented = true
                    } label: {
                        Image(systemName: "at")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .frame(width: 28, height: 32)
                    }
                    .buttonStyle(.plain)

                    // Multi-line text input (always editable so offline drafts are preserved!)
                    TextField(
                        gate.placeholder,
                        text: Binding(
                            get: { model.currentMindDraftText },
                            set: { model.currentMindDraftText = $0 }
                        ),
                        axis: .vertical
                    )
                    .font(KotoDesignTokens.Typography.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1...5)
                    .padding(.vertical, 5)

                    // Send or Stop button
                    if model.isActiveMindSessionRunning && model.store.isHubConnected {
                        Button {
                            model.interruptActiveMindSession()
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(width: 32, height: 32)
                                .background(Circle().fill(KotoDesignTokens.Colors.statusDanger))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("停止 Mind 回复")
                    } else {
                        Button {
                            model.sendMindMessage()
                        } label: {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 14, weight: .bold))
                                .foregroundStyle(.white)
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
                        .accessibilityLabel("发送给 Mind")
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .kotoFloatingComposerGlass(cornerRadius: 24)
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
            model.uploadMindAttachment(data: data, filename: url.lastPathComponent, mimeType: mimeType)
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
                    model.uploadMindAttachment(data: data, filename: "photo.jpg", mimeType: "image/jpeg")
                }
                selectedPhotoItem = nil
            }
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
                            Image(systemName: candidate.symbolName)
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.accentColor)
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
                Section("Mind Sessions") {
                    if model.store.mindSessions.isEmpty {
                        Text("暂无 Mind Session，点击右上角新建或直接发送消息自动创建。")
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
                                    Image(systemName: isSelected ? "sparkles" : "bubble.left")
                                        .foregroundStyle(
                                            isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary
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
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 12, weight: .semibold))
                                            .foregroundStyle(KotoDesignTokens.accentColor)
                                    }
                                }
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button(role: .destructive) {
                                    model.pendingMindSessionDeletion = session
                                } label: {
                                    Label("删除", systemImage: "trash")
                                }
                                .disabled(!model.store.isHubConnected)

                                Button {
                                    model.beginRenamingMindSession(session)
                                } label: {
                                    Label("重命名", systemImage: "pencil")
                                }
                                .tint(KotoDesignTokens.accentColor)
                                .disabled(!model.store.isHubConnected)
                            }
                        }
                    }
                }
            }
            .navigationTitle("Mind 会话")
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
                        Label("新建", systemImage: "plus")
                    }
                    .disabled(!model.store.isHubConnected || model.isMutatingMindSession)
                }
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
        let stagedURIs = Set(model.currentMindStagedReferences.map(\.uri))
        return KotoMindMentionAutocompleteEngine.candidates(
            query: searchQuery,
            machines: model.store.machines,
            projects: model.store.projects,
            sessions: model.store.sessions,
            tasks: model.store.kanbanTasks,
            excludingURIs: stagedURIs,
            limit: 40
        )
    }

    var body: some View {
        NavigationStack {
            List {
                if candidates.isEmpty {
                    Text("没有可引用的 Machine / Project / Coding Session / Task")
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                } else {
                    ForEach(candidates) { candidate in
                        HStack(spacing: 10) {
                            Image(systemName: candidate.symbolName)
                                .foregroundStyle(KotoDesignTokens.accentColor)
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
                                    Image(systemName: "pin")
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                            }
                        }
                    }
                }
            }
            .searchable(text: $searchQuery, prompt: "搜索 Machine / Project / 会话 / Task")
            .navigationTitle("引用 @koto:// 上下文")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}
