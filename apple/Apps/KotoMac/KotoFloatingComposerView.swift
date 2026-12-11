import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Bottom floating minimalist composer shell wrapped in native macOS 26 Liquid Glass.
/// Preserves draft text across disconnects, exposes ceiling-enforced RuntimeMode × InteractionMode
/// controls, supports file/screenshot/`> 32 KiB` text attachments, and supports one-click turn cancellation plus next-turn queueing.
struct KotoFloatingComposerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    @FocusState private var isFocused: Bool
    @State private var pasteKeyMonitor: Any?

    var body: some View {
        let gate = model.composerGate
        let draftBinding = Binding<String>(
            get: { model.currentDraftText },
            set: { model.handleDraftTextChange($0) }
        )

        VStack(alignment: .center, spacing: 6) {
            if gate.offlineNotice != nil || model.inlineErrorMessage != nil || model.queuedTurnCount > 0 {
                floatingStatusPillsAboveComposer(gate: gate)
            }

            VStack(alignment: .leading, spacing: 6) {
                if !model.currentPendingAttachments.isEmpty || model.isUploadingAttachments {
                    pendingAttachmentsStrip
                }

                HStack(alignment: .bottom, spacing: 8) {
                    Button {
                        model.chooseAttachmentsFromPanel()
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(
                                canAddMoreAttachments(gate: gate)
                                    ? KotoDesignTokens.Colors.textSecondary
                                    : KotoDesignTokens.Colors.textTertiary
                            )
                            .frame(width: 30, height: 30)
                            .background(
                                Circle()
                                    .fill(Color.primary.opacity(0.07))
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canAddMoreAttachments(gate: gate))
                    .kotoPointerCursor(canAddMoreAttachments(gate: gate))
                    .help(attachButtonHelp(gate: gate))

                    TextField(gate.placeholder, text: draftBinding, axis: .vertical)
                        .textFieldStyle(.plain)
                        .font(.system(size: 13.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1...6)
                        .padding(.vertical, 5)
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
                            .kotoPointerCursor()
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
                                    Image(
                                        systemName: gate.willSteerActiveTurn
                                            ? "arrow.turn.up.right"
                                            : (gate.willQueueNextTurn ? "text.append" : "arrow.up")
                                    )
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
                                            : Color.primary.opacity(0.07)
                                    )
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(!gate.canSend)
                        .kotoPointerCursor(gate.canSend)
                        .keyboardShortcut(.return, modifiers: [.command])
                        .help(sendButtonHelp(gate: gate))
                    }
                }

                strategyControlRow(isReadOnly: gate.isReadOnly)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.xxl)
            .shadow(color: Color.black.opacity(0.07), radius: 14, y: 5)
        }
        .frame(maxWidth: 740)
        .onAppear {
            installPasteMonitorIfNeeded()
        }
        .onDisappear {
            removePasteMonitor()
        }
    }

    // MARK: - Floating Notice Pills Above Composer

    private func floatingStatusPillsAboveComposer(gate: KotoComposerGateState) -> some View {
        VStack(alignment: .center, spacing: 5) {
            if let offlineNotice = gate.offlineNotice {
                HStack(spacing: 6) {
                    Image(systemName: "wifi.slash")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    Text(offlineNotice)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .kotoFloatingControlGlass(interactive: false)
            }

            if let errorMessage = model.inlineErrorMessage {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text(errorMessage)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
                    Button {
                        model.inlineErrorMessage = nil
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .kotoFloatingControlGlass(interactive: true)
            }

            if model.queuedTurnCount > 0 {
                queuedTurnsStrip
            }
        }
    }

    // MARK: - Pending Attachment Chips

    private var pendingAttachmentsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                ForEach(model.currentPendingAttachments, id: \.attachmentId) { attachment in
                    pendingAttachmentChip(attachment)
                }

                if model.isUploadingAttachments {
                    HStack(spacing: 6) {
                        ProgressView()
                            .controlSize(.mini)
                        Text("上传中…")
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                }
            }
        }
    }

    private func pendingAttachmentChip(_ attachment: KotoAttachmentMetadata) -> some View {
        HStack(spacing: 6) {
            if attachment.kind == .image,
               let data = model.attachmentDataCacheById[attachment.attachmentId],
               let nsImage = NSImage(data: data) {
                Image(nsImage: nsImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 22, height: 22)
                    .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
            } else {
                Image(systemName: attachment.kind == .text ? "doc.text" : "paperclip")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
            }

            VStack(alignment: .leading, spacing: 1) {
                Text(attachment.filename)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 140, alignment: .leading)

                Text(KotoAttachmentComposerPolicy.formatByteSize(attachment.sizeBytes))
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            Button {
                model.removePendingAttachment(attachment.attachmentId)
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 12))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("移除附件")
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
    }

    private func canAddMoreAttachments(gate: KotoComposerGateState) -> Bool {
        !gate.isReadOnly && model.currentPendingAttachments.count < KotoAttachmentLimits.maxPerMessage
    }

    private func attachButtonHelp(gate: KotoComposerGateState) -> String {
        if gate.isReadOnly {
            return "本机 Machine 离线，暂不可上传附件"
        }
        if model.currentPendingAttachments.count >= KotoAttachmentLimits.maxPerMessage {
            return "已达单条消息 5 个附件上限"
        }
        return "添加附件（单文件 ≤ 10 MiB，支持粘贴截图与 > 32 KiB 文本）"
    }

    private func installPasteMonitorIfNeeded() {
        guard pasteKeyMonitor == nil else { return }
        pasteKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            guard isFocused,
                  flags == .command,
                  event.charactersIgnoringModifiers?.lowercased() == "v" else {
                return event
            }
            if model.handlePasteFromClipboard() {
                return nil
            }
            return event
        }
    }

    private func removePasteMonitor() {
        if let monitor = pasteKeyMonitor {
            NSEvent.removeMonitor(monitor)
            pasteKeyMonitor = nil
        }
    }

    // MARK: - Queued Turns Strip

    private var queuedTurnsStrip: some View {
        let count = model.queuedTurnCount
        let nextPrompt = model.queuedTurns.first?.prompt
            .trimmingCharacters(in: .whitespacesAndNewlines)

        return HStack(spacing: 6) {
            Image(systemName: "clock.arrow.circlepath")
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
            Text("待发队列（\(count)）")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            if let nextPrompt, !nextPrompt.isEmpty {
                Text("下一轮：\(nextPrompt)")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            } else {
                Text("前序回合结束后自动执行")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .kotoFloatingControlGlass(interactive: false)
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
                strategyMenuLabel(
                    icon: "shield",
                    title: KotoStrategyPolicy.displayName(for: model.activeRuntimeMode)
                )
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .disabled(disableChanges)
            .kotoPointerCursor(!disableChanges)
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
                strategyMenuLabel(
                    icon: model.activeInteractionMode == .plan ? "list.bullet.clipboard" : "bolt",
                    title: KotoStrategyPolicy.displayName(for: model.activeInteractionMode)
                )
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .disabled(disableChanges)
            .kotoPointerCursor(!disableChanges)
            .help("交互模式（默认 / 计划）")

            Spacer(minLength: 0)

            if model.isActiveSessionRunning {
                HStack(spacing: 4) {
                    ProgressView()
                        .controlSize(.mini)
                    Text(model.supportsSteerTurn ? "执行中 · 可原地纠偏" : "执行中 · 可排队下一轮")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            }
        }
    }

    private func strategyMenuLabel(icon: String, title: String) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.system(size: 10.5, weight: .medium))
            Text(title)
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

    private func sendButtonHelp(gate: KotoComposerGateState) -> String {
        if gate.isReadOnly {
            return "本机 Machine 离线（只读）"
        }
        if gate.willSteerActiveTurn {
            return "纠偏当前回合（⌘Return）"
        }
        if gate.willQueueNextTurn {
            return "排队为下一轮（⌘Return）"
        }
        return "发送（⌘Return）"
    }
}
