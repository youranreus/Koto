import Foundation
import KotoCore
import KotoDesign
import KotoProtocol

extension KotoIOSModel {
    // MARK: - Multi-Machine Sessions List Presentation

    var mainSessions: [KotoCodingSession] { store.sessions.filter { $0.sideChat == nil } }

    var sessionsListPresentation: KotoIOSSessionsListPresentation {
        KotoIOSSessionsListPresentation.build(
            sessions: mainSessions,
            machines: store.machines,
            projectsById: store.projectsById,
            sessionDetailsById: store.sessionDetailsById,
            diffSummariesBySessionId: store.diffSummariesBySessionId,
            remoteIndexedDiffSummariesBySessionId: store.remoteIndexedDiffSummariesBySessionId,
            machinePanicsById: store.machinePanicsById,
            isGlobalPanicActive: store.isGlobalPanicActive,
            isHubConnected: store.isHubConnected,
            selectedMachineId: nil,
            includeLiveSummaries: false
        )
    }

    /// Hydrates bounded diff summaries & recent details for visible active sessions on the `会话` tab
    /// without hammering offline Machines.
    func hydrateVisibleSessionsOverview(force: Bool = false) async {
        guard store.isHubConnected else { return }
        let presentation = sessionsListPresentation
        var visibleSessionIds: [String] = []
        for section in presentation.sections {
            if section.group.isCollapsibleByDefault && !isSettledSectionExpanded {
                continue
            }
            for row in section.rows {
                visibleSessionIds.append(row.session.sessionId)
            }
        }
        await store.hydrateActiveSessionOverviews(
            sessionIds: visibleSessionIds.isEmpty ? nil : visibleSessionIds,
            maxSessions: 12,
            force: force
        )
    }

    func refreshSessionsTab() async {
        await store.refreshDirectoryNow()
        await store.hydratePendingRuntimeRequests()
        await hydrateVisibleSessionsOverview(force: true)
    }

    // MARK: - Active Coding Session Derived State

    var activeCodingSession: KotoCodingSession? {
        guard let activeCodingSessionId else { return nil }
        return store.displaySession(activeCodingSessionId)
    }

    var activeCodingSessionDetail: SessionDetailState? {
        guard let activeCodingSessionId else { return nil }
        return store.sessionDetailsById[activeCodingSessionId]
    }

    var activeCodingProject: KotoProject? {
        guard let projectId = activeCodingSession?.projectId else { return nil }
        return store.projectsById[projectId]
    }

    var activeCodingMachine: KotoMachineState? {
        guard let machineId = activeCodingSession?.machineId else { return nil }
        return store.machinesById[machineId]
    }

    var activeCodingSubtitle: String {
        let projectName = activeCodingProject?.name ?? activeCodingSession?.projectId ?? "项目"
        let machineName = activeCodingMachine?.name ?? activeCodingSession?.machineId ?? "设备"
        return "\(projectName) · \(machineName)"
    }

    var isActiveCodingSessionWritable: Bool {
        guard let sessionId = activeCodingSessionId else { return false }
        return store.isSessionWritable(sessionId)
    }

    var isActiveCodingTurnRunning: Bool {
        if activeCodingSession?.status == .running {
            return true
        }
        if activeCodingSessionDetail?.activeTurn != nil {
            return true
        }
        return false
    }

    var activeCodingHarnessDisplayName: String? {
        guard let session = activeCodingSession else { return nil }
        return store.harnessEntry(for: session.harnessId, machineId: session.machineId)?.displayName
    }

    var isStoppingActiveCodingTurn: Bool {
        guard let sessionId = activeCodingSessionId,
              isActiveCodingTurnRunning,
              let stoppingTurnId = stoppingCodingTurnIdBySessionId[sessionId] else {
            return false
        }
        if let activeTurnId = activeCodingSessionDetail?.activeTurn?.turnId ?? activeCodingSession?.activeTurnId {
            return activeTurnId == stoppingTurnId
        }
        return true
    }

    func syncStoppingCodingTurnState() {
        guard let sessionId = activeCodingSessionId,
              let stoppingTurnId = stoppingCodingTurnIdBySessionId[sessionId] else {
            return
        }
        if !isActiveCodingTurnRunning {
            stoppingCodingTurnIdBySessionId.removeValue(forKey: sessionId)
            return
        }
        if let activeTurnId = activeCodingSessionDetail?.activeTurn?.turnId ?? activeCodingSession?.activeTurnId,
           activeTurnId != stoppingTurnId {
            stoppingCodingTurnIdBySessionId.removeValue(forKey: sessionId)
        }
    }

    var activeCodingTimeline: KotoTimelinePresentation {
        let id = activeCodingSessionId
        let previous = recovery?.codingID == id ? recovery?.coding : nil
        return KotoTimelinePresentation.build(
            from: previous ?? id.flatMap { store.timelineDetail(for: $0) },
            session: activeCodingSession
        )
    }

    var activeCodingDraftText: String {
        get {
            guard let sessionId = activeCodingSessionId else { return "" }
            return store.composerDraft(for: sessionId)
        }
        set {
            guard let sessionId = activeCodingSessionId else { return }
            store.setComposerDraft(newValue, for: sessionId)
            newDraft.updateRetryText(newValue, for: sessionId)
        }
    }

    var activeCodingPendingAttachments: [KotoAttachmentMetadata] {
        get {
            guard let sessionId = activeCodingSessionId else { return [] }
            return codingPendingAttachmentsBySessionId[sessionId] ?? []
        }
        set {
            guard let sessionId = activeCodingSessionId else { return }
            codingPendingAttachmentsBySessionId[sessionId] = newValue
        }
    }

    var activeCodingComposerGate: KotoComposerGateState {
        guard let session = activeCodingSession else {
            return KotoComposerGateState(
                canSend: false,
                isReadOnly: true,
                offlineNotice: "当前会话尚未同步完成",
                placeholder: "加载会话中…"
            )
        }
        if waitingForHub || activeCodingMachine?.status == .offline {
            let allowed = !store.isMachinePanicLocked(session.machineId) && !isCodingSubmitting
                && activeCodingUploads.allSatisfy { $0.staged }
                && (!activeCodingDraftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || !activeCodingPendingAttachments.isEmpty || codingPendingUploadCount > 0)
            return KotoComposerGateState(canSend: allowed, isReadOnly: false,
                offlineNotice: nil, placeholder: "恢复连接后发送")
        }
        return KotoComposerGateState.evaluateForTargetMachine(
            isTargetLocalMachine: false,
            localConnectionState: .disconnected,
            hubConnectionState: store.hubConnectionState,
            targetMachineName: activeCodingMachine?.name ?? session.machineId,
            targetMachineStatus: activeCodingMachine?.status,
            draftText: activeCodingDraftText,
            target: .existingSession(sessionId: session.sessionId),
            isSubmitting: isCodingSubmitting,
            isRunningTurn: isActiveCodingTurnRunning,
            supportsSteerTurn: session.capabilities.steerTurn,
            queuedTurnCount: max(session.queuedTurnCount, activeCodingSessionDetail?.queuedTurns.count ?? 0),
            pendingAttachmentCount: activeCodingPendingAttachments.count,
            isUploadingAttachments: codingPendingUploadCount > 0
        )
    }

    var activeCodingActionButtonState: KotoIOSCodingComposerActionButtonState {
        KotoIOSCodingComposerActionButtonState.evaluate(
            isRunningTurn: isActiveCodingTurnRunning,
            draftText: activeCodingDraftText,
            pendingAttachmentCount: activeCodingPendingAttachments.count + codingPendingUploadCount,
            isWritable: isActiveCodingSessionWritable || activeCodingComposerGate.canSend,
            isSubmitting: isCodingSubmitting,
            isUploadingAttachments: codingPendingUploadCount > 0 && !activeCodingComposerGate.canSend,
            supportsSteerTurn: activeCodingSession?.capabilities.steerTurn ?? false
        )
    }

    var activeCodingDiffPresentation: KotoIOSReadOnlyDiffPresentation {
        guard let sessionId = activeCodingSessionId else {
            return KotoIOSReadOnlyDiffPresentation(
                diffHash: nil,
                branch: nil,
                isGitRepository: true,
                files: [],
                totalAdditions: 0,
                totalDeletions: 0,
                isOfflineIndexOnly: true
            )
        }
        return KotoIOSReadOnlyDiffPresentation.build(
            liveSummary: store.diffSummariesBySessionId[sessionId],
            liveEventDiff: store.sessionDetailsById[sessionId]?.latestDiff,
            remoteIndexedSummary: store.remoteIndexedDiffSummariesBySessionId[sessionId],
            isTargetMachineOnline: isActiveCodingSessionWritable
        )
    }

    var activeSessionModelPickerPresentation: KotoComposerModelPickerPresentation? {
        guard let session = activeCodingSession else { return nil }
        let entries = store.harnessCatalogEntries(forMachineId: session.machineId)
        return KotoComposerModelPickerPresentation.buildForExistingSession(
            session: session,
            catalogEntries: entries
        )
    }

    var activeSessionEffectiveMaxRuntimeMode: KotoRuntimeMode {
        guard let session = activeCodingSession else { return .approvalRequired }
        let machine = store.machinesById[session.machineId]
        let project = store.projectsById[session.projectId]
        return KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: machine?.maxRuntimeMode,
            projectMax: project?.maxRuntimeMode,
            origin: session.origin,
            mindMax: machine?.effectiveMindMaxRuntimeMode ?? machine?.mindMaxRuntimeMode
        )
    }

    // MARK: - Global Approval Stack Derived State

    var approvalStackPresentation: KotoIOSApprovalStackPresentation {
        KotoIOSApprovalStackPresentation.build(
            pendingDispatchProposals: store.pendingDispatchProposals,
            pendingRuntimeRequests: store.pendingRuntimeRequests,
            sessionsById: store.sessionsById,
            projectsById: store.projectsById,
            machinesById: store.machinesById,
            isHubConnected: store.isHubConnected,
            totalPendingApprovalCount: store.totalPendingApprovalCount
        )
    }

    // MARK: - Coding Session Open / Close / Navigation

    func restoreRetryAttachments(for id: String) {
        let current = codingPendingAttachmentsBySessionId[id] ?? []
        registerRetryAttachmentDraftIDs(for: id)
        codingPendingAttachmentsBySessionId[id] = newDraft.restoringAttachments(for: id, into: current)
    }

    private func registerRetryAttachmentDraftIDs(for id: String) {
        for file in newDraft.retryFiles(for: id) {
            if let metadata = file.metadata { draftIDs[metadata.attachmentId] = file.id }
        }
    }

    private func hydratePartialCreationFailureBubbleIfNeeded(for sessionId: String) {
        guard let retryRawText = newDraft.retryText(for: sessionId) else { return }
        registerRetryAttachmentDraftIDs(for: sessionId)
        let retryAttachments = newDraft.retryFiles(for: sessionId).compactMap(\.metadata)
        if let existingFailed = store.sessionDetailsById[sessionId]?.transcript.last(where: {
            if case .userMessage(_, _, _, .failed, _) = $0.kind { return true }
            return false
        }) {
            if failedCodingPayloadsByEntryId[existingFailed.id] == nil {
                failedCodingPayloadsByEntryId[existingFailed.id] = FailedCodingPayload(
                    rawText: retryRawText,
                    attachments: retryAttachments
                )
            }
            return
        }
        // Cold-restart recovery: keep composer untouched and surface an inline `.failed` bubble.
        guard store.composerDraft(for: sessionId).isEmpty,
              (codingPendingAttachmentsBySessionId[sessionId] ?? []).isEmpty,
              let resolvedPrompt = newDraft.retryPrompt(for: sessionId) else {
            return
        }
        let entryId = store.recordFailedUserMessage(
            sessionId: sessionId,
            text: resolvedPrompt,
            attachments: retryAttachments,
            error: KotoError(
                code: .internalError,
                message: "会话已创建，但消息未发送，请重试或退回编辑",
                retryable: true
            )
        )
        failedCodingPayloadsByEntryId[entryId] = FailedCodingPayload(
            rawText: retryRawText,
            attachments: retryAttachments
        )
    }

    func openCodingSession(_ sessionId: String, refreshDirectoryIfMissing: Bool = false, inPlace: Bool = false) {
        if let parent = store.sessionsById[sessionId]?.sideChat?.parentSessionId {
            guard store.sessionsById[parent]?.sideChat == nil, parent != sessionId else { return }
            openCodingSession(parent, refreshDirectoryIfMissing: true, inPlace: inPlace)
            return
        }
        let previousId = activeCodingSessionId
        activeCodingSessionId = sessionId
        if !inPlace { codingPath = [sessionId] }
        hydratePartialCreationFailureBubbleIfNeeded(for: sessionId)
        highlightedSessionId = sessionId
        selectedTab = .sessions
        syncFocusedSessionForNotifications()

        if previousId != sessionId {
            isCodingDiffViewActive = false
            codingInlineErrorMessage = nil
            codingDiffErrorMessage = nil
            expandedDiffFilePaths.removeAll()
            loadingDiffFilePaths.removeAll()
            diffFileErrorByPath.removeAll()
        }

        codingSessionOpenTask?.cancel()
        codingSessionOpenTask = Task { [weak self] in
            guard let self else { return }
            if let previousId, previousId != sessionId {
                self.store.retainRecentSession(previousId)
            }
            guard !Task.isCancelled, self.activeCodingSessionId == sessionId else { return }

            if refreshDirectoryIfMissing && self.store.sessionsById[sessionId] == nil && self.store.isHubConnected {
                await self.store.refreshDirectoryNow(includingSessionId: sessionId)
                guard !Task.isCancelled, self.activeCodingSessionId == sessionId else { return }
            }

            if let parent = self.store.sessionsById[sessionId]?.sideChat?.parentSessionId {
                self.openCodingSession(parent)
                return
            }
            do {
                try await self.store.openSession(sessionId)
            } catch {
                guard !Task.isCancelled, self.activeCodingSessionId == sessionId else { return }
                self.codingInlineErrorMessage = "暂时无法同步会话，请检查连接后重试"
            }

            guard !Task.isCancelled, self.activeCodingSessionId == sessionId else { return }

            // Fetch remote Harness catalog lazily for Session Settings (Model & Thinking Level)
            if let machineId = self.store.sessionsById[sessionId]?.machineId,
               self.store.isMachineWritable(machineId),
               self.store.harnessCatalog(forMachineId: machineId) == nil {
                _ = try? await self.store.fetchHarnessCatalog(machineId: machineId)
            }

            // Refresh compact diff summary in background so topbar Diff badge & list stay live
            await self.refreshActiveCodingDiffSummary()
        }
    }

    func finishCodingNavigation(_ sessionId: String) {
        guard codingPath.isEmpty, activeCodingSessionId == sessionId else { return }
        let closingId = activeCodingSessionId
        codingSessionOpenTask?.cancel()
        codingSessionOpenTask = nil
        activeCodingSessionId = nil
        isCodingDiffViewActive = false
        pendingOpenHandoffAfterSettingsDismiss = false
        isSessionSettingsSheetPresented = false
        isHandoffSheetPresented = false
        codingInlineErrorMessage = nil
        codingDiffErrorMessage = nil
        expandedDiffFilePaths.removeAll()
        loadingDiffFilePaths.removeAll()
        diffFileErrorByPath.removeAll()

        if let closingId {
            stoppingCodingTurnIdBySessionId.removeValue(forKey: closingId)
            store.retainRecentSession(closingId)
        }
        syncFocusedSessionForNotifications()
    }

    func jumpToCodingSession(_ sessionId: String) {
        isApprovalSheetPresented = false
        openCodingSession(sessionId, refreshDirectoryIfMissing: true)
    }

    func jumpToSourceMindSession(_ mindSessionId: String) {
        codingPath = []
        isApprovalSheetPresented = false
        if store.mindSessionsById[mindSessionId] != nil {
            selectMindSession(mindSessionId)
        } else {
            selectedTab = .mind
            Task {
                _ = try? await store.refreshMindSessions()
                if store.mindSessionsById[mindSessionId] != nil {
                    selectMindSession(mindSessionId)
                } else {
                    showFeedback("未找到源\(assistantDisplayName)会话")
                }
            }
        }
    }

    /// Hands the active Coding Session back to Mind with a structured `@koto://` reference chip.
    /// If the session originated from Mind (`sourceMindSessionId`), opens that Mind Session directly
    /// (refreshing Hub Mind sessions first when not yet cached locally).
    func handBackCodingSessionToMind(_ session: KotoCodingSession) {
        let uri = KotoURIFormatter.session(
            machineId: session.machineId,
            projectId: session.projectId,
            sessionId: session.sessionId
        )
        let refInput = KotoMindContextReferenceInput(uri: uri, label: session.title)

        pendingOpenHandoffAfterSettingsDismiss = false
        isSessionSettingsSheetPresented = false
        codingPath = []

        func stageReferenceAndFeedback(targetMindId: String?) {
            let draftKey = targetMindId.map { "mind:\($0)" } ?? Self.newMindDraftKey
            var refs = mindStagedReferencesByKey[draftKey] ?? []
            if !refs.contains(where: { $0.uri == uri }) {
                refs.append(refInput)
                mindStagedReferencesByKey[draftKey] = refs
                restoreTags(in: draftKey, attachments: [], references: [refInput])
            }
            showFeedback("已交回\(assistantDisplayName)并携带会话引用")
        }

        if let sourceMindId = session.sourceMindSessionId {
            if store.mindSessionsById[sourceMindId] != nil {
                selectMindSession(sourceMindId)
                stageReferenceAndFeedback(targetMindId: sourceMindId)
            } else if store.isHubConnected {
                selectedTab = .mind
                Task { [weak self] in
                    guard let self else { return }
                    _ = try? await self.store.refreshMindSessions()
                    if self.store.mindSessionsById[sourceMindId] != nil {
                        self.selectMindSession(sourceMindId)
                        stageReferenceAndFeedback(targetMindId: sourceMindId)
                    } else {
                        stageReferenceAndFeedback(targetMindId: self.activeMindSessionId)
                    }
                }
            } else {
                selectedTab = .mind
                stageReferenceAndFeedback(targetMindId: activeMindSessionId)
            }
        } else {
            selectedTab = .mind
            stageReferenceAndFeedback(targetMindId: activeMindSessionId)
        }
    }

    // MARK: - Coding Session Composer (Steer / Queue / Interrupt / Attachments)

    func handleCodingDraftChange(_ newValue: String) {
        let previous = activeCodingDraftText
        reconcileAttachments(before: previous, after: newValue, mind: false)
        if let split = KotoAttachmentComposerPolicy.extractLargeTextForAttachment(
            previous: previous,
            new: newValue
        ) {
            let data = Data(split.attachmentText.utf8)
            guard isActiveCodingSessionWritable else {
                activeCodingDraftText = newValue
                showFeedback("目标设备离线，超过 32 KiB 的文本已保留在草稿中")
                return
            }
            let existing = activeCodingPendingAttachments
            if let validationError = KotoAttachmentComposerPolicy.validateAddition(
                currentCount: existing.count,
                byteSize: data.count
            ) {
                codingInlineErrorMessage = validationError
                return
            }
            activeCodingDraftText = split.retainedDraftText
            let formattedSize = KotoAttachmentComposerPolicy.formatByteSize(data.count)
            uploadCodingAttachment(
                data: data,
                filename: KotoAttachmentComposerPolicy.makePastedTextFilename(),
                mimeType: "text/plain",
                source: .pasteText,
                successFeedback: "文本超过 32 KiB（\(formattedSize)），已自动转为文本附件"
            )
            return
        }
        activeCodingDraftText = newValue
    }

    func uploadCodingAttachment(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource = .upload,
        successFeedback: String? = nil
    ) {
        guard let sessionId = activeCodingSessionId, isActiveCodingSessionWritable else {
            codingInlineErrorMessage = "目标设备离线，暂不可上传附件"
            return
        }
        let existing = codingPendingAttachmentsBySessionId[sessionId] ?? []
        if let validationError = KotoAttachmentComposerPolicy.validateAddition(
            currentCount: existing.count,
            byteSize: data.count
        ) {
            codingInlineErrorMessage = validationError
            return
        }

        stageAttachments([KotoAttachmentImport(filename: filename, mime: mimeType) { file in
            try await Task.detached(priority: .utility) { try data.write(to: file, options: .atomic) }.value
        }], mind: false, source: source, feedback: successFeedback)
    }

    func reconcileAttachments(before: String, after: String, mind: Bool) {
        let removed = DraftAttachmentToken.ids(in: before).subtracting(DraftAttachmentToken.ids(in: after))
        guard !removed.isEmpty else { return }
        for item in (mind ? activeMindUploads : activeCodingUploads) where removed.contains(item.id) {
            cancelUpload(item.id)
        }
        for file in (mind ? currentMindPendingAttachments : activeCodingPendingAttachments) {
            guard let key = draftIDs[file.attachmentId], removed.contains(key) else { continue }
            if mind { removePendingAttachment(attachmentId: file.attachmentId) }
            else { removeCodingPendingAttachment(attachmentId: file.attachmentId) }
            draftIDs[file.attachmentId] = nil
        }
    }

    // Failed sends clear the editor before the server replies. Restore only
    // missing tags, preserving edits and the original retryable message.
    func restoreTags(
        in key: String, attachments: [KotoAttachmentMetadata], references: [KotoMindContextReferenceInput] = []
    ) {
        let current = store.composerDraft(for: key)
        let present = DraftAttachmentToken.ids(in: current)
        let uris = Set(KotoMindReferenceParser.extractReferenceURIs(from: current))
        var tags = attachments.compactMap { file -> String? in
            guard let id = draftIDs[file.attachmentId], !present.contains(id) else { return nil }
            return DraftAttachmentToken(id: id, filename: file.filename).markdown
        }
        tags += references.filter { !uris.contains($0.uri) }.map { "@\($0.uri)" }
        if !tags.isEmpty {
            store.setComposerDraft(([current] + tags).filter { !$0.isEmpty }.joined(separator: " ") + " ", for: key)
        }
    }

    func draftPrompt(
        _ text: String, selected: [KotoAttachmentMetadata], refreshed: [KotoAttachmentMetadata]
    ) -> String {
        var receipts: [UUID: String] = [:]
        for (file, current) in zip(selected, refreshed) {
            if let id = draftIDs[file.attachmentId] { receipts[id] = current.attachmentId }
        }
        return DraftAttachmentToken.resolved(text, receipts: receipts)
    }

    func stageAttachments(
        _ imports: [KotoAttachmentImport], mind: Bool,
        source: KotoAttachmentSource = .upload, feedback: String? = nil
    ) {
        guard let key = mind ? activeMindDraftKey : activeCodingSessionId else { return }
        // Reserve all chips before returning. Materialize one selection at a time,
        // then let AttachmentClient upload staged files concurrently.
        if source == .pasteText {
            let token = imports.map { $0.token.markdown }.joined(separator: " ")
            if mind { currentMindDraftText += token } else { activeCodingDraftText += token }
        }
        var previous: Task<Void, Never>?
        for item in imports {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            var upload = PendingUpload(mind: mind, id: item.id, sessionId: key, file: file, filename: item.filename,
                                       mimeType: item.mime, source: item.source ?? source, feedback: feedback)
            let id = upload.id
            upload.task = Task { [previous] in
                await previous?.value
                guard !Task.isCancelled else { return }
                do {
                    try await item.copy(file)
                    try Task.checkCancellation()
                    guard try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0 > 0 else {
                        throw CocoaError(.fileReadUnknown)
                    }
                    guard let index = pendingUploads.firstIndex(where: { $0.id == id }) else {
                        try? FileManager.default.removeItem(at: file)
                        return
                    }
                    pendingUploads[index].task = nil
                    pendingUploads[index].staged = true
                    if !waitingForHub && (mind ? store.isMindOnline : store.machine(forSessionId: key)?.status == .online) {
                        retryUpload(id)
                    } else {
                        pendingUploads[index].failed = true
                    }
                } catch {
                    try? FileManager.default.removeItem(at: file)
                    guard let index = pendingUploads.firstIndex(where: { $0.id == id }) else { return }
                    pendingUploads[index].task = nil
                    pendingUploads[index].failed = true
                    let message = "无法保存附件，请移除后重新添加"
                    if mind, activeMindDraftKey == key { mindInlineErrorMessage = message }
                    if !mind, activeCodingSessionId == key { codingInlineErrorMessage = message }
                }
            }
            previous = upload.task
            pendingUploads.append(upload)
        }
    }

    func cancelUpload(_ id: UUID) {
        guard let item = pendingUploads.first(where: { $0.id == id }) else { return }
        item.task?.cancel()
        try? FileManager.default.removeItem(at: item.file)
        pendingUploads.removeAll { $0.id == id }
        deliverReadyUploads(for: item)
    }

    private func deliverReadyUploads(for item: PendingUpload) {
        while let index = pendingUploads.firstIndex(where: {
            $0.mind == item.mind && $0.sessionId == item.sessionId
        }), let metadata = pendingUploads[index].receipt {
            draftIDs[metadata.attachmentId] = pendingUploads.remove(at: index).id
            if item.mind { mindPendingAttachmentsByKey[item.sessionId, default: []].append(metadata) }
            else { codingPendingAttachmentsBySessionId[item.sessionId, default: []].append(metadata) }
        }
    }

    func retryUpload(_ id: UUID) {
        guard let index = pendingUploads.firstIndex(where: { $0.id == id && $0.task == nil }),
              pendingUploads[index].staged, pendingUploads[index].receipt == nil else { return }
        let item = pendingUploads[index]
        let target = item.mind ? .mindSession : store.attachmentTarget(forSessionId: item.sessionId)
        pendingUploads[index].failed = false
        pendingUploads[index].task = Task {
            do {
                let metadata = try await store.uploadAttachment(
                    file: item.file, filename: item.filename, mimeType: item.mimeType,
                    source: item.source, target: target
                )
                try Task.checkCancellation()
                guard item.mind || target == store.attachmentTarget(forSessionId: item.sessionId) else {
                    throw CancellationError()
                }
                if metadata.kind == .image, let image = await LocalImagePreview.thumbnail(item.file) {
                    (item.mind ? mindFlights : codingFlights).cacheThumbnail(image, for: metadata.attachmentId)
                }
                try? FileManager.default.removeItem(at: item.file)
                guard let index = pendingUploads.firstIndex(where: { $0.id == id }) else { return }
                pendingUploads[index].task = nil
                pendingUploads[index].receipt = metadata
                deliverReadyUploads(for: item)
                if let feedback = item.feedback,
                   item.mind ? activeMindDraftKey == item.sessionId : activeCodingSessionId == item.sessionId {
                    showFeedback(feedback)
                }
            } catch {
                guard let index = pendingUploads.firstIndex(where: { $0.id == id }) else { return }
                pendingUploads[index].task = nil
                pendingUploads[index].failed = true
            }
        }
    }

    func removeCodingPendingAttachment(attachmentId: String) {
        guard let sessionId = activeCodingSessionId else { return }
        codingPendingAttachmentsBySessionId[sessionId]?.removeAll { $0.attachmentId == attachmentId }
        newDraft.removeRetryAttachment(attachmentId, for: sessionId)
    }

    func queueMessage(_ text: String, session: String, mind: Bool, linkedTaskId: String? = nil) throws {
        let uploads = mind ? activeMindUploads : activeCodingUploads
        let attachments = mind ? currentMindPendingAttachments : activeCodingPendingAttachments
        var tokens: [UUID: String] = [:]
        for file in attachments {
            if let id = draftIDs[file.attachmentId] { tokens[id] = file.attachmentId }
        }
        var ready = attachments
        var files: [(WaitingFile, URL)] = []
        for upload in uploads {
            if let receipt = upload.receipt {
                tokens[upload.id] = receipt.attachmentId
                ready.append(receipt)
            } else {
                files.append((WaitingFile(id: upload.id, filename: upload.filename, mime: upload.mimeType,
                    source: upload.source), upload.file))
            }
        }
        try store.enqueueText(text, sessionId: session, mind: mind, draft: mind ? activeMindDraftKey : session,
            files: files, attachments: ready, tokens: tokens,
            references: mind ? currentMindStagedReferences : [], linkedTaskId: linkedTaskId)
        for upload in uploads { cancelUpload(upload.id) }
        if mind {
            currentMindPendingAttachments = []
            currentMindStagedReferences = []
        } else { activeCodingPendingAttachments = [] }
    }

    func returnUnconfirmedMessage(entryId: String, mind: Bool) {
        let session = mind ? activeMindSessionId : activeCodingSessionId
        if let item = store.outbox.first(where: {
            $0.checking && $0.mind == mind && $0.sessionId == session && KotoStore.actionEntryId($0.id) == entryId
        }) {
            do {
                try editWaiting(item, confirmUnknown: true)
                failedCodingPayloadsByEntryId[entryId] = nil
                mindFailedSubmissionsByEntryId[entryId] = nil
            } catch { showFeedback("未能退回编辑，请重试") }
        } else if mind {
            editFailedMindUserMessage(entryId: entryId)
        } else {
            editFailedCodingUserMessage(entryId: entryId)
        }
    }

    func editWaiting(_ item: WaitingText, confirmUnknown: Bool = false) throws {
        let key = item.mind ? activeMindDraftKey : item.sessionId
        var restored: [PendingUpload] = []
        do {
            for file in item.files ?? [] {
                let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                try FileManager.default.copyItem(at: store.waitingFileURL(file), to: url)
                restored.append(PendingUpload(mind: item.mind, id: file.id, sessionId: key, file: url,
                    filename: file.filename, mimeType: file.mime, source: file.source, feedback: nil, staged: true))
            }
            try store.returnToDraft(item.id, key: key, confirmUnknown: confirmUnknown)
        } catch {
            for upload in restored { try? FileManager.default.removeItem(at: upload.file) }
            throw error
        }
        for (token, id) in item.tokens ?? [:] { draftIDs[id] = token }
        if item.mind {
            currentMindPendingAttachments += item.attachments ?? []
            currentMindStagedReferences += item.references ?? []
        } else { activeCodingPendingAttachments += item.attachments ?? [] }
        pendingUploads += restored
        for upload in restored { retryUpload(upload.id) }
    }

    func sendCodingPrompt() {
        guard let sessionId = activeCodingSessionId,
              activeCodingComposerGate.canSend else {
            return
        }

        let rawText = store.composerDraft(for: sessionId)
        if waitingForHub || activeCodingMachine?.status == .offline {
            do { try queueMessage(rawText, session: sessionId, mind: false) }
            catch { showFeedback("未能保存待发消息，草稿已保留") }
            return
        }
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        let attachments = codingPendingAttachmentsBySessionId[sessionId] ?? []
        let promptText: String
        if !trimmed.isEmpty {
            promptText = rawText
        } else if !attachments.isEmpty {
            promptText = "请查看附件。"
        } else {
            return
        }

        if let save = store.pendingStrategySave(for: sessionId) {
            isCodingSubmitting = true
            Task {
                let result = await save.result
                isCodingSubmitting = false
                guard activeCodingSessionId == sessionId else { return }
                guard case .success = result else {
                    codingInlineErrorMessage = "会话设置未保存，请重试"
                    return
                }
                guard store.composerDraft(for: sessionId) == rawText,
                      (codingPendingAttachmentsBySessionId[sessionId] ?? []) == attachments else { return }
                sendCodingPrompt()
            }
            return
        }

        let sendingRetry = newDraft.retryText(for: sessionId) != nil
        let actionId = UUID().uuidString
        let entryId = KotoStore.actionEntryId(actionId)
        lastCodingSendID = entryId
        failedCodingPayloadsByEntryId[entryId] = FailedCodingPayload(rawText: rawText, attachments: attachments)
        isCodingSubmitting = true
        codingInlineErrorMessage = nil
        store.setComposerDraft("", for: sessionId)
        codingPendingAttachmentsBySessionId[sessionId] = []

        let liveTitle = activeCodingSession?.title ?? ""
        let liveProjectName = activeCodingProject?.name
        Task {
            await apnsCoordinator.armLiveActivityForLocalWork(
                title: liveTitle,
                projectName: liveProjectName,
                sessionId: sessionId
            )
        }

        Task {
            defer { isCodingSubmitting = false }
            do {
                let refreshed = try await newDraft.retryAttachments(for: sessionId, selected: attachments, using: store)
                let result = try await store.sendPrompt(
                    sessionId: sessionId,
                    prompt: draftPrompt(promptText, selected: attachments, refreshed: refreshed),
                    attachments: refreshed,
                    clientActionId: actionId,
                    clearDraft: false
                )
                failedCodingPayloadsByEntryId.removeValue(forKey: entryId)
                for file in attachments { draftIDs[file.attachmentId] = nil }
                if sendingRetry { newDraft.clearRetry(for: sessionId) }
                if result.steered == true {
                    showFeedback("已实时注入当前执行回合")
                } else if result.queued {
                    showFeedback("已自动排队为下一轮发送")
                }
            } catch {
                // Keep composer cleared on failure; failed user bubble stays in timeline
                // with localized Chinese error + 重试 / 退回编辑 (ADR 0027).
                let hasEntry = store.sessionDetailsById[sessionId]?.transcript.contains(where: { $0.id == entryId }) == true
                if !hasEntry {
                    store.recordFailedUserMessage(
                        sessionId: sessionId,
                        text: promptText,
                        attachments: attachments,
                        clientActionId: actionId,
                        error: KotoStore.localizedCodingSendError(from: error)
                    )
                }
            }
        }
    }

    func interruptActiveCodingTurn() {
        guard let sessionId = activeCodingSessionId,
              isActiveCodingSessionWritable,
              !isCodingSubmitting,
              let activeTurnId = activeCodingSessionDetail?.activeTurn?.turnId ?? activeCodingSession?.activeTurnId else {
            return
        }
        stoppingCodingTurnIdBySessionId[sessionId] = activeTurnId
        isCodingSubmitting = true
        codingInlineErrorMessage = nil

        Task {
            defer { isCodingSubmitting = false }
            do {
                _ = try await store.cancelTurn(sessionId: sessionId, turnId: activeTurnId)
                showFeedback("已发送中断请求")
            } catch {
                stoppingCodingTurnIdBySessionId.removeValue(forKey: sessionId)
                codingInlineErrorMessage = "停止生成失败，请稍后重试"
            }
        }
    }

    func retryFailedCodingUserMessage(entryId: String) {
        guard let sessionId = activeCodingSessionId, isActiveCodingSessionWritable else { return }
        codingInlineErrorMessage = nil
        let savedPayload = failedCodingPayloadsByEntryId.removeValue(forKey: entryId)
        let previousRetryActionId: String?
        if let entry = store.sessionDetailsById[sessionId]?.transcript.first(where: { $0.id == entryId }),
           case .userMessage(_, _, let prevId, .failed(let failure), _) = entry.kind,
           failure.shouldPreserveClientActionIdOnRetry {
            previousRetryActionId = prevId
        } else {
            previousRetryActionId = nil
        }
        let nextActionId = previousRetryActionId ?? UUID().uuidString
        let nextEntryId = KotoStore.actionEntryId(nextActionId)
        lastCodingSendID = nextEntryId
        if let savedPayload {
            failedCodingPayloadsByEntryId[nextEntryId] = savedPayload
        }
        let hasCreationRetry = newDraft.retryText(for: sessionId) != nil || !newDraft.retryFiles(for: sessionId).isEmpty
        Task {
            do {
                if hasCreationRetry, let taken = store.takeFailedUserMessage(sessionId: sessionId, entryId: entryId) {
                    let attachments = savedPayload?.attachments ?? taken.attachments
                    let rawText = savedPayload?.rawText ?? newDraft.retryText(for: sessionId) ?? taken.text
                    let refreshed = try await newDraft.retryAttachments(for: sessionId, selected: attachments, using: store)
                    let outboundPrompt = rawText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !refreshed.isEmpty
                        ? "请查看附件。"
                        : draftPrompt(rawText, selected: attachments, refreshed: refreshed)
                    _ = try await store.sendPrompt(
                        sessionId: sessionId,
                        prompt: outboundPrompt,
                        attachments: refreshed,
                        clientActionId: nextActionId,
                        clearDraft: false
                    )
                    for file in attachments { draftIDs[file.attachmentId] = nil }
                    newDraft.clearRetry(for: sessionId)
                } else {
                    _ = try await store.retryFailedUserMessage(
                        sessionId: sessionId,
                        entryId: entryId,
                        clientActionId: nextActionId
                    )
                }
                failedCodingPayloadsByEntryId.removeValue(forKey: nextEntryId)
            } catch {
                // Failed bubble stays in timeline with localized Chinese error from KotoStore.
                let hasEntry = store.sessionDetailsById[sessionId]?.transcript.contains(where: { $0.id == nextEntryId }) == true
                if !hasEntry, let savedPayload {
                    store.recordFailedUserMessage(
                        sessionId: sessionId,
                        text: newDraft.retryPrompt(for: sessionId) ?? savedPayload.rawText,
                        attachments: savedPayload.attachments,
                        clientActionId: nextActionId,
                        error: KotoStore.localizedCodingSendError(from: error)
                    )
                }
            }
        }
    }

    func editFailedCodingUserMessage(entryId: String) {
        guard let sessionId = activeCodingSessionId,
              let taken = store.takeFailedUserMessage(sessionId: sessionId, entryId: entryId) else {
            return
        }
        registerRetryAttachmentDraftIDs(for: sessionId)
        let saved = failedCodingPayloadsByEntryId.removeValue(forKey: entryId)
        let restoreText = saved?.rawText ?? newDraft.retryText(for: sessionId) ?? taken.text
        let restoreAttachments = saved?.attachments ?? taken.attachments

        let existingDraft = store.composerDraft(for: sessionId)
        if existingDraft.isEmpty {
            store.setComposerDraft(restoreText, for: sessionId)
        } else if !restoreText.isEmpty {
            store.setComposerDraft(restoreText + "\n\n" + existingDraft, for: sessionId)
        }
        if !restoreAttachments.isEmpty {
            let current = codingPendingAttachmentsBySessionId[sessionId] ?? []
            let existingIds = Set(current.map(\.attachmentId))
            codingPendingAttachmentsBySessionId[sessionId] = restoreAttachments.filter { !existingIds.contains($0.attachmentId) } + current
            restoreTags(in: sessionId, attachments: restoreAttachments)
        }
        codingInlineErrorMessage = nil
    }

    func reconcileUnknownCodingUserMessage(entryId: String) {
        guard let sessionId = activeCodingSessionId,
              !reconcilingCodingEntryIds.contains(entryId) else {
            return
        }
        reconcilingCodingEntryIds.insert(entryId)
        codingInlineErrorMessage = nil
        Task {
            defer { reconcilingCodingEntryIds.remove(entryId) }
            do {
                let confirmed = try await store.reconcileUnknownUserMessage(sessionId: sessionId, entryId: entryId)
                if confirmed {
                    failedCodingPayloadsByEntryId.removeValue(forKey: entryId)
                }
            } catch { /* The next receipt read may succeed. */ }
        }
    }

    // MARK: - Read-Only Unified Diff (On-Demand by diffHash with Local Cache)

    func toggleCodingDiffView() {
        isCodingDiffViewActive.toggle()
        if isCodingDiffViewActive {
            codingDiffErrorMessage = nil
            Task {
                await refreshActiveCodingDiffSummary()
            }
        }
    }

    func refreshActiveCodingDiffSummary() async {
        guard let sessionId = activeCodingSessionId,
              let session = store.sessionsById[sessionId] else {
            return
        }
        isLoadingCodingDiffSummary = true
        defer { isLoadingCodingDiffSummary = false }
        codingDiffErrorMessage = nil

        if store.isSessionWritable(sessionId) {
            do {
                _ = try await store.refreshSessionDiffSummary(sessionId: sessionId)
                return
            } catch let error as KotoCoreError where error.kotoError?.code == .machineDisconnected {
                // Fall back to Hub indexed summary below
            } catch {
                codingDiffErrorMessage = "暂时无法读取工作区变更，请稍后重试"
                return
            }
        }

        if store.isHubConnected {
            _ = try? await store.fetchRemoteSessionDiffSummary(
                sessionId: sessionId,
                machineId: session.machineId
            )
        }
    }

    func effectiveDiffHash(for file: KotoIOSDiffFileRow) -> String? {
        file.fileDiffHash ?? activeCodingDiffPresentation.diffHash
    }

    func cachedDiffPatch(for file: KotoIOSDiffFileRow) -> KotoSessionDiffPatchResult? {
        guard let sessionId = activeCodingSessionId else { return nil }
        let preferredHash = effectiveDiffHash(for: file)
        let primaryKey = DiffPatchCacheKey(
            sessionId: sessionId,
            diffHash: preferredHash ?? "latest",
            path: file.path,
            scope: .all
        )
        if let mem = diffPatchesByCacheKey[primaryKey] {
            return mem
        }
        if let preferredHash,
           let cached = store.cachedDiffPatch(sessionId: sessionId, diffHash: preferredHash, path: file.path, scope: .all) {
            return cached
        }
        if let summaryHash = activeCodingDiffPresentation.diffHash,
           summaryHash != preferredHash {
            let summaryKey = DiffPatchCacheKey(
                sessionId: sessionId,
                diffHash: summaryHash,
                path: file.path,
                scope: .all
            )
            if let mem = diffPatchesByCacheKey[summaryKey] {
                return mem
            }
            if let cached = store.cachedDiffPatch(sessionId: sessionId, diffHash: summaryHash, path: file.path, scope: .all) {
                return cached
            }
        }
        return nil
    }

    func toggleDiffFileExpanded(_ file: KotoIOSDiffFileRow) {
        guard activeCodingSessionId != nil else { return }
        if expandedDiffFilePaths.contains(file.path) {
            expandedDiffFilePaths.remove(file.path)
            return
        }
        expandedDiffFilePaths.insert(file.path)
        loadDiffPatchIfNeeded(for: file, forceReload: false)
    }

    func loadDiffPatchIfNeeded(for file: KotoIOSDiffFileRow, forceReload: Bool = false) {
        guard let sessionId = activeCodingSessionId else { return }
        diffFileErrorByPath.removeValue(forKey: file.path)

        let preferredHash = effectiveDiffHash(for: file)
        let primaryKey = DiffPatchCacheKey(
            sessionId: sessionId,
            diffHash: preferredHash ?? "latest",
            path: file.path,
            scope: .all
        )

        if !forceReload, let existing = cachedDiffPatch(for: file) {
            diffPatchesByCacheKey[primaryKey] = existing
            return
        }

        guard store.isSessionWritable(sessionId) else {
            diffFileErrorByPath[file.path] = "目标设备离线且本地暂无缓存，仅可查看变更文件统计"
            return
        }

        guard !loadingDiffFilePaths.contains(file.path) else { return }
        loadingDiffFilePaths.insert(file.path)

        Task {
            defer { loadingDiffFilePaths.remove(file.path) }
            do {
                let result = try await store.fetchSessionDiffPatch(
                    sessionId: sessionId,
                    diffHash: preferredHash,
                    path: file.path,
                    scope: .all
                )
                guard self.activeCodingSessionId == sessionId else { return }
                diffPatchesByCacheKey[primaryKey] = result
                let canonicalKey = DiffPatchCacheKey(
                    sessionId: sessionId,
                    diffHash: result.diffHash,
                    path: file.path,
                    scope: .all
                )
                diffPatchesByCacheKey[canonicalKey] = result
                if let summaryHash = activeCodingDiffPresentation.diffHash,
                   summaryHash != preferredHash && summaryHash != result.diffHash {
                    let summaryKey = DiffPatchCacheKey(
                        sessionId: sessionId,
                        diffHash: summaryHash,
                        path: file.path,
                        scope: .all
                    )
                    diffPatchesByCacheKey[summaryKey] = result
                }
            } catch {
                guard self.activeCodingSessionId == sessionId else { return }
                diffFileErrorByPath[file.path] = error.localizedDescription
            }
        }
    }

    // MARK: - Session Settings Sheet (Model, Thinking Level, Dual-Axis Strategy)

    func openSessionSettingsSheet() {
        isSessionSettingsSheetPresented = true
        if let session = activeCodingSession,
           store.isMachineWritable(session.machineId),
           store.harnessCatalog(forMachineId: session.machineId) == nil {
            Task {
                _ = try? await store.fetchHarnessCatalog(machineId: session.machineId)
            }
        }
    }

    func applySessionSettings(
        model: String?,
        thinkingLevel: String?,
        contextWindow: String? = nil,
        fastMode: Bool?,
        runtimeMode: KotoRuntimeMode?,
        interactionMode: KotoInteractionMode,
        onSuccess: @escaping () -> Void
    ) {
        guard let session = activeCodingSession,
              isActiveCodingSessionWritable else { return }
        let clampedRuntime = runtimeMode.map {
            KotoStrategyPolicy.clamped($0, ceiling: activeSessionEffectiveMaxRuntimeMode)
        }
        let save = store.stageStrategy(
            sessionId: session.sessionId,
            runtimeMode: clampedRuntime,
            interactionMode: interactionMode, model: model, thinkingLevel: thinkingLevel, contextWindow: contextWindow, fastMode: fastMode
        )
        onSuccess()
        Task {
            do {
                try await save.value
            } catch {
                if activeCodingSessionId == session.sessionId {
                    codingInlineErrorMessage = "会话设置未保存，请重试"
                }
            }
        }
    }

    // MARK: - Handoff (Same-Machine or Cross-Machine)

    func openHandoffSheet() {
        guard activeCodingSession != nil else { return }
        handoffErrorMessage = nil
        handoffPreview = nil
        if isSessionSettingsSheetPresented {
            // Defer presentation until the sibling Session Settings `.sheet` finishes dismissing
            pendingOpenHandoffAfterSettingsDismiss = true
            isSessionSettingsSheetPresented = false
            return
        }
        presentHandoffSheetNow()
    }

    func handleSessionSettingsSheetDismissed() {
        guard pendingOpenHandoffAfterSettingsDismiss else { return }
        pendingOpenHandoffAfterSettingsDismiss = false
        presentHandoffSheetNow()
    }

    private func presentHandoffSheetNow() {
        guard let session = activeCodingSession else { return }
        handoffErrorMessage = nil
        handoffPreview = nil
        isHandoffSheetPresented = true

        handoffPreviewTask?.cancel()
        guard store.isHubConnected else { return }
        isLoadingHandoffPreview = true
        handoffPreviewTask = Task { [weak self] in
            guard let self else { return }
            defer { self.isLoadingHandoffPreview = false }
            if let preview = try? await self.store.previewCrossMachineHandoff(
                sourceSessionId: session.sessionId,
                sourceMachineId: session.machineId
            ) {
                guard !Task.isCancelled else { return }
                self.handoffPreview = preview
            }
        }
    }

    func executeHandoff(
        targetProject: KotoProject,
        targetHarnessId: KotoHarnessId,
        useMainWorkspace: Bool,
        worktreeBranch: String?,
        note: String?
    ) {
        guard let sourceSession = activeCodingSession,
              !isExecutingHandoff else {
            return
        }
        guard store.isMachineWritable(targetProject.machineId) else {
            handoffErrorMessage = "目标设备离线，无法发起交接"
            return
        }

        let trimmedNote = note?.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedNote = (trimmedNote?.isEmpty == false) ? trimmedNote : nil
        let trimmedBranch = worktreeBranch?.trimmingCharacters(in: .whitespacesAndNewlines)
        let createWorktreeSpec: KotoSessionCreateWorktreeSpec? = useMainWorkspace
            ? nil
            : KotoSessionCreateWorktreeSpec(branch: (trimmedBranch?.isEmpty == false) ? trimmedBranch : nil)

        isExecutingHandoff = true
        handoffErrorMessage = nil

        Task {
            defer { isExecutingHandoff = false }
            do {
                let newSessionId: String
                if targetProject.machineId != sourceSession.machineId {
                    let result = try await store.executeCrossMachineHandoff(
                        sourceSessionId: sourceSession.sessionId,
                        sourceMachineId: sourceSession.machineId,
                        targetMachineId: targetProject.machineId,
                        targetProjectId: targetProject.projectId,
                        targetHarnessId: targetHarnessId,
                        createWorktree: createWorktreeSpec,
                        useMainWorkspace: useMainWorkspace ? true : nil,
                        note: normalizedNote,
                        autoStartTurn: false
                    )
                    newSessionId = result.session.sessionId
                } else {
                    let result = try await store.handoffSession(
                        sourceSessionId: sourceSession.sessionId,
                        targetHarnessId: targetHarnessId,
                        targetProjectId: targetProject.projectId,
                        createWorktree: createWorktreeSpec,
                        useMainWorkspace: useMainWorkspace ? true : nil,
                        note: normalizedNote,
                        autoStartTurn: false
                    )
                    newSessionId = result.session.sessionId
                }

                isHandoffSheetPresented = false
                showFeedback("已完成交接并切换至新会话")
                openCodingSession(newSessionId, refreshDirectoryIfMissing: true)
            } catch {
                handoffErrorMessage = error.localizedDescription
            }
        }
    }

    // MARK: - Global Approval Sheet & Runtime Request Approval

    func hydrateApprovalSheetData() {
        guard store.isHubConnected else { return }
        guard !isHydratingApprovals else { return }
        isHydratingApprovals = true

        Task {
            defer { isHydratingApprovals = false }
            _ = try? await store.refreshDispatchProposals(limit: 100)
            try? await store.refreshMindApprovals()
            await store.hydratePendingRuntimeRequests()
        }
    }

    func respondToRuntimeRequest(
        _ request: KotoRuntimeRequest,
        decision: KotoRuntimeRequestDecision,
        selectedOptionId: String?,
        responsePayload: [String: KotoJSONValue]?
    ) {
        let requestId = request.requestId
        guard !inFlightRuntimeRequestIds.contains(requestId) else { return }
        guard store.isSessionWritable(request.sessionId) else {
            runtimeRequestErrorById[requestId] = "目标设备离线，暂不可处理该请求"
            return
        }

        let key = QuestionKey(request)
        let structured = request.questionGroup != nil
        var actionId = UUID().uuidString
        if structured {
            var card = questionCards[key] ?? QuestionCardState()
            if card.lastDecision == decision, card.lastPayload == responsePayload {
                actionId = card.actionId
            }
            card.actionId = actionId
            card.lastDecision = decision
            card.lastPayload = responsePayload
            questionCards[key] = card
        }
        inFlightRuntimeRequestIds.insert(requestId)
        runtimeRequestErrorById.removeValue(forKey: requestId)
        let previousNoticeId = store.lastNotice?.id

        Task {
            defer { inFlightRuntimeRequestIds.remove(requestId) }
            do {
                try await store.respondToRuntimeRequest(
                    sessionId: request.sessionId,
                    requestId: requestId,
                    decision: decision,
                    selectedOptionId: selectedOptionId,
                    responsePayload: responsePayload,
                    clientActionId: actionId
                )
                questionCards.removeValue(forKey: key)
                let emittedNewNotice = store.lastNotice?.id != previousNoticeId
                let resolvedElsewhere = store.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: requestId)
                if !emittedNewNotice && !resolvedElsewhere {
                    if structured {
                        showFeedback(decision == .decline ? "已跳过" : "已提交回答")
                        return
                    }
                    switch decision {
                    case .accept:
                        showFeedback("已允许本次执行")
                    case .acceptForSession:
                        showFeedback("已设为本会话允许")
                    case .acceptAlways:
                        showFeedback("已设为始终允许")
                    case .decline:
                        showFeedback("已拒绝本次请求")
                    case .unknown:
                        showFeedback("已提交审批结果")
                    }
                }
            } catch {
                runtimeRequestErrorById[requestId] = structured ? "提交失败，请重试" : error.localizedDescription
            }
        }
    }
}
