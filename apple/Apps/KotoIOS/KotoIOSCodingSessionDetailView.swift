import KotoCore
import KotoDesign
import KotoProtocol
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Minimal iOS 26 Coding Session detail page (Issue #13, Issue #57, docs/spec/koto-v1.md §5.2 / §5.3, ADR-0004/0006).
///
/// Architectural invariants strictly enforced:
/// - **Top bar**: ONLY left circular Liquid Glass back button, 2-line title/subtitle (`session.title` / `Project · Machine`),
///   and right single Liquid Glass simplified Diff toggle button. NO terminal, NO file tree, NO stacked status pill bars.
/// - **Diff view**: Per-file expandable read-only Unified Diff backed by `KotoDiffWeb` (`readOnly: true`, `viewMode: "unified"`)
///   fetched on-demand and cached by `diffHash`. Zero stage/unstage/discard/line-quote write actions.
/// - **Session timeline body**: Solid opaque surface (§5.3) with `✦ 由 Mind 跨机派发` user bubble annotation, Harness Markdown replies,
///   nested collapsible thinking & tool call rows, inline `KotoIOSRuntimeRequestCardView`, and smart stick-to-bottom scroll.
/// - **Floating Liquid Glass composer**: `+` attachment picker (Photos/Files + `>32 KiB` auto-attachment), multiline input
///   (`steer` live injection or automatic next-turn queue fallback), Harness icon + `▾` (opens「会话设置」Sheet),
///   and smart Send/Interrupt button (`running && empty -> ■ red interrupt`, typing text immediately flips to `↑ send`).
struct KotoIOSCodingSessionDetailView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: KotoIOSModel

    @State private var scrollFollowState = KotoStreamScrollFollowState()
    @State private var isUserScrollDragging = false
    @State private var scrollToBottomToken = 0
    @State private var edgeSwipeOffset: CGFloat = 0

    var body: some View {
        ZStack(alignment: .top) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            if model.isCodingDiffViewActive {
                simplifiedReadOnlyDiffView
            } else {
                sessionTimelineView
            }

            // Minimal Liquid Glass Top Bar (Back orb + 2-line Title/Subtitle + Simplified Diff button)
            minimalTopBar
                .padding(.top, 6)
        }
        .offset(x: edgeSwipeOffset)
        .simultaneousGesture(leftEdgeSwipeBackGesture, isEnabled: !model.isCodingDiffViewActive)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !model.isCodingDiffViewActive {
                bottomComposerInset
            }
        }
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
        .onChange(of: model.isCodingDiffViewActive) { _, isActive in
            if isActive {
                edgeSwipeOffset = 0
            }
        }
        .onChange(of: model.activeCodingSessionDetail?.latestDiff?.diffHash) { _, _ in
            Task {
                await model.refreshActiveCodingDiffSummary()
            }
        }
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.isCodingDiffViewActive)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.store.lastNotice)
        .animation(KotoMotion.quick(reduceMotion: reduceMotion), value: model.transientFeedback)
        .sensoryFeedback(.selection, trigger: model.isCodingDiffViewActive)
    }

    /// Interactive damped left-edge swipe-back gesture matching native iOS navigation ergonomics.
    /// Disabled while the read-only Diff WebView is active so horizontal diff panning is never hijacked.
    private var leftEdgeSwipeBackGesture: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .global)
            .onChanged { value in
                guard !model.isCodingDiffViewActive,
                      value.startLocation.x <= 28,
                      value.translation.width > 0,
                      abs(value.translation.width) > abs(value.translation.height) * 1.3 else {
                    return
                }
                // Apply gentle rubber-band damping above 140pt so the swipe feels crisp and controlled.
                let raw = value.translation.width
                edgeSwipeOffset = raw <= 140 ? raw : 140 + (raw - 140) * 0.35
            }
            .onEnded { value in
                let isHorizontalDominant = value.translation.width > 0
                    && abs(value.translation.width) > abs(value.translation.height) * 1.3
                let shouldDismiss = !model.isCodingDiffViewActive
                    && value.startLocation.x <= 28
                    && isHorizontalDominant
                    && (value.translation.width > 96 || value.predictedEndTranslation.width > 180)
                if shouldDismiss {
                    withAnimation(KotoMotion.spring(reduceMotion: reduceMotion)) {
                        edgeSwipeOffset = 0
                        model.closeCodingSession()
                    }
                } else {
                    withAnimation(KotoMotion.spring(reduceMotion: reduceMotion)) {
                        edgeSwipeOffset = 0
                    }
                }
            }
    }

    // MARK: - Minimal Top Bar (STRICT Issue #13 Skeleton)

    private var minimalTopBar: some View {
        let session = model.activeCodingSession
        let titleText = (session?.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? session!.title
            : "Coding Session"
        let diffPresentation = model.activeCodingDiffPresentation
        let diffFileCount = diffPresentation.files.count

        return KotoFloatingGlassGroup(spacing: 10) {
            HStack(spacing: 10) {
                // Left circular Liquid Glass back button (always closes back to `会话` list)
                Button {
                    model.closeCodingSession()
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .frame(width: 40, height: 40)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .kotoFloatingOrbGlass(interactive: true)
                .accessibilityLabel("返回会话列表")

                // Center 2-line title / subtitle (`Session Title` / `Project · Machine`)
                VStack(alignment: .center, spacing: 1) {
                    Text(titleText)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                    Text(model.activeCodingSubtitle)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .kotoFloatingControlGlass(interactive: false)

                // Right single Liquid Glass Simplified Diff button
                Button {
                    model.toggleCodingDiffView()
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: model.isCodingDiffViewActive ? "bubble.left.and.bubble.right" : "doc.text.magnifyingglass")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(
                                model.isCodingDiffViewActive
                                    ? KotoDesignTokens.accentColor
                                    : KotoDesignTokens.Colors.textPrimary
                            )
                            .frame(width: 40, height: 40)
                            .contentShape(Circle())

                        if !model.isCodingDiffViewActive && diffFileCount > 0 {
                            Text(diffFileCount > 99 ? "99+" : "\(diffFileCount)")
                                .font(.system(size: 9.5, weight: .bold, design: .rounded))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 4.5)
                                .padding(.vertical, 1.5)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.accentColor)
                                )
                                .offset(x: 3, y: -2)
                        }
                    }
                }
                .buttonStyle(.plain)
                .kotoFloatingOrbGlass(
                    tint: model.isCodingDiffViewActive ? KotoDesignTokens.accentColor.opacity(0.2) : nil,
                    interactive: true
                )
                .accessibilityLabel(model.isCodingDiffViewActive ? "切回会话流" : "查看只读 Unified Diff")
            }
            .padding(.horizontal, 16)
        }
    }

    // MARK: - Session Timeline (Solid Opaque Content Surface)

    private var sessionTimelineView: some View {
        let session = model.activeCodingSession
        let timeline = model.activeCodingTimeline
        let isMindOrigin = (session?.origin == .mind)
        let firstUserEntryId: String? = timeline.items.first(where: { item in
            if case .entry(let entry) = item, case .userMessage = entry.kind {
                return true
            }
            return false
        })?.id

        let streamSignature = [
            model.activeCodingSessionId ?? "none",
            "\(timeline.items.count)",
            "\(timeline.pendingRuntimeRequests.count)",
            "\(timeline.activeStream?.markdown.count ?? 0)",
            "\(timeline.activeStream?.thinking.count ?? 0)",
            "\(timeline.activeStream?.toolCalls.count ?? 0)",
            "\(timeline.activeStream?.isRunning ?? false)",
        ].joined(separator: "|")

        return ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let inlineError = model.codingInlineErrorMessage, !inlineError.isEmpty {
                        inlineErrorCard(inlineError)
                    }

                    if let session, let sourceSessionId = session.handoffFromSessionId {
                        handoffLineageBanner(session: session, sourceSessionId: sourceSessionId)
                    }

                    if timeline.items.isEmpty && timeline.activeStream == nil && timeline.pendingRuntimeRequests.isEmpty {
                        emptySessionTimelinePlaceholder(session: session)
                    } else {
                        ForEach(timeline.items) { item in
                            timelineItemRow(
                                item,
                                annotateAsMindDispatched: isMindOrigin && (item.id == firstUserEntryId),
                                sourceMindSessionId: session?.sourceMindSessionId
                            )
                        }

                        if let activeStream = timeline.activeStream {
                            activeStreamingBlock(activeStream)
                        }

                        ForEach(timeline.pendingRuntimeRequests, id: \.requestId) { request in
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
                    }

                    Color.clear
                        .frame(height: 14)
                        .id("ios-coding-bottom")
                }
                .padding(.top, 64)
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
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
            .onChange(of: model.activeCodingSessionId) { _, _ in
                scrollFollowState.resetForSessionSwitch()
                proxy.scrollTo("ios-coding-bottom", anchor: .bottom)
            }
            .onChange(of: streamSignature) { _, _ in
                guard scrollFollowState.isPinnedToBottom else { return }
                proxy.scrollTo("ios-coding-bottom", anchor: .bottom)
            }
            .onChange(of: scrollToBottomToken) { _, _ in
                withAnimation(.easeOut(duration: 0.18)) {
                    proxy.scrollTo("ios-coding-bottom", anchor: .bottom)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if scrollFollowState.showsScrollToBottomButton {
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
            }
        }
    }

    @ViewBuilder
    private func timelineItemRow(
        _ item: KotoTimelineItem,
        annotateAsMindDispatched: Bool,
        sourceMindSessionId: String?
    ) -> some View {
        switch item {
        case .toolCallGroup(_, let toolCalls):
            KotoToolCallGroupDisclosure(toolCalls: toolCalls)

        case .entry(let entry):
            switch entry.kind {
            case .userMessage(let text, let attachments, _, let deliveryState):
                userMessageBubble(
                    entryId: entry.id,
                    text: text,
                    attachments: attachments,
                    deliveryState: deliveryState,
                    annotateAsMindDispatched: annotateAsMindDispatched,
                    sourceMindSessionId: sourceMindSessionId
                )

            case .assistantMessage(let text):
                KotoStreamingMarkdownView(markdown: text, isStreaming: false)

            case .thinking(let text):
                KotoThinkingDisclosure(text: text, isStreaming: false, initiallyExpanded: false)

            case .toolCall(let summary):
                KotoToolCallDisclosure(toolCall: summary, initiallyExpanded: false)

            case .turnStatus(let status, let stopReason, let errorMessage):
                turnStatusRow(status: status, stopReason: stopReason, errorMessage: errorMessage)

            case .handoffReceived(let brief):
                handoffBriefCard(brief)

            case .runtimeRequest, .strategyUpdated, .harnessLifecycle:
                EmptyView()
            }
        }
    }

    private func userMessageBubble(
        entryId: String,
        text: String,
        attachments: [KotoAttachmentMetadata],
        deliveryState: TranscriptDeliveryState,
        annotateAsMindDispatched: Bool,
        sourceMindSessionId: String?
    ) -> some View {
        HStack {
            Spacer(minLength: 36)
            VStack(alignment: .trailing, spacing: 6) {
                if annotateAsMindDispatched {
                    Button {
                        if let sourceMindSessionId {
                            model.jumpToSourceMindSession(sourceMindSessionId)
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text("✦ 由 Mind 跨机派发")
                                .font(.system(size: 11, weight: .semibold))
                            if sourceMindSessionId != nil {
                                Image(systemName: "arrow.up.right")
                                    .font(.system(size: 9, weight: .bold))
                            }
                        }
                        .foregroundStyle(KotoDesignTokens.accentColor)
                    }
                    .buttonStyle(.plain)
                    .disabled(sourceMindSessionId == nil)
                }

                VStack(alignment: .leading, spacing: 6) {
                    if !attachments.isEmpty {
                        KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
                            ForEach(attachments, id: \.attachmentId) { att in
                                HStack(spacing: 4) {
                                    Image(systemName: att.kind == .image ? "photo" : "doc.text")
                                        .font(.system(size: 10.5))
                                    Text(att.filename)
                                        .font(.system(size: 11, weight: .medium))
                                        .lineLimit(1)
                                }
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                                )
                            }
                        }
                    }

                    Text(text)
                        .font(KotoDesignTokens.Typography.body)
                        .lineSpacing(KotoDesignTokens.Typography.LineSpacing.body)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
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
                case .failed(let error):
                    HStack(spacing: 8) {
                        Text(error.message)
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                            .lineLimit(2)
                        if model.isActiveCodingSessionWritable {
                            Button("重试") {
                                model.retryFailedCodingUserMessage(entryId: entryId)
                            }
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                        }
                    }
                case .confirmed:
                    EmptyView()
                }
            }
        }
    }

    private func activeStreamingBlock(_ stream: KotoActiveStreamPresentation) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !stream.thinking.isEmpty {
                KotoThinkingDisclosure(text: stream.thinking, isStreaming: stream.isRunning, initiallyExpanded: false)
            }
            if !stream.toolCalls.isEmpty {
                if stream.toolCalls.count == 1 {
                    KotoToolCallDisclosure(toolCall: stream.toolCalls[0], initiallyExpanded: false)
                } else {
                    KotoToolCallGroupDisclosure(toolCalls: stream.toolCalls)
                }
            }
            if !stream.markdown.isEmpty {
                KotoStreamingMarkdownView(markdown: stream.markdown, isStreaming: stream.isRunning)
            } else if stream.isRunning {
                KotoStreamingPulseIndicator()
            }
        }
    }

    @ViewBuilder
    private func turnStatusRow(status: KotoTurnStatus, stopReason: String?, errorMessage: String?) -> some View {
        switch status {
        case .failed:
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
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
        case .interrupted:
            HStack(spacing: 6) {
                Image(systemName: "stop.circle")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                Text("当前回合已中断")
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
                Image(systemName: "arrow.triangle.swap")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                Text("Handoff 接力自 \(model.store.handoffSourceMachineName(for: session) ?? "前序会话")")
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
                Image(systemName: "doc.text.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                Text("结构化 Handoff 简报 · \(brief.sourceTitle)")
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
            Text(model.isActiveCodingSessionWritable ? "会话已就绪" : "离线只读浏览")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text(
                model.isActiveCodingSessionWritable
                    ? "输入指令即可追问或干预，点击右下角 Harness 图标可调整模型、Thinking 与执行策略。"
                    : "目标 Machine 当前离线，仅支持查阅本地缓存的历史转录与 Diff 摘要。"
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
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button {
                model.codingInlineErrorMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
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
                    Text("只读 Unified Diff")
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
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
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
                        Image(systemName: "wifi.slash")
                            .font(.system(size: 11))
                        Text("目标 Machine 离线 · 仅展示只读变更索引与本地已缓存补丁")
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
                        icon: "folder.badge.questionmark",
                        title: "非 Git 工作区",
                        subtitle: "当前 Coding Session 工作目录未初始化为 Git 仓库。"
                    )
                } else if diff.isEmpty {
                    diffEmptyCard(
                        icon: "checkmark.circle",
                        title: model.isLoadingCodingDiffSummary ? "正在读取工作区变更…" : "当前工作区无未提交变更",
                        subtitle: "有代码改动后，点击文件名即可按 diffHash 按需展开只读 Unified Diff。"
                    )
                } else {
                    LazyVStack(spacing: 10) {
                        ForEach(diff.files) { file in
                            expandableDiffFileCard(file)
                        }
                    }
                }
            }
            .padding(.top, 64)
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

                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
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
                            Text("按 diffHash 拉取补丁中…")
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
                                    Label("重新加载只读 Unified Diff", systemImage: "arrow.clockwise")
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
                            Label("重新加载只读 Unified Diff", systemImage: "arrow.clockwise")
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

    private func diffEmptyCard(icon: String, title: String, subtitle: String) -> some View {
        VStack(spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 28))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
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
            if let notice = model.store.lastNotice {
                KotoTransientNoticeToastView(notice: notice) {
                    if model.store.lastNotice == notice {
                        model.dismissTransientNotice()
                    }
                }
                .padding(.horizontal, 16)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if let feedback = model.transientFeedback {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                    Text(feedback)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .kotoFloatingControlGlass(interactive: false)
                .padding(.horizontal, 16)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            KotoIOSCodingFloatingComposer(model: model) {
                scrollFollowState.userDidSendMessage()
                scrollToBottomToken += 1
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 6)
        }
        .padding(.top, 6)
        .background {
            LinearGradient(
                stops: [
                    .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0), location: 0.0),
                    .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.84), location: 0.45),
                    .init(color: KotoDesignTokens.Colors.canvasBackground, location: 0.88),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        }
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
    let onDidSubmitMessage: () -> Void

    @State private var isFileImporterPresented = false
    @State private var isPhotosPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?

    var body: some View {
        let gate = model.activeCodingComposerGate
        let actionState = model.activeCodingActionButtonState
        let session = model.activeCodingSession
        let pendingAttachments = model.activeCodingPendingAttachments

        VStack(alignment: .leading, spacing: 6) {
            if let offlineNotice = gate.offlineNotice, gate.isReadOnly {
                HStack(spacing: 5) {
                    Image(systemName: "wifi.slash")
                        .font(.system(size: 10.5, weight: .semibold))
                    Text(offlineNotice)
                        .font(.system(size: 11, weight: .medium))
                        .lineLimit(1)
                }
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                .padding(.horizontal, 10)
            }

            VStack(alignment: .leading, spacing: 8) {
                if !pendingAttachments.isEmpty || model.codingPendingUploadCount > 0 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(pendingAttachments, id: \.attachmentId) { att in
                                HStack(spacing: 4) {
                                    Image(systemName: att.kind == .image ? "photo" : "doc.text")
                                        .font(.system(size: 10.5))
                                    Text(att.filename)
                                        .font(.system(size: 11.5, weight: .medium))
                                        .lineLimit(1)
                                    Button {
                                        model.removeCodingPendingAttachment(attachmentId: att.attachmentId)
                                    } label: {
                                        Image(systemName: "xmark")
                                            .font(.system(size: 9, weight: .bold))
                                    }
                                    .buttonStyle(.plain)
                                }
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                                )
                            }

                            if model.codingPendingUploadCount > 0 {
                                HStack(spacing: 4) {
                                    ProgressView()
                                        .controlSize(.mini)
                                    Text("上传中…")
                                        .font(.system(size: 11))
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                            }
                        }
                    }
                }

                HStack(alignment: .bottom, spacing: 8) {
                    // `+` attachment picker
                    Menu {
                        Button {
                            isPhotosPickerPresented = true
                        } label: {
                            Label("照片与截图", systemImage: "photo")
                        }
                        Button {
                            isFileImporterPresented = true
                        } label: {
                            Label("选择文件", systemImage: "doc")
                        }
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(
                                gate.isReadOnly
                                    ? KotoDesignTokens.Colors.textTertiary
                                    : KotoDesignTokens.Colors.textSecondary
                            )
                            .frame(width: 32, height: 32)
                            .contentShape(Circle())
                    }
                    .disabled(gate.isReadOnly)
                    .accessibilityLabel("添加附件")

                    // Multiline prompt input (preserves draft offline!)
                    TextField(
                        gate.placeholder,
                        text: Binding(
                            get: { model.activeCodingDraftText },
                            set: { model.handleCodingDraftChange($0) }
                        ),
                        axis: .vertical
                    )
                    .font(KotoDesignTokens.Typography.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1...5)
                    .padding(.vertical, 6)

                    // Harness icon + `▾` -> opens 「会话设置」 Sheet
                    if let harnessId = session?.harnessId {
                        Button {
                            model.openSessionSettingsSheet()
                        } label: {
                            HStack(spacing: 3) {
                                KotoHarnessBadge(harnessId: harnessId, showsLabel: false, iconSize: 16)
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            }
                            .padding(.horizontal, 7)
                            .frame(height: 32)
                            .background(
                                Capsule()
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.8))
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("会话设置")
                    }

                    // Smart Send / Interrupt button
                    smartActionButton(actionState)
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
            model.uploadCodingAttachment(data: data, filename: url.lastPathComponent, mimeType: mimeType)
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
                    model.uploadCodingAttachment(data: data, filename: "photo.jpg", mimeType: "image/jpeg")
                }
                selectedPhotoItem = nil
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
                Image(systemName: "stop.fill")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 32, height: 32)
                    .background(
                        Circle()
                            .fill(
                                isEnabled
                                    ? KotoDesignTokens.Colors.statusDanger
                                    : KotoDesignTokens.Colors.statusDanger.opacity(0.35)
                            )
                    )
            }
            .buttonStyle(.plain)
            .disabled(!isEnabled)
            .accessibilityLabel(state.accessibilityLabel)

        case .send(_, let isEnabled):
            Button {
                model.sendCodingPrompt()
                onDidSubmitMessage()
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 32, height: 32)
                    .background(
                        Circle()
                            .fill(
                                isEnabled
                                    ? KotoDesignTokens.accentColor
                                    : KotoDesignTokens.Colors.textTertiary.opacity(0.45)
                            )
                    )
            }
            .buttonStyle(.plain)
            .disabled(!isEnabled)
            .accessibilityLabel(state.accessibilityLabel)
        }
    }
}
