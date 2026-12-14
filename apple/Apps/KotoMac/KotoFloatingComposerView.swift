import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Two-layer Liquid Glass ADE Composer card + borderless single-line `ContextStrip` below it.
/// Shared verbatim between the centered Draft-First new session canvas and the active conversation canvas.
struct KotoFloatingComposerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    var showsContextStrip: Bool = true
    var autoFocusOnAppear: Bool = false

    @State private var editor = ComposerEditorReference()
    @State private var editorHeight: CGFloat = 40
    @State private var isDropTargeted: Bool = false
    @State private var isModelPickerPresented: Bool = false
    @State private var isRuntimeModePopoverPresented: Bool = false
    @State private var isInteractionModePopoverPresented: Bool = false
    @State private var hasUncommittedEditorInput: Bool = false
    @State private var focusRequestToken: Int = 0

    // Inline mentions (`@`, `$`, `/`) & thumbnail state
    @State private var pickerState = KotoComposerPickerState()
    @State private var dismissedTriggerSignature: String? = nil
    @State private var fileSearchTask: Task<Void, Never>? = nil
    @State private var pendingReplacement: KotoComposerTextReplacement? = nil
    @State private var thumbnailRevision: Int = 0
    @State private var requestedThumbnailPaths: Set<String> = []
    @State private var isPointerInsideComposerOrPicker: Bool = false
    @State private var outsideClickMonitor: Any? = nil

    private var activeMachineId: String? {
        model.activeTargetMachineId
    }

    private var activeHarnessId: KotoHarnessId {
        model.selectedSession?.harnessId ?? model.composerModelPicker.activeHarnessId
    }

    private var activeProjectCwd: String? {
        if let session = model.selectedSession {
            return session.cwd
        }
        if let pending = model.pendingNewSessionLaunch,
           let project = model.store.projectsById[pending.projectId] {
            return project.rootPath
        }
        if model.draftWorktreeMode == .reuseExisting,
           let wtId = model.draftSelectedWorktreeId,
           let wt = model.store.worktreesById[wtId],
           wt.projectId == model.effectiveDraftProjectId {
            return wt.path
        }
        return model.selectedProject?.rootPath
    }

    private var resolvedAvailableSkills: [KotoHarnessSkillEntry] {
        guard let cwd = activeProjectCwd else { return [] }
        return model.store.cachedHarnessSkills(
            machineId: activeMachineId,
            harnessId: activeHarnessId,
            cwd: cwd
        )
    }

    private var availableSkillNames: Set<String> {
        Set(resolvedAvailableSkills.map(\.name))
    }

    private struct SkillsContext: Equatable {
        let sessionId: String?
        let machineId: String?
        let harnessId: KotoHarnessId
        let cwd: String?
        let canFetch: Bool
    }

    private var skillsContext: SkillsContext {
        let machineId = activeMachineId
        return SkillsContext(
            sessionId: model.selectedSessionId,
            machineId: machineId,
            harnessId: activeHarnessId,
            cwd: activeProjectCwd,
            canFetch: machineId.map { model.store.isMachineWritable($0) } ?? model.store.isLocalMachineConnected
        )
    }

    var body: some View {
        let gate = model.composerGate
        let context = skillsContext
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
                                .font(.system(size: KotoInlineChipMetrics.composer.fontSize))
                                .foregroundStyle(KotoDesignTokens.Colors.textQuaternary)
                                .frame(height: KotoInlineChipMetrics.composer.lineHeight)
                                .padding(.top, 2)
                                .padding(.leading, 4)
                                .allowsHitTesting(false)
                        }

                        KotoComposerTextView(
                            editor: editor,
                            text: draftBinding,
                            measuredHeight: $editorHeight,
                            hasUncommittedInput: $hasUncommittedEditorInput,
                            focusRequestToken: focusRequestToken,
                            canSubmit: gate.canSend,
                            autoFocus: autoFocusOnAppear,
                            isCanvasActive: !model.isMindViewActive,
                            isPickerPresented: pickerState.isPresented,
                            availableSkillNames: availableSkillNames,
                            thumbnailRevision: thumbnailRevision,
                            pendingReplacement: pendingReplacement,
                            thumbnailLookup: { relativePath in
                                cachedThumbnailImage(for: relativePath)
                            },
                            onRequestImageThumbnail: { relativePath in
                                requestImageThumbnail(for: relativePath)
                            },
                            onSelectionOrTextChange: { plainText, plainCaretOffset, hasMarkedText in
                                handleSelectionOrTextChange(
                                    plainText: plainText,
                                    plainCaretOffset: plainCaretOffset,
                                    hasMarkedText: hasMarkedText
                                )
                            },
                            onPickerMove: { delta in
                                if delta < 0 {
                                    pickerState.moveUp()
                                } else {
                                    pickerState.moveDown()
                                }
                            },
                            onPickerAccept: {
                                acceptHighlightedPickerItem()
                            },
                            onPickerDismiss: {
                                dismissPicker(rememberCurrentTrigger: true)
                            },
                            onResignFocus: {
                                dismissPicker(rememberCurrentTrigger: false)
                            },
                            onSubmit: {
                                dismissPicker(rememberCurrentTrigger: false)
                                if model.composerGate.canSend {
                                    model.submitComposer()
                                }
                            },
                            onInterceptPaste: {
                                let urls = NSPasteboard.general.readObjects(
                                    forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]
                                ) as? [URL] ?? []
                                if !urls.isEmpty { return acceptFiles(urls) }
                                if isLocalTarget, let view = editor.view,
                                   let png = KotoMacWorkbenchModel.extractPNGData(from: .general) {
                                    if let reference = model.savePastedScreenshotReference(png) {
                                        view.insertMarkdown(reference + " ", skills: availableSkillNames)
                                    }
                                    return true
                                }
                                if model.handlePasteFromClipboard(allowImageUpload: !isLocalTarget) { return true }
                                if let text = NSPasteboard.general.string(forType: .string),
                                   text.contains("]("), let view = editor.view {
                                    view.insertMarkdown(text, skills: availableSkillNames)
                                    return true
                                }
                                return false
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
            .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.composer)
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.composer, style: .continuous)
                    .strokeBorder(
                        isDropTargeted ? KotoDesignTokens.accentColor : Color.clear,
                        lineWidth: isDropTargeted ? 1.5 : 0
                    )
            )
            .shadow(color: Color.black.opacity(0.08), radius: 16, y: 6)
            .onHover { hovering in
                isPointerInsideComposerOrPicker = hovering
            }
            .overlay(alignment: .top) {
                if pickerState.isPresented {
                    KotoComposerPickerPopover(
                        state: pickerState,
                        minWidth: 0,
                        maxWidth: .infinity,
                        onSelect: { item in
                            acceptPickerItem(item)
                        },
                        onHoverIndex: { index in
                            pickerState.selectIndex(index)
                        }
                    )
                    .fixedSize(horizontal: false, vertical: true)
                    .onHover { hovering in
                        isPointerInsideComposerOrPicker = hovering
                    }
                    .padding(.bottom, 8)
                    .frame(height: 0, alignment: .bottom)
                }
            }
            .zIndex(pickerState.isPresented ? 100 : 0)
            .dropDestination(for: URL.self) { urls, _ in
                acceptFiles(urls)
            } isTargeted: { targeted in
                isDropTargeted = targeted
            }

            // Borderless single-line ContextStrip directly beneath the Composer card
            if showsContextStrip {
                KotoComposerContextStripView(model: model, gate: gate)
                    .padding(.horizontal, 6)
            }
        }
        .frame(maxWidth: 740)
        .task(id: context) {
            requestedThumbnailPaths.removeAll()
            guard context.canFetch, let cwd = context.cwd, !cwd.isEmpty else { return }
            let skills = await model.store.fetchHarnessSkills(machineId: context.machineId, harnessId: context.harnessId, cwd: cwd)
            // During startup an adapter can return an empty catalog before it is ready.
            guard skills.isEmpty, !Task.isCancelled else { return }
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            _ = await model.store.fetchHarnessSkills(
                machineId: context.machineId, harnessId: context.harnessId, cwd: cwd, forceRefresh: true
            )
        }
        .onChange(of: resolvedAvailableSkills) { _, _ in
            if let trigger = pickerState.trigger, trigger.kind == .skill || trigger.kind == .slash {
                updateSkillPickerItems(for: trigger)
            }
        }
        .onChange(of: pickerState.isPresented) { _, presented in
            if presented {
                installOutsideClickMonitorIfNeeded()
            } else {
                removeOutsideClickMonitor()
            }
        }
        .onChange(of: model.selectedSessionId) { _, _ in
            dismissPicker(rememberCurrentTrigger: false)
        }
        .onChange(of: model.isMindViewActive) { _, isMind in
            if isMind {
                dismissPicker(rememberCurrentTrigger: false)
            }
        }
        .onDisappear {
            fileSearchTask?.cancel()
            fileSearchTask = nil
            removeOutsideClickMonitor()
        }
    }

    // MARK: - Inline Mentions (`@`, `$`, `/`), Skills & Image Thumbnails

    private func handleSelectionOrTextChange(
        plainText: String,
        plainCaretOffset: Int,
        hasMarkedText: Bool
    ) {
        guard !hasMarkedText else {
            if pickerState.isPresented {
                dismissPicker(rememberCurrentTrigger: false)
            }
            return
        }

        guard let trigger = KotoComposerMentionEngine.detectActiveTrigger(
            in: plainText,
            cursorUTF16Offset: plainCaretOffset,
            hasMarkedText: false
        ) else {
            fileSearchTask?.cancel()
            fileSearchTask = nil
            dismissedTriggerSignature = nil
            if pickerState.isPresented {
                pickerState.reset()
            }
            return
        }

        let signature = triggerSignature(for: trigger)
        if dismissedTriggerSignature == signature {
            return
        }
        dismissedTriggerSignature = nil

        switch trigger.kind {
        case .file:
            queryProjectFiles(for: trigger)
        case .skill, .slash:
            fileSearchTask?.cancel()
            fileSearchTask = nil
            updateSkillPickerItems(for: trigger)
        }
    }

    private func queryProjectFiles(for trigger: KotoComposerActiveTrigger) {
        fileSearchTask?.cancel()
        guard let cwd = activeProjectCwd, !cwd.isEmpty else {
            pickerState.update(trigger: trigger, items: [], isLoading: false)
            return
        }

        let previousItems = pickerState.trigger?.kind == .file ? pickerState.items : []
        pickerState.update(trigger: trigger, items: previousItems, isLoading: true)

        let machineId = activeMachineId
        let query = trigger.query
        fileSearchTask = Task { @MainActor in
            if !query.isEmpty {
                try? await Task.sleep(nanoseconds: 110_000_000)
            }
            guard !Task.isCancelled else { return }
            let entries = await model.store.searchProjectFiles(
                machineId: machineId,
                cwd: cwd,
                query: query,
                limit: 50
            )
            guard !Task.isCancelled else { return }
            let items: [KotoComposerPickerItem] = entries.map { entry in
                .file(
                    relativePath: entry.relativePath,
                    basename: entry.basename,
                    directory: entry.directory,
                    isImage: entry.isImage,
                    fileExtension: entry.fileExtension ?? ""
                )
            }
            if pickerState.trigger == trigger {
                pickerState.update(trigger: trigger, items: items, isLoading: false)
            }
        }
    }

    private func updateSkillPickerItems(for trigger: KotoComposerActiveTrigger) {
        let skillItems: [KotoComposerPickerItem] = resolvedAvailableSkills.map { entry in
            let scope: KotoComposerSkillScope = entry.scope == .project ? .project : .user
            return .skill(
                name: entry.name,
                description: entry.description,
                scope: scope,
                userInvocationOnly: entry.userInvocationOnly
            )
        }
        var filtered = KotoComposerMentionEngine.filterSkills(
            skillItems,
            triggerKind: trigger.kind,
            query: trigger.query
        )
        if trigger.kind == .slash, trigger.replaceUTF16Range.location == 0 {
            let commands = model.composerCapabilities?.slashCommands ?? []
            filtered.insert(contentsOf: commands.filter {
                trigger.query.isEmpty || $0.localizedCaseInsensitiveContains(trigger.query)
            }.map { .command(id: $0, title: "", subtitle: "") }, at: 0)
        }
        pickerState.update(trigger: trigger, items: filtered, isLoading: false)
    }

    private func acceptHighlightedPickerItem() -> Bool {
        guard pickerState.isPresented, let item = pickerState.selectedItem else {
            return false
        }
        acceptPickerItem(item)
        return true
    }

    private func acceptPickerItem(_ item: KotoComposerPickerItem) {
        guard let trigger = pickerState.trigger else { return }
        let replacement = KotoComposerMentionEngine.applySelection(
            item,
            to: model.currentDraftText,
            replacing: trigger
        )
        fileSearchTask?.cancel()
        fileSearchTask = nil
        dismissedTriggerSignature = nil
        pickerState.reset()
        pendingReplacement = KotoComposerTextReplacement(
            text: replacement.text,
            plainCaretUTF16Offset: replacement.caretUTF16Offset
        )
        model.handleDraftTextChange(replacement.text)
        focusRequestToken += 1
    }

    private func dismissPicker(rememberCurrentTrigger: Bool) {
        fileSearchTask?.cancel()
        fileSearchTask = nil
        if rememberCurrentTrigger, let trigger = pickerState.trigger {
            dismissedTriggerSignature = triggerSignature(for: trigger)
        } else {
            dismissedTriggerSignature = nil
        }
        if pickerState.isPresented {
            pickerState.reset()
        }
    }

    private func triggerSignature(for trigger: KotoComposerActiveTrigger) -> String {
        "\(trigger.kind.rawValue):\(trigger.replaceUTF16Range.location):\(trigger.query)"
    }

    private func cachedThumbnailImage(for relativePath: String) -> NSImage? {
        guard let cwd = activeProjectCwd, !cwd.isEmpty else { return nil }
        guard let data = model.store.cachedProjectImageThumbnail(
            machineId: activeMachineId,
            cwd: cwd,
            relativePath: relativePath
        ) else {
            return nil
        }
        return NSImage(data: data)
    }

    private func requestImageThumbnail(for relativePath: String) {
        guard !relativePath.hasPrefix("/"), let cwd = activeProjectCwd, !cwd.isEmpty else { return }
        guard !requestedThumbnailPaths.contains(relativePath) else { return }
        requestedThumbnailPaths.insert(relativePath)

        let machineId = activeMachineId
        Task { @MainActor in
            let data = await model.store.loadProjectImageThumbnail(
                machineId: machineId,
                cwd: cwd,
                relativePath: relativePath,
                maxDimension: 64
            )
            if data != nil {
                thumbnailRevision += 1
            }
        }
    }

    private func installOutsideClickMonitorIfNeeded() {
        guard outsideClickMonitor == nil else { return }
        outsideClickMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { event in
            if pickerState.isPresented && !isPointerInsideComposerOrPicker {
                dismissPicker(rememberCurrentTrigger: false)
            }
            return event
        }
    }

    private func removeOutsideClickMonitor() {
        if let monitor = outsideClickMonitor {
            NSEvent.removeMonitor(monitor)
            outsideClickMonitor = nil
        }
    }

    // MARK: - Lower Footer Bar

    private func composerFooterBar(gate: KotoComposerGateState) -> some View {
        let picker = model.composerModelPicker
        let modes = model.composerCapabilities?.availableModes
        let ceiling = model.effectiveMaxRuntimeMode
        let isLaunching = model.pendingNewSessionLaunch != nil
        let disableStrategyChanges = (model.selectedSession != nil && gate.isReadOnly) || isLaunching

        return HStack(spacing: 4) {
            // + Attachment button
            KotoComposerLightActionButton(
                isDisabled: !canAddMoreAttachments(gate: gate) || isLaunching,
                helpText: attachButtonHelp(gate: gate),
                action: { model.chooseAttachmentsFromPanel() }
            ) {
                KotoIcon(
                    .plus,
                    size: KotoDesignTokens.Icon.Size.sm,
                    color: (canAddMoreAttachments(gate: gate) && !isLaunching)
                        ? KotoDesignTokens.Colors.textSecondary
                        : KotoDesignTokens.Colors.textTertiary
                )
                .frame(width: 26, height: 26)
            }

            // RuntimeMode Grok popover selector
            Button {
                isRuntimeModePopoverPresented.toggle()
            } label: {
                KotoSelectTrigger(
                    KotoStrategyPolicy.displayName(for: model.activeRuntimeMode),
                    leadingIcon: KotoStrategyPolicy.icon(for: model.activeRuntimeMode),
                    isActive: isRuntimeModePopoverPresented,
                    style: .subtle
                )
            }
            .buttonStyle(.plain)
            .disabled(disableStrategyChanges)
            .kotoPointerCursor(!disableStrategyChanges)
            .help("权限策略（上限：\(KotoStrategyPolicy.displayName(for: ceiling))）")
            .kotoFloatingMenu(isPresented: $isRuntimeModePopoverPresented, edge: .top, alignment: .leading) {
                KotoMenuPopoverSurface(minWidth: 184) {
                    ForEach(Array(KotoStrategyPolicy.allRuntimeModes.enumerated()), id: \.offset) { _, mode in
                        let supported = KotoStrategyPolicy.supports(mode, availableModes: modes)
                        let allowed = supported && KotoStrategyPolicy.isAllowed(mode, ceiling: ceiling)
                        KotoMenuPopoverRow(
                            KotoStrategyPolicy.displayName(for: mode),
                            subtitle: supported ? (allowed ? nil : "超出上限") : "当前版本不支持",
                            leadingIcon: KotoStrategyPolicy.icon(for: mode),
                            isSelected: model.activeRuntimeMode == mode
                        ) {
                            model.updateStrategy(runtimeMode: mode)
                            isRuntimeModePopoverPresented = false
                        }
                        .disabled(!allowed)
                    }
                }
            }

            // InteractionMode Grok popover selector
            Button {
                isInteractionModePopoverPresented.toggle()
            } label: {
                KotoSelectTrigger(
                    KotoStrategyPolicy.displayName(for: model.activeInteractionMode),
                    leadingIcon: model.activeInteractionMode == .plan ? .clipboardCheck : .zap,
                    isActive: isInteractionModePopoverPresented,
                    style: .subtle
                )
            }
            .buttonStyle(.plain)
            .disabled(disableStrategyChanges)
            .kotoPointerCursor(!disableStrategyChanges)
            .help("交互模式（默认 / 计划）")
            .kotoFloatingMenu(isPresented: $isInteractionModePopoverPresented, edge: .top, alignment: .leading) {
                KotoMenuPopoverSurface(minWidth: 150) {
                    ForEach(Array(KotoStrategyPolicy.allInteractionModes.enumerated()), id: \.offset) { _, mode in
                        let supported = KotoStrategyPolicy.supportsInteraction(mode, availableModes: modes)
                        KotoMenuPopoverRow(
                            KotoStrategyPolicy.displayName(for: mode),
                            subtitle: supported ? nil : "当前版本不支持",
                            leadingIcon: mode == .plan ? .clipboardCheck : .zap,
                            isSelected: model.activeInteractionMode == mode
                        ) {
                            model.updateStrategy(interactionMode: mode)
                            isInteractionModePopoverPresented = false
                        }
                        .disabled(!supported)
                    }
                }
            }

            Spacer(minLength: 8)

            // Right: Merged [Harness icon] Model · Thinking ▾ selector + Stop + Primary Send circular button
            HStack(spacing: 6) {
                KotoComposerLightActionButton(
                    isActive: isModelPickerPresented,
                    isDisabled: disableStrategyChanges,
                    helpText: picker.isHarnessLocked
                        ? "切换当前智能体的模型与思考深度"
                        : "选择智能体、模型与思考深度",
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
                        KotoIcon(.chevronDown, size: 10, color: KotoDesignTokens.Colors.textTertiary)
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
                        KotoIcon(.stop, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: .white)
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
                            KotoIcon(
                                gate.willSteerActiveTurn
                                    ? .cornerUpRight
                                    : (gate.willQueueNextTurn ? .listPlus : .arrowUp),
                                size: KotoDesignTokens.Icon.Size.sm,
                                color: gate.canSend ? .white : KotoDesignTokens.Colors.textTertiary
                            )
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
                    KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.statusAttention)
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
                    KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
                    Text(errorMessage)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .lineLimit(2)
                    Button {
                        model.inlineErrorMessage = nil
                    } label: {
                        KotoIcon(.x, size: 10, color: KotoDesignTokens.Colors.textTertiary)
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
                KotoIcon(
                    attachment.kind == .text ? .fileText : .paperclip,
                    size: KotoDesignTokens.Icon.Size.xs,
                    color: KotoDesignTokens.accentColor
                )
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
                KotoIcon(.circleX, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.textTertiary)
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

    private var isLocalTarget: Bool {
        activeMachineId.map { model.store.isLocalMachine($0) } ?? true
    }

    private func acceptFiles(_ urls: [URL]) -> Bool {
        let files = urls.filter(\.isFileURL)
        guard !files.isEmpty else { return false }
        let local = isLocalTarget
        let root = activeProjectCwd.map { URL(fileURLWithPath: $0) }
        var references: [String] = []
        var attachments: [URL] = []
        var skipped: [String] = []
        for file in files {
            var directory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: file.path, isDirectory: &directory) else {
                skipped.append(file.lastPathComponent)
                continue
            }
            if let reference = KotoInlineChipDocument.finderReference(
                for: file, local: local, root: root, isDirectory: directory.boolValue
            ) {
                references.append(reference)
            } else if directory.boolValue {
                skipped.append(file.lastPathComponent)
            } else {
                attachments.append(file)
            }
        }
        if !references.isEmpty, let view = editor.view {
            view.window?.makeFirstResponder(view)
            view.insertMarkdown(references.joined(separator: " ") + " ", skills: availableSkillNames)
        }
        if !attachments.isEmpty { model.addAttachmentFiles(urls: attachments) }
        if !skipped.isEmpty {
            let warning = "无法添加以下项目，请检查文件是否存在，文件夹仅支持当前本机工作区内的路径。\n" + skipped.joined(separator: "、")
            model.inlineErrorMessage = [attachments.isEmpty ? nil : model.inlineErrorMessage, warning]
                .compactMap { $0 }.joined(separator: "\n")
        }
        return true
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
        return isLocalTarget
            ? "添加附件（单文件 ≤ 10 MiB，粘贴截图会插入本机图片引用）"
            : "添加附件（单文件 ≤ 10 MiB，支持拖拽、粘贴截图与 > 32 KiB 文本）"
    }

    // MARK: - Queued Turns Strip

    private var queuedTurnsStrip: some View {
        let count = model.queuedTurnCount
        let nextPrompt = model.queuedTurns.first?.prompt
            .trimmingCharacters(in: .whitespacesAndNewlines)

        return HStack(spacing: 6) {
            KotoIcon(.history, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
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
                Text("暂无可用的智能体，请在「设置 → 智能体」中启用并完成检测。")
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
                    KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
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
                    KotoIcon(.circleAlert, size: KotoDesignTokens.Icon.Size.xs)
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
                KotoIcon(.folder, size: KotoDesignTokens.Icon.Size.xs)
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
                    KotoIcon(model.draftWorktreeMode.icon, size: KotoDesignTokens.Icon.Size.xs)
                    Text(model.draftWorktreeMode.label)
                        .font(.system(size: 11.5, weight: .medium))
                    KotoIcon(.chevronDown, size: 10, color: KotoDesignTokens.Colors.textTertiary)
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
                    KotoIcon(.gitBranch, size: KotoDesignTokens.Icon.Size.xs)
                    Text(draftBranchSummaryLabel)
                        .font(.system(size: 11.5, design: .monospaced))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if model.isLoadingBranches {
                        ProgressView()
                            .controlSize(.mini)
                    } else {
                        KotoIcon(.chevronDown, size: 10, color: KotoDesignTokens.Colors.textTertiary)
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
                        KotoIcon(
                            mode.icon,
                            size: KotoDesignTokens.Icon.Size.xs,
                            color: isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary
                        )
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
                            KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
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
                        KotoIcon(.gitBranch, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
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
                        HStack(spacing: 5) {
                            KotoIcon(.gitForkPlus, size: KotoDesignTokens.Icon.Size.xs)
                            Text("改用新建受管 Worktree 隔离开发…")
                        }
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
                                                    KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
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
                        Text("当前项目暂无活跃受管 Worktree")
                            .font(.system(size: 12))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        Button {
                            model.selectDraftWorktreeMode(.createNew)
                        } label: {
                            HStack(spacing: 5) {
                                KotoIcon(.gitForkPlus, size: KotoDesignTokens.Icon.Size.xs)
                                Text("切换到「新建 Worktree」")
                            }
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
                                                KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
                                            }
                                        }
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 5)
                                    }

                                    Button {
                                        model.requestRemoveWorktree(wt.worktreeId)
                                    } label: {
                                        KotoIcon(.trash, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.Colors.textTertiary)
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
            KotoIcon(isWorktree ? .gitFork : .folder, size: KotoDesignTokens.Icon.Size.xs)
            Text(isWorktree ? "受管 Worktree" : "主工作区")
                .font(.system(size: 11.5, weight: .medium))
        }
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        .padding(.horizontal, 6)
        .padding(.vertical, 3)

        if let branchLabel = pending.branchLabel, !branchLabel.isEmpty {
            HStack(spacing: 4) {
                KotoIcon(.gitBranch, size: KotoDesignTokens.Icon.Size.xs)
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
                KotoIcon(isManagedWorktree ? .gitFork : .folder, size: KotoDesignTokens.Icon.Size.xs)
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
                        HStack(spacing: 5) {
                            KotoIcon(.copy, size: KotoDesignTokens.Icon.Size.xs)
                            Text("复制路径")
                        }
                        .font(.system(size: 11.5, weight: .medium))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .kotoPointerCursor()

                    Button {
                        NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: session.cwd)
                        isWorkspacePopoverPresented = false
                    } label: {
                        HStack(spacing: 5) {
                            KotoIcon(.folder, size: KotoDesignTokens.Icon.Size.xs)
                            Text("在 Finder 中打开")
                        }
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
                    KotoIcon(.gitBranch, size: KotoDesignTokens.Icon.Size.xs)
                    Text(activeBranch)
                        .font(.system(size: 11.5, design: .monospaced))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if !isManagedWorktree {
                        KotoIcon(.chevronDown, size: 10, color: KotoDesignTokens.Colors.textTertiary)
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
                                        KotoIcon(.check, size: KotoDesignTokens.Icon.Size.xs, color: KotoDesignTokens.accentColor)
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

// MARK: - AppKit IME-Safe Multi-Line Composer TextView with Inline Chips

private struct KotoComposerTextReplacement: Equatable {
    let id = UUID()
    let text: String
    let plainCaretUTF16Offset: Int
}

@MainActor
private final class ComposerEditorReference {
    weak var view: KotoComposerNSTextView?
}

private struct KotoComposerTextView: NSViewRepresentable {
    let editor: ComposerEditorReference
    @Binding var text: String
    @Binding var measuredHeight: CGFloat
    @Binding var hasUncommittedInput: Bool
    var focusRequestToken: Int
    var canSubmit: Bool
    var autoFocus: Bool
    /// ADE 与 Mind 画布常驻叠放，仅用透明度切换；非当前画布里的 NSTextView 仍会向 AppKit 注册 I-beam 光标区域。
    var isCanvasActive: Bool = true
    var isPickerPresented: Bool = false
    var availableSkillNames: Set<String> = []
    var thumbnailRevision: Int = 0
    var pendingReplacement: KotoComposerTextReplacement? = nil
    var thumbnailLookup: (String) -> NSImage? = { _ in nil }
    var onRequestImageThumbnail: (String) -> Void = { _ in }
    var onSelectionOrTextChange: (String, Int, Bool) -> Void = { _, _, _ in }
    var onPickerMove: (Int) -> Void = { _ in }
    var onPickerAccept: () -> Bool = { false }
    var onPickerDismiss: () -> Void = {}
    var onResignFocus: () -> Void = {}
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
        scrollView.clipsToBounds = true
        scrollView.documentCursor = nil

        let initialFrame = NSRect(x: 0, y: 0, width: 420, height: 38)
        let textView = KotoComposerNSTextView(frame: initialFrame)
        editor.view = textView
        textView.isRichText = true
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
        textView.isPickerPresented = isPickerPresented
        textView.thumbnailLookup = { [weak coordinator = context.coordinator] path in
            coordinator?.parent.thumbnailLookup(path)
        }
        textView.onRequestImageThumbnail = { [weak coordinator = context.coordinator] path in
            coordinator?.parent.onRequestImageThumbnail(path)
        }

        textView.delegate = context.coordinator
        textView.onSubmit = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onSubmit()
        }
        textView.onInterceptPaste = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onInterceptPaste() ?? false
        }
        textView.onCompositionChange = { [weak coordinator = context.coordinator] hasInput in
            coordinator?.updateUncommittedInputState(hasInput)
        }
        textView.onPickerMove = { [weak coordinator = context.coordinator] delta in
            coordinator?.parent.onPickerMove(delta)
        }
        textView.onPickerAccept = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onPickerAccept() ?? false
        }
        textView.onPickerDismiss = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onPickerDismiss()
        }
        textView.onResignFocus = { [weak coordinator = context.coordinator] in
            coordinator?.parent.onResignFocus()
        }

        scrollView.documentView = textView
        context.coordinator.textView = textView
        context.coordinator.lastFocusRequestToken = focusRequestToken
        context.coordinator.lastAvailableSkillNames = availableSkillNames
        context.coordinator.lastThumbnailRevision = thumbnailRevision

        if !text.isEmpty {
            context.coordinator.projectPlainText(
                text,
                preferredPlainCaretOffset: (text as NSString).length,
                deferSkillAtCaret: false
            )
        }
        context.coordinator.recalculateHeight()

        if autoFocus {
            DispatchQueue.main.async {
                textView.focusAndShowCaret()
            }
        }

        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        guard let textView = scrollView.documentView as? KotoComposerNSTextView else { return }
        textView.canSubmit = canSubmit
        textView.isPickerPresented = isPickerPresented
        textView.setCanvasActive(isCanvasActive)
        textView.shouldAutoFocus = autoFocus

        if coordinator.lastFocusRequestToken != focusRequestToken {
            coordinator.lastFocusRequestToken = focusRequestToken
            DispatchQueue.main.async {
                textView.focusAndShowCaret()
            }
        }

        // Apply explicit picker replacement (sets exact plain-text caret right after trailing space)
        if let replacement = pendingReplacement,
           coordinator.lastAppliedReplacementId != replacement.id
        {
            coordinator.lastAppliedReplacementId = replacement.id
            coordinator.lastAvailableSkillNames = availableSkillNames
            coordinator.lastThumbnailRevision = thumbnailRevision
            coordinator.projectPlainText(
                replacement.text,
                preferredPlainCaretOffset: replacement.plainCaretUTF16Offset,
                deferSkillAtCaret: false
            )
            let nextHasInput = !replacement.text.isEmpty
            if hasUncommittedInput != nextHasInput {
                DispatchQueue.main.async {
                    self.hasUncommittedInput = nextHasInput
                }
            }
            coordinator.recalculateHeight()
            return
        }

        // Never overwrite text while IME composition is active (marked text)
        if !textView.hasMarkedText(), let storage = textView.textStorage {
            let currentPlain = KotoInlineChipDocument.plainText(from: storage)
            let skillsChanged = coordinator.lastAvailableSkillNames != availableSkillNames
            let thumbnailsChanged = coordinator.lastThumbnailRevision != thumbnailRevision

            if currentPlain != text {
                let currentPlainCaret = KotoInlineChipDocument.plainUTF16Offset(
                    forStorageOffset: textView.selectedRange().location,
                    in: storage
                )
                coordinator.lastAvailableSkillNames = availableSkillNames
                coordinator.lastThumbnailRevision = thumbnailRevision
                coordinator.projectPlainText(
                    text,
                    preferredPlainCaretOffset: min(currentPlainCaret, (text as NSString).length),
                    deferSkillAtCaret: false
                )
                let nextHasInput = !text.isEmpty
                if hasUncommittedInput != nextHasInput {
                    DispatchQueue.main.async {
                        self.hasUncommittedInput = nextHasInput
                    }
                }
                coordinator.recalculateHeight()
            } else if skillsChanged {
                coordinator.lastAvailableSkillNames = availableSkillNames
                let currentPlainCaret = KotoInlineChipDocument.plainUTF16Offset(
                    forStorageOffset: textView.selectedRange().location,
                    in: storage
                )
                coordinator.reprojectIfNeeded(
                    plainText: currentPlain,
                    plainCaretOffset: currentPlainCaret,
                    deferSkillAtCaret: true
                )
                coordinator.recalculateHeight()
            } else if thumbnailsChanged {
                coordinator.lastThumbnailRevision = thumbnailRevision
                KotoInlineChipDocument.refreshChipAttachments(
                    in: storage,
                    layoutManager: textView.layoutManager,
                    style: .standard,
                    metrics: .composer,
                    appearance: textView.effectiveAppearance,
                    thumbnailLookup: thumbnailLookup,
                    onMissingThumbnail: onRequestImageThumbnail
                )
                textView.needsDisplay = true
            }
        }
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: KotoComposerTextView
        weak var textView: KotoComposerNSTextView?
        var lastFocusRequestToken: Int = 0
        var lastAvailableSkillNames: Set<String> = []
        var lastThumbnailRevision: Int = 0
        var lastAppliedReplacementId: UUID?
        private var isApplyingProgrammaticUpdate: Bool = false

        init(_ parent: KotoComposerTextView) {
            self.parent = parent
        }

        func updateUncommittedInputState(_ hasInput: Bool) {
            if parent.hasUncommittedInput != hasInput {
                parent.hasUncommittedInput = hasInput
            }
            recalculateHeight()
        }

        func projectPlainText(
            _ plainText: String,
            preferredPlainCaretOffset: Int,
            deferSkillAtCaret: Bool
        ) {
            let segments = KotoInlineChipDocument.resolvedSegments(
                from: plainText,
                availableSkillNames: parent.availableSkillNames,
                deferSkillTokenTouchingCaretUTF16Offset: deferSkillAtCaret ? preferredPlainCaretOffset : nil,
                preservingMaterializedChipsIn: textView?.textStorage
            )
            projectSegments(
                segments,
                plainText: plainText,
                preferredPlainCaretOffset: preferredPlainCaretOffset
            )
        }

        private func projectSegments(
            _ segments: [KotoComposerInlineSegment],
            plainText: String,
            preferredPlainCaretOffset: Int
        ) {
            guard let textView, let storage = textView.textStorage else { return }
            isApplyingProgrammaticUpdate = true
            defer { isApplyingProgrammaticUpdate = false }

            let attributed = KotoInlineChipDocument.attributedString(
                from: segments,
                style: .standard,
                metrics: .composer,
                textFont: KotoComposerNSTextView.composerFont,
                textColor: NSColor.labelColor,
                appearance: textView.effectiveAppearance,
                thumbnailLookup: parent.thumbnailLookup,
                onMissingThumbnail: parent.onRequestImageThumbnail
            )
            storage.setAttributedString(attributed)
            textView.typingAttributes = KotoComposerNSTextView.composerTypingAttributes

            let clampedPlain = min(max(0, preferredPlainCaretOffset), (plainText as NSString).length)
            let storageOffset = KotoInlineChipDocument.storageUTF16Offset(
                forPlainOffset: clampedPlain,
                in: storage
            )
            textView.setSelectedRange(NSRange(location: storageOffset, length: 0))
            textView.scrollRangeToVisible(NSRange(location: storageOffset, length: 0))
        }

        func reprojectIfNeeded(
            plainText: String,
            plainCaretOffset: Int,
            deferSkillAtCaret: Bool
        ) {
            guard let textView, let storage = textView.textStorage else { return }
            let desired = KotoInlineChipDocument.resolvedSegments(
                from: plainText,
                availableSkillNames: parent.availableSkillNames,
                deferSkillTokenTouchingCaretUTF16Offset: deferSkillAtCaret ? plainCaretOffset : nil,
                preservingMaterializedChipsIn: storage
            )
            let current = KotoInlineChipDocument.currentSegments(in: storage)
            guard desired != current else { return }
            projectSegments(
                desired,
                plainText: plainText,
                preferredPlainCaretOffset: plainCaretOffset
            )
        }

        func textDidChange(_ notification: Notification) {
            guard !isApplyingProgrammaticUpdate,
                  let textView,
                  let storage = textView.textStorage else {
                return
            }

            let hasMarked = textView.hasMarkedText()
            let plainText = KotoInlineChipDocument.plainText(from: storage)
            let storageCaret = textView.selectedRange().location
            let plainCaret = KotoInlineChipDocument.plainUTF16Offset(
                forStorageOffset: storageCaret,
                in: storage
            )

            let hasInput = hasMarked || !plainText.isEmpty
            if parent.hasUncommittedInput != hasInput {
                parent.hasUncommittedInput = hasInput
            }

            if !hasMarked {
                let justPasted = textView.consumeJustPastedFlag()
                reprojectIfNeeded(
                    plainText: plainText,
                    plainCaretOffset: plainCaret,
                    deferSkillAtCaret: !justPasted
                )
                textView.typingAttributes = KotoComposerNSTextView.composerTypingAttributes
            }

            if parent.text != plainText {
                parent.text = plainText
            }
            parent.onSelectionOrTextChange(plainText, plainCaret, hasMarked)
            recalculateHeight()
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard !isApplyingProgrammaticUpdate,
                  let textView,
                  !textView.hasMarkedText(),
                  let storage = textView.textStorage else {
                return
            }

            let selectedRange = textView.selectedRange()
            let plainText = KotoInlineChipDocument.plainText(from: storage)
            let plainCaret = KotoInlineChipDocument.plainUTF16Offset(
                forStorageOffset: selectedRange.location,
                in: storage
            )

            if selectedRange.length == 0 {
                reprojectIfNeeded(
                    plainText: plainText,
                    plainCaretOffset: plainCaret,
                    deferSkillAtCaret: true
                )
            }
            textView.typingAttributes = KotoComposerNSTextView.composerTypingAttributes
            parent.onSelectionOrTextChange(plainText, plainCaret, false)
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

    // 不要在这里自行 `addCursorRect(bounds, .iBeam)`：`layout()` 已保证 text view 铺满可视区，
    // I-beam 只由 `KotoComposerNSTextView` 提供，这样“浮层打开时让出光标”只需在一处处理。
}

private final class KotoComposerNSTextView: NSTextView {
    static let composerFont = NSFont.systemFont(ofSize: KotoInlineChipMetrics.composer.fontSize, weight: .regular)
    static let composerTypingAttributes = KotoInlineChipDocument.textAttributes(metrics: .composer)

    var canSubmit: Bool = false
    var shouldAutoFocus: Bool = false
    var isPickerPresented: Bool = false
    private var didAutoFocus: Bool = false
    private var justPasted: Bool = false

    var onSubmit: (() -> Void)?
    var onInterceptPaste: (() -> Bool)?
    var onCompositionChange: ((Bool) -> Void)?
    var onPickerMove: ((Int) -> Void)?
    var onPickerAccept: (() -> Bool)?
    var onPickerDismiss: (() -> Void)?
    var onResignFocus: (() -> Void)?
    var thumbnailLookup: ((String) -> NSImage?)?
    var onRequestImageThumbnail: ((String) -> Void)?

    private var hasVisibleInput: Bool {
        hasMarkedText() || !(textStorage?.length ?? 0 == 0)
    }

    private var isCanvasActive = true

    func consumeJustPastedFlag() -> Bool {
        let value = justPasted
        justPasted = false
        return value
    }

    func setCanvasActive(_ active: Bool) {
        guard isCanvasActive != active else { return }
        isCanvasActive = active
        window?.invalidateCursorRects(for: self)
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        guard let storage = textStorage else { return }
        KotoInlineChipDocument.refreshChipAttachments(
            in: storage,
            layoutManager: layoutManager,
            style: .standard,
            metrics: .composer,
            appearance: effectiveAppearance,
            thumbnailLookup: thumbnailLookup,
            onMissingThumbnail: onRequestImageThumbnail
        )
        needsDisplay = true
    }

    override func writeSelection(
        to pboard: NSPasteboard,
        types: [NSPasteboard.PasteboardType]
    ) -> Bool {
        guard let storage = textStorage else {
            return super.writeSelection(to: pboard, types: types)
        }
        return KotoInlineChipDocument.writeSelection(
            selectedRanges: selectedRanges,
            in: storage,
            to: pboard
        )
    }

    override func writeSelection(
        to pboard: NSPasteboard,
        type: NSPasteboard.PasteboardType
    ) -> Bool {
        guard let storage = textStorage,
              let handled = KotoInlineChipDocument.writeSelection(
                  selectedRanges: selectedRanges,
                  in: storage,
                  to: pboard,
                  type: type
              ) else {
            return super.writeSelection(to: pboard, type: type)
        }
        return handled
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

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned {
            onResignFocus?()
        }
        return resigned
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
        if isPickerPresented && !hasMarkedText() {
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let hasNoModifiers = !flags.contains(.shift)
                && !flags.contains(.command)
                && !flags.contains(.control)
                && !flags.contains(.option)

            switch event.keyCode {
            case 126: // Up arrow
                onPickerMove?(-1)
                return
            case 125: // Down arrow
                onPickerMove?(1)
                return
            case 53: // Escape
                onPickerDismiss?()
                return
            case 48 where hasNoModifiers, 36 where hasNoModifiers, 76 where hasNoModifiers: // Tab, Return, Keypad Enter
                if onPickerAccept?() == true {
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

    func insertMarkdown(_ text: String, skills: Set<String>) {
        let projected = KotoInlineChipDocument.attributedString(
            from: text, availableSkillNames: skills, appearance: effectiveAppearance,
            thumbnailLookup: thumbnailLookup, onMissingThumbnail: onRequestImageThumbnail
        )
        justPasted = true
        insertText(projected, replacementRange: selectedRange())
        typingAttributes = Self.composerTypingAttributes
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
        justPasted = true
        pasteAsPlainText(sender)
    }
}
