import SwiftUI
import Textual

/// Solid-surface code block style for Textual `StructuredText`.
/// Strictly avoids Liquid Glass and horizontal divider lines; uses Grok solid surface tokens.
public struct KotoCodeBlockStyle: StructuredText.CodeBlockStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Text(configuration.languageHint?.isEmpty == false ? configuration.languageHint! : "code")
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .textCase(.lowercase)
                Spacer(minLength: 0)
                KotoCopyFeedbackButton(
                    label: "复制",
                    copiedLabel: "已复制",
                    helpText: "复制代码"
                ) {
                    configuration.codeBlock.copyToPasteboard()
                }
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.md)
            .padding(.top, KotoDesignTokens.Spacing.sm)
            .padding(.bottom, KotoDesignTokens.Spacing.xxs)

            Overflow {
                configuration.label
                    .textual.lineSpacing(.fontScaled(KotoDesignTokens.Typography.LineSpacing.code / 12.5))
                    .textual.fontScale(0.88)
                    .fixedSize(horizontal: false, vertical: true)
                    .monospaced()
                    .padding(.horizontal, KotoDesignTokens.Spacing.md)
                    .padding(.vertical, KotoDesignTokens.Spacing.sm)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.codeBlockBackground)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
        )
        .textual.blockSpacing(.init(top: 4, bottom: 12))
    }
}

/// Streaming Markdown view backed by `Textual` (`StructuredText`).
/// Renders solid-surface rich Markdown with SF Pro / SF Mono typography and optional streaming pulse.
public struct KotoStreamingMarkdownView: View {
    private let markdown: String
    private let isStreaming: Bool

    public init(markdown: String, isStreaming: Bool = false) {
        self.markdown = markdown
        self.isStreaming = isStreaming
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            if !markdown.isEmpty {
                StructuredText(markdown: markdown)
                    .font(KotoDesignTokens.Typography.messageBody)
                    .lineSpacing(KotoDesignTokens.Typography.LineSpacing.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .textual.structuredTextStyle(.gitHub)
                    .textual.codeBlockStyle(KotoCodeBlockStyle())
                    .textual.overflowMode(.scroll)
                    .textual.textSelection(.enabled)
                    .tint(KotoDesignTokens.Colors.accentText)
            }

            if isStreaming {
                KotoStreamingPulseIndicator()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Minimal animated streaming indicator shown while a Harness turn is actively emitting output.
/// Automatically disables pulsing animation when `accessibilityReduceMotion` is active.
public struct KotoStreamingPulseIndicator: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isPulsing = false

    public init() {}

    public var body: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(KotoDesignTokens.accentColor)
                .frame(width: 6, height: 6)
                .opacity(KotoMotion.allowsContinuousPulse(reduceMotion: reduceMotion) && isPulsing ? 0.35 : 1.0)
            Text("生成中…")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
        .onAppear {
            syncPulseAnimation()
        }
        .onChange(of: reduceMotion) { _, _ in
            syncPulseAnimation()
        }
    }

    private func syncPulseAnimation() {
        guard KotoMotion.allowsContinuousPulse(reduceMotion: reduceMotion) else {
            isPulsing = false
            return
        }
        withAnimation(.easeInOut(duration: 0.85).repeatForever(autoreverses: true)) {
            isPulsing = true
        }
    }
}
