import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// High-whitespace solid opaque Mind conversation canvas for KotoMac.
/// Strictly obeys docs/spec/koto-v1.md §5.3:
/// - Content canvas & message rows remain 100% solid opaque (never blurred/glass).
/// - Strong Liquid Glass is reserved ONLY for the top centered Mind capsule and bottom floating composer shell.
struct KotoMindCanvasView: View {
    private static let topbarCapsuleHeight: CGFloat = 38

    @Bindable var model: KotoMacWorkbenchModel
    @State private var scrollFollowState = KotoStreamScrollFollowState()
    @State private var isUserScrollDragging = false
    @State private var scrollToBottomRequestToken = 0
    @State private var isSessionSwitcherPresented = false

    var body: some View {
        ZStack(alignment: .top) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            Group {
                if !model.store.isHubConfigured && model.store.mindSessions.isEmpty {
                    hubUnpairedSetupView
                } else {
                    mindConversationBody
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            centeredMindHeaderCapsule
                .padding(.top, 10)
                .padding(.horizontal, 16)
        }
        .overlay(alignment: .bottom) {
            if model.activeMindSession != nil && scrollFollowState.showsScrollToBottomButton {
                scrollToBottomFloatingButton
                    .padding(.bottom, 6)
                    .transition(.scale(scale: 0.85).combined(with: .opacity))
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.store.isHubConfigured || !model.store.mindSessions.isEmpty {
                HStack {
                    Spacer(minLength: 0)
                    KotoMindComposerView(model: model, autoFocusOnAppear: model.store.isHubConnected)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.bottom, KotoDesignTokens.Spacing.md)
                .padding(.top, KotoDesignTokens.Spacing.sm)
                .background {
                    LinearGradient(
                        stops: [
                            .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0), location: 0.0),
                            .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.84), location: 0.36),
                            .init(color: KotoDesignTokens.Colors.canvasBackground, location: 0.72),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .allowsHitTesting(false)
                }
            }
        }
        .animation(.easeInOut(duration: 0.16), value: scrollFollowState.showsScrollToBottomButton)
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
            Text("确定要删除「\(session.title)」吗？该 Mind Session 的历史对话记录将被永久移除。")
        }
    }

    // MARK: - Top Centered Liquid Glass Mind Capsule

    private var centeredMindHeaderCapsule: some View {
        let anchor = model.mindAnchorPresentation
        let sessionTitle = model.activeMindSession?.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasSessionTitle = sessionTitle != nil && !(sessionTitle?.isEmpty ?? true)

        return KotoFloatingGlassGroup(spacing: 8) {
            HStack(spacing: 8) {
                // Primary centered Mind name capsule: click toggles right Mind drawer
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        model.toggleMindDrawer()
                    }
                } label: {
                    HStack(spacing: 8) {
                        ZStack {
                            Circle()
                                .fill(KotoDesignTokens.accentColor.opacity(0.14))
                                .frame(width: 22, height: 22)
                            Image(systemName: "sparkles")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                        }

                        Text("Mind")
                            .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                        if hasSessionTitle, let title = sessionTitle {
                            Text("·")
                                .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            Text(title)
                                .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .frame(maxWidth: 220, alignment: .leading)
                        }

                        Circle()
                            .fill(anchor.hubStatusTint)
                            .frame(width: 6, height: 6)

                        if anchor.reviewPendingTaskCount > 0 {
                            Text("\(anchor.reviewPendingTaskCount)")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(
                                    Capsule()
                                        .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.14))
                                )
                        }

                        Image(systemName: model.isMindDrawerOpen ? "sidebar.right" : "chevron.down")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(
                                model.isMindDrawerOpen
                                    ? KotoDesignTokens.accentColor
                                    : KotoDesignTokens.Colors.textTertiary
                            )
                    }
                    .padding(.horizontal, 14)
                    .frame(height: Self.topbarCapsuleHeight)
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .kotoFloatingControlGlass(interactive: true)
                .kotoPointerCursor()
                .help(model.isMindDrawerOpen ? "收起右侧 Mind 抽屉" : "打开右侧 Mind 信息、Machine 态势与 Task 看板抽屉")

                if model.store.isHubConnected || !model.store.mindSessions.isEmpty {
                    Button {
                        isSessionSwitcherPresented.toggle()
                    } label: {
                        Image(systemName: "bubble.left.and.text.bubble.right")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(
                                isSessionSwitcherPresented
                                    ? KotoDesignTokens.accentColor
                                    : KotoDesignTokens.Colors.textSecondary
                            )
                            .frame(width: Self.topbarCapsuleHeight, height: Self.topbarCapsuleHeight)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .kotoFloatingControlGlass(interactive: true)
                    .kotoPointerCursor()
                    .help("切换、新建、重命名或删除 Mind Session")
                    .popover(isPresented: $isSessionSwitcherPresented, arrowEdge: .bottom) {
                        mindSessionSwitcherPopover
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .center)
    }

    private var mindSessionSwitcherPopover: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Mind Sessions")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Spacer(minLength: 0)
                Button {
                    isSessionSwitcherPresented = false
                    model.createNewMindSession()
                } label: {
                    Label("新建", systemImage: "plus")
                        .font(.system(size: 11.5, weight: .medium))
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .controlSize(.small)
                .disabled(!model.store.isHubConnected || model.isMutatingMindSession)
                .kotoPointerCursor(model.store.isHubConnected)
            }

            if model.store.mindSessions.isEmpty {
                Text("暂无 Mind Session，直接发送消息或点击新建即可开始。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.vertical, 8)
            } else {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(model.store.mindSessions, id: \.sessionId) { session in
                            mindSessionSwitcherRow(session)
                        }
                    }
                }
                .frame(maxHeight: 280)
            }
        }
        .padding(12)
        .frame(width: 310)
    }

    private func mindSessionSwitcherRow(_ session: KotoMindSession) -> some View {
        let isSelected = model.activeMindSessionId == session.sessionId
        let isRenaming = model.renamingMindSessionId == session.sessionId

        return HStack(spacing: 6) {
            if isRenaming {
                TextField("输入新名称", text: $model.mindRenameDraftTitle)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                    .onSubmit {
                        model.commitRenameMindSession(sessionId: session.sessionId)
                    }
                Button("保存") {
                    model.commitRenameMindSession(sessionId: session.sessionId)
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
            } else {
                Button {
                    model.selectMindSession(session.sessionId)
                    isSessionSwitcherPresented = false
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 5) {
                            if session.status == .unknownTurn {
                                Circle()
                                    .fill(KotoDesignTokens.Colors.statusAttention)
                                    .frame(width: 6, height: 6)
                            } else if session.status == .running {
                                Circle()
                                    .fill(KotoDesignTokens.Colors.statusRunning)
                                    .frame(width: 6, height: 6)
                            }
                            Text(session.title.isEmpty ? "未命名 Mind Session" : session.title)
                                .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                        }
                        HStack(spacing: 6) {
                            Text("\(session.messageCount) 条消息")
                            Text("·")
                            Text(KotoRelativeTimeFormatter.format(isoTimestamp: session.updatedAt))
                        }
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()

                if model.store.isHubConnected {
                    Button {
                        model.beginRenameMindSession(session)
                    } label: {
                        Image(systemName: "pencil")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .frame(width: 22, height: 22)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                    .help("重命名")

                    Button {
                        isSessionSwitcherPresented = false
                        model.requestDeleteMindSession(session)
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .frame(width: 22, height: 22)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                    .help("删除")
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : Color.clear)
        )
    }

    // MARK: - Calm Unpaired / Offline Setup Prompt

    private var hubUnpairedSetupView: some View {
        VStack(spacing: KotoDesignTokens.Spacing.lg) {
            ZStack {
                Circle()
                    .fill(KotoDesignTokens.accentColor.opacity(0.1))
                    .frame(width: 56, height: 56)
                Image(systemName: "sparkles")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
            }

            VStack(spacing: KotoDesignTokens.Spacing.xs) {
                Text("连接自建 Hub 以启用 Mind")
                    .font(KotoDesignTokens.Typography.pageTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                Text("Mind 常驻于你的自建 Hub，跨所有已接入 Machine 持有长期记忆、自主 Task 看板与全局开发上下文。未配对时本机 ADE 工作台仍可独立使用。")
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 440)
            }

            Button {
                model.openSettings(tab: .hub)
            } label: {
                Label("前往设置配对 Hub", systemImage: "network")
                    .font(.system(size: 13, weight: .semibold))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(KotoDesignTokens.accentColor)
            .kotoPointerCursor()
        }
        .padding(KotoDesignTokens.Spacing.xxl)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Conversation Timeline (Solid High-Whitespace Stream)

    private var mindConversationBody: some View {
        let detail = model.activeMindSessionDetail
        let entries = detail?.transcript ?? []
        let activeDraft = detail?.activeDraft
        let isRunning = model.isActiveMindSessionRunning
        let unknownBanner = model.activeMindUnknownTurnPresentation

        let streamAutoScrollSignature = [
            model.activeMindSessionId ?? "none",
            "\(entries.count)",
            "\(activeDraft?.text.count ?? 0)",
            "\(activeDraft?.reasoning.count ?? 0)",
            "\(activeDraft?.toolProgress.count ?? 0)",
            unknownBanner?.admissionId ?? "",
        ].joined(separator: "|")

        return ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                    if let unknownBanner {
                        unknownTurnRecoveryBanner(unknownBanner)
                    }

                    if entries.isEmpty && activeDraft == nil && !isRunning {
                        mindEmptySessionHero
                    } else {
                        ForEach(entries) { entry in
                            mindTranscriptEntryRow(entry)
                        }

                        if let draft = activeDraft {
                            activeMindStreamBlock(draft: draft, isRunning: isRunning)
                        } else if isRunning {
                            KotoStreamingPulseIndicator()
                                .padding(.vertical, 4)
                        }
                    }

                    Color.clear
                        .frame(height: 12)
                        .id("mind-timeline-bottom")
                }
                .frame(maxWidth: 740, alignment: .leading)
                .padding(.top, 70)
                .padding(.bottom, 24)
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
                scrollFollowState.resetForSessionSwitch()
                proxy.scrollTo("mind-timeline-bottom", anchor: .bottom)
            }
            .onChange(of: entries.count) { oldCount, newCount in
                if newCount > oldCount, let last = entries.last, case .userMessage = last.kind {
                    scrollFollowState.userDidSendMessage()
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
                    Image(systemName: "sparkles")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Mind · 跨机个人大脑")
                        .font(KotoDesignTokens.Typography.pageTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text(anchor.subtitleText)
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
            }

            Text("你可以直接询问各台 Machine 上的项目进展、复查待办 Task，或在下方输入 `@` 引用任意跨机 Coding Session / Project / Task，点击顶部「Mind」胶囊可随时打开右侧态势与看板抽屉。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if !model.store.isHubConnected {
                HStack(spacing: 8) {
                    Image(systemName: "wifi.slash")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    Text("Hub 当前未连接，请检查网络或前往设置重新配对。")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Spacer(minLength: 0)
                    Button("Hub 设置") {
                        model.openSettings(tab: .hub)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .kotoPointerCursor()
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
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 15, weight: .semibold))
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
                            Image(systemName: "checkmark.shield")
                                .font(.system(size: 11.5, weight: .semibold))
                        }
                        Text(banner.confirmButtonTitle)
                            .font(.system(size: 12, weight: .semibold))
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.Colors.statusAttention)
                .disabled(!banner.canConfirm)
                .kotoPointerCursor(banner.canConfirm)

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
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.35), lineWidth: 0.75)
        )
    }

    // MARK: - Transcript Rows

    @ViewBuilder
    private func mindTranscriptEntryRow(_ entry: MindTranscriptEntry) -> some View {
        switch entry.kind {
        case .userMessage(let text, let references, let resolvedRefs, _, let deliveryState):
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

        case .assistantMessage(let text, let reasoning, _):
            KotoMindAssistantMessageRow(
                text: text,
                reasoning: reasoning,
                resolveChip: { uri in
                    model.resolveReferenceChip(uri: uri)
                },
                onTapReference: { uri in
                    model.navigateToContextReference(uri: uri)
                }
            )

        case .toolMessage(let toolName, let toolCallId, let text):
            KotoToolCallDisclosure(
                toolCall: KotoMindToolDisclosureMapper.mapToolMessage(
                    entryId: entry.id,
                    toolName: toolName,
                    toolCallId: toolCallId,
                    text: text
                )
            )

        case .systemMessage(let text):
            if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(text)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.vertical, 2)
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
                KotoStreamingMarkdownView(markdown: draft.text, isStreaming: isRunning)
            } else if isRunning {
                KotoStreamingPulseIndicator()
            }
        }
    }

    private var scrollToBottomFloatingButton: some View {
        Button {
            scrollFollowState.userDidTapScrollToBottom()
            scrollToBottomRequestToken += 1
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "arrow.down")
                    .font(.system(size: 11, weight: .semibold))
                Text("回到底部")
                    .font(.system(size: 11.5, weight: .medium))
            }
            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
        .buttonStyle(.plain)
        .kotoFloatingControlGlass(interactive: true)
        .kotoPointerCursor()
        .shadow(color: Color.black.opacity(0.08), radius: 10, y: 4)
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

                Text(text)
                    .font(KotoDesignTokens.Typography.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )
                    .frame(maxWidth: 540, alignment: .trailing)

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
                            Image(systemName: "exclamationmark.circle.fill")
                                .font(.system(size: 11))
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
                        text: text,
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

private struct KotoMindAssistantMessageRow: View {
    let text: String
    let reasoning: String?
    let resolveChip: (String) -> KotoMindReferenceChipPresentation
    let onTapReference: (String) -> Void

    @State private var isHovered = false
    @State private var isCopyFeedbackActive = false

    private var inlineChips: [KotoMindReferenceChipPresentation] {
        KotoMindReferenceParser.extractReferenceURIs(from: text).map { resolveChip($0) }
    }

    var body: some View {
        let chips = inlineChips

        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if let reasoning, !reasoning.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                KotoThinkingDisclosure(text: reasoning, isStreaming: false, initiallyExpanded: false)
            }

            if !text.isEmpty {
                KotoStreamingMarkdownView(markdown: text, isStreaming: false)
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

            if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                HStack(spacing: 6) {
                    KotoCopyFeedbackButton(
                        text: text,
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
