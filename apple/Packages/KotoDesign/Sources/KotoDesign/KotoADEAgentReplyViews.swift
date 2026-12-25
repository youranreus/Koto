import Foundation
import KotoCore
import KotoProtocol
import SwiftUI

public struct KotoWorkDisclosureAction: Sendable {
    private let willToggle: @MainActor @Sendable () -> Void

    public init(_ willToggle: @escaping @MainActor @Sendable () -> Void = {}) {
        self.willToggle = willToggle
    }

    @MainActor func callAsFunction(_ expanded: Binding<Bool>) {
        willToggle()
        #if os(iOS)
        // Hosting rows are measured asynchronously. Animating their intrinsic
        // height inside the previous frame would expand around the row center.
        expanded.wrappedValue.toggle()
        #else
        withAnimation(.easeOut(duration: 0.2)) { expanded.wrappedValue.toggle() }
        #endif
    }
}

public extension EnvironmentValues {
    @Entry var kotoWorkDisclosure = KotoWorkDisclosureAction()
}

// MARK: - Neutral Shimmer Effect & Press Scale Button Style

/// Sweeping neutral shimmer for streaming ADE steps (replaces spinners and green checkmarks).
/// Respects `accessibilityReduceMotion` by staying static.
public struct KotoADEShimmerModifier: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let isActive: Bool
    @State private var phase: CGFloat = -1.2

    public init(isActive: Bool) {
        self.isActive = isActive
    }

    public func body(content: Content) -> some View {
        if isActive && KotoMotion.allowsContinuousPulse(reduceMotion: reduceMotion) {
            content
                .overlay {
                    GeometryReader { proxy in
                        let width = max(proxy.size.width, 60)
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0.0),
                                .init(color: KotoDesignTokens.Colors.textPrimary.opacity(0.55), location: 0.5),
                                .init(color: .clear, location: 1.0),
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .frame(width: width * 0.7)
                        .offset(x: phase * width)
                    }
                    .allowsHitTesting(false)
                }
                .mask(content)
                .onAppear {
                    phase = -1.0
                    withAnimation(.linear(duration: 1.8).repeatForever(autoreverses: false)) {
                        phase = 1.6
                    }
                }
        } else {
            content
        }
    }
}

private struct KotoADEPressScaleButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.98 : 1.0)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

private struct KotoADEChevronView: View {
    let isExpanded: Bool
    let isHovered: Bool

    private var chevronOpacity: Double {
        #if os(iOS)
        return isExpanded ? 1.0 : 0.65
        #else
        return (isHovered || isExpanded) ? 1.0 : 0.0
        #endif
    }

    var body: some View {
        KotoIcon(.chevronRight, size: 12)
            .foregroundStyle(KotoDesignTokens.Colors.iconTertiary)
            .frame(width: 14, height: 14)
            .rotationEffect(.degrees(isExpanded ? 90 : 0))
            .opacity(chevronOpacity)
            .animation(.easeOut(duration: 0.2), value: isExpanded)
            .animation(.easeOut(duration: 0.15), value: isHovered)
    }
}

// MARK: - Tier 1: WorkGroup (`已工作 用时 33秒 ⌄`)

public struct KotoADEWorkGroupView: View {
    private let sessionCwd: String?
    private let workGroup: KotoADEWorkGroup
    @Environment(\.kotoWorkDisclosure) private var toggleDisclosure
    @State private var isExpanded: Bool
    @State private var isHovered = false

    public init(workGroup: KotoADEWorkGroup, initiallyExpanded: Bool = false, sessionCwd: String? = nil) {
        self.sessionCwd = sessionCwd
        self.workGroup = workGroup
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
            Button {
                toggleDisclosure($isExpanded)
            } label: {
                HStack(spacing: 4) {
                    Text(workGroup.headerAction)
                        .foregroundStyle(
                            isHovered
                                ? KotoDesignTokens.Colors.textSecondary
                                : KotoDesignTokens.Colors.textTertiary
                        )
                    if !workGroup.headerDetails.isEmpty {
                        Text(workGroup.headerDetails)
                            .foregroundStyle(
                                isHovered
                                    ? KotoDesignTokens.Colors.textSecondary
                                    : KotoDesignTokens.Colors.textTertiary
                            )
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    KotoADEChevronView(isExpanded: isExpanded, isHovered: isHovered)
                }
                .font(KotoDesignTokens.Typography.transcriptBody)
                .monospacedDigit()
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering in
                isHovered = hovering
            }
            .kotoPointerCursor()

            if isExpanded {
                VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                    ForEach(workGroup.items) { item in
                        KotoADEWorkItemView(item: item, sessionCwd: sessionCwd)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Work Item Dispatcher

public struct KotoADEWorkItemView: View {
    private let item: KotoADEWorkItem
    private let sessionCwd: String?

    public init(item: KotoADEWorkItem, sessionCwd: String? = nil) {
        self.item = item
        self.sessionCwd = sessionCwd
    }

    private func requestOutcome(_ request: KotoRuntimeRequest) -> String {
        if request.status == .cancelled { return "已取消" }
        if request.decision == .decline { return "已拒绝" }
        if request.kind == .elicitation { return "已回复" }
        switch request.decision {
        case .accept, .acceptForSession, .acceptAlways: return "已允许"
        default: return "已处理"
        }
    }

    public var body: some View {
        switch item {
        case .stepGroup(_, let steps, let isStreaming):
            KotoADEStepGroupView(steps: steps, isStreaming: isStreaming)

        case .singleStep(let step):
            KotoADEStepRowView(step: step)

        case .standaloneTool(_, let summary):
            KotoADEStepRowView(step: .toolCall(id: summary.toolCallId, summary: summary))

        case .planUpdate(_, let payload):
            DisclosureGroup {
                Text(KotoSessionPlanPresentation.timelineDetail(for: payload))
                    .font(KotoDesignTokens.Typography.transcriptBody)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
            } label: {
                Text(KotoSessionPlanPresentation.timelineTitle(for: payload))
                    .font(KotoDesignTokens.Typography.transcriptBody)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

        case .contextCompaction(_, let payload):
            HStack(spacing: 6) {
                KotoIcon(
                    payload.status == .failed ? .circleAlert : .minimize,
                    size: KotoDesignTokens.Icon.Size.sm,
                    color: payload.status == .failed
                        ? KotoDesignTokens.Colors.statusDangerText
                        : KotoDesignTokens.Colors.iconTertiary
                )
                Text(
                    payload.status == .running
                        ? "正在压缩上下文"
                        : payload.status == .failed
                            ? "上下文压缩失败"
                            : payload.status == .interrupted
                                ? "上下文压缩已中断"
                                : "已压缩上下文"
                )
                .font(KotoDesignTokens.Typography.transcriptBody)
                .foregroundStyle(
                    payload.status == .failed
                        ? KotoDesignTokens.Colors.statusDangerText
                        : KotoDesignTokens.Colors.textSecondary
                )
            }

        case .requestHistory(let request):
            if let group = request.questionGroup {
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                        ForEach(group.questions, id: \.id) { question in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(question.text).font(.subheadline.weight(.medium))
                                if let answer = question.answerLabel(request.responsePayload?[question.id]) {
                                    Text(answer).textSelection(.enabled)
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } label: {
                    HStack {
                        Text(request.title)
                        Text(request.decision == .decline ? "已跳过" : requestOutcome(request))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                }
                .font(.footnote)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    Text(request.title).font(.subheadline.weight(.medium))
                    if let message = request.message, message != request.title {
                        Text(message).font(.footnote).textSelection(.enabled)
                    }
                    Text(requestOutcome(request)).font(.caption)
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

        case .intermediateMarkdown(_, let text):
            KotoStreamingMarkdownView(markdown: text, isStreaming: false, sessionCwd: sessionCwd)
        }
    }
}

// MARK: - Tier 2: StepGroup (`已探索 10 个文件, 3 次搜索, 1 次获取, 运行了 2 个命令 ⌄`)

public struct KotoADEStepGroupView: View {
    private let steps: [KotoADEStepItem]
    private let isStreaming: Bool
    @Environment(\.kotoWorkDisclosure) private var toggleDisclosure
    @State private var isExpanded: Bool
    @State private var isHovered = false

    public init(steps: [KotoADEStepItem], isStreaming: Bool = false, initiallyExpanded: Bool = false) {
        self.steps = steps
        self.isStreaming = isStreaming
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        let header = KotoADEStepGroupAggregator.summarize(steps: steps, isStreaming: isStreaming)
        let showsStreamingPeek = header.isRunning && !isExpanded && !steps.isEmpty

        VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.stepRowGap) {
            Button {
                toggleDisclosure($isExpanded)
            } label: {
                HStack(spacing: 4) {
                    Text(header.action)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize()
                        .modifier(KotoADEShimmerModifier(isActive: header.isRunning))

                    if !header.details.isEmpty {
                        Text(header.details)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .modifier(KotoADEShimmerModifier(isActive: header.isRunning))
                    }

                    KotoADEChevronView(isExpanded: isExpanded, isHovered: isHovered)
                }
                .font(KotoDesignTokens.Typography.transcriptBody)
                .monospacedDigit()
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering in
                isHovered = hovering
            }
            .kotoPointerCursor()

            if isExpanded {
                VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.stepRowGap) {
                    ForEach(steps) { step in
                        KotoADEStepRowView(step: step)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if showsStreamingPeek {
                streamingPeekWindow
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// 144pt max-height auto-scrolling peek viewport with a top 32pt fade mask during active streaming.
    private var streamingPeekWindow: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.stepRowGap) {
                    ForEach(steps) { step in
                        KotoADEStepRowView(step: step, allowsInlineExpand: false)
                            .id(step.id)
                    }
                }
                .padding(.top, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxHeight: KotoDesignTokens.ADE.stepPeekMaxHeight)
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(
                        colors: [.clear, .black],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: KotoDesignTokens.ADE.stepPeekFadeHeight)
                    Color.black
                }
            }
            .onAppear {
                if let lastId = steps.last?.id {
                    proxy.scrollTo(lastId, anchor: .bottom)
                }
            }
            .onChange(of: steps.count) { _, _ in
                if let lastId = steps.last?.id {
                    withAnimation(.easeOut(duration: 0.16)) {
                        proxy.scrollTo(lastId, anchor: .bottom)
                    }
                }
            }
        }
    }
}

// MARK: - Single Step Row (Neutral Text + Shimmer + Click-to-Expand 260pt Inline Detail)

public struct KotoADEStepRowView: View {
    private let step: KotoADEStepItem
    private let allowsInlineExpand: Bool
    @Environment(\.kotoWorkDisclosure) private var toggleDisclosure
    @State private var isExpanded = false
    @State private var isHovered = false

    public init(step: KotoADEStepItem, allowsInlineExpand: Bool = true) {
        self.step = step
        self.allowsInlineExpand = allowsInlineExpand
    }

    public var body: some View {
        switch step {
        case .thinking(_, let text, let isStreaming):
            thinkingRow(text: text, isStreaming: isStreaming)

        case .toolCall(_, let summary):
            toolCallRow(summary: summary)
        }
    }

    private func thinkingRow(text: String, isStreaming: Bool) -> some View {
        let preview = text
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty } ?? ""
        let canExpand = allowsInlineExpand && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

        return VStack(alignment: .leading, spacing: 6) {
            Button {
                guard canExpand else { return }
                toggleDisclosure($isExpanded)
            } label: {
                HStack(spacing: 6) {
                    Text(isStreaming ? "正在思考" : "已思考")
                        .font(.system(size: 14))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize()
                        .modifier(KotoADEShimmerModifier(isActive: isStreaming))

                    if !preview.isEmpty && !isExpanded {
                        Text(preview)
                            .font(.system(size: 13))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .modifier(KotoADEShimmerModifier(isActive: isStreaming))
                    }

                    if canExpand {
                        KotoADEChevronView(isExpanded: isExpanded, isHovered: isHovered)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canExpand)
            .onHover { hovering in
                isHovered = hovering
            }
            .kotoPointerCursor()

            if isExpanded {
                inlineDetailBox(content: text, copyPayload: text)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func toolCallRow(summary: KotoToolCallSummary) -> some View {
        let isRunning = summary.status == .inProgress || summary.status == .pending
        let hasDetails = allowsInlineExpand && (
            KotoJSONDisplayFormatter.hasDisplayableContent(summary.rawInput)
                || KotoJSONDisplayFormatter.hasDisplayableContent(summary.rawOutput)
        )
        let (verb, arg) = Self.formatVerbAndArg(for: summary)
        let verbColor: Color = switch summary.status {
        case .failed:
            KotoDesignTokens.Colors.statusDangerText
        case .cancelled:
            KotoDesignTokens.Colors.statusAttentionText
        default:
            KotoDesignTokens.Colors.textSecondary
        }

        return VStack(alignment: .leading, spacing: 6) {
            Button {
                guard hasDetails else { return }
                toggleDisclosure($isExpanded)
            } label: {
                HStack(spacing: 6) {
                    if let path = KotoADEToolCategory.extractPath(from: summary) {
                        KotoFileIcon(path: path, size: 15)
                    }
                    Text(summary.status == .cancelled ? "已取消" : verb)
                        .font(.system(size: 14))
                        .foregroundStyle(verbColor)
                        .fixedSize()
                        .modifier(KotoADEShimmerModifier(isActive: isRunning))

                    if !arg.isEmpty {
                        Text(arg)
                            .font(.system(size: 12.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .modifier(KotoADEShimmerModifier(isActive: isRunning))
                    }

                    if hasDetails {
                        KotoADEChevronView(isExpanded: isExpanded, isHovered: isHovered)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!hasDetails)
            .onHover { hovering in
                isHovered = hovering
            }
            .kotoPointerCursor()

            if isExpanded {
                toolDetail("输入", value: summary.rawInput)
                toolDetail("输出", value: summary.rawOutput)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func toolDetail(_ title: String, value: KotoJSONValue?) -> some View {
        if let content = KotoJSONDisplayFormatter.format(value, maxLength: .max) {
            Text(title).font(.caption).foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            if case .string(let raw) = value {
                inlineDetailBox(content: content, copyPayload: raw)
            } else {
                inlineDetailBox(content: content, copyPayload: content)
            }
        }
    }

    private func inlineDetailBox(content: String, copyPayload: String) -> some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
        return ZStack(alignment: .topTrailing) {
            KotoMaxHeightScrollView(maxHeight: KotoDesignTokens.ADE.stepDetailMaxHeight) {
                Text(content)
                    .font(KotoDesignTokens.Typography.codeBlock)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, KotoDesignTokens.ADE.codeBlockPaddingInline)
                    .padding(.vertical, KotoDesignTokens.ADE.codeBlockPaddingBlock)
            }

            KotoADEIconCopyButton(
                payload: copyPayload,
                buttonSize: KotoDesignTokens.ADE.codeBlockCopySize,
                iconSize: 11,
                cornerRadius: KotoDesignTokens.Radius.sm,
                borderedSurface: true,
                helpText: "复制详情"
            )
            .padding(.top, 6)
            .padding(.trailing, 6)
        }
        .background(shape.fill(KotoDesignTokens.Colors.paneBackground))
        .overlay(shape.strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth))
    }

    private static func formatVerbAndArg(for summary: KotoToolCallSummary) -> (verb: String, arg: String) {
        let category = KotoADEToolCategory.classify(summary)
        let isRunning = summary.status == .inProgress || summary.status == .pending
        let isFailed = summary.status == .failed
        let isCancelled = summary.status == .cancelled

        let verb: String
        switch category {
        case .read:
            verb = isRunning ? "正在读取" : (isFailed ? "读取失败" : "已读取")
        case .directory:
            verb = isRunning ? "正在列出" : (isFailed ? "列出失败" : "已列出")
        case .edit:
            verb = isRunning ? "正在编辑" : (isFailed ? "编辑失败" : "已编辑")
        case .delete:
            verb = isRunning ? "正在删除" : (isFailed ? "删除失败" : "已删除")
        case .search:
            verb = isRunning ? "正在搜索" : (isFailed ? "搜索失败" : "已搜索")
        case .fetch:
            verb = isRunning ? "正在获取" : (isFailed ? "获取失败" : "已获取")
        case .command:
            verb = isRunning ? "正在运行" : (isFailed ? "运行失败" : (isCancelled ? "已取消" : "已运行"))
        case .lint:
            verb = isRunning ? "正在检查" : (isFailed ? "检查失败" : "已检查")
        case .browser:
            verb = isRunning ? "浏览器操作中" : (isFailed ? "浏览器操作失败" : "浏览器操作")
        case .image:
            verb = isRunning ? "正在生成图片" : (isFailed ? "生成失败" : "已生成图片")
        case .agent:
            verb = isRunning ? "智能体运行中" : (isFailed ? "智能体失败" : "智能体已完成")
        case .mcp, .breaking, .other:
            verb = isRunning ? "正在调用" : (isFailed ? "调用失败" : (isCancelled ? "已取消" : "已调用"))
        }

        if let path = KotoADEToolCategory.extractPath(from: summary) {
            return (verb, path)
        }
        return (verb, summary.title)
    }


}

// MARK: - Footer: Always-Visible Icon-Only Copy Button + 15pt Relative Timestamp with 0ms Tooltip

public struct KotoADEIconCopyButton: View {
    private let payload: String
    private let buttonSize: CGFloat
    private let iconSize: CGFloat
    private let cornerRadius: CGFloat
    private let borderedSurface: Bool
    private let helpText: String

    @State private var isHovered = false
    @Environment(\.kotoCopyFeedback) private var copyFeedback
    @State private var isCopied = false
    @State private var resetTask: Task<Void, Never>?

    public init(
        payload: String,
        buttonSize: CGFloat? = nil,
        iconSize: CGFloat = KotoDesignTokens.ADE.footerCopyIconSize,
        cornerRadius: CGFloat = KotoDesignTokens.Radius.md,
        borderedSurface: Bool = false,
        helpText: String = "复制消息"
    ) {
        self.payload = payload
        #if os(iOS)
        self.buttonSize = buttonSize ?? KotoDesignTokens.ADE.footerCopySizeTouch
        #else
        self.buttonSize = buttonSize ?? KotoDesignTokens.ADE.footerCopySizeDesktop
        #endif
        self.iconSize = iconSize
        self.cornerRadius = cornerRadius
        self.borderedSurface = borderedSurface
        self.helpText = helpText
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        Button {
            guard !isCopied else { return }
            KotoCopyFeedbackButton.copyTextToPasteboard(payload)
            triggerCopiedFeedback()
        } label: {
            KotoIcon(
                isCopied ? .check : .copy,
                trigger: isCopied,
                size: iconSize
            )
            .foregroundStyle(
                (isHovered || isCopied)
                    ? KotoDesignTokens.Colors.iconSecondary
                    : KotoDesignTokens.Colors.iconTertiary
            )
            .frame(width: buttonSize, height: buttonSize)
            .background(
                shape.fill(
                    isHovered
                        ? KotoDesignTokens.Colors.fillHover
                        : (borderedSurface ? KotoDesignTokens.Colors.paneBackground : Color.clear)
                )
            )
            .overlay {
                if borderedSurface {
                    shape.strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(KotoADEPressScaleButtonStyle())
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor()
        .accessibilityLabel(isCopied ? "已复制" : helpText)
        .help(isCopied ? "已复制" : helpText)
        .onDisappear {
            resetTask?.cancel()
            resetTask = nil
        }
    }

    private func triggerCopiedFeedback() {
        if let copyFeedback {
            copyFeedback()
            return
        }
        resetTask?.cancel()
        withAnimation(.easeInOut(duration: 0.12)) {
            isCopied = true
        }
        let durationMs = KotoDesignTokens.ADE.copyFeedbackDurationMs
        resetTask = Task {
            try? await Task.sleep(for: .milliseconds(durationMs))
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.14)) {
                isCopied = false
            }
        }
    }
}

/// ADE Agent Reply Footer: always-visible icon-only Copy + 8pt gap + 15pt Relative Timestamp.
public struct KotoADEFooterView: View {
    private let copyableMarkdown: String
    private let completedAt: Date?
    private let workDurationMs: Double?
    private let isLatestCompletedTurn: Bool
    private let isTurnHovered: Bool

    @State private var isFooterHovered = false
    @State private var isTimestampHovered = false

    public init(
        copyableMarkdown: String,
        completedAt: Date?,
        workDurationMs: Double?,
        isLatestCompletedTurn: Bool,
        isTurnHovered: Bool
    ) {
        self.copyableMarkdown = copyableMarkdown
        self.completedAt = completedAt
        self.workDurationMs = workDurationMs
        self.isLatestCompletedTurn = isLatestCompletedTurn
        self.isTurnHovered = isTurnHovered
    }

    private var showsTimestamp: Bool {
        #if os(iOS)
        return true
        #else
        return isLatestCompletedTurn || isTurnHovered || isFooterHovered
        #endif
    }

    public var body: some View {
        let hasCopy = !copyableMarkdown.isEmpty
        if hasCopy || completedAt != nil {
            HStack(spacing: KotoDesignTokens.ADE.footerTimestampGap) {
                if hasCopy {
                    KotoADEIconCopyButton(payload: copyableMarkdown)
                }

                if let completedAt {
                    TimelineView(.periodic(from: .now, by: 60)) { context in
                        Text(KotoADETimestampFormatter.formatRelative(date: completedAt, now: context.date))
                            .font(KotoDesignTokens.Typography.transcriptBody)
                            .monospacedDigit()
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .opacity(showsTimestamp ? 1.0 : 0.0)
                    .animation(.easeOut(duration: 0.12), value: showsTimestamp)
                    .onHover { hovering in
                        isTimestampHovered = hovering
                    }
                    .overlay(alignment: .topLeading) {
                        #if os(macOS)
                        if isTimestampHovered && showsTimestamp {
                            timestampTooltip(date: completedAt)
                                .offset(y: -52)
                                .allowsHitTesting(false)
                                .zIndex(50)
                        }
                        #endif
                    }
                }

                Spacer(minLength: 0)
            }
            .frame(minHeight: 24)
            .onHover { hovering in
                isFooterHovered = hovering
            }
        }
    }

    private func timestampTooltip(date: Date) -> some View {
        let shape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
        return VStack(alignment: .leading, spacing: 2) {
            Text(KotoADETimestampFormatter.formatAbsolute(date: date))
                .font(.system(size: 12))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .monospacedDigit()
            if let durationSubtitle = KotoADEDurationFormatter.formatTooltipSubtitle(durationMs: workDurationMs) {
                Text(durationSubtitle)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .monospacedDigit()
            }
        }
        .fixedSize()
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(shape.fill(KotoDesignTokens.Colors.surfaceElevated))
        .kotoElevation(.inline, cornerRadius: KotoDesignTokens.Radius.base)
    }
}

// MARK: - Complete ADE Assistant Turn View

/// Complete bubble-less ADE Assistant Turn assembling Tier 1 WorkGroup, Tier 2 StepGroups,
/// 15/24 Markdown body, and Footer (always-visible Copy + latest-visible/hover-reveal Timestamp).
public struct KotoADEAssistantTurnView: View {
    private let turn: KotoADEAssistantTurn
    private let unfoldWorkGroupInitially: Bool
    private let markdownCache: KotoBubbleMarkdownCache?
    private let sessionCwd: String?
    @State private var isTurnHovered = false

    public init(
        turn: KotoADEAssistantTurn, unfoldWorkGroupInitially: Bool = false,
        sessionCwd: String? = nil, markdownCache: KotoBubbleMarkdownCache? = nil
    ) {
        self.markdownCache = markdownCache
        self.turn = turn
        self.unfoldWorkGroupInitially = unfoldWorkGroupInitially
        self.sessionCwd = sessionCwd
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
            #if os(macOS)
            if turn.hasWorkContent {
                KotoMacTurnWorkView(turn: turn, sessionCwd: sessionCwd)
            }
            #else
            if let workGroup = turn.workGroup {
                KotoADEWorkGroupView(
                    workGroup: workGroup,
                    initiallyExpanded: unfoldWorkGroupInitially, sessionCwd: sessionCwd
                )
            } else if !turn.unwrappedWorkItems.isEmpty {
                VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.rowGap) {
                    ForEach(turn.unwrappedWorkItems) { item in
                        KotoADEWorkItemView(item: item, sessionCwd: sessionCwd)
                    }
                }
            }

            #endif
            if !turn.markdownSegments.isEmpty {
                VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.paragraphGap) {
                    ForEach(Array(turn.markdownSegments.enumerated()), id: \.offset) { idx, segment in
                        KotoStreamingMarkdownView(
                            markdown: segment,
                            isStreaming: turn.isRunning && idx == turn.markdownSegments.count - 1,
                            sessionCwd: sessionCwd, bubbleCache: markdownCache
                        )
                        .equatable()
                    }
                }
            } else if turn.isRunning && !turn.hasWorkContent {
                KotoStreamingPulseIndicator()
            }

            if !turn.isRunning {
                KotoADEFooterView(
                    copyableMarkdown: turn.copyableMarkdown,
                    completedAt: turn.completedAt,
                    workDurationMs: turn.workDurationMs,
                    isLatestCompletedTurn: turn.isLatestCompletedTurn,
                    isTurnHovered: isTurnHovered
                )
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onHover { hovering in
            isTurnHovered = hovering
        }
    }
}

#if os(macOS)
/// A single disclosure survives the transition from live steps to persisted work.
private struct KotoMacTurnWorkView: View {
    let turn: KotoADEAssistantTurn
    let sessionCwd: String?
    @State private var expanded = false
    @State private var hovered = false

    var body: some View {
        let items = turn.workGroup?.items ?? turn.unwrappedWorkItems
        let steps = items.flatMap { item -> [KotoADEStepItem] in
            switch item {
            case .stepGroup(_, let steps, _): return steps
            case .singleStep(let step): return [step]
            case .standaloneTool(_, let summary):
                return [.toolCall(id: summary.toolCallId, summary: summary)]
            case .intermediateMarkdown, .requestHistory, .planUpdate, .contextCompaction: return []
            }
        }
        let summary = KotoADEStepGroupAggregator.summarize(steps: steps, isStreaming: turn.isRunning)
        VStack(alignment: .leading, spacing: KotoDesignTokens.ADE.stepRowGap) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 4) {
                    Text(steps.isEmpty ? (turn.isRunning ? "处理中" : "已工作") : summary.combinedText)
                        .font(KotoDesignTokens.Typography.transcriptBody)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                    KotoADEChevronView(isExpanded: expanded, isHovered: hovered)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovered = $0 }
            .kotoPointerCursor()
            if expanded {
                ForEach(items) { item in
                    if case .stepGroup(_, let group, _) = item {
                        ForEach(group) { step in KotoADEStepRowView(step: step) }
                    } else {
                        KotoADEWorkItemView(item: item, sessionCwd: sessionCwd)
                    }
                }
            }
        }
    }
}
#endif
