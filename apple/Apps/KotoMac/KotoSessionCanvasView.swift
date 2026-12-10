import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid high-whitespace Coding Session canvas for KotoMac local ADE workbench.
/// Liquid Glass is strictly reserved for the top-left floating header capsule and bottom floating composer.
struct KotoSessionCanvasView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        ZStack(alignment: .topLeading) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            if let session = model.selectedSession {
                sessionStream(for: session)
            } else {
                KotoNewSessionSurfaceView(model: model)
            }

            topLeftFloatingHeader
                .padding(.top, KotoDesignTokens.Spacing.md)
                .padding(.leading, KotoDesignTokens.Spacing.lg)
                .padding(.trailing, KotoDesignTokens.Spacing.lg)

            if let notice = model.store.lastNotice {
                HStack {
                    Spacer(minLength: 0)
                    transientNoticeToast(notice)
                }
                .padding(.top, KotoDesignTokens.Spacing.md)
                .padding(.trailing, KotoDesignTokens.Spacing.lg)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.2), value: model.store.lastNotice)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack {
                Spacer(minLength: 0)
                KotoFloatingComposerView(model: model)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.xl)
            .padding(.bottom, KotoDesignTokens.Spacing.lg)
            .padding(.top, KotoDesignTokens.Spacing.xs)
        }
        .alert(
            "受管 Worktree 存在未提交改动",
            isPresented: Binding(
                get: { model.pendingDirtyWorktreeConflict != nil },
                set: { if !$0 { model.pendingDirtyWorktreeConflict = nil } }
            ),
            presenting: model.pendingDirtyWorktreeConflict
        ) { conflict in
            Button("取消", role: .cancel) {
                model.pendingDirtyWorktreeConflict = nil
            }
            Button("强制回收 Worktree", role: .destructive) {
                model.requestRemoveWorktree(conflict.worktreeId, force: true)
            }
        } message: { conflict in
            let summary = conflict.dirtySummary.isEmpty ? "" : "\n\n\(conflict.dirtySummary)"
            Text("分支 \(conflict.branch) 上有 \(conflict.changedFilesCount) 处未提交变更，继续强制回收将丢弃未提交工作区内容。\(summary)")
        }
    }

    // MARK: - Top-Left Floating Liquid Glass Header Capsule

    private var topLeftFloatingHeader: some View {
        KotoFloatingGlassGroup(spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Text(model.selectedProject?.name ?? "未选择 Project")
                        .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)

                    Text("/")
                        .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    Text(headerSessionTitle)
                        .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)

                    if let session = model.selectedSession {
                        KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false)
                    } else {
                        KotoHarnessBadge(harnessId: model.draftHarnessId, showsLabel: false)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .kotoFloatingHeaderGlass(cornerRadius: KotoDesignTokens.Radius.xl)

                if let session = model.selectedSession,
                   (session.branch != nil || session.worktreeId != nil) {
                    sessionWorktreeBadge(for: session)
                }

                if model.store.isReadOnly {
                    HStack(spacing: 5) {
                        Circle()
                            .fill(KotoDesignTokens.Colors.statusAttention)
                            .frame(width: 6, height: 6)
                        Text("只读缓存")
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .kotoFloatingControlGlass(interactive: false)
                }

                Spacer(minLength: 0)
            }
        }
    }

    private var headerSessionTitle: String {
        if let session = model.selectedSession {
            return session.title.isEmpty ? "未命名会话" : session.title
        }
        return "新建 Coding Session"
    }

    private func sessionWorktreeBadge(for session: KotoCodingSession) -> some View {
        let activeWorktree = session.worktreeId.flatMap { model.store.worktreesById[$0] }
        return HStack(spacing: 6) {
            if session.worktreeId != nil {
                Image(systemName: "square.stack.3d.up.fill")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(activeWorktree != nil ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary)
            } else {
                Image(systemName: "arrow.triangle.branch")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

            if let branch = session.branch {
                Text(branch)
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
            }

            if let wt = activeWorktree {
                Text("Worktree")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.accentColor)

                if !model.store.isReadOnly {
                    Button {
                        model.requestRemoveWorktree(wt.worktreeId)
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    .buttonStyle(.plain)
                    .disabled(model.isRemovingWorktree)
                    .help("显式安全回收受管 Worktree：\(wt.path)")
                }
            } else if session.worktreeId != nil {
                Text("已回收")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .kotoFloatingControlGlass(interactive: activeWorktree != nil && !model.store.isReadOnly)
        .help(session.worktreePath ?? session.cwd)
    }

    private func transientNoticeToast(_ notice: TransientNotice) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Image(systemName: "info.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
            Text(notice.message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
            Button {
                model.dismissTransientNotice()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .help("关闭提示")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .kotoFloatingControlGlass(interactive: true)
        .task(id: notice.message) {
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled && model.store.lastNotice == notice {
                model.dismissTransientNotice()
            }
        }
    }

    // MARK: - Active Coding Session Stream

    private func sessionStream(for session: KotoCodingSession) -> some View {
        let timeline = model.timelinePresentation

        return ScrollViewReader { proxy in
            ScrollView(.vertical) {
                LazyVStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                    if timeline.items.isEmpty && timeline.activeStream == nil {
                        emptySessionHint(for: session)
                    } else {
                        ForEach(timeline.items) { item in
                            timelineItemView(item)
                                .id(item.id)
                        }

                        if let stream = timeline.activeStream {
                            activeStreamView(stream)
                                .id("active-stream-\(stream.turnId)")
                        }
                    }

                    ForEach(timeline.pendingRuntimeRequests, id: \.requestId) { request in
                        KotoRuntimeRequestCardView(
                            request: request,
                            isReadOnly: model.store.isReadOnly,
                            isSubmitting: model.inFlightRuntimeRequestIds.contains(request.requestId)
                        ) { decision, optionId, responsePayload in
                            model.respondToRuntimeRequest(
                                request,
                                decision: decision,
                                optionId: optionId,
                                responsePayload: responsePayload
                            )
                        }
                        .id("runtime-req-\(request.requestId)")
                    }

                    Color.clear
                        .frame(height: 12)
                        .id("session-bottom")
                }
                .frame(maxWidth: 760, alignment: .leading)
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.top, 76)
                .padding(.bottom, KotoDesignTokens.Spacing.xl)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: timeline.entries.count) { _, _ in
                withAnimation(.easeOut(duration: 0.2)) {
                    proxy.scrollTo("session-bottom", anchor: .bottom)
                }
            }
            .onChange(of: timeline.activeStream?.markdown.count ?? 0) { _, _ in
                proxy.scrollTo("session-bottom", anchor: .bottom)
            }
        }
    }

    @ViewBuilder
    private func timelineItemView(_ item: KotoTimelineItem) -> some View {
        switch item {
        case .entry(let entry):
            transcriptEntryView(entry)
        case .toolCallGroup(_, let toolCalls):
            KotoToolCallGroupDisclosure(toolCalls: toolCalls)
        }
    }

    @ViewBuilder
    private func transcriptEntryView(_ entry: TranscriptEntry) -> some View {
        switch entry.kind {
        case .userMessage(let text, _, let deliveryState):
            userMessageBubble(text: text, deliveryState: deliveryState)

        case .assistantMessage(let text):
            KotoStreamingMarkdownView(markdown: text, isStreaming: false)

        case .thinking(let text):
            KotoThinkingDisclosure(text: text, isStreaming: false)

        case .toolCall(let summary):
            KotoToolCallDisclosure(toolCall: summary)

        case .turnStatus(let status, let stopReason, let errorMessage):
            if status == .failed || status == .interrupted || status == .cancelled {
                turnStatusChip(status: status, stopReason: stopReason, errorMessage: errorMessage)
            }

        case .runtimeRequest, .strategyUpdated, .harnessLifecycle:
            EmptyView()
        }
    }

    private func userMessageBubble(text: String, deliveryState: TranscriptDeliveryState) -> some View {
        HStack {
            Spacer(minLength: 64)
            VStack(alignment: .trailing, spacing: 5) {
                Text(text)
                    .font(KotoDesignTokens.Typography.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )

                switch deliveryState {
                case .pending:
                    HStack(spacing: 4) {
                        ProgressView()
                            .controlSize(.mini)
                        Text("发送中…")
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                case .confirmed:
                    EmptyView()
                case .failed(let error):
                    HStack(spacing: 4) {
                        Image(systemName: "exclamationmark.circle.fill")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        Text("发送失败：\(error.message)")
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    }
                }
            }
        }
    }

    private func activeStreamView(_ stream: KotoActiveStreamPresentation) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if !stream.thinking.isEmpty {
                KotoThinkingDisclosure(
                    text: stream.thinking,
                    isStreaming: stream.isRunning,
                    initiallyExpanded: false
                )
            }

            if stream.toolCalls.count > 1 {
                KotoToolCallGroupDisclosure(
                    toolCalls: stream.toolCalls,
                    initiallyExpanded: true
                )
            } else if let singleToolCall = stream.toolCalls.first {
                KotoToolCallDisclosure(toolCall: singleToolCall)
            }

            KotoStreamingMarkdownView(
                markdown: stream.markdown,
                isStreaming: stream.isRunning
            )
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func turnStatusChip(
        status: KotoTurnStatus,
        stopReason: String?,
        errorMessage: String?
    ) -> some View {
        let color: Color = status == .failed
            ? KotoDesignTokens.Colors.statusDanger
            : KotoDesignTokens.Colors.statusAttention
        let label: String
        switch status {
        case .failed:
            label = errorMessage ?? "回合执行失败"
        case .interrupted:
            label = errorMessage ?? "回合已中断"
        case .cancelled:
            label = stopReason ?? "回合已取消"
        default:
            label = ""
        }

        return HStack(spacing: 6) {
            Image(systemName: status == .failed ? "xmark.octagon.fill" : "pause.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(color)
            Text(label)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(color)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(color.opacity(0.1))
        )
    }

    private func emptySessionHint(for session: KotoCodingSession) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            Text("会话已就绪")
                .font(KotoDesignTokens.Typography.pageTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text("在下方输入框发送指令，即可通过 \(KotoHarnessDescriptor.descriptor(for: session.harnessId).displayName) 开始执行。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
        .padding(.top, KotoDesignTokens.Spacing.xl)
    }
}
