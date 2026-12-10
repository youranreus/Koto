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

/// Collapsible tool call bar rendered on a solid surface with status indicator and monospace details.
public struct KotoToolCallDisclosure: View {
    private let toolCall: KotoToolCallSummary
    @State private var isExpanded: Bool

    public init(toolCall: KotoToolCallSummary, initiallyExpanded: Bool = false) {
        self.toolCall = toolCall
        self._isExpanded = State(initialValue: initiallyExpanded)
    }

    public var body: some View {
        let formattedInput = KotoJSONDisplayFormatter.format(toolCall.rawInput)
        let formattedOutput = KotoJSONDisplayFormatter.format(toolCall.rawOutput)
        let hasDetails = formattedInput != nil || formattedOutput != nil

        VStack(alignment: .leading, spacing: 0) {
            Button {
                guard hasDetails else { return }
                withAnimation(.easeInOut(duration: 0.18)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    statusIcon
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

                    Text(Self.statusLabel(for: toolCall.status))
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(Self.statusColor(for: toolCall.status))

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
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }

    @ViewBuilder
    private var statusIcon: some View {
        switch toolCall.status {
        case .pending:
            Image(systemName: "clock")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        case .inProgress:
            ProgressView()
                .controlSize(.mini)
        case .completed:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
        case .failed:
            Image(systemName: "xmark.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
        case .cancelled:
            Image(systemName: "minus.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
        case .unknown:
            Image(systemName: "wrench")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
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

    public static func statusLabel(for status: KotoToolCallStatus) -> String {
        switch status {
        case .pending: return "等待中"
        case .inProgress: return "执行中"
        case .completed: return "已完成"
        case .failed: return "失败"
        case .cancelled: return "已取消"
        case .unknown(let raw): return raw
        }
    }

    public static func statusColor(for status: KotoToolCallStatus) -> Color {
        switch status {
        case .pending, .unknown: return KotoDesignTokens.Colors.textTertiary
        case .inProgress: return KotoDesignTokens.Colors.statusRunning
        case .completed: return KotoDesignTokens.Colors.statusOnline
        case .failed: return KotoDesignTokens.Colors.statusDanger
        case .cancelled: return KotoDesignTokens.Colors.statusAttention
        }
    }
}
