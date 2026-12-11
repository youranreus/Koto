import Foundation
import KotoProtocol
import SwiftUI

/// Pure Swift helper for formatting `KotoJSONValue` payloads inside collapsible tool call disclosures.
public enum KotoJSONDisplayFormatter: Sendable {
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

/// Collapsible thinking disclosure strip rendered on a restrained solid surface.
public struct KotoThinkingDisclosure: View {
    private let text: String
    private let isStreaming: Bool
    @State private var isExpanded: Bool

    public init(text: String, isStreaming: Bool = false, initiallyExpanded: Bool = false) {
        self.text = text
        self.isStreaming = isStreaming
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Image(systemName: isStreaming ? "sparkles" : "brain")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(isStreaming ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary)
                        .frame(width: 14)

                    Text(isStreaming ? "正在思考…" : "思考过程")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    if !isExpanded {
                        Text(summaryPreview)
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 0)

                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.md)
                .padding(.vertical, KotoDesignTokens.Spacing.sm)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()

            if isExpanded {
                Text(text)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, KotoDesignTokens.Spacing.md)
                    .padding(.bottom, KotoDesignTokens.Spacing.md)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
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

/// Solid-surface outer collapsible summary bar nesting individual collapsible `KotoToolCallDisclosure` rows.
public struct KotoToolCallGroupDisclosure: View {
    private let toolCalls: [KotoToolCallSummary]
    @State private var isExpanded: Bool

    public init(toolCalls: [KotoToolCallSummary], initiallyExpanded: Bool = false) {
        self.toolCalls = toolCalls
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        let aggregate = Self.aggregateStatus(for: toolCalls)
        let presentation = KotoToolCallStatusPresentation.descriptor(for: aggregate)

        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    statusIcon(for: presentation)
                        .frame(width: 14, height: 14)

                    Text(Self.summaryTitle(for: toolCalls))
                        .font(KotoDesignTokens.Typography.rowTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)

                    if !isExpanded, !collapsedPreview.isEmpty {
                        Text(collapsedPreview)
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 0)

                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.md)
                .padding(.vertical, KotoDesignTokens.Spacing.sm)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()

            if isExpanded {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                    ForEach(toolCalls, id: \.toolCallId) { toolCall in
                        KotoToolCallDisclosure(
                            toolCall: toolCall,
                            surfaceColor: KotoDesignTokens.Colors.surfaceElevated
                        )
                    }
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.sm)
                .padding(.bottom, KotoDesignTokens.Spacing.sm)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }

    @ViewBuilder
    private func statusIcon(for presentation: KotoToolCallStatusPresentation) -> some View {
        if presentation.isSpinning {
            ProgressView()
                .controlSize(.mini)
        } else {
            Image(systemName: presentation.symbolName)
                .font(.system(size: 12, weight: .semibold))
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

/// Collapsible tool call bar rendered on a solid surface with status indicator and monospace details.
public struct KotoToolCallDisclosure: View {
    private let toolCall: KotoToolCallSummary
    private let surfaceColor: Color
    @State private var isExpanded: Bool

    public init(
        toolCall: KotoToolCallSummary,
        initiallyExpanded: Bool = false,
        surfaceColor: Color = KotoDesignTokens.Colors.surfaceSubtle
    ) {
        self.toolCall = toolCall
        self.surfaceColor = surfaceColor
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        let formattedInput = KotoJSONDisplayFormatter.format(toolCall.rawInput)
        let formattedOutput = KotoJSONDisplayFormatter.format(toolCall.rawOutput)
        let hasDetails = formattedInput != nil || formattedOutput != nil
        let statusPresentation = KotoToolCallStatusPresentation.descriptor(for: toolCall.status)

        VStack(alignment: .leading, spacing: 0) {
            Button {
                guard hasDetails else { return }
                withAnimation(.easeInOut(duration: 0.18)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    statusIcon(for: statusPresentation)
                        .frame(width: 14, height: 14)

                    Text(toolCall.title)
                        .font(KotoDesignTokens.Typography.rowTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)

                    if let kind = toolCall.kind, !kind.isEmpty {
                        Text(kind)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                    }

                    Spacer(minLength: 0)

                    Text(statusPresentation.label)
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(statusPresentation.color)

                    if hasDetails {
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.md)
                .padding(.vertical, KotoDesignTokens.Spacing.sm)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor(hasDetails)

            if isExpanded && hasDetails {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    if let formattedInput {
                        detailBlock(title: "输入", content: formattedInput)
                    }
                    if let formattedOutput {
                        detailBlock(title: "输出", content: formattedOutput)
                    }
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.md)
                .padding(.bottom, KotoDesignTokens.Spacing.md)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(surfaceColor)
        )
    }

    @ViewBuilder
    private func statusIcon(for presentation: KotoToolCallStatusPresentation) -> some View {
        if presentation.isSpinning {
            ProgressView()
                .controlSize(.mini)
        } else {
            Image(systemName: presentation.symbolName)
                .font(.system(size: 12, weight: .semibold))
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
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.codeBlockBackground)
            )
        }
    }

    nonisolated public static func statusLabel(for status: KotoToolCallStatus) -> String {
        KotoToolCallStatusPresentation.descriptor(for: status).label
    }

    nonisolated public static func statusColor(for status: KotoToolCallStatus) -> Color {
        KotoToolCallStatusPresentation.descriptor(for: status).color
    }
}
