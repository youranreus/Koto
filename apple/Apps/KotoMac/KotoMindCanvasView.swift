import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// High-whitespace solid opaque Mind Session canvas for KotoMac.
/// Strictly obeys docs/spec/koto-v1.md §5.3:
/// - Content canvas & message rows remain 100% solid opaque (never blurred/glass).
/// - Strong Liquid Glass is reserved ONLY for the top centered Mind capsule and bottom floating composer shell.
struct KotoMindCanvasView: View {
    private static let topbarCapsuleHeight: CGFloat = 38

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoMacWorkbenchModel
    var showsTopHeader: Bool = true
    private let avatarStore = KotoAssistantAvatarStore.shared
    @State private var bottomInsetHeight: CGFloat = 140
    @State private var scrollFollowState = KotoStreamScrollFollowState()
    @State private var isUserScrollDragging = false
    @State private var scrollToBottomRequestToken = 0
    @State private var freshlyCompletedTurnIds: Set<String> = []
    @State private var wasMindRunning = false
    @State private var baselineAssistantTurnIdWhenRunStarted: String?
    @State private var awaitingFreshTurnEntryAfterRun = false
    @State private var isHeaderPillHovered = false

    var body: some View {
        ZStack(alignment: .top) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            Group {
                if !model.store.isHubConfigured && model.store.mindSessions.isEmpty {
                    hubUnpairedSetupView
                } else {
                    mindSessionBody
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            // Bottom smooth gradient fade + floating composer dock & notices
            if model.store.isHubConfigured || !model.store.mindSessions.isEmpty {
                let showsScrollToBottom = model.activeMindSession != nil && scrollFollowState.showsScrollToBottomButton

                VStack(spacing: KotoDesignTokens.Spacing.sm) {
                    if let notice = model.store.lastNotice {
                        KotoTransientNoticeToastView(notice: notice) {
                            if model.store.lastNotice == notice {
                                model.dismissTransientNotice()
                            }
                        }
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }

                    HStack {
                        Spacer(minLength: 0)
                        KotoMindComposerView(model: model, autoFocusOnAppear: model.isMindViewActive && model.store.isHubConnected)
                        Spacer(minLength: 0)
                    }
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.bottom, KotoDesignTokens.Spacing.md)
                .padding(.top, 28)
                .background(alignment: .bottom) {
                    LinearGradient(
                        stops: [
                            .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.0), location: 0.0),
                            .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.9), location: 0.35),
                            .init(color: KotoDesignTokens.Colors.canvasBackground, location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .allowsHitTesting(false)
                }
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    if newHeight > 0 {
                        bottomInsetHeight = newHeight
                    }
                }
                .overlay(alignment: .top) {
                    ZStack(alignment: .bottom) {
                        LinearGradient(
                            stops: [
                                .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.0), location: 0.0),
                                .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.82), location: 1.0),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        .frame(height: 52)
                        .allowsHitTesting(false)

                        scrollToBottomFloatingButton
                            .padding(.bottom, 8)
                    }
                    .offset(y: -24)
                    .opacity(showsScrollToBottom ? 1.0 : 0.0)
                    .scaleEffect(showsScrollToBottom ? 1.0 : 0.92, anchor: .bottom)
                    .allowsHitTesting(showsScrollToBottom)
                    .animation(
                        reduceMotion ? nil : .easeInOut(duration: 0.22),
                        value: showsScrollToBottom
                    )
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            }

            // Top smooth gradient fade + centered clickable Liquid Glass identity capsule
            if showsTopHeader {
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

                    mindTopHeaderBar
                        .padding(.top, 10)
                        .padding(.bottom, 6)
                        .padding(.horizontal, 16)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
        }
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: scrollFollowState.showsScrollToBottomButton)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.lastNotice)
    }

    // MARK: - Top Compact Centered Clickable Identity Capsule

    private var mindTopHeaderBar: some View {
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

                if isHeaderPillHovered {
                    KotoIcon(.chevronRight, size: KotoDesignTokens.Icon.Size.sm)
                        .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
                        .transition(.opacity.combined(with: .move(edge: .leading)))
                }
            }
            .padding(.leading, 7)
            .padding(.trailing, isHeaderPillHovered ? 10 : 14)
            .frame(height: Self.topbarCapsuleHeight)
            .kotoFloatingControlGlass(interactive: true)
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .onHover { hovering in
            withAnimation(.easeOut(duration: 0.16)) {
                isHeaderPillHovered = hovering
            }
        }
        .help(model.isMindDrawerOpen ? "收起右侧抽屉" : "打开右侧抽屉")
        .frame(maxWidth: .infinity, alignment: .center)
    }

    // MARK: - Calm Unpaired / Offline Setup Prompt

    private var hubUnpairedSetupView: some View {
        VStack(spacing: KotoDesignTokens.Spacing.lg) {
            ZStack {
                Circle()
                    .fill(KotoDesignTokens.accentColor.opacity(0.1))
                    .frame(width: 56, height: 56)
                KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.xl, motion: .hover)
                    .foregroundStyle(KotoDesignTokens.accentColor)
            }

            VStack(spacing: KotoDesignTokens.Spacing.xs) {
                Text("连接 Hub 以启用\(model.assistantDisplayName)")
                    .font(KotoDesignTokens.Typography.pageTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                Text("\(model.assistantDisplayName)运行在你的自建 Hub 上，跨所有已连接设备持有长期记忆、任务看板与全局开发上下文。未配对时本机工作台仍可独立使用。")
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 440)
            }

            Button {
                model.openSettings(tab: .hub)
            } label: {
                HStack(spacing: 6) {
                    KotoIcon(.network, size: KotoDesignTokens.Icon.Size.sm)
                    Text("前往设置配对 Hub")
                }
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .lg))
        }
        .padding(KotoDesignTokens.Spacing.xxl)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Session Timeline (Solid High-Whitespace Stream)

    private var mindSessionBody: some View {
        let detail = model.activeMindSessionDetail
        let entries = detail?.transcript ?? []
        let segments = KotoMindTurnGrouping.group(
            entries: entries,
            freshlyCompletedTurnIds: freshlyCompletedTurnIds
        )
        let activeDraft = detail?.activeDraft
        let isRunning = model.isActiveMindSessionRunning
        let unknownBanner = model.activeMindUnknownTurnPresentation
        let sessionProposals = model.activeMindSessionDispatchProposals
        let pendingSessionProposals = sessionProposals.filter { $0.status == .pending }
        let historicalSessionProposals = sessionProposals.filter { $0.status != .pending }

        let streamAutoScrollSignature = [
            model.activeMindSessionId ?? "none",
            "\(entries.count)",
            "\(sessionProposals.count)",
            "\(pendingSessionProposals.count)",
            "\(activeDraft?.text.count ?? 0)",
            "\(activeDraft?.reasoning.count ?? 0)",
            "\(activeDraft?.toolProgress.count ?? 0)",
            unknownBanner?.admissionId ?? "",
        ].joined(separator: "|")

        return ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                    if model.store.isGlobalPanicActive {
                        globalPanicInlineBanner
                    }

                    if let unknownBanner {
                        unknownTurnRecoveryBanner(unknownBanner)
                    }

                    if segments.isEmpty && sessionProposals.isEmpty && activeDraft == nil && !isRunning {
                        mindEmptySessionHero
                    } else {
                        ForEach(segments) { segment in
                            mindTranscriptSegmentRow(segment)
                        }

                        if !historicalSessionProposals.isEmpty {
                            ForEach(historicalSessionProposals, id: \.proposalId) { proposal in
                                dispatchProposalCard(proposal)
                            }
                        }

                        if let draft = activeDraft {
                            activeMindStreamBlock(draft: draft, isRunning: isRunning)
                        } else if isRunning {
                            KotoStreamingPulseIndicator()
                                .padding(.vertical, 4)
                        }

                        if !pendingSessionProposals.isEmpty {
                            ForEach(pendingSessionProposals, id: \.proposalId) { proposal in
                                dispatchProposalCard(proposal)
                            }
                        }
                    }

                    Color.clear
                        .frame(height: bottomInsetHeight + KotoDesignTokens.Spacing.md)
                        .id("mind-timeline-bottom")
                }
                .frame(maxWidth: 740, alignment: .leading)
                .padding(.top, 64)
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .frame(maxWidth: .infinity, alignment: .center)
            }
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
                freshlyCompletedTurnIds.removeAll()
                baselineAssistantTurnIdWhenRunStarted = nil
                awaitingFreshTurnEntryAfterRun = false
                wasMindRunning = model.isActiveMindSessionRunning
                scrollFollowState.resetForSessionSwitch()
                proxy.scrollTo("mind-timeline-bottom", anchor: .bottom)
            }
            .onChange(of: isRunning) { oldRunning, newRunning in
                let latestSegments = KotoMindTurnGrouping.group(entries: model.activeMindSessionDetail?.transcript ?? [])
                let latestAssistantId = latestSegments.reversed().first(where: {
                    if case .assistantTurn = $0 { return true }
                    return false
                })?.id

                if !oldRunning && newRunning {
                    baselineAssistantTurnIdWhenRunStarted = latestAssistantId
                    awaitingFreshTurnEntryAfterRun = false
                } else if oldRunning && !newRunning {
                    if let latestAssistantId, latestAssistantId != baselineAssistantTurnIdWhenRunStarted {
                        freshlyCompletedTurnIds.insert(latestAssistantId)
                        awaitingFreshTurnEntryAfterRun = false
                    } else {
                        awaitingFreshTurnEntryAfterRun = true
                    }
                }
                wasMindRunning = newRunning
            }
            .onChange(of: entries.count) { oldCount, newCount in
                if newCount > oldCount {
                    if let last = entries.last, case .userMessage = last.kind {
                        scrollFollowState.userDidSendMessage()
                        awaitingFreshTurnEntryAfterRun = false
                    } else if awaitingFreshTurnEntryAfterRun {
                        let latestSegments = KotoMindTurnGrouping.group(entries: entries)
                        if let latestAssistantId = latestSegments.reversed().first(where: {
                            if case .assistantTurn = $0 { return true }
                            return false
                        })?.id,
                           latestAssistantId != baselineAssistantTurnIdWhenRunStarted {
                            freshlyCompletedTurnIds.insert(latestAssistantId)
                            awaitingFreshTurnEntryAfterRun = false
                        }
                    }
                }
                if scrollFollowState.isPinnedToBottom {
                    withAnimation(.easeOut(duration: 0.14)) {
                        proxy.scrollTo("mind-timeline-bottom", anchor: .bottom)
                    }
                }
            }
            .onChange(of: streamAutoScrollSignature) { _, _ in
                guard scrollFollowState.isPinnedToBottom else { return }
                proxy.scrollTo("mind-timeline-bottom", anchor: .bottom)
            }
            .onChange(of: scrollToBottomRequestToken) { _, _ in
                withAnimation(.easeOut(duration: 0.18)) {
                    proxy.scrollTo("mind-timeline-bottom", anchor: .bottom)
                }
            }
        }
    }

    private var mindEmptySessionHero: some View {
        let anchor = model.mindAnchorPresentation
        return VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            HStack(spacing: 10) {
                ZStack {
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.accentColor.opacity(0.12))
                        .frame(width: 38, height: 38)
                    KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.lg, motion: .hover)
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(model.assistantDisplayName)
                        .font(KotoDesignTokens.Typography.pageTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text(anchor.subtitleText)
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
            }

            Text("你可以直接询问各台设备上的项目进展、复查待办任务，或在下方输入 `@` 引用任意跨设备项目、会话或任务，点击顶部「\(model.assistantDisplayName)」胶囊可随时打开右侧抽屉。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if !model.store.isHubConnected {
                HStack(spacing: 8) {
                    KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs)
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    Text("Hub 当前未连接，请检查网络或前往设置重新配对。")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Spacer(minLength: 0)
                    Button("Hub 设置") {
                        model.openSettings(tab: .hub)
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
                }
                .padding(12)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
            }
        }
        .padding(.top, 56)
    }

    // MARK: - Inline prompt.resolve_unknown Recovery Bar

    private func unknownTurnRecoveryBanner(_ banner: KotoMindUnknownTurnPresentation) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.base, variant: .fill)
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    .padding(.top, 1)

                VStack(alignment: .leading, spacing: 4) {
                    Text(banner.title)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    Text(banner.detailText)
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)

                    Text(banner.metadataText)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                Spacer(minLength: 0)
            }

            if let errorMessage = banner.errorMessage {
                Text(errorMessage)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            }

            HStack(spacing: 8) {
                Button {
                    model.confirmResolveUnknownMindTurn()
                } label: {
                    HStack(spacing: 6) {
                        if banner.isResolving {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            KotoIcon(.shieldCheck, size: KotoDesignTokens.Icon.Size.xs)
                        }
                        Text(banner.confirmButtonTitle)
                    }
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .md))
                .disabled(!banner.canConfirm)

                Spacer(minLength: 0)
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.08))
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.35), lineWidth: KotoDesignTokens.hairlineWidth)
        )
    }

    // MARK: - Transcript Segments

    @ViewBuilder
    private func mindTranscriptSegmentRow(_ segment: KotoMindTranscriptSegment) -> some View {
        switch segment {
        case .userMessage(let entry):
            if case .userMessage(let text, let references, let resolvedRefs, _, let deliveryState) = entry.kind {
                KotoMindUserMessageRow(
                    text: text,
                    references: references,
                    resolvedReferences: resolvedRefs,
                    deliveryState: deliveryState,
                    isRetrying: model.retryingMindEntryIds.contains(entry.id),
                    canRetry: model.store.isHubConnected,
                    resolveChip: { uri, label, resolved in
                        model.resolveReferenceChip(uri: uri, label: label, resolved: resolved)
                    },
                    onTapReference: { uri in
                        model.navigateToContextReference(uri: uri)
                    },
                    onRetry: {
                        model.retryFailedMindUserMessage(entryId: entry.id, text: text, references: references)
                    }
                )
            }

        case .assistantTurn(let group):
            KotoMindAssistantTurnRow(
                group: group,
                resolveChip: { uri in
                    model.resolveReferenceChip(uri: uri)
                },
                onTapReference: { uri in
                    model.navigateToContextReference(uri: uri)
                }
            )

        case .systemMessage(let entry):
            if case .systemMessage(let text) = entry.kind,
               !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                KotoMindSystemMessageRow(
                    text: text,
                    resolveChip: { uri in
                        model.resolveReferenceChip(uri: uri)
                    },
                    onTapReference: { uri in
                        model.navigateToContextReference(uri: uri)
                    }
                )
            }
        }
    }

    private func activeMindStreamBlock(draft: MindActiveTurnDraft, isRunning: Bool) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if !draft.reasoning.isEmpty {
                KotoThinkingDisclosure(
                    text: draft.reasoning,
                    isStreaming: isRunning && draft.text.isEmpty,
                    initiallyExpanded: false
                )
            }

            if !draft.toolProgress.isEmpty {
                let mapped = draft.toolProgress.enumerated().map { idx, payload in
                    KotoMindToolDisclosureMapper.mapProgress(payload, index: idx)
                }
                if mapped.count == 1 {
                    KotoToolCallDisclosure(toolCall: mapped[0])
                } else {
                    KotoToolCallGroupDisclosure(toolCalls: mapped)
                }
            }

            if let statusMessage = draft.statusMessage, !statusMessage.isEmpty, draft.text.isEmpty {
                HStack(spacing: 6) {
                    ProgressView()
                        .controlSize(.mini)
                    Text(statusMessage)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
            }

            if !draft.text.isEmpty {
                KotoStreamingMarkdownView(markdown: draft.text, isStreaming: isRunning, hugging: true)
                    .kotoAssistantBubble()
                    .frame(maxWidth: 560, alignment: .leading)
            } else if isRunning {
                KotoStreamingPulseIndicator()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func dispatchProposalCard(_ proposal: KotoDispatchProposal) -> some View {
        KotoDispatchProposalCardView(
            proposal: proposal,
            assistantDisplayName: model.assistantDisplayName,
            isHubConnected: model.store.isHubConnected,
            isTargetMachineOnline: model.isTargetMachineOnline(for: proposal),
            isTargetMachinePanicLocked: model.isTargetMachinePanicLocked(for: proposal),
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
            onJumpToSession: (proposal.dispatchedSessionId != nil || proposal.targetSessionId != nil)
                ? { model.jumpToCodingSession(fromProposal: proposal) }
                : nil
        )
    }

    private var globalPanicInlineBanner: some View {
        HStack(spacing: 10) {
            KotoIcon(.octagonAlert, size: KotoDesignTokens.Icon.Size.sm, variant: .fill)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)

            VStack(alignment: .leading, spacing: 2) {
                Text("全局紧急停止已激活")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                Text("所有跨设备派发已降级锁定为只读，待审批派发请求已作废。确认安全后可在右侧抽屉解除锁定。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

            Spacer(minLength: 4)

            Button("管理锁定") {
                model.selectMindDrawerTab(.overview)
            }
            .buttonStyle(.plain)
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.12))
            )
            .kotoPointerCursor()
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.08))
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusDanger.opacity(0.35), lineWidth: KotoDesignTokens.hairlineWidth)
        )
    }

    private var scrollToBottomFloatingButton: some View {
        Button {
            scrollFollowState.userDidTapScrollToBottom()
            scrollToBottomRequestToken += 1
        } label: {
            KotoIcon(.arrowDown, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.Colors.textPrimary)
                .frame(width: 32, height: 32)
                .kotoFloatingControlGlass(interactive: true)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .help("回到底部")
    }
}

// MARK: - Mind Message Rows with Clickable koto:// Cross-Machine Chips

private struct KotoMindUserMessageRow: View {
    let text: String
    let references: [KotoMindContextReferenceInput]
    let resolvedReferences: [KotoMindResolvedReference]
    let deliveryState: TranscriptDeliveryState
    let isRetrying: Bool
    let canRetry: Bool
    let resolveChip: (String, String?, KotoMindResolvedReference?) -> KotoMindReferenceChipPresentation
    let onTapReference: (String) -> Void
    let onRetry: () -> Void

    @State private var isHovered = false
    @State private var isCopyFeedbackActive = false

    private var uniqueChipPresentations: [KotoMindReferenceChipPresentation] {
        let resolvedByURI = Dictionary(
            resolvedReferences.map { ($0.canonicalUri, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        var seen = Set<String>()
        var result: [KotoMindReferenceChipPresentation] = []

        for ref in references {
            let canonical = KotoURIParser.canonicalizeContextReferenceURI(ref.uri) ?? ref.uri
            if seen.insert(canonical).inserted {
                result.append(resolveChip(canonical, ref.label, resolvedByURI[canonical]))
            }
        }
        for uri in KotoMindReferenceParser.extractReferenceURIs(from: text) {
            if seen.insert(uri).inserted {
                result.append(resolveChip(uri, nil, resolvedByURI[uri]))
            }
        }
        return result
    }

    var body: some View {
        let chips = uniqueChipPresentations
        let displayText = KotoMindPresentation.stripInjectedContextPrefix(text)

        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 6) {
                if !chips.isEmpty {
                    KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
                        ForEach(chips) { chip in
                            KotoMindReferenceChipButton(presentation: chip) {
                                onTapReference(chip.canonicalURI)
                            }
                        }
                    }
                    .frame(maxWidth: 520, alignment: .trailing)
                }

                Text(displayText)
                    .textSelection(.enabled)
                    .kotoUserBubble(accented: true)
                    .frame(maxWidth: 560, alignment: .trailing)

                HStack(spacing: 8) {
                    if case .pending = deliveryState {
                        HStack(spacing: 4) {
                            ProgressView()
                                .controlSize(.mini)
                            Text("发送中…")
                                .font(.system(size: 10.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    } else if case .failed(let error) = deliveryState {
                        HStack(spacing: 6) {
                            KotoIcon(.circleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill)
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                            Text(error.message)
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .lineLimit(1)
                            Button {
                                onRetry()
                            } label: {
                                Text(isRetrying ? "重试中…" : "重试")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.accentColor)
                            }
                            .buttonStyle(.plain)
                            .disabled(!canRetry || isRetrying)
                            .kotoPointerCursor(canRetry && !isRetrying)
                        }
                    }

                    KotoCopyFeedbackButton(
                        text: displayText,
                        label: "复制",
                        helpText: "复制消息",
                        onCopiedStateChange: { active in
                            isCopyFeedbackActive = active
                        }
                    )
                    .opacity(isHovered || isCopyFeedbackActive ? 1.0 : 0.0)
                    .allowsHitTesting(isHovered || isCopyFeedbackActive)
                }
                .frame(minHeight: 18)
            }
        }
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.14)) {
                isHovered = hovering
            }
        }
    }
}

private struct KotoMindAssistantTurnRow: View {
    let group: KotoMindAssistantTurnGroup
    let resolveChip: (String) -> KotoMindReferenceChipPresentation
    let onTapReference: (String) -> Void

    @State private var isHovered = false
    @State private var isCopyFeedbackActive = false

    private var inlineChips: [KotoMindReferenceChipPresentation] {
        KotoMindReferenceParser.extractReferenceURIs(from: group.finalReplyText).map { resolveChip($0) }
    }

    var body: some View {
        let chips = inlineChips

        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if group.hasWorkItems {
                KotoMindWorkGroupDisclosure(
                    summaryText: group.workSummaryText,
                    workItems: group.workItems,
                    initiallyExpanded: !group.isCollapsedByDefault
                )
            }

            if !group.finalReplyText.isEmpty {
                KotoStreamingMarkdownView(
                    markdown: group.finalReplyText,
                    isStreaming: false,
                    hugging: true
                )
                .kotoAssistantBubble()
                .frame(maxWidth: 560, alignment: .leading)
            }

            if !chips.isEmpty {
                KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
                    ForEach(chips) { chip in
                        KotoMindReferenceChipButton(presentation: chip) {
                            onTapReference(chip.canonicalURI)
                        }
                    }
                }
                .padding(.top, 2)
            }

            if !group.finalReplyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                HStack(spacing: 6) {
                    KotoCopyFeedbackButton(
                        text: group.finalReplyText,
                        label: "复制",
                        helpText: "复制回复全文",
                        onCopiedStateChange: { active in
                            isCopyFeedbackActive = active
                        }
                    )
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 20)
                .opacity(isHovered || isCopyFeedbackActive ? 1.0 : 0.0)
                .allowsHitTesting(isHovered || isCopyFeedbackActive)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.14)) {
                isHovered = hovering
            }
        }
    }
}

private struct KotoMindWorkGroupDisclosure: View {
    let summaryText: String
    let workItems: [KotoMindWorkItem]
    let initiallyExpanded: Bool

    @State private var isExpanded: Bool
    @State private var isHovered: Bool = false

    init(summaryText: String, workItems: [KotoMindWorkItem], initiallyExpanded: Bool) {
        self.summaryText = summaryText
        self.workItems = workItems
        self.initiallyExpanded = initiallyExpanded
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    KotoIcon(
                        .sparkles,
                        size: KotoDesignTokens.Icon.Size.xs,
                        color: KotoDesignTokens.Colors.iconTertiary
                    )

                    Text(summaryText)
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(
                            isHovered || isExpanded
                                ? KotoDesignTokens.Colors.textPrimary
                                : KotoDesignTokens.Colors.textSecondary
                        )

                    KotoIcon(
                        .chevronRight,
                        size: KotoDesignTokens.Icon.Size.xs,
                        color: KotoDesignTokens.Colors.iconTertiary
                    )
                    .rotationEffect(.degrees(isExpanded ? 90 : 0))
                    .opacity(isHovered || isExpanded ? 1.0 : 0.65)
                }
                .padding(.vertical, 3)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .onHover { hovering in
                isHovered = hovering
            }

            if isExpanded {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                    ForEach(workItems) { item in
                        switch item {
                        case .thinking(_, let text):
                            KotoThinkingDisclosure(
                                text: text,
                                isStreaming: false,
                                initiallyExpanded: workItems.count == 1
                            )

                        case .intermediateReply(_, let text):
                            Text(text)
                                .font(KotoDesignTokens.Typography.bodyCompact)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .textSelection(.enabled)
                                .padding(.vertical, 2)

                        case .toolCall(_, let summary):
                            KotoToolCallDisclosure(toolCall: summary)
                        }
                    }
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) {
                    Capsule()
                        .fill(KotoDesignTokens.Colors.borderTertiary)
                        .frame(width: 2)
                        .padding(.vertical, 2)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: initiallyExpanded) { _, newValue in
            if newValue {
                isExpanded = true
            }
        }
    }
}

private struct KotoMindSystemMessageRow: View {
    let text: String
    let resolveChip: (String) -> KotoMindReferenceChipPresentation
    let onTapReference: (String) -> Void

    private var inlineChips: [KotoMindReferenceChipPresentation] {
        KotoMindReferenceParser.extractReferenceURIs(from: text).map { resolveChip($0) }
    }

    var body: some View {
        let chips = inlineChips

        VStack(alignment: .leading, spacing: 6) {
            Text(text)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .textSelection(.enabled)

            if !chips.isEmpty {
                KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
                    ForEach(chips) { chip in
                        KotoMindReferenceChipButton(presentation: chip) {
                            onTapReference(chip.canonicalURI)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 2)
    }
}
