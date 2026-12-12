import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import UniformTypeIdentifiers

/// Two-layer Liquid Glass ADE Composer card + borderless single-line `ContextStrip` below it.
/// Shared verbatim between the centered Draft-First new session canvas and the active conversation canvas.
struct KotoFloatingComposerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    var showsContextStrip: Bool = true
    var autoFocusOnAppear: Bool = false

    @State private var editorHeight: CGFloat = 40
    @State private var isDropTargeted: Bool = false
    @State private var isModelPickerPresented: Bool = false
    @State private var hasUncommittedEditorInput: Bool = false
    @State private var focusRequestToken: Int = 0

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

            // Two-layer Liquid Glass editor card
            VStack(alignment: .leading, spacing: 0) {
                // Upper layer: pending attachments strip + generous multi-line plain-text editor
                VStack(alignment: .leading, spacing: 8) {
                    if !model.currentPendingAttachments.isEmpty || model.isUploadingAttachments {
                        pendingAttachmentsStrip
                    }

                    ZStack(alignment: .topLeading) {
                        if model.currentDraftText.isEmpty && !hasUncommittedEditorInput {
                            Text(gate.placeholder)
                                .font(.system(size: 13.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                .padding(.top, 2)
                                .padding(.leading, 4)
                                .allowsHitTesting(false)
                        }

                        KotoComposerTextView(
                            text: draftBinding,
                            measuredHeight: $editorHeight,
                            hasUncommittedInput: $hasUncommittedEditorInput,
                            focusRequestToken: focusRequestToken,
                            canSubmit: gate.canSend,
                            autoFocus: autoFocusOnAppear,
                            onSubmit: {
                                if model.composerGate.canSend {
                                    model.submitComposer()
                                }
                            },
                            onInterceptPaste: {
                                model.handlePasteFromClipboard()
                            }
                        )
                        .frame(height: max(38, min(168, editorHeight)))
                    }
                }
                .padding(.horizontal, 14)
                .padding(.top, 12)
                .padding(.bottom, 6)
                .background(
                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture {
                            focusRequestToken += 1
                        }
                )

                // Lower layer: compact borderless light footer bar (hover/open reveals subtle fill)
                composerFooterBar(gate: gate)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 9)
                    .padding(.top, 2)
            }
            .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.xxl)
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous)
                    .strokeBorder(
                        isDropTargeted ? KotoDesignTokens.accentColor : Color.clear,
                        lineWidth: isDropTargeted ? 1.5 : 0
                    )
            )
            .shadow(color: Color.black.opacity(0.08), radius: 16, y: 6)
            .onDrop(of: [.fileURL], isTargeted: $isDropTargeted) { providers in
                handleFileDrop(providers: providers)
            }

            // Borderless single-line ContextStrip directly beneath the Composer card
            if showsContextStrip {
                KotoComposerContextStripView(model: model, gate: gate)
                    .padding(.horizontal, 6)
            }
        }
        .frame(maxWidth: 740)
    }

    // MARK: - Lower Footer Bar

    private func composerFooterBar(gate: KotoComposerGateState) -> some View {
        let picker = model.composerModelPicker
        let ceiling = model.effectiveMaxRuntimeMode
        let isLaunching = model.pendingNewSessionLaunch != nil
        let disableStrategyChanges = (model.selectedSession != nil && gate.isReadOnly) || model.isUpdatingStrategy || isLaunching

        return HStack(spacing: 4) {
            // + Attachment button
            KotoComposerLightActionButton(
                isDisabled: !canAddMoreAttachments(gate: gate) || isLaunching,
                helpText: attachButtonHelp(gate: gate),
                action: { model.chooseAttachmentsFromPanel() }
            ) {
                Image(systemName: "plus")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(
                        (canAddMoreAttachments(gate: gate) && !isLaunching)
                            ? KotoDesignTokens.Colors.textSecondary
                            : KotoDesignTokens.Colors.textTertiary
                    )
                    .frame(width: 26, height: 26)
            }

            // RuntimeMode lightweight menu
            KotoComposerHoverMenu(
                isDisabled: disableStrategyChanges,
                helpText: "权限策略（上限：\(KotoStrategyPolicy.displayName(for: ceiling))）"
            ) {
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
                HStack(spacing: 4) {
                    Image(systemName: "shield")
                        .font(.system(size: 10.5, weight: .medium))
                    Text(KotoStrategyPolicy.displayName(for: model.activeRuntimeMode))
                        .font(.system(size: 11.5, weight: .medium))
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
            }

            // InteractionMode lightweight menu
            KotoComposerHoverMenu(
                isDisabled: disableStrategyChanges,
                helpText: "交互模式（默认 / 计划）"
            ) {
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
                HStack(spacing: 4) {
                    Image(systemName: model.activeInteractionMode == .plan ? "list.bullet.clipboard" : "bolt")
                        .font(.system(size: 10.5, weight: .medium))
                    Text(KotoStrategyPolicy.displayName(for: model.activeInteractionMode))
                        .font(.system(size: 11.5, weight: .medium))
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
            }

            Spacer(minLength: 8)

            // Right: Merged [Harness icon] Model · Thinking ▾ selector + Stop + Primary Send circular button
            HStack(spacing: 6) {
                KotoComposerLightActionButton(
                    isActive: isModelPickerPresented,
                    isDisabled: disableStrategyChanges,
                    helpText: picker.isHarnessLocked
                        ? "切换当前 Harness 的模型与思考深度"
                        : "选择执行 Harness、模型与思考深度",
                    action: { isModelPickerPresented.toggle() }
                ) {
                    HStack(spacing: 5) {
                        KotoHarnessBadge(
                            harnessId: picker.activeHarnessId,
                            showsLabel: false,
                            iconSize: 13
                        )
                        Text(picker.compactTriggerTitle)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .padding(.horizontal, 7)
                    .padding(.vertical, 4)
                }
                .popover(isPresented: $isModelPickerPresented, arrowEdge: .top) {
                    KotoComposerModelPickerPopover(
                        model: model,
                        presentation: picker,
                        isPresented: $isModelPickerPresented
                    )
                }

                if model.isActiveSessionRunning && !gate.isReadOnly {
                    Button {
                        model.cancelActiveTurn()
                    } label: {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(width: 28, height: 28)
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
                        if model.isSubmitting || model.pendingNewSessionLaunch?.phase == .starting {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(
                                systemName: gate.willSteerActiveTurn
                                    ? "arrow.turn.up.right"
                                    : (gate.willQueueNextTurn ? "text.append" : "arrow.up")
                            )
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(gate.canSend ? .white : KotoDesignTokens.Colors.textTertiary)
                        }
                    }
                    .frame(width: 28, height: 28)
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
                .help(sendButtonHelp(gate: gate))
            }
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

    private func handleFileDrop(providers: [NSItemProvider]) -> Bool {
        var matched = false
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            matched = true
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                let url: URL?
                if let data = item as? Data {
                    url = URL(dataRepresentation: data, relativeTo: nil)
                } else if let direct = item as? URL {
                    url = direct
                } else {
                    url = nil
                }
                guard let fileURL = url, fileURL.isFileURL else { return }
                Task { @MainActor in
                    model.addAttachmentFiles(urls: [fileURL])
                }
            }
        }
        return matched
    }

    private func canAddMoreAttachments(gate: KotoComposerGateState) -> Bool {
        !gate.isReadOnly && model.currentPendingAttachments.count < KotoAttachmentLimits.maxPerMessage
    }

    private func attachButtonHelp(gate: KotoComposerGateState) -> String {
        if gate.isReadOnly {
            return "\(model.activeTargetOfflineSubject)，暂不可上传附件"
        }
        if model.currentPendingAttachments.count >= KotoAttachmentLimits.maxPerMessage {
            return "已达单条消息 5 个附件上限"
        }
        return "添加附件（单文件 ≤ 10 MiB，支持拖拽、粘贴截图与 > 32 KiB 文本）"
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

    private func sendButtonHelp(gate: KotoComposerGateState) -> String {
        if gate.isReadOnly {
            return "\(model.activeTargetOfflineSubject)（只读）"
        }
        if let workspaceError = gate.draftWorkspaceError {
            return workspaceError
        }
        if gate.willSteerActiveTurn {
            return "纠偏当前回合（Enter / ⌘Enter）"
        }
        if gate.willQueueNextTurn {
            return "排队为下一轮（Enter / ⌘Enter）"
        }
        return "发送（Enter / ⌘Enter，Shift+Enter 换行）"
    }
}

// MARK: - Merged Harness / Model / Thinking Popover

private struct KotoComposerModelPickerPopover: View {
    @Bindable var model: KotoMacWorkbenchModel
    let presentation: KotoComposerModelPickerPresentation
    @Binding var isPresented: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if presentation.groups.isEmpty {
                Text("暂无可用的智能体提供商，请在「设置」中启用并完成检测。")
                    .font(.system(size: 12))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .padding(14)
            } else if presentation.groups.count == 1, let singleGroup = presentation.groups.first {
                // Single-harness (existing session): permanently pin the Harness header above the scroll area.
                harnessHeaderRow(for: singleGroup)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)

                Divider()
                    .opacity(0.45)

                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 2) {
                        groupModelsContent(for: singleGroup)
                    }
                    .padding(8)
                }
                .frame(maxHeight: 264)
            } else {
                // Multi-harness (new session): pin each Harness section header to the top while scrolling.
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 2, pinnedViews: [.sectionHeaders]) {
                        ForEach(presentation.groups) { group in
                            Section {
                                VStack(alignment: .leading, spacing: 2) {
                                    groupModelsContent(for: group)
                                }
                                .padding(.horizontal, 8)
                                .padding(.bottom, 8)
                                .opacity(group.isSelectable ? 1.0 : 0.62)
                            } header: {
                                VStack(alignment: .leading, spacing: 0) {
                                    harnessHeaderRow(for: group)
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 7)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    Rectangle()
                                        .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.8))
                                        .frame(height: KotoDesignTokens.hairlineWidth)
                                }
                                .background(KotoDesignTokens.Colors.modalCardBackground)
                                .opacity(group.isSelectable ? 1.0 : 0.72)
                            }
                        }
                    }
                }
                .frame(maxHeight: 280)
            }

            if presentation.showsThinkingPicker {
                Divider()
                    .opacity(0.5)

                HStack(spacing: 5) {
                    ForEach(presentation.availableThinkingLevels, id: \.value) { option in
                        let isSelected = presentation.activeThinkingLevel == option.value
                        Button {
                            model.selectComposerThinkingLevel(option.value)
                            isPresented = false
                        } label: {
                            Text(option.label)
                                .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                                .foregroundStyle(
                                    isSelected
                                        ? KotoDesignTokens.Colors.textPrimary
                                        : KotoDesignTokens.Colors.textSecondary
                                )
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .fill(
                                            isSelected
                                                ? KotoDesignTokens.Colors.surfaceSelected
                                                : Color.primary.opacity(0.05)
                                        )
                                )
                        }
                        .buttonStyle(.plain)
                        .kotoPointerCursor()
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
            }
        }
        .frame(width: 288)
    }

    private func harnessHeaderRow(for group: KotoComposerHarnessGroup) -> some View {
        HStack(spacing: 6) {
            KotoHarnessBadge(
                harnessId: group.harnessId,
                showsLabel: false,
                iconSize: 13
            )
            Text(group.displayName)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(
                    group.isSelectable
                        ? KotoDesignTokens.Colors.textSecondary
                        : KotoDesignTokens.Colors.textTertiary
                )
            Spacer(minLength: 0)
            if !presentation.isHarnessLocked, let reason = group.disabledReason {
                Text(reason)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1.5)
                    .background(
                        Capsule(style: .continuous)
                            .fill(Color.primary.opacity(0.06))
                    )
            }
        }
    }

    @ViewBuilder
    private func groupModelsContent(for group: KotoComposerHarnessGroup) -> some View {
        if group.isSelectable {
            if group.models.isEmpty {
                let isActive = presentation.activeHarnessId == group.harnessId
                modelOptionRow(
                    title: "默认模型",
                    subtitle: nil,
                    isSelected: isActive
                ) {
                    if !presentation.isHarnessLocked {
                        model.selectComposerHarnessDefault(group.harnessId)
                    }
                    isPresented = false
                }
            } else {
                ForEach(group.models, id: \.id) { info in
                    let isActive = presentation.activeHarnessId == group.harnessId
                        && presentation.activeModelId == info.id
                    modelOptionRow(
                        title: info.name,
                        subtitle: info.id != info.name ? info.id : nil,
                        isSelected: isActive
                    ) {
                        model.selectComposerModel(
                            info.id,
                            harnessId: presentation.isHarnessLocked ? nil : group.harnessId
                        )
                        if info.supportedThinkingLevels.isEmpty {
                            isPresented = false
                        }
                    }
                }
            }
        }
    }

    private func modelOptionRow(
        title: String,
        subtitle: String?,
        isSelected: Bool,
        action: @escaping () -> Void
    ) -> some View {
        KotoHoverListRowButton(isSelected: isSelected, action: action) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.system(size: 12.5, weight: isSelected ? .semibold : .regular))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
        }
    }
}

// MARK: - Borderless Single-Line ContextStrip Below Composer

struct KotoComposerContextStripView: View {
    @Bindable var model: KotoMacWorkbenchModel
    let gate: KotoComposerGateState

    @State private var isWorkspacePopoverPresented: Bool = false
    @State private var isBranchPopoverPresented: Bool = false

    var body: some View {
        HStack(spacing: 10) {
            if let session = model.selectedSession {
                existingSessionStrip(session: session)
            } else if let pending = model.pendingNewSessionLaunch {
                pendingLaunchStrip(pending: pending)
            } else if model.effectiveDraftProjectId != nil {
                draftSessionStrip
            }

            Spacer(minLength: 0)

            if let error = gate.draftWorkspaceError {
                HStack(spacing: 4) {
                    Image(systemName: "exclamationmark.circle")
                        .font(.system(size: 10.5))
                    Text(error)
                        .font(.system(size: 11, weight: .medium))
                        .lineLimit(1)
                }
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            } else if let pending = model.pendingNewSessionLaunch, pending.phase == .starting {
                let harnessName = KotoHarnessDescriptor.descriptor(for: pending.harnessId).displayName
                HStack(spacing: 4) {
                    ProgressView()
                        .controlSize(.mini)
                    Text("正在启动 \(harnessName)…")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            } else if model.isActiveSessionRunning {
                HStack(spacing: 4) {
                    ProgressView()
                        .controlSize(.mini)
                    Text(model.supportsSteerTurn ? "执行中 · 可原地纠偏" : "执行中 · 可排队下一轮")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            }
        }
        .frame(minHeight: 24)
    }

    // MARK: Draft Mode ContextStrip

    @ViewBuilder
    private var draftSessionStrip: some View {
        let branchInfo = model.draftProjectBranches
        let isGitRepo = branchInfo?.isGitRepository ?? true

        if !isGitRepo {
            HStack(spacing: 5) {
                Image(systemName: "folder")
                    .font(.system(size: 10.5))
                Text("主工作区（非 Git 仓库）")
                    .font(.system(size: 11.5))
            }
            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        } else {
            // [Workspace Mode ▾]
            KotoComposerLightActionButton(
                isActive: isWorkspacePopoverPresented,
                helpText: "选择工作区模式（主工作区 / 新建 Worktree / 复用 Worktree）",
                action: { isWorkspacePopoverPresented.toggle() }
            ) {
                HStack(spacing: 4) {
                    Image(systemName: model.draftWorktreeMode.iconName)
                        .font(.system(size: 10.5, weight: .medium))
                    Text(model.draftWorktreeMode.label)
                        .font(.system(size: 11.5, weight: .medium))
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
            }
            .popover(isPresented: $isWorkspacePopoverPresented, arrowEdge: .bottom) {
                draftWorkspacePopover
            }

            // [Branch ▾]
            KotoComposerLightActionButton(
                isActive: isBranchPopoverPresented,
                helpText: "查看或配置目标分支",
                action: { isBranchPopoverPresented.toggle() }
            ) {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.system(size: 10.5, weight: .medium))
                    Text(draftBranchSummaryLabel)
                        .font(.system(size: 11.5, design: .monospaced))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if model.isLoadingBranches {
                        ProgressView()
                            .controlSize(.mini)
                    } else {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
            }
            .popover(isPresented: $isBranchPopoverPresented, arrowEdge: .bottom) {
                draftBranchPopover
            }
        }
    }

    private var draftBranchSummaryLabel: String {
        switch model.draftWorktreeMode {
        case .mainWorkspace:
            return model.draftProjectBranches?.currentBranch
                ?? model.selectedProject?.defaultBranch
                ?? "当前分支"
        case .createNew:
            let trimmed = model.draftWorktreeBranch.trimmingCharacters(in: .whitespacesAndNewlines)
            if model.draftWorktreeCreateNewBranch {
                return trimmed.isEmpty ? "自动分支 (koto/…)" : trimmed
            }
            return trimmed.isEmpty ? "选择分支" : trimmed
        case .reuseExisting:
            if let id = model.draftSelectedWorktreeId,
               let wt = model.store.worktreesById[id],
               wt.projectId == model.effectiveDraftProjectId {
                return wt.branch
            }
            return "选择 Worktree"
        }
    }

    private var draftWorkspacePopover: some View {
        let projectWorktrees = model.draftProjectWorktrees
        return VStack(alignment: .leading, spacing: 4) {
            ForEach(DraftWorktreeMode.allCases) { mode in
                let isSelected = model.draftWorktreeMode == mode
                let subtitle: String = {
                    switch mode {
                    case .mainWorkspace:
                        return "直接在当前项目主目录运行"
                    case .createNew:
                        return "自动创建隔离目录，分支名可留空"
                    case .reuseExisting:
                        return projectWorktrees.isEmpty
                            ? "暂无活跃受管 Worktree"
                            : "\(projectWorktrees.count) 个活跃受管 Worktree 可复用"
                    }
                }()
                KotoHoverListRowButton(isSelected: isSelected) {
                    model.selectDraftWorktreeMode(mode)
                    isWorkspacePopoverPresented = false
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: mode.iconName)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary)
                            .frame(width: 16)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(mode.label)
                                .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text(subtitle)
                                .font(.system(size: 10.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        Spacer(minLength: 4)
                        if isSelected {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                }
            }
        }
        .padding(8)
        .frame(width: 268)
    }

    private var draftBranchPopover: some View {
        let branchInfo = model.draftProjectBranches
        let localBranches = (branchInfo?.branches ?? []).filter { !$0.isRemote }
        let projectWorktrees = model.draftProjectWorktrees

        return VStack(alignment: .leading, spacing: 10) {
            switch model.draftWorktreeMode {
            case .mainWorkspace:
                VStack(alignment: .leading, spacing: 6) {
                    Text("主工作区当前分支")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                        Text(branchInfo?.currentBranch ?? model.selectedProject?.defaultBranch ?? "未知分支")
                            .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    }
                    if let rootPath = model.selectedProject?.rootPath {
                        Text(rootPath)
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Divider().opacity(0.5)
                    Button {
                        model.selectDraftWorktreeMode(.createNew)
                    } label: {
                        Label("改用新建受管 Worktree 隔离开发…", systemImage: "plus.square.on.square")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                }

            case .createNew:
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        popoverToggleChip(title: "新建分支", isSelected: model.draftWorktreeCreateNewBranch) {
                            model.setDraftWorktreeCreateNewBranch(true)
                        }
                        popoverToggleChip(title: "检出已有分支", isSelected: !model.draftWorktreeCreateNewBranch) {
                            model.setDraftWorktreeCreateNewBranch(false)
                        }
                    }

                    if model.draftWorktreeCreateNewBranch {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("分支名（可选）")
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            TextField("留空自动生成 koto/<slug>", text: $model.draftWorktreeBranch)
                                .textFieldStyle(.roundedBorder)
                                .font(.system(size: 12, design: .monospaced))
                        }

                        if !localBranches.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("基线分支")
                                    .font(.system(size: 11, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                Picker("基线分支", selection: $model.draftWorktreeBaseBranch) {
                                    Text("当前 HEAD").tag("")
                                    ForEach(localBranches, id: \.name) { branch in
                                        Text(branch.name).tag(branch.name)
                                    }
                                }
                                .labelsHidden()
                            }
                        }
                    } else {
                        if localBranches.isEmpty {
                            Text("未检测到可检出的本地分支")
                                .font(.system(size: 11.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        } else {
                            ScrollView(.vertical) {
                                VStack(alignment: .leading, spacing: 2) {
                                    ForEach(localBranches, id: \.name) { branch in
                                        let isPicked = model.draftWorktreeBranch == branch.name
                                        let inUse = branch.worktreePath != nil
                                        KotoHoverListRowButton(isSelected: isPicked) {
                                            model.draftWorktreeBranch = branch.name
                                            isBranchPopoverPresented = false
                                        } label: {
                                            HStack(spacing: 6) {
                                                Text(branch.name)
                                                    .font(.system(size: 12, design: .monospaced))
                                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                    .lineLimit(1)
                                                Spacer(minLength: 4)
                                                if inUse {
                                                    Text("已占用")
                                                        .font(.system(size: 10))
                                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                                }
                                                if isPicked {
                                                    Image(systemName: "checkmark")
                                                        .font(.system(size: 10.5, weight: .semibold))
                                                        .foregroundStyle(KotoDesignTokens.accentColor)
                                                }
                                            }
                                            .padding(.horizontal, 8)
                                            .padding(.vertical, 5)
                                        }
                                        .disabled(inUse)
                                        .opacity(inUse ? 0.5 : 1.0)
                                    }
                                }
                            }
                            .frame(maxHeight: 180)
                        }
                    }

                    if let setupCmd = model.selectedProject?.worktreeSetupCommand {
                        Text("初始化脚本：\(setupCmd)")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }

            case .reuseExisting:
                if projectWorktrees.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("当前 Project 暂无活跃受管 Worktree")
                            .font(.system(size: 12))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        Button {
                            model.selectDraftWorktreeMode(.createNew)
                        } label: {
                            Label("切换到「新建 Worktree」", systemImage: "plus.square.on.square")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                        }
                        .buttonStyle(.plain)
                        .kotoPointerCursor()
                    }
                } else {
                    ScrollView(.vertical) {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(projectWorktrees, id: \.worktreeId) { wt in
                                let isPicked = model.draftSelectedWorktreeId == wt.worktreeId
                                HStack(spacing: 4) {
                                    KotoHoverListRowButton(isSelected: isPicked) {
                                        model.draftSelectedWorktreeId = wt.worktreeId
                                        isBranchPopoverPresented = false
                                    } label: {
                                        HStack(spacing: 6) {
                                            VStack(alignment: .leading, spacing: 1) {
                                                HStack(spacing: 5) {
                                                    Text(wt.branch)
                                                        .font(.system(size: 12, weight: .medium, design: .monospaced))
                                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                        .lineLimit(1)
                                                    if wt.isDirty == true {
                                                        Text("有改动")
                                                            .font(.system(size: 10))
                                                            .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                                    }
                                                }
                                                Text(wt.path)
                                                    .font(.system(size: 10, design: .monospaced))
                                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                                    .lineLimit(1)
                                                    .truncationMode(.middle)
                                            }
                                            Spacer(minLength: 4)
                                            if isPicked {
                                                Image(systemName: "checkmark")
                                                    .font(.system(size: 10.5, weight: .semibold))
                                                    .foregroundStyle(KotoDesignTokens.accentColor)
                                            }
                                        }
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 5)
                                    }

                                    Button {
                                        model.requestRemoveWorktree(wt.worktreeId)
                                    } label: {
                                        Image(systemName: "trash")
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .padding(5)
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(model.isActiveTargetReadOnly || model.isRemovingWorktree)
                                    .kotoPointerCursor(!(model.isActiveTargetReadOnly || model.isRemovingWorktree))
                                    .help("安全回收该受管 Worktree")
                                }
                            }
                        }
                    }
                    .frame(maxHeight: 200)
                }
            }
        }
        .padding(12)
        .frame(width: 296)
    }

    // MARK: Pending Launch ContextStrip

    @ViewBuilder
    private func pendingLaunchStrip(pending: PendingNewSessionLaunch) -> some View {
        let isWorktree = pending.worktreeMode != .mainWorkspace
        HStack(spacing: 4) {
            Image(systemName: isWorktree ? "square.stack.3d.up" : "folder")
                .font(.system(size: 10.5, weight: .medium))
            Text(isWorktree ? "受管 Worktree" : "主工作区")
                .font(.system(size: 11.5, weight: .medium))
        }
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        .padding(.horizontal, 6)
        .padding(.vertical, 3)

        if let branchLabel = pending.branchLabel, !branchLabel.isEmpty {
            HStack(spacing: 4) {
                Image(systemName: "arrow.triangle.branch")
                    .font(.system(size: 10.5, weight: .medium))
                Text(branchLabel)
                    .font(.system(size: 11.5, design: .monospaced))
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
        }
    }

    // MARK: Existing Session ContextStrip

    @ViewBuilder
    private func existingSessionStrip(session: KotoCodingSession) -> some View {
        let isManagedWorktree = session.worktreeId != nil
        let activeBranch = session.branch ?? model.selectedProject?.defaultBranch

        // Workspace badge
        KotoComposerLightActionButton(
            isActive: isWorkspacePopoverPresented,
            helpText: "查看当前工作目录与 Worktree 详情",
            action: { isWorkspacePopoverPresented.toggle() }
        ) {
            HStack(spacing: 4) {
                Image(systemName: isManagedWorktree ? "square.stack.3d.up" : "folder")
                    .font(.system(size: 10.5, weight: .medium))
                Text(isManagedWorktree ? "受管 Worktree" : "主工作区")
                    .font(.system(size: 11.5, weight: .medium))
            }
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
        }
        .popover(isPresented: $isWorkspacePopoverPresented, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 6) {
                Text(isManagedWorktree ? "受管 Git Worktree" : "项目主工作区")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Text(session.cwd)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .textSelection(.enabled)
                HStack(spacing: 10) {
                    Button {
                        model.copyToPasteboard(session.cwd)
                        isWorkspacePopoverPresented = false
                    } label: {
                        Label("复制路径", systemImage: "doc.on.doc")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .kotoPointerCursor()

                    Button {
                        NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: session.cwd)
                        isWorkspacePopoverPresented = false
                    } label: {
                        Label("在 Finder 中打开", systemImage: "folder")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .kotoPointerCursor()
                }
                .padding(.top, 2)
            }
            .padding(12)
            .frame(width: 280, alignment: .leading)
        }

        if let activeBranch, !activeBranch.isEmpty {
            KotoComposerLightActionButton(
                isActive: isBranchPopoverPresented,
                isDisabled: isManagedWorktree || gate.isReadOnly,
                helpText: isManagedWorktree ? "受管 Worktree 分支：\(activeBranch)" : "切换主工作区分支",
                action: {
                    if !isManagedWorktree {
                        if let projectId = model.selectedProject?.projectId {
                            model.refreshBranches(forProjectId: projectId)
                        }
                        isBranchPopoverPresented.toggle()
                    }
                }
            ) {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.system(size: 10.5, weight: .medium))
                    Text(activeBranch)
                        .font(.system(size: 11.5, design: .monospaced))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if !isManagedWorktree {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
            }
            .popover(isPresented: $isBranchPopoverPresented, arrowEdge: .bottom) {
                existingSessionBranchPopover(session: session, activeBranch: activeBranch)
            }
        }
    }

    private func existingSessionBranchPopover(session: KotoCodingSession, activeBranch: String) -> some View {
        let branches = (model.branchesByProjectId[session.projectId]?.branches ?? []).filter { !$0.isRemote }
        return VStack(alignment: .leading, spacing: 6) {
            Text("切换分支")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .padding(.horizontal, 6)

            if branches.isEmpty {
                Text("未获取到本地分支列表")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .padding(.horizontal, 6)
            } else {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(branches, id: \.name) { branch in
                            let isCurrent = branch.name == activeBranch
                            KotoHoverListRowButton(isSelected: isCurrent) {
                                if !isCurrent {
                                    model.checkoutBranch(branch.name)
                                }
                                isBranchPopoverPresented = false
                            } label: {
                                HStack(spacing: 6) {
                                    Text(branch.name)
                                        .font(.system(size: 12, design: .monospaced))
                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                        .lineLimit(1)
                                    Spacer(minLength: 4)
                                    if isCurrent {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 10.5, weight: .semibold))
                                            .foregroundStyle(KotoDesignTokens.accentColor)
                                    }
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                            }
                        }
                    }
                }
                .frame(maxHeight: 200)
            }
        }
        .padding(8)
        .frame(width: 248)
    }

    private func popoverToggleChip(title: String, isSelected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                .foregroundStyle(isSelected ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .background(
                    Capsule(style: .continuous)
                        .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : Color.primary.opacity(0.05))
                )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }
}

// MARK: - Lightweight Borderless Hover Controls

private struct KotoComposerLightActionButton<Label: View>: View {
    var isActive: Bool = false
    var isDisabled: Bool = false
    var helpText: String
    let action: () -> Void
    @ViewBuilder let label: () -> Label

    @State private var isHovered: Bool = false

    var body: some View {
        Button(action: action) {
            label()
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(
                            (isHovered || isActive) && !isDisabled
                                ? Color.primary.opacity(0.065)
                                : Color.clear
                        )
                )
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .opacity(isDisabled ? 0.5 : 1.0)
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor(!isDisabled)
        .help(helpText)
    }
}

private struct KotoComposerHoverMenu<MenuContent: View, Label: View>: View {
    var isDisabled: Bool = false
    var helpText: String
    @ViewBuilder let content: () -> MenuContent
    @ViewBuilder let label: () -> Label

    @State private var isHovered: Bool = false

    var body: some View {
        Menu {
            content()
        } label: {
            label()
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(isHovered && !isDisabled ? Color.primary.opacity(0.065) : Color.clear)
                )
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .disabled(isDisabled)
        .opacity(isDisabled ? 0.5 : 1.0)
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor(!isDisabled)
        .help(helpText)
    }
}

private struct KotoHoverListRowButton<Label: View>: View {
    var isSelected: Bool = false
    let action: () -> Void
    @ViewBuilder let label: () -> Label

    @State private var isHovered: Bool = false

    var body: some View {
        Button(action: action) {
            label()
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .fill(
                            isSelected
                                ? KotoDesignTokens.Colors.surfaceSelected
                                : (isHovered ? Color.primary.opacity(0.055) : Color.clear)
                        )
                )
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor()
    }
}

// MARK: - AppKit IME-Safe Multi-Line Composer TextView

private struct KotoComposerTextView: NSViewRepresentable {
    @Binding var text: String
    @Binding var measuredHeight: CGFloat
    @Binding var hasUncommittedInput: Bool
    var focusRequestToken: Int
    var canSubmit: Bool
    var autoFocus: Bool
    var onSubmit: () -> Void
    var onInterceptPaste: () -> Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = KotoComposerScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.hasHorizontalScroller = false
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder

        let initialFrame = NSRect(x: 0, y: 0, width: 420, height: 38)
        let textView = KotoComposerNSTextView(frame: initialFrame)
        textView.isRichText = false
        textView.importsGraphics = false
        textView.drawsBackground = false
        textView.allowsUndo = true
        textView.isEditable = true
        textView.isSelectable = true
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.font = KotoComposerNSTextView.composerFont
        textView.textColor = NSColor.labelColor
        textView.insertionPointColor = NSColor.labelColor
        textView.typingAttributes = KotoComposerNSTextView.composerTypingAttributes
        textView.textContainerInset = NSSize(width: 0, height: 2)
        textView.minSize = NSSize(width: 0, height: 38)
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.containerSize = NSSize(width: initialFrame.width, height: CGFloat.greatestFiniteMagnitude)
        textView.textContainer?.widthTracksTextView = true
        textView.textContainer?.lineFragmentPadding = 4
        textView.shouldAutoFocus = autoFocus

        textView.delegate = context.coordinator
        textView.string = text
        textView.onSubmit = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onSubmit()
        }
        textView.onInterceptPaste = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onInterceptPaste() ?? false
        }
        textView.onCompositionChange = { [weak coordinator = context.coordinator] hasInput in
            coordinator?.updateUncommittedInputState(hasInput)
        }

        scrollView.documentView = textView
        context.coordinator.textView = textView
        context.coordinator.lastFocusRequestToken = focusRequestToken
        context.coordinator.recalculateHeight()

        if autoFocus {
            DispatchQueue.main.async {
                textView.focusAndShowCaret()
            }
        }

        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let textView = scrollView.documentView as? KotoComposerNSTextView else { return }
        textView.canSubmit = canSubmit
        textView.shouldAutoFocus = autoFocus

        if context.coordinator.lastFocusRequestToken != focusRequestToken {
            context.coordinator.lastFocusRequestToken = focusRequestToken
            DispatchQueue.main.async {
                textView.focusAndShowCaret()
            }
        }

        // Never overwrite text while IME composition is active (marked text)
        if !textView.hasMarkedText(), textView.string != text {
            let selectedRanges = textView.selectedRanges
            textView.string = text
            textView.typingAttributes = KotoComposerNSTextView.composerTypingAttributes
            let maxLen = (text as NSString).length
            let clampedRanges = selectedRanges.compactMap { value -> NSValue? in
                let range = value.rangeValue
                let loc = min(range.location, maxLen)
                let len = min(range.length, maxLen - loc)
                return NSValue(range: NSRange(location: loc, length: len))
            }
            if !clampedRanges.isEmpty {
                textView.selectedRanges = clampedRanges
            }
            let nextHasInput = !text.isEmpty
            if hasUncommittedInput != nextHasInput {
                DispatchQueue.main.async {
                    self.hasUncommittedInput = nextHasInput
                }
            }
            context.coordinator.recalculateHeight()
        }
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: KotoComposerTextView
        weak var textView: KotoComposerNSTextView?
        var lastFocusRequestToken: Int = 0

        init(_ parent: KotoComposerTextView) {
            self.parent = parent
        }

        func updateUncommittedInputState(_ hasInput: Bool) {
            if parent.hasUncommittedInput != hasInput {
                parent.hasUncommittedInput = hasInput
            }
            recalculateHeight()
        }

        func textDidChange(_ notification: Notification) {
            guard let textView else { return }
            let hasInput = textView.hasMarkedText() || !textView.string.isEmpty
            if parent.hasUncommittedInput != hasInput {
                parent.hasUncommittedInput = hasInput
            }
            let updated = textView.string
            if parent.text != updated {
                parent.text = updated
            }
            recalculateHeight()
        }

        func recalculateHeight() {
            guard let textView,
                  let layoutManager = textView.layoutManager,
                  let textContainer = textView.textContainer else {
                return
            }
            layoutManager.ensureLayout(for: textContainer)
            let usedRect = layoutManager.usedRect(for: textContainer)
            let nextHeight = max(38, ceil(usedRect.height + textView.textContainerInset.height * 2 + 8))
            if abs(parent.measuredHeight - nextHeight) > 0.5 {
                DispatchQueue.main.async {
                    self.parent.measuredHeight = nextHeight
                }
            }
        }
    }
}

private final class KotoComposerScrollView: NSScrollView {
    override func layout() {
        super.layout()
        guard let textView = documentView as? KotoComposerNSTextView else { return }
        let targetWidth = contentSize.width
        let minHeight = max(38, contentSize.height)
        if textView.minSize.height != minHeight {
            textView.minSize = NSSize(width: 0, height: minHeight)
        }
        if targetWidth > 0 && abs(textView.frame.width - targetWidth) > 0.5 {
            textView.setFrameSize(NSSize(width: targetWidth, height: max(textView.frame.height, minHeight)))
            textView.textContainer?.containerSize = NSSize(width: targetWidth, height: CGFloat.greatestFiniteMagnitude)
        } else if textView.frame.height < minHeight {
            textView.setFrameSize(NSSize(width: max(targetWidth, textView.frame.width), height: minHeight))
        }
    }

    override func mouseDown(with event: NSEvent) {
        if let textView = documentView as? KotoComposerNSTextView {
            textView.focusAndShowCaret()
            textView.mouseDown(with: event)
            return
        }
        super.mouseDown(with: event)
    }

    override func resetCursorRects() {
        super.resetCursorRects()
        addCursorRect(bounds, cursor: .iBeam)
    }
}

private final class KotoComposerNSTextView: NSTextView {
    static let composerFont = NSFont.systemFont(ofSize: 13.5)
    static let composerTypingAttributes: [NSAttributedString.Key: Any] = [
        .font: composerFont,
        .foregroundColor: NSColor.labelColor,
    ]

    var canSubmit: Bool = false
    var shouldAutoFocus: Bool = false
    private var didAutoFocus: Bool = false
    var onSubmit: (() -> Void)?
    var onInterceptPaste: (() -> Bool)?
    var onCompositionChange: ((Bool) -> Void)?

    private var hasVisibleInput: Bool {
        hasMarkedText() || !string.isEmpty
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard shouldAutoFocus, !didAutoFocus, window != nil else { return }
        didAutoFocus = true
        DispatchQueue.main.async { [weak self] in
            self?.focusAndShowCaret()
        }
    }

    func focusAndShowCaret() {
        guard let window else { return }
        if window.firstResponder !== self {
            window.makeFirstResponder(self)
        }
        typingAttributes = Self.composerTypingAttributes
        insertionPointColor = NSColor.labelColor
        updateInsertionPointStateAndRestartTimer(true)
        needsDisplay = true
    }

    override func becomeFirstResponder() -> Bool {
        let accepted = super.becomeFirstResponder()
        if accepted {
            typingAttributes = Self.composerTypingAttributes
            insertionPointColor = NSColor.labelColor
            updateInsertionPointStateAndRestartTimer(true)
            needsDisplay = true
        }
        return accepted
    }

    override func mouseDown(with event: NSEvent) {
        if window?.firstResponder !== self {
            window?.makeFirstResponder(self)
        }
        super.mouseDown(with: event)
        typingAttributes = Self.composerTypingAttributes
        insertionPointColor = NSColor.labelColor
        updateInsertionPointStateAndRestartTimer(true)
        needsDisplay = true
    }

    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
        onCompositionChange?(hasVisibleInput)
    }

    override func unmarkText() {
        super.unmarkText()
        onCompositionChange?(hasVisibleInput)
    }

    override func insertText(_ string: Any, replacementRange: NSRange) {
        super.insertText(string, replacementRange: replacementRange)
        onCompositionChange?(hasVisibleInput)
    }

    override func deleteBackward(_ sender: Any?) {
        super.deleteBackward(sender)
        onCompositionChange?(hasVisibleInput)
    }

    override func keyDown(with event: NSEvent) {
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let action = KotoComposerKeyboardPolicy.action(
            isReturnKey: isReturn,
            hasShift: flags.contains(.shift),
            hasCommand: flags.contains(.command),
            hasControl: flags.contains(.control),
            hasOption: flags.contains(.option),
            hasMarkedText: hasMarkedText()
        )

        switch action {
        case .send:
            if canSubmit {
                onSubmit?()
            }
            return
        case .insertNewline:
            super.insertNewline(nil)
            return
        case .ignore:
            super.keyDown(with: event)
        }
    }

    override func paste(_ sender: Any?) {
        if onInterceptPaste?() == true {
            return
        }
        super.paste(sender)
    }
}
