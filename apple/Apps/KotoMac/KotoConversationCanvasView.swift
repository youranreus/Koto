import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid high-whitespace conversation canvas for KotoMac local ADE workbench.
/// Liquid Glass is strictly reserved for the top-left floating header capsule and bottom floating composer.
struct KotoConversationCanvasView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        ZStack(alignment: .topLeading) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            if let session = model.selectedSession {
                sessionStream(for: session)
            } else {
                newSessionSurface
            }

            topLeftFloatingHeader
                .padding(.top, KotoDesignTokens.Spacing.md)
                .padding(.leading, KotoDesignTokens.Spacing.lg)
                .padding(.trailing, KotoDesignTokens.Spacing.lg)
        }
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

    // MARK: - Active Session Conversation Stream

    private func sessionStream(for session: KotoCodingSession) -> some View {
        let timeline = model.timelinePresentation

        return ScrollViewReader { proxy in
            ScrollView(.vertical) {
                LazyVStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                    if timeline.entries.isEmpty && timeline.activeStream == nil {
                        emptySessionHint(for: session)
                    } else {
                        ForEach(timeline.entries) { entry in
                            transcriptEntryView(entry)
                                .id(entry.id)
                        }

                        if let stream = timeline.activeStream {
                            activeStreamView(stream)
                                .id("active-stream-\(stream.turnId)")
                        }
                    }

                    ForEach(timeline.pendingRuntimeRequests, id: \.requestId) { request in
                        runtimeRequestCard(request)
                            .id("runtime-req-\(request.requestId)")
                    }

                    Color.clear
                        .frame(height: 12)
                        .id("conversation-bottom")
                }
                .frame(maxWidth: 760, alignment: .leading)
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.top, 76)
                .padding(.bottom, KotoDesignTokens.Spacing.xl)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: timeline.entries.count) { _, _ in
                withAnimation(.easeOut(duration: 0.2)) {
                    proxy.scrollTo("conversation-bottom", anchor: .bottom)
                }
            }
            .onChange(of: timeline.activeStream?.markdown.count ?? 0) { _, _ in
                proxy.scrollTo("conversation-bottom", anchor: .bottom)
            }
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

            if !stream.toolCalls.isEmpty {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                    ForEach(stream.toolCalls, id: \.toolCallId) { toolCall in
                        KotoToolCallDisclosure(toolCall: toolCall)
                    }
                }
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

    private func runtimeRequestCard(_ request: KotoRuntimeRequest) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Image(systemName: "shield.lefthalf.filled")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                Text(request.title)
                    .font(KotoDesignTokens.Typography.rowTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Spacer(minLength: 0)
                Text("Runtime Request")
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            }

            if let message = request.message, !message.isEmpty {
                Text(message)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

            if let toolCall = request.toolCall {
                KotoToolCallDisclosure(toolCall: toolCall, initiallyExpanded: false)
            }

            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                if request.options.isEmpty {
                    actionButton("允许本次", tint: KotoDesignTokens.accentColor, filled: true) {
                        model.respondToRuntimeRequest(request, decision: .accept)
                    }
                    actionButton("拒绝", tint: KotoDesignTokens.Colors.statusDanger, filled: false) {
                        model.respondToRuntimeRequest(request, decision: .decline)
                    }
                } else {
                    ForEach(request.options, id: \.optionId) { option in
                        let decision = option.decision ?? .accept
                        let isDecline = decision == .decline
                        actionButton(
                            option.name,
                            tint: isDecline ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.accentColor,
                            filled: !isDecline
                        ) {
                            model.respondToRuntimeRequest(request, decision: decision, optionId: option.optionId)
                        }
                    }
                }
            }
            .disabled(model.store.isReadOnly)
        }
        .padding(KotoDesignTokens.Spacing.lg)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.35), lineWidth: 1)
        )
    }

    private func actionButton(
        _ title: String,
        tint: Color,
        filled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(filled ? .white : tint)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(filled ? tint : tint.opacity(0.12))
                )
        }
        .buttonStyle(.plain)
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

    // MARK: - New Coding Session Surface

    private var newSessionSurface: some View {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xl) {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("开启新的 Coding Session")
                        .font(.system(size: 24, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    Text("选择已登记的本机 Project，在下方输入首条指令即可启动 Antigravity 实时对话。")
                        .font(KotoDesignTokens.Typography.body)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("本机 Project")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    if model.store.projects.isEmpty {
                        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                            Text("尚未登记本机 Project")
                                .font(KotoDesignTokens.Typography.rowTitle)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("请通过左侧栏「登记 Project」按钮选择代码目录，登记后即可新建会话。")
                                .font(KotoDesignTokens.Typography.bodyCompact)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .padding(KotoDesignTokens.Spacing.lg)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                    } else {
                        LazyVGrid(
                            columns: [GridItem(.adaptive(minimum: 210), spacing: KotoDesignTokens.Spacing.sm)],
                            spacing: KotoDesignTokens.Spacing.sm
                        ) {
                            ForEach(model.store.projects, id: \.projectId) { project in
                                let isPicked = model.effectiveDraftProjectId == project.projectId
                                Button {
                                    model.draftProjectId = project.projectId
                                } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 6) {
                                            Image(systemName: "folder.fill")
                                                .font(.system(size: 12))
                                                .foregroundStyle(
                                                    isPicked
                                                        ? KotoDesignTokens.accentColor
                                                        : KotoDesignTokens.Colors.textTertiary
                                                )
                                            Text(project.name)
                                                .font(KotoDesignTokens.Typography.rowTitle)
                                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                .lineLimit(1)
                                            Spacer(minLength: 0)
                                        }
                                        Text(project.rootPath)
                                            .font(KotoDesignTokens.Typography.monoCaption)
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                    .padding(KotoDesignTokens.Spacing.md)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .fill(
                                                isPicked
                                                    ? KotoDesignTokens.Colors.surfaceSelected
                                                    : KotoDesignTokens.Colors.surfaceElevated
                                            )
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .strokeBorder(
                                                isPicked ? KotoDesignTokens.accentColor : Color.clear,
                                                lineWidth: 1.25
                                            )
                                    )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("执行 Harness")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        harnessOption(.antigravity)
                        harnessOption(.acp)
                    }
                }
            }
            .frame(maxWidth: 720, alignment: .leading)
            .padding(.horizontal, KotoDesignTokens.Spacing.xl)
            .padding(.top, 96)
            .padding(.bottom, KotoDesignTokens.Spacing.xxl)
            .frame(maxWidth: .infinity)
        }
    }

    private func harnessOption(_ harnessId: KotoHarnessId) -> some View {
        let isSelected = model.draftHarnessId == harnessId
        return Button {
            model.draftHarnessId = harnessId
        } label: {
            KotoHarnessBadge(harnessId: harnessId, showsLabel: true)
                .padding(.horizontal, 4)
                .padding(.vertical, 3)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(isSelected ? KotoDesignTokens.accentColor : Color.clear, lineWidth: 1.25)
                )
        }
        .buttonStyle(.plain)
    }
}
