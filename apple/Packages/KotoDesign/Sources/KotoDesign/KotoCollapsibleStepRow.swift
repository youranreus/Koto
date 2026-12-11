import Foundation
import KotoProtocol
import SwiftUI

/// Pure Swift helper for formatting `KotoJSONValue` payloads inside collapsible tool call disclosures.
public enum KotoJSONDisplayFormatter: Sendable {
    /// Lightweight O(1) presence check used while a tool call disclosure is collapsed,
    /// avoiding synchronous `JSONEncoder` formatting during high-frequency streaming updates.
    public static func hasDisplayableContent(_ value: KotoJSONValue?) -> Bool {
        guard let value else { return false }
        switch value {
        case .null:
            return false
        case .string(let text):
            return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .bool, .int, .double, .array, .object:
            return true
        }
    }

    public static func format(_ value: KotoJSONValue?, maxLength: Int = 4000) -> String? {
        guard let value else { return nil }
        let raw: String
        switch value {
        case .null:
            return nil
        case .string(let text):
            raw = text
        default:
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            if let data = try? encoder.encode(value),
               let encoded = String(data: data, encoding: .utf8) {
                raw = encoded
            } else {
                return nil
            }
        }

        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.count > maxLength {
            let prefix = trimmed.prefix(maxLength)
            return "\(prefix)\n…（已截断，共 \(trimmed.count) 字符）"
        }
        return trimmed
    }
}

/// Lightweight transparent single-line thinking disclosure (24–28pt) with bounded scrollable details on expand.
public struct KotoThinkingDisclosure: View {
    private static let detailMaxHeight: CGFloat = 260

    private let text: String
    private let isStreaming: Bool
    @State private var isExpanded: Bool
    @State private var isHovered = false

    public init(text: String, isStreaming: Bool = false, initiallyExpanded: Bool = false) {
        self.text = text
        self.isStreaming = isStreaming
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: isStreaming ? "sparkles" : "brain")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(isStreaming ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary)
                        .frame(width: 14, height: 14)

                    Text(isStreaming ? "正在思考…" : "思考过程")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize()

                    if !isExpanded, !summaryPreview.isEmpty {
                        Text(summaryPreview)
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }

                    Spacer(minLength: 4)

                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .opacity(isHovered || isExpanded ? 1.0 : 0.65)
                }
                .padding(.horizontal, 8)
                .frame(minHeight: 26)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(isHovered ? KotoDesignTokens.Colors.surfaceHover.opacity(0.65) : Color.clear)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering in
                isHovered = hovering
            }
            .kotoPointerCursor()

            if isExpanded {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        Text("思考详情")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        Spacer(minLength: 0)
                        KotoCopyFeedbackButton(
                            text: text,
                            label: "复制",
                            helpText: "复制思考过程"
                        )
                    }

                    KotoMaxHeightScrollView(maxHeight: Self.detailMaxHeight) {
                        Text(text)
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.55))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.75), lineWidth: 0.5)
                )
                .padding(.leading, 8)
            }
        }
    }

    private var summaryPreview: String {
        text
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Unified presentation descriptor for `KotoToolCallStatus` (icon, spinning state, label, tint color).
public struct KotoToolCallStatusPresentation: Sendable, Equatable {
    public let label: String
    public let symbolName: String
    public let isSpinning: Bool
    public let color: Color

    public init(label: String, symbolName: String, isSpinning: Bool = false, color: Color) {
        self.label = label
        self.symbolName = symbolName
        self.isSpinning = isSpinning
        self.color = color
    }

    public static func descriptor(for status: KotoToolCallStatus) -> KotoToolCallStatusPresentation {
        switch status {
        case .pending:
            return KotoToolCallStatusPresentation(
                label: "等待中",
                symbolName: "clock",
                color: KotoDesignTokens.Colors.textTertiary
            )
        case .inProgress:
            return KotoToolCallStatusPresentation(
                label: "执行中",
                symbolName: "arrow.triangle.2.circlepath",
                isSpinning: true,
                color: KotoDesignTokens.Colors.statusRunning
            )
        case .completed:
            return KotoToolCallStatusPresentation(
                label: "已完成",
                symbolName: "checkmark.circle.fill",
                color: KotoDesignTokens.Colors.statusOnline
            )
        case .failed:
            return KotoToolCallStatusPresentation(
                label: "失败",
                symbolName: "xmark.circle.fill",
                color: KotoDesignTokens.Colors.statusDanger
            )
        case .cancelled:
            return KotoToolCallStatusPresentation(
                label: "已取消",
                symbolName: "minus.circle.fill",
                color: KotoDesignTokens.Colors.statusAttention
            )
        case .unknown(let raw):
            return KotoToolCallStatusPresentation(
                label: raw,
                symbolName: "wrench",
                color: KotoDesignTokens.Colors.textTertiary
            )
        }
    }
}

/// Lightweight transparent single-line group summary bar (24–28pt) nesting individual `KotoToolCallDisclosure` rows.
public struct KotoToolCallGroupDisclosure: View {
    private let toolCalls: [KotoToolCallSummary]
    @State private var isExpanded: Bool
    @State private var isHovered = false

    public init(toolCalls: [KotoToolCallSummary], initiallyExpanded: Bool = false) {
        self.toolCalls = toolCalls
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        let aggregate = Self.aggregateStatus(for: toolCalls)
        let presentation = KotoToolCallStatusPresentation.descriptor(for: aggregate)

        VStack(alignment: .leading, spacing: 2) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    statusIcon(for: presentation)
                        .frame(width: 14, height: 14)

                    Text(Self.summaryTitle(for: toolCalls))
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)

                    if !isExpanded, !collapsedPreview.isEmpty {
                        Text(collapsedPreview)
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }

                    Spacer(minLength: 4)

                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .opacity(isHovered || isExpanded ? 1.0 : 0.65)
                }
                .padding(.horizontal, 8)
                .frame(minHeight: 26)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(isHovered ? KotoDesignTokens.Colors.surfaceHover.opacity(0.65) : Color.clear)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering in
                isHovered = hovering
            }
            .kotoPointerCursor()

            if isExpanded {
                HStack(alignment: .top, spacing: 8) {
                    Rectangle()
                        .fill(KotoDesignTokens.Colors.borderSubtle)
                        .frame(width: 1)
                        .padding(.vertical, 4)

                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(toolCalls, id: \.toolCallId) { toolCall in
                            KotoToolCallDisclosure(toolCall: toolCall)
                        }
                    }
                }
                .padding(.leading, 14)
                .padding(.top, 2)
            }
        }
    }

    @ViewBuilder
    private func statusIcon(for presentation: KotoToolCallStatusPresentation) -> some View {
        if presentation.isSpinning {
            ProgressView()
                .controlSize(.mini)
        } else {
            Image(systemName: presentation.symbolName)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(presentation.color)
        }
    }

    private var collapsedPreview: String {
        let names = toolCalls.prefix(2).map(\.title).filter { !$0.isEmpty }
        guard !names.isEmpty else { return "" }
        let suffix = toolCalls.count > 2 ? " 等" : ""
        return names.joined(separator: " · ") + suffix
    }

    nonisolated public static func aggregateStatus(for toolCalls: [KotoToolCallSummary]) -> KotoToolCallStatus {
        if toolCalls.contains(where: { $0.status == .inProgress || $0.status == .pending }) {
            return .inProgress
        }
        if toolCalls.contains(where: { $0.status == .failed }) {
            return .failed
        }
        if toolCalls.contains(where: { $0.status == .cancelled }) {
            return .cancelled
        }
        return .completed
    }

    nonisolated public static func summaryTitle(for toolCalls: [KotoToolCallSummary]) -> String {
        let statusSuffix: String
        switch aggregateStatus(for: toolCalls) {
        case .inProgress, .pending:
            statusSuffix = "运行中"
        case .failed:
            statusSuffix = "含失败"
        case .cancelled:
            statusSuffix = "已取消"
        case .completed, .unknown:
            statusSuffix = "已完成"
        }
        return "已调用 \(toolCalls.count) 个工具 · \(statusSuffix)"
    }
}

/// Lightweight transparent single-line tool call row (24–28pt) that defers JSON formatting until expanded
/// and bounds detail height to ~260pt with internal scrolling and one-click copy.
public struct KotoToolCallDisclosure: View {
    private static let detailMaxHeight: CGFloat = 260

    private let toolCall: KotoToolCallSummary
    @State private var isExpanded: Bool
    @State private var isHovered = false

    public init(
        toolCall: KotoToolCallSummary,
        initiallyExpanded: Bool = false,
        surfaceColor: Color = .clear
    ) {
        self.toolCall = toolCall
        self._isExpanded = State(initialValue: initiallyExpanded)
        _ = surfaceColor
    }

    public var body: some View {
        let hasDetails = KotoJSONDisplayFormatter.hasDisplayableContent(toolCall.rawInput)
            || KotoJSONDisplayFormatter.hasDisplayableContent(toolCall.rawOutput)
        let statusPresentation = KotoToolCallStatusPresentation.descriptor(for: toolCall.status)

        VStack(alignment: .leading, spacing: 4) {
            Button {
                guard hasDetails else { return }
                withAnimation(.easeInOut(duration: 0.16)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    statusIcon(for: statusPresentation)
                        .frame(width: 14, height: 14)

                    Text(toolCall.title)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                        .truncationMode(.tail)

                    if let kind = toolCall.kind, !kind.isEmpty {
                        Text(kind)
                            .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                            )
                            .fixedSize()
                    }

                    Spacer(minLength: 4)

                    Text(statusPresentation.label)
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(
                            toolCall.status == .completed
                                ? KotoDesignTokens.Colors.textTertiary
                                : statusPresentation.color
                        )
                        .fixedSize()

                    if hasDetails {
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .opacity(isHovered || isExpanded ? 1.0 : 0.65)
                    }
                }
                .padding(.horizontal, 8)
                .frame(minHeight: 26)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(isHovered ? KotoDesignTokens.Colors.surfaceHover.opacity(0.65) : Color.clear)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering in
                isHovered = hovering
            }
            .kotoPointerCursor(hasDetails)

            if isExpanded && hasDetails {
                expandedDetailsView
                    .padding(.leading, 8)
            }
        }
    }

    @ViewBuilder
    private var expandedDetailsView: some View {
        let formattedInput = KotoJSONDisplayFormatter.format(toolCall.rawInput)
        let formattedOutput = KotoJSONDisplayFormatter.format(toolCall.rawOutput)
        let combinedCopyText = Self.combinedDetailCopyText(input: formattedInput, output: formattedOutput)

        if formattedInput != nil || formattedOutput != nil {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Text("工具详情")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Spacer(minLength: 0)
                    if let combinedCopyText {
                        KotoCopyFeedbackButton(
                            text: combinedCopyText,
                            label: "复制",
                            helpText: "复制工具输入与输出"
                        )
                    }
                }

                KotoMaxHeightScrollView(maxHeight: Self.detailMaxHeight) {
                    VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                        if let formattedInput {
                            detailBlock(title: "输入", content: formattedInput)
                        }
                        if let formattedOutput {
                            detailBlock(title: "输出", content: formattedOutput)
                        }
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.55))
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.75), lineWidth: 0.5)
            )
        }
    }

    @ViewBuilder
    private func statusIcon(for presentation: KotoToolCallStatusPresentation) -> some View {
        if presentation.isSpinning {
            ProgressView()
                .controlSize(.mini)
        } else {
            Image(systemName: presentation.symbolName)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(presentation.color)
        }
    }

    private func detailBlock(title: String, content: String) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xxs) {
            Text(title)
                .font(KotoDesignTokens.Typography.sectionLabel)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(content)
                    .font(KotoDesignTokens.Typography.monoCode)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(KotoDesignTokens.Spacing.sm)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                    .fill(KotoDesignTokens.Colors.codeBlockBackground)
            )
        }
    }

    private static func combinedDetailCopyText(input: String?, output: String?) -> String? {
        switch (input, output) {
        case (let input?, let output?):
            return "输入:\n\(input)\n\n输出:\n\(output)"
        case (let input?, nil):
            return input
        case (nil, let output?):
            return output
        case (nil, nil):
            return nil
        }
    }

    nonisolated public static func statusLabel(for status: KotoToolCallStatus) -> String {
        KotoToolCallStatusPresentation.descriptor(for: status).label
    }

    nonisolated public static func statusColor(for status: KotoToolCallStatus) -> Color {
        KotoToolCallStatusPresentation.descriptor(for: status).color
    }
}
