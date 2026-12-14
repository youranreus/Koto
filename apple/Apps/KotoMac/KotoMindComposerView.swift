import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Reusable Clickable Cross-Machine koto:// Reference Chip

struct KotoMindReferenceChipButton: View {
    let presentation: KotoMindReferenceChipPresentation
    var isPinnedBadge: Bool = false
    var isRemovable: Bool = false
    var isPinActionAvailable: Bool = false
    let onTap: () -> Void
    var onPin: (() -> Void)? = nil
    var onRemove: (() -> Void)? = nil

    @State private var isHovered = false

    var body: some View {
        HStack(spacing: 5) {
            Button(action: onTap) {
                HStack(spacing: 5) {
                    if isPinnedBadge {
                        KotoIcon(.pin, size: 10, variant: .fill)
                            .foregroundStyle(KotoDesignTokens.accentColor)
                    }

                    KotoIcon(presentation.icon, size: 11)
                        .foregroundStyle(kindTint)

                    Text(presentation.title)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(
                            presentation.isUnavailable
                                ? KotoDesignTokens.Colors.textSecondary
                                : KotoDesignTokens.Colors.textPrimary
                        )
                        .lineLimit(1)

                    if let subtitle = presentation.subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.system(size: 10.5))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor(presentation.target != nil)

            if isPinActionAvailable, let onPin {
                Button(action: onPin) {
                    KotoIcon(.pin, size: 10)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
                .help("固定为上下文")
            }

            if isRemovable, let onRemove {
                Button(action: onRemove) {
                    KotoIcon(.x, size: 9)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
                .help("移除")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            Capsule(style: .continuous)
                .fill(
                    isHovered
                        ? KotoDesignTokens.Colors.surfaceHover
                        : KotoDesignTokens.Colors.surfaceSubtle
                )
        )
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(
                    isPinnedBadge
                        ? KotoDesignTokens.accentColor.opacity(0.35)
                        : KotoDesignTokens.Colors.borderSecondary,
                    lineWidth: KotoDesignTokens.hairlineWidth
                )
        )
        .onHover { hovering in
            isHovered = hovering
        }
        .help(presentation.canonicalURI)
    }

    private var kindTint: Color {
        switch presentation.kind {
        case .session: return KotoDesignTokens.accentColor
        case .kanban: return KotoDesignTokens.Colors.statusAttention
        case .project: return KotoDesignTokens.Colors.statusOnline
        case .machine: return KotoDesignTokens.Colors.statusHandoffText
        case .unknown: return KotoDesignTokens.Colors.textTertiary
        }
    }
}

// MARK: - Bottom Floating Liquid Glass Mind Composer

struct KotoMindComposerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    var autoFocusOnAppear: Bool = false

    @State private var editorHeight: CGFloat = 38
    @State private var cursorUTF16Offset: Int = 0
    @State private var hasUncommittedEditorInput: Bool = false
    @State private var focusRequestToken: Int = 0
    @State private var isDropTargeted: Bool = false
    @State private var isPinPickerPresented: Bool = false
    @State private var pinSearchQuery: String = ""

    var body: some View {
        let gate = model.mindComposerGate
        let mentionCandidates = model.mindMentionCandidates
        let showsAutocomplete = model.mindMentionQuery != nil && !mentionCandidates.isEmpty

        let draftBinding = Binding<String>(
            get: { model.currentMindDraftText },
            set: { newValue in
                model.handleMindDraftChange(newValue, cursorUTF16Offset: cursorUTF16Offset)
            }
        )

        VStack(alignment: .center, spacing: 6) {
            if gate.offlineNotice != nil || model.mindInlineErrorMessage != nil || model.mindTransientFeedback != nil {
                statusPillsAboveComposer(gate: gate)
            }

            if showsAutocomplete {
                mentionAutocompletePopover(candidates: mentionCandidates)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }

            if hasPinnedOrLinkedContext {
                pinnedContextStrip
            }

            // Minimalist Liquid Glass composer shell
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 8) {
                    if !model.currentMindStagedReferences.isEmpty {
                        stagedReferencesStrip
                    }

                    if !model.currentMindPendingAttachments.isEmpty || model.isMindUploadingAttachments {
                        stagedAttachmentsStrip
                    }

                    ZStack(alignment: .topLeading) {
                        if model.currentMindDraftText.isEmpty && !hasUncommittedEditorInput {
                            Text(gate.placeholder)
                                .font(KotoDesignTokens.Typography.body)
                                .foregroundStyle(KotoDesignTokens.Colors.textQuaternary)
                                .padding(.top, 2)
                                .padding(.leading, 4)
                                .allowsHitTesting(false)
                        }

                        KotoMindComposerTextView(
                            text: draftBinding,
                            measuredHeight: $editorHeight,
                            cursorUTF16Offset: $cursorUTF16Offset,
                            hasUncommittedInput: $hasUncommittedEditorInput,
                            focusRequestToken: focusRequestToken,
                            canSubmit: gate.canSend,
                            isAutocompleteOpen: showsAutocomplete,
                            autoFocus: autoFocusOnAppear,
                            isCanvasActive: model.isMindViewActive,
                            onCursorMove: { offset in
                                model.updateMindMentionAutocomplete(
                                    text: model.currentMindDraftText,
                                    cursorUTF16Offset: offset
                                )
                            },
                            onAutocompleteMove: { delta in
                                model.moveMindMentionSelection(delta: delta)
                            },
                            onAutocompleteAccept: {
                                model.acceptSelectedMindMentionCandidate()
                            },
                            onAutocompleteDismiss: {
                                model.dismissMindMentionAutocomplete()
                            },
                            onSubmit: {
                                if model.mindComposerGate.canSend {
                                    model.submitMindComposer()
                                }
                            },
                            onInterceptPaste: {
                                model.handleMindPasteFromClipboard()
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

                composerFooterBar(gate: gate)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 9)
                    .padding(.top, 2)
            }
            .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.composer)
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.composer, style: .continuous)
                    .strokeBorder(
                        isDropTargeted ? KotoDesignTokens.accentColor : Color.clear,
                        lineWidth: isDropTargeted ? 1.5 : 0
                    )
            )
            .shadow(color: Color.black.opacity(0.08), radius: 16, y: 6)
            .onDrop(of: [.fileURL], isTargeted: $isDropTargeted) { providers in
                handleFileDrop(providers: providers)
            }
        }
        .frame(maxWidth: 740)
        .animation(.easeInOut(duration: 0.14), value: showsAutocomplete)
    }

    // MARK: - Pinned Context Chips (Only shown when non-empty)

    private var unpinnedLinkedTaskIds: [String] {
        let pinnedURIs = Set(model.activeMindPinnedFocus.map(\.uri))
        return (model.activeMindSession?.linkedTaskIds ?? []).filter { taskId in
            !pinnedURIs.contains(KotoURIFormatter.kanban(taskId: taskId))
        }
    }

    private var hasPinnedOrLinkedContext: Bool {
        !model.activeMindPinnedFocus.isEmpty || !unpinnedLinkedTaskIds.isEmpty
    }

    private var pinnedContextStrip: some View {
        let pinned = model.activeMindPinnedFocus
        let linkedTaskIds = unpinnedLinkedTaskIds

        return HStack(spacing: 6) {
            Text("已固定上下文")
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(pinned, id: \.uri) { item in
                        let chip = model.resolveReferenceChip(uri: item.uri, label: item.label)
                        KotoMindReferenceChipButton(
                            presentation: chip,
                            isPinnedBadge: true,
                            isRemovable: model.store.isHubConnected && !model.inFlightMindPinURIs.contains(item.uri),
                            onTap: {
                                model.navigateToContextReference(uri: item.uri)
                            },
                            onRemove: {
                                model.removeMindSessionPin(uri: item.uri)
                            }
                        )
                    }

                    ForEach(linkedTaskIds, id: \.self) { taskId in
                        let uri = KotoURIFormatter.kanban(taskId: taskId)
                        let chip = model.resolveReferenceChip(uri: uri)
                        KotoMindReferenceChipButton(
                            presentation: chip,
                            isPinnedBadge: false,
                            isRemovable: false,
                            isPinActionAvailable: model.store.isHubConnected,
                            onTap: {
                                model.navigateToContextReference(uri: uri)
                            },
                            onPin: {
                                model.addMindSessionPin(uri: uri, label: chip.title)
                            }
                        )
                    }
                }
                .padding(.vertical, 1)
            }
        }
        .padding(.horizontal, 4)
    }

    private var pinContextPickerPopover: some View {
        let pinnedURIs = Set(model.activeMindPinnedFocus.map(\.uri))
        let candidates = KotoMindMentionAutocompleteEngine.candidates(
            query: pinSearchQuery,
            machines: model.store.machines,
            projects: model.store.projects,
            sessions: model.store.sessions,
            tasks: model.store.kanbanTasks,
            excludingURIs: pinnedURIs,
            limit: 16
        )

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                KotoIcon(.search, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                TextField("搜索设备 / 项目 / 会话 / 任务…", text: $pinSearchQuery)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12))
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
            )

            if candidates.isEmpty {
                Text("没有更多可固定的跨设备上下文")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 10)
            } else {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(candidates) { candidate in
                            Button {
                                model.addMindSessionPin(uri: candidate.uri, label: candidate.title)
                                isPinPickerPresented = false
                            } label: {
                                HStack(spacing: 8) {
                                    KotoIcon(candidate.icon, size: KotoDesignTokens.Icon.Size.xs)
                                        .foregroundStyle(KotoDesignTokens.accentColor)
                                        .frame(width: 16)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(candidate.title)
                                            .font(.system(size: 12, weight: .medium))
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                            .lineLimit(1)
                                        Text(candidate.subtitle)
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .lineLimit(1)
                                    }
                                    Spacer(minLength: 4)
                                    Text(KotoMindReferenceParser.kindLabel(for: candidate.kind))
                                        .font(.system(size: 10, weight: .medium))
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()
                        }
                    }
                }
                .frame(maxHeight: 240)
            }
        }
        .padding(10)
        .frame(width: 340)
    }

    // MARK: - @koto:// Cross-Machine Autocomplete Popover

    private func mentionAutocompletePopover(candidates: [KotoMindMentionCandidate]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text("引用跨设备上下文")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Spacer(minLength: 0)
                Text("↑↓ 选择 · Enter 插入 · Esc 关闭")
                    .font(.system(size: 10.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .padding(.horizontal, 10)
            .padding(.top, 8)
            .padding(.bottom, 2)

            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(candidates.enumerated()), id: \.element.id) { index, candidate in
                        let isSelected = index == model.mindMentionSelectedIndex
                        HStack(spacing: 8) {
                            Button {
                                model.selectMindMentionCandidate(candidate)
                                focusRequestToken += 1
                            } label: {
                                HStack(spacing: 8) {
                                    KotoIcon(candidate.icon, size: KotoDesignTokens.Icon.Size.sm)
                                        .foregroundStyle(candidateTint(for: candidate.kind))
                                        .frame(width: 18)

                                    VStack(alignment: .leading, spacing: 1) {
                                        HStack(spacing: 6) {
                                            Text(candidate.title)
                                                .font(.system(size: 12.5, weight: .medium))
                                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                .lineLimit(1)
                                            if let status = candidate.statusLabel {
                                                Text(status)
                                                    .font(.system(size: 10, weight: .medium))
                                                    .foregroundStyle(
                                                        candidate.isOnline
                                                            ? KotoDesignTokens.Colors.textSecondary
                                                            : KotoDesignTokens.Colors.statusOffline
                                                    )
                                                    .padding(.horizontal, 5)
                                                    .padding(.vertical, 1)
                                                    .background(
                                                        Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle)
                                                    )
                                            }
                                        }

                                        Text("\(candidate.subtitle) · \(candidate.uri)")
                                            .font(.system(size: 10.5, design: .monospaced))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }

                                    Spacer(minLength: 4)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()

                            if model.store.isHubConnected {
                                Button {
                                    model.addMindSessionPin(uri: candidate.uri, label: candidate.title)
                                    model.dismissMindMentionAutocomplete()
                                } label: {
                                    KotoIcon(.pin, size: 11)
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                        .frame(width: 24, height: 24)
                                }
                                .buttonStyle(.plain)
                                .kotoPointerCursor()
                                .help("固定上下文")
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : Color.clear)
                        )
                    }
                }
                .padding(.horizontal, 6)
                .padding(.bottom, 6)
            }
            .frame(maxHeight: 240)
        }
        .kotoInfoPopoverSurface(cornerRadius: KotoDesignTokens.Radius.xl)
    }

    private func candidateTint(for kind: KotoMindContextReferenceKind) -> Color {
        switch kind {
        case .session: return KotoDesignTokens.accentColor
        case .kanban: return KotoDesignTokens.Colors.statusAttention
        case .project: return KotoDesignTokens.Colors.statusOnline
        case .machine: return KotoDesignTokens.Colors.statusHandoffText
        case .unknown: return KotoDesignTokens.Colors.textTertiary
        }
    }

    // MARK: - Staged @koto:// Chips & Hub Attachments

    private var stagedReferencesStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(model.currentMindStagedReferences, id: \.uri) { ref in
                    let chip = model.resolveReferenceChip(uri: ref.uri, label: ref.label)
                    KotoMindReferenceChipButton(
                        presentation: chip,
                        isPinnedBadge: false,
                        isRemovable: true,
                        isPinActionAvailable: model.store.isHubConnected
                            && !model.activeMindPinnedFocus.contains(where: { $0.uri == ref.uri }),
                        onTap: {
                            model.navigateToContextReference(uri: ref.uri)
                        },
                        onPin: {
                            model.addMindSessionPin(uri: ref.uri, label: chip.title)
                        },
                        onRemove: {
                            model.removeStagedMindReference(uri: ref.uri)
                        }
                    )
                }
            }
        }
    }

    private var stagedAttachmentsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(model.currentMindPendingAttachments, id: \.attachmentId) { attachment in
                    let isExpired = attachment.status == .expired
                        || model.attachmentExpiredIds.contains(attachment.attachmentId)
                    HStack(spacing: 6) {
                        KotoIcon(
                            isExpired ? .clockAlert : (attachment.kind == .image ? .image : .fileText),
                            size: KotoDesignTokens.Icon.Size.xs
                        )
                        .foregroundStyle(isExpired ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.accentColor)

                        VStack(alignment: .leading, spacing: 1) {
                            Text(attachment.filename)
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                            Text(isExpired ? "已过期占位" : KotoAttachmentComposerPolicy.formatByteSize(attachment.sizeBytes))
                                .font(.system(size: 10))
                                .foregroundStyle(isExpired ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.Colors.textTertiary)
                        }

                        Button {
                            model.removePendingMindAttachment(attachment.attachmentId)
                        } label: {
                            KotoIcon(.x, size: 10)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        .buttonStyle(.plain)
                        .kotoPointerCursor()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSecondary, lineWidth: KotoDesignTokens.hairlineWidth)
                    )
                }

                if model.isMindUploadingAttachments {
                    HStack(spacing: 5) {
                        ProgressView()
                            .controlSize(.mini)
                        Text("正在上传至 Hub…")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                }
            }
        }
    }

    // MARK: - Composer Lower Footer Bar

    private func composerFooterBar(gate: KotoMindComposerGateState) -> some View {
        let canAttach = !gate.isReadOnly
            && !gate.isBlockedByUnknownTurn
            && model.currentMindPendingAttachments.count < KotoAttachmentLimits.maxPerMessage
            && !model.isMindSubmitting

        return HStack(spacing: 6) {
            Button {
                model.chooseMindAttachmentsFromPanel()
            } label: {
                KotoIcon(.plus, size: KotoDesignTokens.Icon.Size.sm)
                    .foregroundStyle(canAttach ? KotoDesignTokens.Colors.textSecondary : KotoDesignTokens.Colors.textTertiary)
                    .frame(width: 26, height: 26)
            }
            .buttonStyle(.plain)
            .disabled(!canAttach)
            .kotoPointerCursor(canAttach)
            .help("上传 Hub 附件（单文件 ≤ 10 MiB，单消息最多 5 个）")

            Menu {
                Button {
                    let current = model.currentMindDraftText
                    let suffix = current.isEmpty || current.last?.isWhitespace == true || current.last?.isNewline == true
                        ? "@"
                        : " @"
                    let next = current + suffix
                    cursorUTF16Offset = (next as NSString).length
                    model.handleMindDraftChange(next, cursorUTF16Offset: cursorUTF16Offset)
                    focusRequestToken += 1
                } label: {
                    KotoIconLabel("引用跨设备上下文", icon: .link, size: KotoDesignTokens.Icon.Size.xs)
                }

                Button {
                    pinSearchQuery = ""
                    isPinPickerPresented = true
                } label: {
                    KotoIconLabel("固定上下文…", icon: .pin, size: KotoDesignTokens.Icon.Size.xs)
                }
                .disabled(!model.store.isHubConnected)
            } label: {
                HStack(spacing: 3) {
                    Text("@")
                        .font(KotoDesignTokens.Typography.monoCaption)
                    Text("引用")
                        .font(KotoDesignTokens.Typography.caption)
                }
                .foregroundStyle(gate.isReadOnly ? KotoDesignTokens.Colors.textTertiary : KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(gate.isReadOnly)
            .kotoPointerCursor(!gate.isReadOnly)
            .help("引用或固定跨设备上下文")
            .popover(isPresented: $isPinPickerPresented, arrowEdge: .top) {
                pinContextPickerPopover
            }

            if let settings = model.store.mindSettings {
                Button {
                    // Batch 4 will route to .assistant tab
                    model.openSettings()
                } label: {
                    Text("\(settings.provider) · \(settings.model)")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
                .help("在全局设置中修改\(model.assistantDisplayName)模型与人格设置")
            }

            Spacer(minLength: 8)

            if model.isActiveMindSessionRunning && !gate.isReadOnly {
                Button {
                    model.interruptActiveMindTurn()
                } label: {
                    KotoIcon(.stop, size: 11, variant: .fill)
                        .foregroundStyle(.white)
                        .frame(width: 28, height: 28)
                        .background(
                            Circle()
                                .fill(KotoDesignTokens.Colors.statusDanger)
                        )
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
                .help("停止\(model.assistantDisplayName)回复")
            }

            Button {
                model.submitMindComposer()
            } label: {
                Group {
                    if model.isMindSubmitting {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        KotoIcon(.arrowUp, size: KotoDesignTokens.Icon.Size.sm, motion: .hover)
                            .foregroundStyle(gate.canSend ? .white : KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .frame(width: 28, height: 28)
                .background(
                    Circle()
                        .fill(gate.canSend ? KotoDesignTokens.accentColor : Color.primary.opacity(0.07))
                )
            }
            .buttonStyle(.plain)
            .disabled(!gate.canSend)
            .kotoPointerCursor(gate.canSend)
            .help("发送消息（Enter）")
        }
    }

    // MARK: - Status / Error / Feedback Pills

    private func statusPillsAboveComposer(gate: KotoMindComposerGateState) -> some View {
        VStack(alignment: .center, spacing: 5) {
            if let feedback = model.mindTransientFeedback {
                HStack(spacing: 6) {
                    KotoIcon(.circleCheck, size: KotoDesignTokens.Icon.Size.xs, variant: .fill)
                        .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                    Text(feedback)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .kotoFloatingControlGlass(interactive: false)
            }

            if let offlineNotice = gate.offlineNotice {
                HStack(spacing: 6) {
                    KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs)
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

            if let errorMessage = model.mindInlineErrorMessage {
                HStack(spacing: 6) {
                    KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text(errorMessage)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
                    Button {
                        model.mindInlineErrorMessage = nil
                    } label: {
                        KotoIcon(.x, size: 10)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .kotoFloatingControlGlass(interactive: true)
            }
        }
    }

    private func handleFileDrop(providers: [NSItemProvider]) -> Bool {
        guard model.store.isHubConnected else { return false }
        let fileProviders = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
        guard !fileProviders.isEmpty else { return false }

        Task {
            var urls: [URL] = []
            for provider in fileProviders {
                if let url = await loadDroppedFileURL(from: provider) {
                    urls.append(url)
                }
            }
            if !urls.isEmpty {
                await MainActor.run {
                    model.addMindAttachmentFiles(urls: urls)
                }
            }
        }
        return true
    }

    private func loadDroppedFileURL(from provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                if let data = item as? Data,
                   let str = String(data: data, encoding: .utf8),
                   let url = URL(string: str) {
                    continuation.resume(returning: url)
                } else if let url = item as? URL {
                    continuation.resume(returning: url)
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }
}

// MARK: - IME-Safe Multi-Line Mind Composer TextView with @ Autocomplete Key Handling

private struct KotoMindComposerTextView: NSViewRepresentable {
    @Binding var text: String
    @Binding var measuredHeight: CGFloat
    @Binding var cursorUTF16Offset: Int
    @Binding var hasUncommittedInput: Bool
    var focusRequestToken: Int
    var canSubmit: Bool
    var isAutocompleteOpen: Bool
    var autoFocus: Bool
    /// ADE 与 Mind 画布常驻叠放，仅用透明度切换；非当前画布里的 NSTextView 仍会向 AppKit 注册 I-beam 光标区域。
    var isCanvasActive: Bool = true
    var onCursorMove: (Int) -> Void
    var onAutocompleteMove: (Int) -> Void
    var onAutocompleteAccept: () -> Bool
    var onAutocompleteDismiss: () -> Void
    var onSubmit: () -> Void
    var onInterceptPaste: () -> Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = KotoMindComposerScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.hasHorizontalScroller = false
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.clipsToBounds = true
        scrollView.documentCursor = nil

        let initialFrame = NSRect(x: 0, y: 0, width: 420, height: 38)
        let textView = KotoMindComposerNSTextView(frame: initialFrame)
        textView.isRichText = false
        textView.importsGraphics = false
        textView.drawsBackground = false
        textView.allowsUndo = true
        textView.isEditable = true
        textView.isSelectable = true
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.font = KotoMindComposerNSTextView.composerFont
        textView.textColor = NSColor.labelColor
        textView.insertionPointColor = NSColor.labelColor
        textView.typingAttributes = KotoMindComposerNSTextView.composerTypingAttributes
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
        textView.onAutocompleteMove = { [weak coordinator = context.coordinator] delta in
            coordinator?.parent.onAutocompleteMove(delta)
        }
        textView.onAutocompleteAccept = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onAutocompleteAccept() ?? false
        }
        textView.onAutocompleteDismiss = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onAutocompleteDismiss()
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
        guard let textView = scrollView.documentView as? KotoMindComposerNSTextView else { return }
        textView.canSubmit = canSubmit
        textView.setCanvasActive(isCanvasActive)
        textView.isAutocompleteOpen = isAutocompleteOpen
        textView.shouldAutoFocus = autoFocus

        if context.coordinator.lastFocusRequestToken != focusRequestToken {
            context.coordinator.lastFocusRequestToken = focusRequestToken
            DispatchQueue.main.async {
                textView.focusAndShowCaret()
            }
        }

        if !textView.hasMarkedText(), textView.string != text {
            let maxLen = (text as NSString).length
            let prevLoc = textView.selectedRange().location
            textView.string = text
            textView.typingAttributes = KotoMindComposerNSTextView.composerTypingAttributes
            let clampedLoc = min(prevLoc, maxLen)
            textView.setSelectedRange(NSRange(location: clampedLoc, length: 0))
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
        var parent: KotoMindComposerTextView
        weak var textView: KotoMindComposerNSTextView?
        var lastFocusRequestToken: Int = 0

        init(_ parent: KotoMindComposerTextView) {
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
            let offset = textView.selectedRange().location
            parent.cursorUTF16Offset = offset
            let updated = textView.string
            if parent.text != updated {
                parent.text = updated
            }
            recalculateHeight()
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard let textView, !textView.hasMarkedText() else { return }
            let offset = textView.selectedRange().location
            if parent.cursorUTF16Offset != offset {
                parent.cursorUTF16Offset = offset
                parent.onCursorMove(offset)
            }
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

private final class KotoMindComposerScrollView: NSScrollView {
    override func layout() {
        super.layout()
        guard let textView = documentView as? KotoMindComposerNSTextView else { return }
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
        if let textView = documentView as? KotoMindComposerNSTextView {
            textView.focusAndShowCaret()
            textView.mouseDown(with: event)
            return
        }
        super.mouseDown(with: event)
    }

    // 不要在这里自行 `addCursorRect(bounds, .iBeam)`：`layout()` 已保证 text view 铺满可视区，
    // I-beam 只由 `KotoMindComposerNSTextView` 提供，这样“浮层打开时让出光标”只需在一处处理。
}

private final class KotoMindComposerNSTextView: NSTextView {
    private var isCanvasActive = true

    func setCanvasActive(_ active: Bool) {
        guard isCanvasActive != active else { return }
        isCanvasActive = active
        window?.invalidateCursorRects(for: self)
    }

    override func resetCursorRects() {
        if KotoFloatingMenuHost.shared.isMenuPresented || !isCanvasActive {
            discardCursorRects()
            return
        }
        super.resetCursorRects()
    }

    // `NSTextView` 的跟踪区域在 `mouseMoved` 里也会直接设置 I-beam；非激活画布（或浮层打开时）必须整体忽略，
    // 否则隐藏的输入框会在另一个画布的相同位置抢光标。
    override func mouseMoved(with event: NSEvent) {
        if KotoFloatingMenuHost.shared.isMenuPresented || !isCanvasActive {
            return
        }
        super.mouseMoved(with: event)
    }

    override func cursorUpdate(with event: NSEvent) {
        if KotoFloatingMenuHost.shared.isMenuPresented || !isCanvasActive {
            return
        }
        if let scrollView = enclosingScrollView {
            let pointInScrollView = scrollView.convert(event.locationInWindow, from: nil)
            guard scrollView.bounds.contains(pointInScrollView) else {
                return
            }
        }
        super.cursorUpdate(with: event)
    }
    static let composerFont = NSFont.systemFont(ofSize: 13.5)
    static let composerTypingAttributes: [NSAttributedString.Key: Any] = [
        .font: composerFont,
        .foregroundColor: NSColor.labelColor,
    ]

    var canSubmit: Bool = false
    var isAutocompleteOpen: Bool = false
    var shouldAutoFocus: Bool = false
    private var didAutoFocus: Bool = false
    var onSubmit: (() -> Void)?
    var onInterceptPaste: (() -> Bool)?
    var onCompositionChange: ((Bool) -> Void)?
    var onAutocompleteMove: ((Int) -> Void)?
    var onAutocompleteAccept: (() -> Bool)?
    var onAutocompleteDismiss: (() -> Void)?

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
        if isAutocompleteOpen && !hasMarkedText() {
            switch event.keyCode {
            case 126: // Up arrow
                onAutocompleteMove?(-1)
                return
            case 125: // Down arrow
                onAutocompleteMove?(1)
                return
            case 53: // Escape
                onAutocompleteDismiss?()
                return
            case 48, 36, 76: // Tab, Return, Enter
                if onAutocompleteAccept?() == true {
                    return
                }
            default:
                break
            }
        }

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

    override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(paste(_:)), isEditable,
           NSPasteboard.general.canReadObject(forClasses: [NSImage.self], options: nil) {
            return true
        }
        return super.validateUserInterfaceItem(item)
    }

    override func paste(_ sender: Any?) {
        if onInterceptPaste?() == true {
            return
        }
        super.paste(sender)
    }
}
