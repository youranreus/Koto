import AppKit
import Foundation
import KotoCore
import KotoDesign
import KotoProtocol
import UniformTypeIdentifiers

extension KotoMacWorkbenchModel {
    static let newMindDraftKey = "mind:__new__"

    // MARK: - Derived Mind & Kanban Presentations

    var mindAnchorPresentation: KotoMindAnchorPresentation {
        let onlineCount = store.machines.filter { store.isMachineWritable($0.machineId) }.count
        return KotoMindAnchorPresentation.build(
            hubConnectionState: store.hubConnectionState,
            isHubConfigured: store.isHubConfigured,
            sidecar: store.mindSidecar,
            machines: store.machines,
            onlineMachineCount: onlineCount,
            tasks: store.kanbanTasks,
            pendingDispatchProposalCount: pendingDispatchProposalCount,
            assistantDisplayName: assistantDisplayName
        )
    }

    /// Single-thread PA primary Mind session: always prefers the primary session (`store.mindSessions.first`).
    var primaryMindSession: KotoMindSession? {
        store.mindSessions.first
    }

    var activeMindSession: KotoMindSession? {
        if let primary = primaryMindSession {
            return primary
        }
        if let selectedMindSessionId, let session = store.mindSessionsById[selectedMindSessionId] {
            return session
        }
        return nil
    }

    var activeMindSessionId: String? {
        activeMindSession?.sessionId
    }

    var activeMindSessionDetail: MindSessionDetailState? {
        guard let sessionId = activeMindSessionId else { return nil }
        return store.mindSessionDetailsById[sessionId]
    }

    var activeMindDraftKey: String {
        if let sessionId = activeMindSessionId {
            return "mind:\(sessionId)"
        }
        return Self.newMindDraftKey
    }

    var currentMindDraftText: String {
        get { store.composerDraft(for: activeMindDraftKey) }
        set { store.setComposerDraft(newValue, for: activeMindDraftKey) }
    }

    var currentMindStagedReferences: [KotoMindContextReferenceInput] {
        get { mindStagedReferencesByKey[activeMindDraftKey] ?? [] }
        set { mindStagedReferencesByKey[activeMindDraftKey] = newValue }
    }

    var currentMindPendingAttachments: [KotoAttachmentMetadata] {
        get { mindPendingAttachmentsByKey[activeMindDraftKey] ?? [] }
        set { mindPendingAttachmentsByKey[activeMindDraftKey] = newValue }
    }

    var isMindUploadingAttachments: Bool {
        mindPendingUploadCount > 0
    }

    var activeMindPinnedFocus: [KotoMindPinnedFocusItem] {
        if let detailPins = activeMindSessionDetail?.pinnedFocus, !detailPins.isEmpty {
            return detailPins
        }
        return activeMindSession?.pinnedFocus ?? []
    }

    var activeMindUnknownTurn: KotoMindUnknownTurn? {
        activeMindSessionDetail?.unknownTurn ?? activeMindSession?.unknownTurn
    }

    var activeMindUnknownTurnPresentation: KotoMindUnknownTurnPresentation? {
        guard let unknown = activeMindUnknownTurn else { return nil }
        return KotoMindUnknownTurnPresentation.build(
            from: unknown,
            isResolving: isResolvingUnknownMindTurn,
            errorMessage: mindUnknownTurnErrorMessage,
            isHubConnected: store.isHubConnected,
            assistantDisplayName: assistantDisplayName
        )
    }

    var isActiveMindSessionRunning: Bool {
        if activeMindSession?.status == .running {
            return true
        }
        return activeMindSessionDetail?.activeDraft != nil
    }

    var mindComposerGate: KotoMindComposerGateState {
        KotoMindComposerGateState.evaluate(
            hubConnectionState: store.hubConnectionState,
            sidecarStatus: store.mindSidecar?.status,
            hasUnknownTurn: activeMindUnknownTurn != nil,
            draftText: currentMindDraftText,
            pendingAttachmentCount: currentMindPendingAttachments.count,
            stagedReferenceCount: currentMindStagedReferences.count,
            isSubmitting: isMindSubmitting,
            isUploadingAttachments: isMindUploadingAttachments,
            assistantDisplayName: assistantDisplayName
        )
    }

    var mindMentionCandidates: [KotoMindMentionCandidate] {
        guard let query = mindMentionQuery else { return [] }
        let stagedURIs = Set(currentMindStagedReferences.map(\.uri))
        return KotoMindMentionAutocompleteEngine.candidates(
            query: query.query,
            machines: store.machines,
            projects: store.projects,
            sessions: store.sessions,
            tasks: store.kanbanTasks,
            excludingURIs: stagedURIs,
            limit: 12
        )
    }

    var kanbanBoardPresentation: KotoKanbanBoardPresentation {
        KotoKanbanBoardPresentation.build(
            tasks: store.kanbanTasks,
            includeDone: kanbanIncludeDone,
            searchQuery: kanbanSearchQuery
        )
    }

    var machinePostureItems: [KotoMindMachinePostureItem] {
        var pendingByMachine: [String: Int] = [:]
        for proposal in store.pendingDispatchProposals {
            pendingByMachine[proposal.targetMachineId, default: 0] += 1
        }
        return KotoMindMachinePosturePresentation.build(
            machines: store.machines,
            projects: store.projects,
            sessions: store.sessions,
            localMachineId: store.localMachineId ?? store.machine?.machineId,
            isLocalConnected: store.connectionState.isConnected,
            isHubConnected: store.isHubConnected,
            globalPanicActive: store.isGlobalPanicActive,
            machinePanicsById: store.machinePanicsById,
            pendingDispatchProposalsByMachineId: pendingByMachine
        )
    }

    var focusedKanbanTask: KotoKanbanTask? {
        guard let focusedKanbanTaskId else { return nil }
        return store.kanbanTasksById[focusedKanbanTaskId]
    }

    var editingKanbanTask: KotoKanbanTask? {
        guard let editingKanbanTaskId else { return nil }
        return store.kanbanTasksById[editingKanbanTaskId]
    }

    var schedulingKanbanTask: KotoKanbanTask? {
        guard let schedulingKanbanTaskId else { return nil }
        return store.kanbanTasksById[schedulingKanbanTaskId]
    }

    // MARK: - Navigation & Drawer Controls

    func selectMindView(openDrawerTab: KotoMindDrawerTab? = nil) {
        isMindViewActive = true
        isKanbanFullscreen = false
        mindInlineErrorMessage = nil

        if let openDrawerTab {
            selectedMindDrawerTab = openDrawerTab
            isMindDrawerOpen = true
        }

        if selectedMindSessionId == nil || store.mindSessionsById[selectedMindSessionId ?? ""] == nil {
            selectedMindSessionId = store.mindSessions.first?.sessionId
        }

        if store.isHubConnected {
            Task { @MainActor [weak self] in
                await Task.yield()
                self?.refreshMindWorkbenchState()
            }
        }
    }

    func toggleMindDrawer(tab: KotoMindDrawerTab? = nil) {
        if let tab {
            if isMindDrawerOpen && selectedMindDrawerTab == tab {
                isMindDrawerOpen = false
            } else {
                selectedMindDrawerTab = tab
                isMindDrawerOpen = true
                handleMindDrawerOpened(tab: tab)
            }
            return
        }
        isMindDrawerOpen.toggle()
        if isMindDrawerOpen {
            handleMindDrawerOpened(tab: selectedMindDrawerTab)
        }
    }

    func selectMindDrawerTab(_ tab: KotoMindDrawerTab) {
        selectedMindDrawerTab = tab
        if !isMindDrawerOpen {
            isMindDrawerOpen = true
        }
        handleMindDrawerOpened(tab: tab)
    }

    private func handleMindDrawerOpened(tab: KotoMindDrawerTab) {
        guard store.isHubConnected else { return }
        switch tab {
        case .overview:
            loadMindSettings(forceSyncDraft: !hasLoadedMindSettingsDraft)
        case .machines:
            break
        case .kanban:
            refreshKanbanBoard()
        }
    }

    func expandKanbanFullscreen() {
        isMindViewActive = true
        isKanbanFullscreen = true
        if store.isHubConnected {
            refreshKanbanBoard()
        }
    }

    func collapseKanbanFullscreen() {
        isKanbanFullscreen = false
        selectedMindDrawerTab = .kanban
        isMindDrawerOpen = true
    }

    func refreshMindWorkbenchState() {
        guard store.isHubConnected else { return }
        let requestedSessionIdBeforeRefresh = selectedMindSessionId
        mindWorkbenchRefreshTask?.cancel()
        mindWorkbenchRefreshTask = Task { [weak self] in
            guard let self else { return }
            _ = try? await self.store.refreshMindSessions()
            guard !Task.isCancelled else { return }

            if let primary = self.store.mindSessions.first {
                let previousId = self.selectedMindSessionId
                self.selectedMindSessionId = primary.sessionId
                if previousId != primary.sessionId || primary.sessionId == requestedSessionIdBeforeRefresh {
                    self.openMindSessionSerialized(primary.sessionId, closingPreviousId: previousId)
                }
            } else if self.store.isHubConnected {
                // Single-thread PA model: auto-create the primary Mind thread when none exists yet.
                if let created = try? await self.store.createMindSession(), !Task.isCancelled {
                    self.selectedMindSessionId = created.session.sessionId
                    self.openMindSessionSerialized(created.session.sessionId)
                }
            }

            _ = try? await self.store.refreshKanbanBoard(includeDone: true)
            guard !Task.isCancelled else { return }

            _ = try? await self.store.refreshDispatchProposals(limit: 100)
            guard !Task.isCancelled else { return }

            if let result = try? await self.store.fetchMindSettings(includeProviderKeys: true),
               !Task.isCancelled,
               !self.hasLoadedMindSettingsDraft {
                self.applyMindSettingsToDrafts(result.settings)
            }
        }
    }

    func handleHubConnectedForMind() {
        refreshMindWorkbenchState()
    }

    func resetMindLocalStateAfterHubUnpair() {
        mindSessionOpenTask?.cancel()
        mindSessionOpenTask = nil
        mindWorkbenchRefreshTask?.cancel()
        mindWorkbenchRefreshTask = nil
        selectedMindSessionId = nil
        isKanbanFullscreen = false
        focusedKanbanTaskId = nil
        editingKanbanTaskId = nil
        schedulingKanbanTaskId = nil
        pendingMindSessionDeletion = nil
        pendingKanbanTaskDeletion = nil
        mindStagedReferencesByKey.removeAll()
        mindPendingAttachmentsByKey.removeAll()
        mindMentionQuery = nil
        mindInlineErrorMessage = nil
        mindUnknownTurnErrorMessage = nil
        hasLoadedMindSettingsDraft = false
        mindSettingsModelDraft = ""
        mindSettingsProviderDraft = ""
        mindSettingsEffortDraft = ""
        mindSettingsApiKeyDraft = ""
        mindSettingsSoulDraft = ""
        inFlightDispatchProposalIds.removeAll()
        dispatchProposalErrorById.removeAll()
        isConfirmingGlobalPanicTrigger = false
        isConfirmingGlobalPanicClear = false
        globalPanicReasonDraft = ""
        confirmingPanicMachineId = nil
        panicActionErrorMessage = nil
    }

    // MARK: - Mind Session CRUD

    func selectMindSession(_ sessionId: String) {
        let previousId = selectedMindSessionId
        selectedMindSessionId = sessionId
        isMindViewActive = true
        isKanbanFullscreen = false
        mindInlineErrorMessage = nil
        mindUnknownTurnErrorMessage = nil
        mindMentionQuery = nil
        renamingMindSessionId = nil

        openMindSessionSerialized(sessionId, closingPreviousId: previousId)
    }

    private func openMindSessionSerialized(_ sessionId: String, closingPreviousId previousId: String? = nil) {
        mindSessionOpenTask?.cancel()
        mindSessionOpenTask = Task { [weak self] in
            guard let self else { return }
            if let previousId, previousId != sessionId {
                await self.store.closeMindSession(previousId)
            }
            guard !Task.isCancelled, self.selectedMindSessionId == sessionId else { return }
            do {
                _ = try await self.store.openMindSession(sessionId)
                if Task.isCancelled || self.selectedMindSessionId != sessionId {
                    if self.selectedMindSessionId != sessionId {
                        await self.store.closeMindSession(sessionId)
                    }
                    return
                }
            } catch {
                guard !Task.isCancelled, self.selectedMindSessionId == sessionId else { return }
                self.mindInlineErrorMessage = error.localizedDescription
            }
        }
    }

    func createNewMindSession(title: String? = nil) {
        guard store.isHubConnected, !isMutatingMindSession else { return }
        mindInlineErrorMessage = nil
        isMutatingMindSession = true
        let previousId = selectedMindSessionId
        Task {
            defer { isMutatingMindSession = false }
            do {
                let result = try await store.createMindSession(title: title)
                selectedMindSessionId = result.session.sessionId
                isMindViewActive = true
                isKanbanFullscreen = false
                openMindSessionSerialized(result.session.sessionId, closingPreviousId: previousId)
                showMindFeedback("已新建会话")
            } catch {
                mindInlineErrorMessage = "新建会话失败：\(error.localizedDescription)"
            }
        }
    }

    func beginRenameMindSession(_ session: KotoMindSession) {
        guard store.isHubConnected else { return }
        renamingMindSessionId = session.sessionId
        mindRenameDraftTitle = session.title
    }

    func cancelRenameMindSession() {
        renamingMindSessionId = nil
        mindRenameDraftTitle = ""
    }

    func commitRenameMindSession(sessionId: String) {
        let trimmed = mindRenameDraftTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard store.isHubConnected, !trimmed.isEmpty, !isMutatingMindSession else {
            cancelRenameMindSession()
            return
        }
        isMutatingMindSession = true
        renamingMindSessionId = nil
        Task {
            defer { isMutatingMindSession = false }
            do {
                _ = try await store.renameMindSession(sessionId: sessionId, title: trimmed)
                showMindFeedback("已重命名会话")
            } catch {
                mindInlineErrorMessage = "重命名失败：\(error.localizedDescription)"
            }
        }
    }

    func requestDeleteMindSession(_ session: KotoMindSession) {
        guard store.isHubConnected else { return }
        pendingMindSessionDeletion = session
    }

    func confirmDeleteMindSession() {
        guard let target = pendingMindSessionDeletion, !isMutatingMindSession else { return }
        isMutatingMindSession = true
        Task {
            defer {
                isMutatingMindSession = false
                pendingMindSessionDeletion = nil
            }
            do {
                _ = try await store.deleteMindSession(sessionId: target.sessionId)
                mindStagedReferencesByKey.removeValue(forKey: "mind:\(target.sessionId)")
                mindPendingAttachmentsByKey.removeValue(forKey: "mind:\(target.sessionId)")
                if selectedMindSessionId == target.sessionId {
                    if let next = store.mindSessions.first {
                        selectMindSession(next.sessionId)
                    } else {
                        selectedMindSessionId = nil
                    }
                }
                showMindFeedback("已删除「\(target.title)」")
            } catch {
                mindInlineErrorMessage = "删除会话失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Mind Prompt Send, Interrupt, Retry & prompt.resolve_unknown

    func submitMindComposer() {
        let gate = mindComposerGate
        guard gate.canSend else { return }

        let existingSessionId = activeMindSessionId
        let draftKey = activeMindDraftKey
        let stagedRefs = mindStagedReferencesByKey[draftKey] ?? []
        let stagedAttachments = mindPendingAttachmentsByKey[draftKey] ?? []
        let rawDraft = currentMindDraftText

        guard let outboundText = KotoMindComposerGateState.resolvedOutboundText(
            draftText: rawDraft,
            attachmentCount: stagedAttachments.count,
            referenceCount: stagedRefs.count
        ) else { return }

        mindInlineErrorMessage = nil
        mindMentionQuery = nil
        isMindSubmitting = true

        let attachmentIds = stagedAttachments.isEmpty ? nil : stagedAttachments.map(\.attachmentId)
        let explicitRefs = stagedRefs.isEmpty ? nil : stagedRefs
        let clientActionId = UUID().uuidString

        // Clear staged items immediately; restore on failure to the active draft key
        mindStagedReferencesByKey[draftKey] = []
        mindPendingAttachmentsByKey[draftKey] = []
        if existingSessionId == nil {
            store.setComposerDraft("", for: draftKey)
        }

        Task {
            defer { isMindSubmitting = false }
            var createdSessionId: String?
            var targetSessionId: String? = existingSessionId
            do {
                let resolvedSessionId: String
                if let existingSessionId {
                    resolvedSessionId = existingSessionId
                } else {
                    let created = try await store.createMindSession()
                    resolvedSessionId = created.session.sessionId
                    createdSessionId = resolvedSessionId
                    targetSessionId = resolvedSessionId
                    selectedMindSessionId = resolvedSessionId
                    mindSessionOpenTask?.cancel()
                    _ = try? await store.openMindSession(resolvedSessionId)
                }

                _ = try await store.sendMindMessage(
                    sessionId: resolvedSessionId,
                    text: outboundText,
                    attachmentIds: attachmentIds,
                    references: explicitRefs,
                    clientActionId: clientActionId,
                    clearDraft: true
                )
            } catch {
                let recoveryDraftKey = createdSessionId.map { "mind:\($0)" } ?? draftKey
                let failedBubbleCapturedText: Bool
                if let resolvedId = targetSessionId {
                    let entries = store.mindSessionDetailsById[resolvedId]?.transcript ?? []
                    failedBubbleCapturedText = entries.contains { entry in
                        if case .userMessage(_, _, _, let actionId, let deliveryState) = entry.kind,
                           actionId == clientActionId,
                           case .failed = deliveryState {
                            return true
                        }
                        return false
                    }
                } else {
                    failedBubbleCapturedText = false
                }

                if !failedBubbleCapturedText {
                    if store.composerDraft(for: recoveryDraftKey).isEmpty && !rawDraft.isEmpty {
                        store.setComposerDraft(rawDraft, for: recoveryDraftKey)
                    }
                    if (mindStagedReferencesByKey[recoveryDraftKey] ?? []).isEmpty && !stagedRefs.isEmpty {
                        mindStagedReferencesByKey[recoveryDraftKey] = stagedRefs
                    }
                }
                if (mindPendingAttachmentsByKey[recoveryDraftKey] ?? []).isEmpty && !stagedAttachments.isEmpty {
                    mindPendingAttachmentsByKey[recoveryDraftKey] = stagedAttachments
                }
                mindInlineErrorMessage = "发送消息失败：\(error.localizedDescription)"
            }
        }
    }

    func interruptActiveMindTurn() {
        guard let sessionId = activeMindSessionId, store.isHubConnected else { return }
        mindInlineErrorMessage = nil
        Task {
            do {
                _ = try await store.interruptMindSession(sessionId: sessionId)
                showMindFeedback("已请求中断当前回合")
            } catch {
                mindInlineErrorMessage = "中断失败：\(error.localizedDescription)"
            }
        }
    }

    func retryFailedMindUserMessage(entryId: String, text: String, references: [KotoMindContextReferenceInput]) {
        guard let sessionId = activeMindSessionId,
              store.isHubConnected,
              !retryingMindEntryIds.contains(entryId) else { return }
        retryingMindEntryIds.insert(entryId)
        mindInlineErrorMessage = nil
        Task {
            defer { retryingMindEntryIds.remove(entryId) }
            do {
                _ = try await store.sendMindMessage(
                    sessionId: sessionId,
                    text: text,
                    references: references.isEmpty ? nil : references,
                    clearDraft: false
                )
            } catch {
                mindInlineErrorMessage = "重试发送失败：\(error.localizedDescription)"
            }
        }
    }

    /// Explicitly resolves a crashed `unknown_outcome` Mind turn (`prompt.resolve_unknown`),
    /// obeying ADR-0003 (never silently replaying unconfirmed turns).
    func confirmResolveUnknownMindTurn() {
        guard let unknown = activeMindUnknownTurn,
              store.isHubConnected,
              !isResolvingUnknownMindTurn else { return }
        isResolvingUnknownMindTurn = true
        mindUnknownTurnErrorMessage = nil
        Task {
            defer { isResolvingUnknownMindTurn = false }
            do {
                let result = try await store.resolveUnknownMindPrompt(
                    sessionId: unknown.sessionId,
                    admissionId: unknown.admissionId,
                    executionGeneration: unknown.executionGeneration
                )
                if result.status == .unknownOutcome {
                    mindUnknownTurnErrorMessage = "\(assistantDisplayName)服务仍在恢复中，请稍后重试确认。"
                } else {
                    if selectedMindSessionId == unknown.sessionId {
                        openMindSessionSerialized(unknown.sessionId)
                    }
                    showMindFeedback("已确认恢复回合状态")
                }
            } catch {
                mindUnknownTurnErrorMessage = "恢复确认失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - @koto:// Autocomplete, Staged References & Session-Level Pin Focus

    func handleMindDraftChange(_ newValue: String, cursorUTF16Offset: Int?) {
        let previous = currentMindDraftText
        let addedUTF8 = newValue.utf8.count - previous.utf8.count
        if addedUTF8 > KotoAttachmentLimits.pasteTextThresholdBytes {
            let pastedText: String
            if let pbStr = NSPasteboard.general.string(forType: .string),
               KotoAttachmentComposerPolicy.shouldConvertPastedTextToAttachment(pbStr) {
                pastedText = pbStr
            } else {
                pastedText = newValue
            }
            validateAndUploadMindAttachment(
                data: Data(pastedText.utf8),
                filename: KotoAttachmentComposerPolicy.makePastedTextFilename(),
                mimeType: "text/plain",
                source: .pasteText
            )
            return
        }

        currentMindDraftText = newValue
        updateMindMentionAutocomplete(text: newValue, cursorUTF16Offset: cursorUTF16Offset)
    }

    func updateMindMentionAutocomplete(text: String, cursorUTF16Offset: Int?) {
        guard let detected = KotoMindMentionAutocompleteEngine.detectActiveMention(
            in: text,
            cursorUTF16Offset: cursorUTF16Offset
        ) else {
            mindMentionQuery = nil
            mindMentionDismissedToken = nil
            mindMentionSelectedIndex = 0
            return
        }
        let rawToken = String(text[detected.tokenRange])
        if mindMentionDismissedToken == rawToken {
            mindMentionQuery = nil
            return
        }
        mindMentionDismissedToken = nil
        if mindMentionQuery?.query != detected.query {
            mindMentionSelectedIndex = 0
        }
        mindMentionQuery = detected
    }

    func dismissMindMentionAutocomplete() {
        if let query = mindMentionQuery {
            let text = currentMindDraftText
            if query.tokenRange.lowerBound >= text.startIndex, query.tokenRange.upperBound <= text.endIndex {
                mindMentionDismissedToken = String(text[query.tokenRange])
            }
        }
        mindMentionQuery = nil
        mindMentionSelectedIndex = 0
    }

    func moveMindMentionSelection(delta: Int) {
        let count = mindMentionCandidates.count
        guard count > 0 else {
            mindMentionSelectedIndex = 0
            return
        }
        let next = (mindMentionSelectedIndex + delta) % count
        mindMentionSelectedIndex = next < 0 ? (next + count) : next
    }

    func acceptSelectedMindMentionCandidate() -> Bool {
        let candidates = mindMentionCandidates
        guard !candidates.isEmpty else { return false }
        let idx = min(max(0, mindMentionSelectedIndex), candidates.count - 1)
        selectMindMentionCandidate(candidates[idx])
        return true
    }

    func selectMindMentionCandidate(_ candidate: KotoMindMentionCandidate) {
        let key = activeMindDraftKey
        if let query = mindMentionQuery {
            currentMindDraftText = KotoMindMentionAutocompleteEngine.stripMentionToken(
                from: currentMindDraftText,
                mention: query
            )
        }
        mindMentionQuery = nil
        mindMentionSelectedIndex = 0

        stageMindReference(uri: candidate.uri, label: candidate.title, draftKey: key)
    }

    func stageMindReference(uri: String, label: String?, draftKey: String? = nil) {
        let key = draftKey ?? activeMindDraftKey
        let canonical = KotoURIParser.canonicalizeContextReferenceURI(uri) ?? uri
        var list = mindStagedReferencesByKey[key] ?? []
        if list.contains(where: { $0.uri == canonical }) {
            return
        }
        guard list.count < KotoMindReferenceParser.maxReferencesPerMessage else {
            mindInlineErrorMessage = "单条消息最多引用 \(KotoMindReferenceParser.maxReferencesPerMessage) 个上下文对象"
            return
        }
        list.append(KotoMindContextReferenceInput(uri: canonical, label: label))
        mindStagedReferencesByKey[key] = list
    }

    func removeStagedMindReference(uri: String) {
        let key = activeMindDraftKey
        var list = mindStagedReferencesByKey[key] ?? []
        list.removeAll { $0.uri == uri }
        mindStagedReferencesByKey[key] = list
    }

    func addMindSessionPin(uri: String, label: String?) {
        guard store.isHubConnected else {
            mindInlineErrorMessage = "Hub 未连接，无法固定会话聚焦上下文"
            return
        }
        let canonical = KotoURIParser.canonicalizeContextReferenceURI(uri) ?? uri
        guard !inFlightMindPinURIs.contains(canonical) else { return }
        if activeMindPinnedFocus.contains(where: { $0.uri == canonical }) {
            return
        }
        if activeMindPinnedFocus.count >= KotoMindReferenceParser.maxPinsPerSession {
            mindInlineErrorMessage = "单条会话最多固定 \(KotoMindReferenceParser.maxPinsPerSession) 个聚焦上下文"
            return
        }

        inFlightMindPinURIs.insert(canonical)
        mindInlineErrorMessage = nil
        Task {
            defer { inFlightMindPinURIs.remove(canonical) }
            do {
                let targetSessionId: String
                if let existingId = activeMindSessionId {
                    targetSessionId = existingId
                    _ = try await store.addMindSessionPin(
                        sessionId: targetSessionId,
                        uri: canonical,
                        label: label
                    )
                } else {
                    let created = try await store.createMindSession(
                        pinnedFocus: [KotoMindContextReferenceInput(uri: canonical, label: label)]
                    )
                    targetSessionId = created.session.sessionId
                    selectedMindSessionId = targetSessionId
                    openMindSessionSerialized(targetSessionId)
                }
                showMindFeedback("已固定上下文到当前会话")
            } catch {
                mindInlineErrorMessage = "固定聚焦上下文失败：\(error.localizedDescription)"
            }
        }
    }

    func removeMindSessionPin(uri: String) {
        guard let sessionId = activeMindSessionId, store.isHubConnected else { return }
        let canonical = KotoURIParser.canonicalizeContextReferenceURI(uri) ?? uri
        guard !inFlightMindPinURIs.contains(canonical) else { return }
        inFlightMindPinURIs.insert(canonical)
        mindInlineErrorMessage = nil
        Task {
            defer { inFlightMindPinURIs.remove(canonical) }
            do {
                _ = try await store.removeMindSessionPin(sessionId: sessionId, uri: canonical)
            } catch {
                mindInlineErrorMessage = "移除聚焦上下文失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Cross-Machine koto:// Deep Link & Reference Chip Navigation

    /// Handles incoming OS-level `koto://` URLs (`koto://enroll?...`, `koto://machine/...`, `koto://kanban/...`).
    func handleIncomingURL(_ url: URL) {
        let raw = url.absoluteString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return }

        if url.scheme?.lowercased() == "koto", url.host?.lowercased() == "enroll" {
            do {
                let enroll = try KotoEnrollURI.parseClient(raw)
                hubPairingMode = .uri
                hubEnrollURIInput = enroll.formattedString
                openSettings(tab: .hub)
            } catch {
                showGlobalFeedback("无法解析配对链接：\(error.localizedDescription)", isError: true)
            }
            return
        }

        navigateToContextReference(uri: raw)
    }

    func navigateToContextReference(uri: String) {
        guard let target = KotoMindReferenceParser.parse(uri: uri) else {
            let message = "无法解析引用地址：\(uri)"
            if isMindViewActive {
                mindInlineErrorMessage = message
            }
            showGlobalFeedback(message, isError: true)
            return
        }

        switch target {
        case .codingSession(_, _, let sessionId):
            if store.sessionsById[sessionId] != nil {
                selectSession(sessionId)
            } else {
                let message = "未在当前目录中找到该会话（\(sessionId)），请尝试刷新同步"
                if isMindViewActive {
                    mindInlineErrorMessage = message
                }
                showGlobalFeedback(message, isError: true)
            }

        case .kanbanTask(let taskId):
            focusedKanbanTaskId = taskId
            isMindViewActive = true
            if !isKanbanFullscreen {
                selectedMindDrawerTab = .kanban
                isMindDrawerOpen = true
            }
            if store.kanbanTasksById[taskId] == nil && store.isHubConnected {
                Task {
                    if let fetched = try? await store.getKanbanTask(taskId: taskId) {
                        focusedKanbanTaskId = fetched.taskId
                        editingKanbanTaskId = fetched.taskId
                    } else {
                        let message = "未找到任务（\(taskId)）"
                        mindInlineErrorMessage = message
                        showGlobalFeedback(message, isError: true)
                    }
                }
            } else {
                editingKanbanTaskId = taskId
            }

        case .machine(let machineId):
            highlightedMachineIdInDrawer = machineId
            isMindViewActive = true
            isKanbanFullscreen = false
            selectedMindDrawerTab = .machines
            isMindDrawerOpen = true

        case .project(_, let projectId):
            if store.projectsById[projectId] != nil {
                isMindViewActive = false
                isKanbanFullscreen = false
                beginNewSession()
                selectDraftProject(projectId)
            } else {
                let message = "未在当前目录中找到该项目（\(projectId)）"
                if isMindViewActive {
                    mindInlineErrorMessage = message
                }
                showGlobalFeedback(message, isError: true)
            }
        }
    }

    func resolveReferenceChip(
        uri: String,
        label: String? = nil,
        resolved: KotoMindResolvedReference? = nil
    ) -> KotoMindReferenceChipPresentation {
        KotoMindReferenceParser.resolveChipPresentation(
            uri: uri,
            explicitLabel: label,
            resolved: resolved,
            machinesById: store.machinesById,
            projectsById: store.projectsById,
            sessionsById: store.sessionsById,
            tasksById: store.kanbanTasksById
        )
    }

    // MARK: - Mind Hub Attachments (KotoAttachmentTarget.mindSession, <= 10 MiB)

    func chooseMindAttachmentsFromPanel() {
        guard store.isHubConnected else {
            mindInlineErrorMessage = "Hub 未连接，暂不可上传附件"
            return
        }
        let remaining = KotoAttachmentLimits.maxPerMessage - currentMindPendingAttachments.count
        guard remaining > 0 else {
            mindInlineErrorMessage = "单条消息最多附加 \(KotoAttachmentLimits.maxPerMessage) 个附件"
            return
        }

        let panel = NSOpenPanel()
        panel.title = "选择要上传到 Hub 的附件"
        panel.message = "单个文件不超过 10 MiB，单条消息最多 5 个附件"
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true

        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }
        addMindAttachmentFiles(urls: panel.urls)
    }

    func addMindAttachmentFiles(urls: [URL]) {
        guard store.isHubConnected else {
            mindInlineErrorMessage = "Hub 未连接，暂不可上传附件"
            return
        }
        mindInlineErrorMessage = nil
        let targetKey = activeMindDraftKey
        var projectedCount = (mindPendingAttachmentsByKey[targetKey] ?? []).count
        var batchErrors: [String] = []

        for url in urls {
            if projectedCount >= KotoAttachmentLimits.maxPerMessage {
                batchErrors.append("单条消息最多附加 \(KotoAttachmentLimits.maxPerMessage) 个附件，已忽略超出文件")
                break
            }
            do {
                let data = try Data(contentsOf: url)
                if let err = KotoAttachmentComposerPolicy.validateAddition(
                    currentCount: projectedCount,
                    byteSize: data.count
                ) {
                    batchErrors.append("\(url.lastPathComponent)：\(err)")
                    continue
                }
                let mimeType = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                projectedCount += 1
                uploadMindAttachment(
                    data: data,
                    filename: url.lastPathComponent,
                    mimeType: mimeType,
                    source: .upload,
                    draftKey: targetKey
                )
            } catch {
                batchErrors.append("无法读取文件 \(url.lastPathComponent)：\(error.localizedDescription)")
            }
        }

        if !batchErrors.isEmpty {
            mindInlineErrorMessage = batchErrors.joined(separator: "；")
        }
    }

    @discardableResult
    func handleMindPasteFromClipboard() -> Bool {
        let pb = NSPasteboard.general
        if let image = NSImage(pasteboard: pb),
           let tiff = image.tiffRepresentation,
           let rep = NSBitmapImageRep(data: tiff),
           let pngData = rep.representation(using: .png, properties: [:]) {
            validateAndUploadMindAttachment(
                data: pngData,
                filename: KotoAttachmentComposerPolicy.makePastedImageFilename(),
                mimeType: "image/png",
                source: .pasteImage
            )
            return true
        }
        if let text = pb.string(forType: .string),
           KotoAttachmentComposerPolicy.shouldConvertPastedTextToAttachment(text) {
            validateAndUploadMindAttachment(
                data: Data(text.utf8),
                filename: KotoAttachmentComposerPolicy.makePastedTextFilename(),
                mimeType: "text/plain",
                source: .pasteText
            )
            return true
        }
        return false
    }

    func removePendingMindAttachment(_ attachmentId: String) {
        let key = activeMindDraftKey
        var list = mindPendingAttachmentsByKey[key] ?? []
        list.removeAll { $0.attachmentId == attachmentId }
        mindPendingAttachmentsByKey[key] = list
    }

    private func validateAndUploadMindAttachment(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource
    ) {
        guard store.isHubConnected else {
            mindInlineErrorMessage = "Hub 未连接，暂不可上传附件"
            return
        }
        let key = activeMindDraftKey
        let count = (mindPendingAttachmentsByKey[key] ?? []).count
        if let err = KotoAttachmentComposerPolicy.validateAddition(currentCount: count, byteSize: data.count) {
            mindInlineErrorMessage = err
            return
        }
        uploadMindAttachment(data: data, filename: filename, mimeType: mimeType, source: source, draftKey: key)
    }

    private func uploadMindAttachment(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource,
        draftKey: String
    ) {
        mindPendingUploadCount += 1
        Task {
            defer { mindPendingUploadCount = max(0, mindPendingUploadCount - 1) }
            do {
                let metadata = try await store.uploadAttachment(
                    data: data,
                    filename: filename,
                    mimeType: mimeType,
                    source: source,
                    target: .mindSession
                )
                attachmentDataCacheById[metadata.attachmentId] = data
                var list = mindPendingAttachmentsByKey[draftKey] ?? []
                if list.count < KotoAttachmentLimits.maxPerMessage {
                    list.append(metadata)
                    mindPendingAttachmentsByKey[draftKey] = list
                }
            } catch {
                mindInlineErrorMessage = "上传 Hub 附件 \(filename) 失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Mind Settings (Model, Provider, API Key, SOUL.md -> /data/hermes/)

    func loadMindSettings(forceSyncDraft: Bool = true) {
        guard store.isHubConnected, !isLoadingMindSettings else {
            if let cached = store.mindSettings, !hasLoadedMindSettingsDraft {
                applyMindSettingsToDrafts(cached)
            }
            return
        }
        isLoadingMindSettings = true
        mindSettingsErrorMessage = nil
        Task {
            defer { isLoadingMindSettings = false }
            do {
                let result = try await store.fetchMindSettings(includeProviderKeys: true)
                if forceSyncDraft || !hasLoadedMindSettingsDraft {
                    applyMindSettingsToDrafts(result.settings)
                }
            } catch {
                mindSettingsErrorMessage = "加载\(assistantDisplayName)配置失败：\(error.localizedDescription)"
            }
        }
    }

    func applyMindSettingsToDrafts(_ settings: KotoMindSettings) {
        mindSettingsDisplayNameDraft = settings.displayName ?? ""
        mindSettingsModelDraft = settings.model
        mindSettingsProviderDraft = settings.provider
        mindSettingsEffortDraft = settings.reasoningEffort ?? ""
        mindSettingsApiKeyDraft = ""
        mindSettingsSoulDraft = settings.soulMarkdown
        hasLoadedMindSettingsDraft = true
    }

    var hasUnsavedMindSettingsChanges: Bool {
        KotoMindSettingsPresentation.buildUpdateParams(
            current: store.mindSettings,
            displayName: mindSettingsDisplayNameDraft,
            model: mindSettingsModelDraft,
            provider: mindSettingsProviderDraft,
            reasoningEffort: mindSettingsEffortDraft,
            newApiKeyDraft: mindSettingsApiKeyDraft,
            shouldClearApiKey: false,
            soulMarkdown: mindSettingsSoulDraft
        ) != nil
    }

    var hasUnsavedAssistantDisplayNameChange: Bool {
        let draft = mindSettingsDisplayNameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let current = store.mindSettings?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return draft != current
    }

    func saveAssistantDisplayName() {
        guard store.isHubConnected, !isSavingMindSettings else { return }
        let trimmed = mindSettingsDisplayNameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let current = store.mindSettings?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard trimmed != current else {
            mindSettingsFeedbackMessage = "名称未发生变化"
            return
        }

        isSavingMindSettings = true
        mindSettingsErrorMessage = nil
        mindSettingsFeedbackMessage = nil
        Task {
            defer { isSavingMindSettings = false }
            do {
                let params = KotoMindSettingsUpdateParams(displayName: trimmed)
                let updated = try await store.updateMindSettings(params)
                applyMindSettingsToDrafts(updated)
                mindSettingsFeedbackMessage = "名称已保存"
                showMindFeedback("已更新\(assistantDisplayName)名称")
            } catch {
                mindSettingsErrorMessage = userFacingMindErrorMessage(action: "保存名称", error: error)
            }
        }
    }

    func saveMindSettings() {
        guard store.isHubConnected, !isSavingMindSettings else { return }
        guard let params = KotoMindSettingsPresentation.buildUpdateParams(
            current: store.mindSettings,
            displayName: mindSettingsDisplayNameDraft,
            model: mindSettingsModelDraft,
            provider: mindSettingsProviderDraft,
            reasoningEffort: mindSettingsEffortDraft,
            newApiKeyDraft: mindSettingsApiKeyDraft,
            shouldClearApiKey: false,
            soulMarkdown: mindSettingsSoulDraft
        ) else {
            mindSettingsFeedbackMessage = "配置未发生变化"
            return
        }

        isSavingMindSettings = true
        mindSettingsErrorMessage = nil
        mindSettingsFeedbackMessage = nil
        Task {
            defer { isSavingMindSettings = false }
            do {
                let updated = try await store.updateMindSettings(params)
                applyMindSettingsToDrafts(updated)
                mindSettingsFeedbackMessage = "配置已保存"
            } catch {
                mindSettingsErrorMessage = "保存\(assistantDisplayName)配置失败：\(error.localizedDescription)"
            }
        }
    }

    func clearMindApiKey() {
        guard store.isHubConnected, !isSavingMindSettings else { return }
        guard let params = KotoMindSettingsPresentation.buildUpdateParams(
            current: store.mindSettings,
            model: mindSettingsModelDraft,
            provider: mindSettingsProviderDraft,
            reasoningEffort: mindSettingsEffortDraft,
            newApiKeyDraft: "",
            shouldClearApiKey: true,
            soulMarkdown: mindSettingsSoulDraft
        ) else { return }

        isSavingMindSettings = true
        mindSettingsErrorMessage = nil
        mindSettingsFeedbackMessage = nil
        Task {
            defer { isSavingMindSettings = false }
            do {
                let updated = try await store.updateMindSettings(params)
                applyMindSettingsToDrafts(updated)
                mindSettingsFeedbackMessage = "已清除当前 API Key"
            } catch {
                mindSettingsErrorMessage = "清除 API Key 失败：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Task Kanban Board CRUD & Open Mind Session

    func refreshKanbanBoard() {
        guard store.isHubConnected else { return }
        kanbanErrorMessage = nil
        Task {
            do {
                _ = try await store.refreshKanbanBoard(includeDone: true)
            } catch {
                kanbanErrorMessage = "刷新任务看板失败：\(error.localizedDescription)"
            }
        }
    }

    func createKanbanTask(
        title: String,
        description: String,
        status: KotoKanbanTaskStatus,
        priority: KotoKanbanTaskPriority,
        labels: [String]
    ) async -> Bool {
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard store.isHubConnected, !trimmedTitle.isEmpty, !isMutatingKanbanTask else { return false }
        isMutatingKanbanTask = true
        kanbanErrorMessage = nil
        defer { isMutatingKanbanTask = false }
        do {
            let trimmedDesc = description.trimmingCharacters(in: .whitespacesAndNewlines)
            let created = try await store.createKanbanTask(
                title: trimmedTitle,
                description: trimmedDesc.isEmpty ? nil : trimmedDesc,
                status: status,
                priority: priority,
                labels: labels.isEmpty ? nil : labels
            )
            focusedKanbanTaskId = created.taskId
            showMindFeedback("已创建任务：\(created.title)")
            return true
        } catch {
            kanbanErrorMessage = "创建任务失败：\(error.localizedDescription)"
            return false
        }
    }

    func updateKanbanTaskDetails(
        taskId: String,
        title: String,
        description: String,
        status: KotoKanbanTaskStatus,
        priority: KotoKanbanTaskPriority,
        labels: [String]
    ) async -> Bool {
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard store.isHubConnected, !trimmedTitle.isEmpty, !inFlightKanbanTaskIds.contains(taskId) else { return false }
        inFlightKanbanTaskIds.insert(taskId)
        kanbanErrorMessage = nil
        defer { inFlightKanbanTaskIds.remove(taskId) }
        do {
            _ = try await store.updateKanbanTask(
                taskId: taskId,
                title: trimmedTitle,
                description: description.trimmingCharacters(in: .whitespacesAndNewlines),
                status: status,
                priority: priority,
                labels: labels
            )
            showMindFeedback("已更新任务")
            return true
        } catch {
            kanbanErrorMessage = "更新任务失败：\(error.localizedDescription)"
            return false
        }
    }

    func transitionKanbanTask(_ taskId: String, to status: KotoKanbanTaskStatus) {
        guard store.isHubConnected, !inFlightKanbanTaskIds.contains(taskId) else { return }
        inFlightKanbanTaskIds.insert(taskId)
        kanbanErrorMessage = nil
        Task {
            defer { inFlightKanbanTaskIds.remove(taskId) }
            do {
                _ = try await store.transitionKanbanTask(taskId: taskId, status: status)
                showMindFeedback("任务已移至「\(KotoKanbanTaskStatusPresentation.label(for: status))」")
            } catch {
                kanbanErrorMessage = "更新任务状态失败：\(error.localizedDescription)"
            }
        }
    }

    func scheduleKanbanTask(taskId: String, until: Date, reason: String?) async -> Bool {
        guard store.isHubConnected, !inFlightKanbanTaskIds.contains(taskId) else { return false }
        inFlightKanbanTaskIds.insert(taskId)
        kanbanErrorMessage = nil
        defer { inFlightKanbanTaskIds.remove(taskId) }
        let isoUntil = KotoKanbanTaskStatusPresentation.formatISO8601Until(until)
        let trimmedReason = reason?.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            _ = try await store.scheduleKanbanTask(
                taskId: taskId,
                until: isoUntil,
                reason: trimmedReason?.isEmpty == true ? nil : trimmedReason
            )
            showMindFeedback("已定时挂起任务")
            return true
        } catch {
            kanbanErrorMessage = "定时挂起任务失败：\(error.localizedDescription)"
            return false
        }
    }

    func clearKanbanTaskSchedule(taskId: String) {
        guard store.isHubConnected, !inFlightKanbanTaskIds.contains(taskId) else { return }
        inFlightKanbanTaskIds.insert(taskId)
        kanbanErrorMessage = nil
        Task {
            defer { inFlightKanbanTaskIds.remove(taskId) }
            do {
                _ = try await store.updateKanbanTask(
                    taskId: taskId,
                    status: .todo,
                    clearSchedule: true
                )
                showMindFeedback("已取消定时挂起")
            } catch {
                kanbanErrorMessage = "取消定时挂起失败：\(error.localizedDescription)"
            }
        }
    }

    func addKanbanTaskComment(taskId: String, body: String) async -> Bool {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard store.isHubConnected, !trimmed.isEmpty, !inFlightKanbanTaskIds.contains(taskId) else { return false }
        inFlightKanbanTaskIds.insert(taskId)
        kanbanErrorMessage = nil
        defer { inFlightKanbanTaskIds.remove(taskId) }
        do {
            _ = try await store.addKanbanTaskComment(taskId: taskId, body: trimmed)
            return true
        } catch {
            kanbanErrorMessage = "添加评论失败：\(error.localizedDescription)"
            return false
        }
    }

    func confirmDeleteKanbanTask() {
        guard let target = pendingKanbanTaskDeletion,
              store.isHubConnected,
              !inFlightKanbanTaskIds.contains(target.taskId) else { return }
        inFlightKanbanTaskIds.insert(target.taskId)
        kanbanErrorMessage = nil
        Task {
            defer {
                inFlightKanbanTaskIds.remove(target.taskId)
                pendingKanbanTaskDeletion = nil
            }
            do {
                _ = try await store.deleteKanbanTask(taskId: target.taskId)
                if focusedKanbanTaskId == target.taskId {
                    focusedKanbanTaskId = nil
                }
                if editingKanbanTaskId == target.taskId {
                    editingKanbanTaskId = nil
                }
                showMindFeedback("已删除任务「\(target.title)」")
            } catch {
                kanbanErrorMessage = "删除任务失败：\(error.localizedDescription)"
            }
        }
    }

    /// One-click transition from a Task into the single primary Mind thread with attached `koto://kanban/<taskId>` reference.
    func openMindSessionForKanbanTask(_ task: KotoKanbanTask) {
        guard store.isHubConnected, !inFlightKanbanTaskIds.contains(task.taskId) else { return }
        inFlightKanbanTaskIds.insert(task.taskId)
        kanbanErrorMessage = nil
        mindInlineErrorMessage = nil
        Task {
            defer { inFlightKanbanTaskIds.remove(task.taskId) }
            do {
                let targetSessionId: String
                if let existingPrimary = primaryMindSession ?? activeMindSession {
                    targetSessionId = existingPrimary.sessionId
                } else {
                    let created = try await store.createMindSession()
                    targetSessionId = created.session.sessionId
                }

                editingKanbanTaskId = nil
                isKanbanFullscreen = false
                isMindViewActive = true

                let previousId = selectedMindSessionId
                selectedMindSessionId = targetSessionId
                openMindSessionSerialized(targetSessionId, closingPreviousId: previousId)

                let taskURI = KotoURIFormatter.kanban(taskId: task.taskId)
                let alreadyPinned = activeMindPinnedFocus.contains(where: { $0.uri == taskURI })
                if !alreadyPinned {
                    stageMindReference(
                        uri: taskURI,
                        label: task.title,
                        draftKey: "mind:\(targetSessionId)"
                    )
                }
                showMindFeedback("已将任务附加到\(assistantDisplayName)会话")
            } catch {
                kanbanErrorMessage = userFacingMindErrorMessage(action: "转入\(assistantDisplayName)会话", error: error)
            }
        }
    }

    private func userFacingMindErrorMessage(action: String, error: Error) -> String {
        if let coreError = error as? KotoCoreError {
            switch coreError {
            case .readOnlyDisconnected:
                return "\(action)失败：当前未连接，请检查网络或 Hub 连接"
            case .hubUnauthorized:
                return "\(action)失败：Hub 认证已失效，请重新配对"
            case .hubNotConfigured:
                return "\(action)失败：尚未配对 Hub"
            case .protocolIncompatible:
                return "\(action)失败：协议版本不兼容，请更新客户端或服务端"
            case .timeout:
                return "\(action)失败：请求超时，请稍后重试"
            case .transportClosed:
                return "\(action)失败：连接已断开，请稍后重试"
            case .wire(let err):
                let trimmed = err.message.trimmingCharacters(in: .whitespacesAndNewlines)
                let containsCJK = trimmed.unicodeScalars.contains { scalar in
                    (0x4E00...0x9FFF).contains(scalar.value)
                }
                if containsCJK {
                    return "\(action)失败：\(trimmed)"
                }
                return "\(action)失败，请稍后重试"
            default:
                return "\(action)失败，请稍后重试"
            }
        }
        return "\(action)失败，请稍后重试"
    }

    func showMindFeedback(_ message: String) {
        mindTransientFeedback = message
        mindFeedbackDismissTask?.cancel()
        mindFeedbackDismissTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.4))
            guard !Task.isCancelled else { return }
            self?.mindTransientFeedback = nil
        }
    }
}
