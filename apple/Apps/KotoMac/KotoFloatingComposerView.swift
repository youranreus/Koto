import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Bottom floating minimalist composer shell wrapped in native macOS 26 Liquid Glass.
/// Preserves draft text across disconnects, exposes ceiling-enforced RuntimeMode × InteractionMode
/// controls, and supports one-click turn cancellation plus next-turn queueing.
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

            if model.queuedTurnCount > 0 {
                queuedTurnsStrip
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
                                Image(systemName: gate.willQueueNextTurn ? "text.append" : "arrow.up")
                                    .font(.system(size: 12.5, weight: .semibold))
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
                    .help(sendButtonHelp(gate: gate))
                }
            }

            strategyControlRow(isReadOnly: gate.isReadOnly)
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.lg)
        .padding(.vertical, KotoDesignTokens.Spacing.md)
        .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.pill)
        .shadow(color: Color.black.opacity(0.08), radius: 16, y: 6)
        .frame(maxWidth: 760)
    }

    // MARK: - Queued Turns Strip

    private var queuedTurnsStrip: some View {
        let count = model.queuedTurnCount
        let nextPrompt = model.queuedTurns.first?.prompt
            .trimmingCharacters(in: .whitespacesAndNewlines)

        return HStack(spacing: 6) {
            Image(systemName: "clock.arrow.circlepath")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
            Text("待发队列（\(count)）")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            if let nextPrompt, !nextPrompt.isEmpty {
                Text("下一轮：\(nextPrompt)")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            } else {
                Text("前序回合结束后自动执行")
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.accentColor.opacity(0.08))
        )
    }

    // MARK: - Dual-Axis Strategy Controls (RuntimeMode × InteractionMode)

    private func strategyControlRow(isReadOnly: Bool) -> some View {
        let ceiling = model.effectiveMaxRuntimeMode
        let disableChanges = (model.selectedSession != nil && isReadOnly) || model.isUpdatingStrategy

        return HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Menu {
                ForEach(Array(KotoStrategyPolicy.allRuntimeModes.enumerated()), id: \.offset) { _, mode in
                    let allowed = KotoStrategyPolicy.isAllowed(mode, ceiling: ceiling)
                    Button {
                        model.updateStrategy(runtimeMode: mode)
                    } label: {
                        HStack {
                            Text(
                                allowed
                                    ? KotoStrategyPolicy.displayName(for: mode)
                                    : "\(KotoStrategyPolicy.displayName(for: mode))（超出上限）"
                            )
                            if model.activeRuntimeMode == mode {
                                Image(systemName: "checkmark")
                            }
                        }
                    }
                    .disabled(!allowed)
                }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "shield")
                        .font(.system(size: 10.5, weight: .medium))
                    Text(KotoStrategyPolicy.displayName(for: model.activeRuntimeMode))
                        .font(KotoDesignTokens.Typography.rowMeta)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .disabled(disableChanges)
            .help("权限策略（上限：\(KotoStrategyPolicy.displayName(for: ceiling))）")

            Menu {
                ForEach(Array(KotoStrategyPolicy.allInteractionModes.enumerated()), id: \.offset) { _, mode in
                    Button {
                        model.updateStrategy(interactionMode: mode)
                    } label: {
                        HStack {
                            Text(KotoStrategyPolicy.displayName(for: mode))
                            if model.activeInteractionMode == mode {
                                Image(systemName: "checkmark")
                            }
                        }
                    }
                }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: model.activeInteractionMode == .plan ? "list.bullet.clipboard" : "bolt")
                        .font(.system(size: 10.5, weight: .medium))
                    Text(KotoStrategyPolicy.displayName(for: model.activeInteractionMode))
                        .font(KotoDesignTokens.Typography.rowMeta)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .disabled(disableChanges)
            .help("交互模式（默认 / 计划）")

            Spacer(minLength: 0)

            if model.isActiveSessionRunning {
                HStack(spacing: 4) {
                    ProgressView()
                        .controlSize(.mini)
                    Text(model.supportsSteerTurn ? "执行中" : "执行中 · 可排队下一轮")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            }
        }
    }

    private func sendButtonHelp(gate: KotoComposerGateState) -> String {
        if gate.isReadOnly {
            return "本机 Machine 离线（只读）"
        }
        if gate.willQueueNextTurn {
            return "排队为下一轮（⌘Return）"
        }
        return "发送（⌘Return）"
    }
}
