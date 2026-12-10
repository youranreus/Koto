import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Bottom floating minimalist composer shell wrapped in native macOS 26 Liquid Glass.
/// Preserves draft text across disconnects while gating write submission when local Machine is offline.
struct KotoFloatingComposerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    @FocusState private var isFocused: Bool

    var body: some View {
        let gate = model.composerGate
        let draftBinding = Binding<String>(
            get: { model.currentDraftText },
            set: { model.currentDraftText = $0 }
        )

        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if let offlineNotice = gate.offlineNotice {
                HStack(spacing: 6) {
                    Image(systemName: "wifi.slash")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    Text(offlineNotice)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 4)
            }

            if let errorMessage = model.inlineErrorMessage {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text(errorMessage)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                    Button {
                        model.inlineErrorMessage = nil
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 4)
            }

            HStack(alignment: .bottom, spacing: KotoDesignTokens.Spacing.sm) {
                TextField(gate.placeholder, text: draftBinding, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(KotoDesignTokens.Typography.body)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1...6)
                    .focused($isFocused)
                    .onSubmit {
                        if gate.canSend {
                            model.submitComposer()
                        }
                    }

                HStack(spacing: 6) {
                    if model.isActiveSessionRunning && !gate.isReadOnly {
                        Button {
                            model.cancelActiveTurn()
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 30, height: 30)
                                .background(
                                    Circle()
                                        .fill(KotoDesignTokens.Colors.statusDanger)
                                )
                        }
                        .buttonStyle(.plain)
                        .help("中断当前回合")
                    }

                    Button {
                        model.submitComposer()
                    } label: {
                        Group {
                            if model.isSubmitting {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                Image(systemName: "arrow.up")
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(gate.canSend ? .white : KotoDesignTokens.Colors.textTertiary)
                            }
                        }
                        .frame(width: 30, height: 30)
                        .background(
                            Circle()
                                .fill(
                                    gate.canSend
                                        ? KotoDesignTokens.accentColor
                                        : KotoDesignTokens.Colors.surfaceSubtle
                                )
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!gate.canSend)
                    .keyboardShortcut(.return, modifiers: [.command])
                    .help(gate.isReadOnly ? "本机 Machine 离线（只读）" : "发送（⌘Return）")
                }
            }
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.lg)
        .padding(.vertical, KotoDesignTokens.Spacing.md)
        .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.pill)
        .shadow(color: Color.black.opacity(0.08), radius: 16, y: 6)
        .frame(maxWidth: 760)
    }
}
