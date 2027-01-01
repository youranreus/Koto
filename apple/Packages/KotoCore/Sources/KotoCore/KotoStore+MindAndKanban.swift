import Foundation
import KotoProtocol

public enum KotoMindMessageReconcileOutcome: Sendable, Equatable {
    case confirmed(turnId: String?)
    case rejected
    case notConfirmed
}

extension KotoStore {
    // MARK: - Mind Session RPC Actions

    @discardableResult
    public func refreshMindSessions(
        limit: Int? = nil,
        query: String? = nil,
        linkedTaskId: String? = nil
    ) async throws -> [KotoMindSession] {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.listMindSessions(
            KotoMindSessionListParams(limit: limit, query: query, linkedTaskId: linkedTaskId)
        )
        let isFiltered = query != nil || linkedTaskId != nil
        if isFiltered {
            for session in result.sessions {
                mindSessionsById[session.sessionId] = session
                try? cache?.upsertMindSession(session)
            }
        } else {
            applyMindSessionsList(result.sessions)
        }
        return result.sessions
    }

    public func resolveMindSession(_ sessionId: String) async throws -> Bool {
        let limit = 200
        let sessions = try await refreshMindSessions(limit: limit)
        if sessions.contains(where: { $0.sessionId == sessionId }) { return true }
        // A full directory cannot establish that an older session was deleted.
        guard sessions.count == limit else { return false }
        try Task.checkCancellation()
        let hub = try requireConnectedHubRouter()
        do {
            let result = try await hub.getMindSession(KotoMindSessionGetParams(sessionId: sessionId))
            try Task.checkCancellation()
            guard result.session.sessionId == sessionId else { return false }
            applyMindSessionDetail(result)
            return true
        } catch let error as KotoCoreError where error.kotoError?.code == .notFound {
            return false
        }
    }

    @discardableResult
    public func openMindSession(
        _ sessionId: String,
        limit: Int? = nil
    ) async throws -> MindSessionDetailState {
        activeSubscribedMindSessionIds.insert(sessionId)
        if mindSessionDetailsById[sessionId] == nil {
            mindSessionDetailsById[sessionId] = MindSessionDetailState(sessionId: sessionId)
        }

        guard hubConnectionState.isConnected, let hubRouter else {
            return mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
        }

        try await hubRouter.subscribeMindSession(sessionId: sessionId)
        let result = try await hubRouter.getMindSession(
            KotoMindSessionGetParams(sessionId: sessionId, limit: limit)
        )
        applyMindSessionDetail(result)
        if var detail = mindSessionDetailsById[sessionId] {
            detail.isSubscribed = true
            mindSessionDetailsById[sessionId] = detail
            return detail
        }
        return mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
    }

    public func subscribeMindSession(_ sessionId: String) async throws {
        activeSubscribedMindSessionIds.insert(sessionId)
        if mindSessionDetailsById[sessionId] == nil {
            mindSessionDetailsById[sessionId] = MindSessionDetailState(sessionId: sessionId)
        }
        guard hubConnectionState.isConnected, let hubRouter else { return }
        try await hubRouter.subscribeMindSession(sessionId: sessionId)
        if var detail = mindSessionDetailsById[sessionId] {
            detail.isSubscribed = true
            mindSessionDetailsById[sessionId] = detail
        }
    }

    public func seedOptimisticMindUserMessage(
        sessionId: String,
        entry: MindTranscriptEntry
    ) {
        var detail = mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
        guard !detail.transcript.contains(where: { $0.id == entry.id }) else { return }
        detail.transcript.append(entry)
        mindSessionDetailsById[sessionId] = detail
    }

    @discardableResult
    public func removeFailedMindUserMessage(
        sessionId: String,
        entryId: String
    ) -> MindTranscriptEntry? {
        guard var detail = mindSessionDetailsById[sessionId],
              let index = detail.transcript.firstIndex(where: { $0.id == entryId }),
              case .userMessage(_, _, _, _, .failed) = detail.transcript[index].kind else {
            return nil
        }
        let removed = detail.transcript.remove(at: index)
        mindSessionDetailsById[sessionId] = detail
        return removed
    }

    /// Resolves the `clientActionId` to use when retrying a failed Mind user message.
    /// Preserves the original `clientActionId` whenever the failure originated from an
    /// unknown send outcome (ADR 0008 idempotency); otherwise falls back to a fresh ID.
    public static func retryClientActionId(
        for entry: MindTranscriptEntry?,
        fallback: String = UUID().uuidString
    ) -> String {
        if let entry,
           case .userMessage(_, _, _, let previousID, .failed(let failure)) = entry.kind,
           failure.shouldPreserveClientActionIdOnRetry,
           let previousID, !previousID.isEmpty {
            return previousID
        }
        return fallback
    }

    /// Retries a failed Mind user message directly, preserving the original `clientActionId`
    /// when the failure originated from an unknown send outcome (ADR 0008).
    @discardableResult
    public func retryFailedMindUserMessage(
        sessionId: String,
        entryId: String,
        attachmentIds: [String]? = nil,
        linkedTaskId: String? = nil,
        references: [KotoMindContextReferenceInput]? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionSendResult {
        guard let removed = removeFailedMindUserMessage(sessionId: sessionId, entryId: entryId),
              case .userMessage(let text, let entryRefs, _, _, _) = removed.kind else {
            throw KotoCoreError.wire(
                KotoError(code: .notFound, message: "未找到可重试的失败消息", retryable: false)
            )
        }
        let resolvedActionId = Self.retryClientActionId(for: removed, fallback: clientActionId)
        let effectiveRefs = references ?? (entryRefs.isEmpty ? nil : entryRefs)
        return try await sendMindMessage(
            sessionId: sessionId,
            text: text,
            attachmentIds: attachmentIds,
            linkedTaskId: linkedTaskId,
            references: effectiveRefs,
            clientActionId: resolvedActionId,
            clearDraft: false
        )
    }

    public static func mindDeliveryError(from error: Error) -> KotoError {
        if case KotoCoreError.decodingFailed = error {
            return KotoError(code: .timeout, message: "尚未收到发送确认", retryable: true)
        }
        if error is CancellationError {
            return KotoError(code: .machineDisconnected, message: "尚未收到发送确认", retryable: true)
        }
        if case KotoCoreError.timeout = error {
            return KotoError(code: .timeout, message: "发送超时，结果暂未确认", retryable: true)
        }
        if case KotoCoreError.transportClosed = error {
            return KotoError(code: .machineDisconnected, message: "连接已断开，结果暂未确认", retryable: true)
        }
        if let coreErr = error as? KotoCoreError, let wireErr = coreErr.kotoError {
            return wireErr
        }
        return KotoError(
            code: .internalError,
            message: "发送失败，请稍后重试",
            retryable: true
        )
    }

    public func reconcileUnknownMindUserMessage(
        sessionId: String,
        entryId: String
    ) async throws -> KotoMindMessageReconcileOutcome {
        let hub = try requireConnectedHubRouter()
        if let item = outbox.first(where: { $0.mind && $0.sessionId == sessionId && Self.actionEntryId($0.id) == entryId && $0.checking }) {
            await resumeOutbox(checkingOnly: item.id)
            if let current = outbox.first(where: { $0.id == item.id }) {
                if current.rejectedMindDelivery { return .rejected }
                guard let receipt = current.mindReceipt else { return .notConfirmed }
                return .confirmed(turnId: receipt.turnId)
            }
            if let entry = mindSessionDetailsById[sessionId]?.transcript.first(where: { $0.id == entryId }),
               case .userMessage(_, _, _, _, .failed(let error)) = entry.kind, !error.isUnknownSendOutcome {
                return .rejected
            }
            return .confirmed(turnId: nil)
        }
        guard let detail = mindSessionDetailsById[sessionId],
              let entry = detail.transcript.first(where: { $0.id == entryId }),
              case .userMessage(let text, let refs, let resolved, let clientActionId, .failed) = entry.kind,
              let actionId = clientActionId, !actionId.isEmpty else {
            return .notConfirmed
        }

        let receipt: KotoMindSessionReceiptResult?
        do {
            let result: KotoMindSessionReceiptResult = try await hub.sendRequest(
                method: "mind.session.receipt",
                params: KotoMindSessionReceiptParams(
                    sessionId: sessionId,
                    clientActionId: actionId
                )
            )
            receipt = (result.sessionId == sessionId && result.clientActionId == actionId) ? result : nil
        } catch let coreError as KotoCoreError where coreError.kotoError?.code == .notFound {
            // Older Hubs expose history without action receipts; never infer delivery by matching text.
            receipt = nil
        }

        if let receipt {
            if receipt.status == .error {
                if var latestDetail = mindSessionDetailsById[sessionId],
                   let index = latestDetail.transcript.firstIndex(where: { $0.id == entryId }) {
                    latestDetail.transcript[index].kind = .userMessage(
                        text: text,
                        references: refs,
                        resolvedReferences: resolved,
                        clientActionId: actionId,
                        deliveryState: .failed(
                            KotoError(code: .internalError, message: "发送失败，请稍后重试", retryable: true)
                        )
                    )
                    mindSessionDetailsById[sessionId] = latestDetail
                }
                return .rejected
            }

            let isAccepted = receipt.confirmed || {
                switch receipt.status {
                case .streaming, .queued, .steered, .complete, .interrupted:
                    return true
                default:
                    return false
                }
            }()
            if isAccepted {
                promotePendingMindUserMessage(
                    sessionId: sessionId,
                    clientActionId: actionId,
                    turnId: receipt.turnId,
                    resolvedReferences: resolved
                )
                if receipt.status == .streaming || receipt.status == .queued || receipt.status == .steered {
                    updateMindSessionStatusLocally(sessionId: sessionId, status: .running)
                }
                _ = try? await openMindSession(sessionId)
                return .confirmed(turnId: receipt.turnId)
            }
        }

        _ = try? await openMindSession(sessionId)
        return .notConfirmed
    }

    public func closeMindSession(_ sessionId: String) async {
        activeSubscribedMindSessionIds.remove(sessionId)
        if var detail = mindSessionDetailsById[sessionId] {
            detail.isSubscribed = false
            mindSessionDetailsById[sessionId] = detail
        }
        if hubConnectionState.isConnected, let hubRouter {
            try? await hubRouter.unsubscribe(channel: "session:\(sessionId)")
        }
    }

    @discardableResult
    public func createMindSession(
        title: String? = nil,
        model: String? = nil,
        provider: String? = nil,
        reasoningEffort: String? = nil,
        initialPrompt: String? = nil,
        linkedTaskId: String? = nil,
        references: [KotoMindContextReferenceInput]? = nil,
        pinnedFocus: [KotoMindContextReferenceInput]? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionCreateResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.createMindSession(
            KotoMindSessionCreateParams(
                title: title,
                model: model,
                provider: provider,
                reasoningEffort: reasoningEffort,
                initialPrompt: initialPrompt,
                linkedTaskId: linkedTaskId,
                references: references,
                pinnedFocus: pinnedFocus
            ),
            clientActionId: clientActionId
        )
        mindSessionsById[result.session.sessionId] = result.session
        try? cache?.upsertMindSession(result.session)

        let detail = MindSessionDetailState(
            sessionId: result.session.sessionId,
            messages: result.messages,
            transcript: result.messages.map(MindTranscriptEntry.init(from:)),
            pinnedFocus: result.session.pinnedFocus ?? [],
            unknownTurn: result.session.unknownTurn,
            activeDraft: nil,
            isSubscribed: activeSubscribedMindSessionIds.contains(result.session.sessionId),
            isStale: false,
            lastSyncedAt: result.session.updatedAt
        )
        mindSessionDetailsById[result.session.sessionId] = detail
        try? cache?.saveMindSessionDetail(detail)
        return result
    }

    public func answerMindQuestion(
        _ request: KotoRuntimeRequest,
        decision: KotoMindQuestionDecision,
        payload: [String: KotoJSONValue],
        clientActionId: String
    ) async throws {
        let hub = try requireConnectedHubRouter()
        let sessionId = request.sessionId
        guard let detail = mindSessionDetailsById[sessionId], !detail.isStale,
              detail.pendingQuestions.contains(request) else {
            throw KotoCoreError.wire(KotoError(code: .conflict, message: "这组问题已失效", retryable: false))
        }
        let response = KotoMindQuestionResponse(requestId: request.requestId, responsePayload: payload, decision: decision)
        do {
            let result = try await hub.sendMindMessage(
                KotoMindSessionSendParams(questionResponse: response, sessionId: sessionId,
                                          text: decision == .decline ? "跳过提问" : "提交回答"),
                clientActionId: clientActionId
            )
            guard result.sessionId == sessionId, result.status != .error, result.status != .unknownOutcome else {
                throw KotoCoreError.wire(KotoError(code: .conflict, message: "未能确认回答", retryable: true))
            }
        } catch {
            try? await refreshMindQuestions(sessionId)
            throw error
        }
        try await refreshMindQuestions(sessionId)
    }

    // An answer changes an older row. The session summary alone cannot retire its card.
    internal func refreshMindQuestions(_ sessionId: String) async throws {
        guard activeSubscribedMindSessionIds.contains(sessionId),
              mindSessionDetailsById[sessionId]?.pendingQuestions.isEmpty == false else { return }
        let hub = try requireConnectedHubRouter()
        let result = try await hub.getMindSession(KotoMindSessionGetParams(sessionId: sessionId))
        guard activeSubscribedMindSessionIds.contains(sessionId), result.session.sessionId == sessionId,
              var detail = mindSessionDetailsById[sessionId] else { return }
        // Merge only terminal updates so intervening live deltas and ordinary sends survive.
        for message in result.messages {
            let entry = MindTranscriptEntry(from: message)
            guard entry.questionHistory != nil,
                  let index = detail.transcript.firstIndex(where: { $0.id == entry.id }) else { continue }
            detail.transcript[index] = entry
            if let i = detail.messages.firstIndex(where: { $0.messageId == message.messageId }) {
                detail.messages[i] = message
            }
        }
        mindSessionDetailsById[sessionId] = detail
        try? cache?.saveMindSessionDetail(detail)
    }

    /// Sends a message to a Mind Session with `clientActionId` pending user bubble in-place promotion
    /// and `@koto://` reference extraction / attachment.
    @discardableResult
    public func sendMindMessage(
        sessionId: String,
        text: String,
        attachmentIds: [String]? = nil,
        attachments: [KotoAttachmentMetadata] = [],
        linkedTaskId: String? = nil,
        references: [KotoMindContextReferenceInput]? = nil,
        clientActionId: String = UUID().uuidString,
        targetTurnId: String? = nil,
        clearDraft: Bool = true
    ) async throws -> KotoMindSessionSendResult {
        let hub = try requireConnectedHubRouter()

        let mergedRefs = Self.mergeMindReferences(explicit: references, inlineText: text)
        let now = ISO8601DateFormatter().string(from: Date())
        let pendingId = Self.actionEntryId(clientActionId)

        var detail = mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
        if !detail.transcript.contains(where: { $0.id == pendingId }) {
            detail.transcript.append(
                MindTranscriptEntry(
                    id: pendingId,
                    messageId: nil,
                    turnId: nil,
                    timestamp: now,
                    kind: .userMessage(
                        text: text,
                        references: mergedRefs,
                        resolvedReferences: [],
                        clientActionId: clientActionId,
                        deliveryState: .pending
                    )
                )
            )
            mindSessionDetailsById[sessionId] = detail
        }

        if clearDraft {
            setComposerDraft("", for: "mind:\(sessionId)")
        }

        let tracked = trackDelivery(id: clientActionId, session: sessionId, text: text, mind: true,
                                    attachments: attachments, references: mergedRefs, linkedTaskId: linkedTaskId)
        do {
            let result = try await hub.sendMindMessage(
                KotoMindSessionSendParams(
                    mode: targetTurnId == nil ? nil : .steer,
                    targetTurnId: targetTurnId,
                    sessionId: sessionId,
                    text: text,
                    attachmentIds: attachments.isEmpty ? attachmentIds : attachments.map(\.attachmentId),
                    linkedTaskId: linkedTaskId,
                    references: references
                ),
                clientActionId: clientActionId
            )
            promotePendingMindUserMessage(
                sessionId: sessionId,
                clientActionId: clientActionId,
                turnId: result.turnId,
                messageId: result.messageId,
                status: result.status,
                resolvedReferences: result.resolvedReferences ?? []
            )
            if result.status == .streaming || result.status == .queued || result.status == .steered {
                updateMindSessionStatusLocally(sessionId: sessionId, status: .running)
            }
            finishDelivery(tracked)
            return result
        } catch {
            finishDelivery(tracked, error: error)
            let kotoError = Self.mindDeliveryError(from: error)
            markPendingMindUserMessageFailed(
                sessionId: sessionId,
                clientActionId: clientActionId,
                error: kotoError
            )
            throw error
        }
    }

    @discardableResult
    public func interruptMindSession(
        sessionId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionInterruptResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.interruptMindSession(
            KotoMindSessionInterruptParams(sessionId: sessionId),
            clientActionId: clientActionId
        )
        if result.interrupted {
            updateMindSessionStatusLocally(sessionId: sessionId, status: .idle)
            if var detail = mindSessionDetailsById[sessionId] {
                detail.activeDraft = nil
                mindSessionDetailsById[sessionId] = detail
            }
        }
        return result
    }

    @discardableResult
    public func deleteMindSession(
        sessionId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionDeleteResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.deleteMindSession(
            KotoMindSessionDeleteParams(sessionId: sessionId),
            clientActionId: clientActionId
        )
        removeMindSessionLocally(sessionId: sessionId)
        return result
    }

    @discardableResult
    public func renameMindSession(
        sessionId: String,
        title: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSession {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.renameMindSession(
            KotoMindSessionRenameParams(sessionId: sessionId, title: title),
            clientActionId: clientActionId
        )
        mindSessionsById[result.session.sessionId] = result.session
        try? cache?.upsertMindSession(result.session)
        return result.session
    }

    // MARK: - Mind Session Pin Focus RPC Actions

    @discardableResult
    public func listMindSessionPins(sessionId: String) async throws -> [KotoMindPinnedFocusItem] {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.listMindSessionPins(KotoMindSessionPinListParams(sessionId: sessionId))
        applyMindSessionPins(sessionId: sessionId, pinnedFocus: result.pinnedFocus)
        return result.pinnedFocus
    }

    @discardableResult
    public func addMindSessionPin(
        sessionId: String,
        uri: String,
        label: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionPinAddResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.addMindSessionPin(
            KotoMindSessionPinAddParams(sessionId: sessionId, uri: uri, label: label),
            clientActionId: clientActionId
        )
        applyMindSessionPins(sessionId: sessionId, pinnedFocus: result.pinnedFocus)
        return result
    }

    @discardableResult
    public func removeMindSessionPin(
        sessionId: String,
        uri: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindSessionPinRemoveResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.removeMindSessionPin(
            KotoMindSessionPinRemoveParams(sessionId: sessionId, uri: uri),
            clientActionId: clientActionId
        )
        applyMindSessionPins(sessionId: sessionId, pinnedFocus: result.pinnedFocus)
        return result
    }

    @discardableResult
    public func setMindSessionPins(
        sessionId: String,
        items: [KotoMindContextReferenceInput],
        clientActionId: String = UUID().uuidString
    ) async throws -> [KotoMindPinnedFocusItem] {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.setMindSessionPins(
            KotoMindSessionPinSetParams(sessionId: sessionId, items: items),
            clientActionId: clientActionId
        )
        applyMindSessionPins(sessionId: sessionId, pinnedFocus: result.pinnedFocus)
        return result.pinnedFocus
    }

    /// Explicitly resolves a crashed/unknown Mind turn (`prompt.resolve_unknown`),
    /// never silently replaying unconfirmed turns (ADR-0003).
    @discardableResult
    public func resolveUnknownMindPrompt(
        sessionId: String,
        admissionId: String,
        executionGeneration: Int,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMindPromptResolveUnknownResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.resolveUnknownMindPrompt(
            KotoMindPromptResolveUnknownParams(
                sessionId: sessionId,
                admissionId: admissionId,
                executionGeneration: executionGeneration
            ),
            clientActionId: clientActionId
        )
        applyMindTurnResolvedUnknown(result)
        return result
    }

    // MARK: - Personal agent pairing

    public func refreshMindBinding() async throws {
        let hub = try requireConnectedHubRouter()
        let status: KotoMindBindingStatus = try await hub.sendRequest(method: "mind.binding.get", params: [String: String]())
        guard !Task.isCancelled, isHubConnected else { return }
        if mindBinding?.bindingId != status.bindingId {
            kanbanBoard = nil
            kanbanTasksById.removeAll()
            kanbanUnreadCount = 0
        }
        mindBinding = status
        if status.sessionId != nil { Task { try? await self.refreshMindApprovals() } }
    }

    public func mindAvatar(bindingId: String, revision: String) async throws -> KotoMindAvatar? {
        struct Response: Decodable, Sendable {
            let revision: String?
            let appearance: KotoMindAvatar?
        }
        let hub = try requireConnectedHubRouter()
        let result: Response = try await hub.sendRequest(method: "mind.avatar.get", params: ["bindingId": bindingId])
        guard result.revision == revision, mindBinding?.avatarRevision == revision,
              mindBinding?.bindingId == bindingId else { return nil }
        return result.appearance
    }

    public func mindPairingCommand() async throws -> String {
        let hub = try requireConnectedHubRouter()
        guard let url = hubCredential?.hubUrl,
              url.range(of: #"^https?://[a-zA-Z0-9.\-:\[\]]+/?$"#, options: .regularExpression) != nil else {
            throw KotoCoreError.invalidHubEndpoint("请检查 Hub 地址")
        }
        let result: KotoMindBindingPairResult = try await hub.sendRequest(
            method: "mind.binding.pair", params: [String: String](), clientActionId: UUID().uuidString
        )
        guard result.code.range(of: #"^[a-zA-Z0-9_-]+$"#, options: .regularExpression) != nil else {
            throw KotoCoreError.invalidEnrollURI("请重新生成配对命令")
        }
        let origin = url.hasSuffix("/") ? String(url.dropLast()) : url
        return "koto-pa connect --hub \(origin) --code \(result.code)"
    }

    public func renameMind(_ name: String) async throws {
        let hub = try requireConnectedHubRouter()
        mindBinding = try await hub.sendRequest(
            method: "mind.binding.update",
            params: KotoMindBindingUpdateParams(displayName: name.isEmpty ? Self.defaultAssistantDisplayName : name),
            clientActionId: UUID().uuidString
        )
    }

    public func updateMindAccess(_ params: KotoMindBindingUpdateParams) async throws {
        let hub = try requireConnectedHubRouter()
        mindBinding = try await hub.sendRequest(
            method: "mind.binding.update", params: params, clientActionId: UUID().uuidString
        )
    }

    public func disconnectMind(bindingId: String) async throws {
        let hub = try requireConnectedHubRouter()
        mindBinding = try await hub.sendRequest(
            method: "mind.binding.disconnect",
            params: KotoMindBindingDisconnectParams(bindingId: bindingId),
            clientActionId: UUID().uuidString
        )
    }

    // MARK: - Task Kanban Board RPC Actions

    @discardableResult
    public func refreshKanbanBoard(
        includeDone: Bool? = nil,
        status: KotoKanbanTaskStatus? = nil
    ) async throws -> KotoKanbanBoardSnapshot {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.fetchKanbanBoard(
            KotoKanbanBoardGetParams(includeDone: includeDone, status: status)
        )
        applyKanbanBoardSnapshot(result.board)
        return result.board
    }

    @discardableResult
    public func getKanbanTask(taskId: String) async throws -> KotoKanbanTask {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.getKanbanTask(KotoKanbanTaskGetParams(taskId: taskId))
        upsertKanbanTaskLocally(result.task)
        return result.task
    }

    @discardableResult
    public func createKanbanTask(
        title: String,
        description: String? = nil,
        status: KotoKanbanTaskStatus? = nil,
        priority: KotoKanbanTaskPriority? = nil,
        labels: [String]? = nil,
        parentIds: [String]? = nil,
        scheduledUntil: String? = nil,
        scheduleReason: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTask {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.createKanbanTask(
            KotoKanbanTaskCreateParams(
                title: title,
                description: description,
                status: status,
                priority: priority,
                labels: labels,
                parentIds: parentIds,
                scheduledUntil: scheduledUntil,
                scheduleReason: scheduleReason
            ),
            clientActionId: clientActionId
        )
        upsertKanbanTaskLocally(result.task)
        return result.task
    }

    @discardableResult
    public func updateKanbanTask(
        taskId: String,
        title: String? = nil,
        description: String? = nil,
        status: KotoKanbanTaskStatus? = nil,
        priority: KotoKanbanTaskPriority? = nil,
        labels: [String]? = nil,
        scheduledUntil: String? = nil,
        scheduleReason: String? = nil,
        clearSchedule: Bool? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTask {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.updateKanbanTask(
            KotoKanbanTaskUpdateParams(
                taskId: taskId,
                title: title,
                description: description,
                status: status,
                priority: priority,
                labels: labels,
                scheduledUntil: scheduledUntil,
                scheduleReason: scheduleReason,
                clearSchedule: clearSchedule
            ),
            clientActionId: clientActionId
        )
        upsertKanbanTaskLocally(result.task)
        return result.task
    }

    @discardableResult
    public func transitionKanbanTask(
        taskId: String,
        status: KotoKanbanTaskStatus,
        until: String? = nil,
        reason: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTask {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.transitionKanbanTask(
            KotoKanbanTaskTransitionParams(
                taskId: taskId,
                status: status,
                until: until,
                reason: reason
            ),
            clientActionId: clientActionId
        )
        upsertKanbanTaskLocally(result.task)
        return result.task
    }

    @discardableResult
    public func scheduleKanbanTask(
        taskId: String,
        until: String? = nil,
        reason: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTask {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.scheduleKanbanTask(
            KotoKanbanTaskScheduleParams(
                taskId: taskId,
                until: until,
                reason: reason
            ),
            clientActionId: clientActionId
        )
        upsertKanbanTaskLocally(result.task)
        return result.task
    }

    @discardableResult
    public func addKanbanTaskComment(
        taskId: String,
        body: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskCommentAddResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.addKanbanTaskComment(
            KotoKanbanTaskCommentAddParams(taskId: taskId, body: body),
            clientActionId: clientActionId
        )
        upsertKanbanTaskLocally(result.task)
        return result
    }

    @discardableResult
    public func deleteKanbanTask(
        taskId: String,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskDeleteResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.deleteKanbanTask(
            KotoKanbanTaskDeleteParams(taskId: taskId),
            clientActionId: clientActionId
        )
        removeKanbanTaskLocally(taskId: taskId)
        return result
    }

    /// One-click transition from a Kanban Task into a Mind Session with injected
    /// `koto://kanban/<taskId>` structured reference and bidirectional link.
    @discardableResult
    public func openMindSessionForTask(
        taskId: String,
        mindSessionId: String? = nil,
        createNew: Bool? = nil,
        initialPrompt: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoKanbanTaskOpenMindSessionResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.openMindSessionForTask(
            KotoKanbanTaskOpenMindSessionParams(
                taskId: taskId,
                mindSessionId: mindSessionId,
                createNew: createNew,
                initialPrompt: initialPrompt
            ),
            clientActionId: clientActionId
        )
        upsertKanbanTaskLocally(result.task)
        mindSessionsById[result.session.sessionId] = result.session
        try? cache?.upsertMindSession(result.session)
        return result
    }

    // MARK: - Deterministic Reducers for Mind & Kanban

    public func applyMindSessionsList(_ sessions: [KotoMindSession]) {
        var next: [String: KotoMindSession] = [:]
        for session in sessions {
            next[session.sessionId] = session
        }
        mindSessionsById = next
        try? cache?.saveMindSessions(sessions, replaceAll: true)
    }

    public func applyMindSessionDetail(_ result: KotoMindSessionGetResult) {
        let session = result.session
        let sessionId = session.sessionId
        // A recovery read may race an unknown-turn event. Never make the
        // composer writable again using a snapshot from before that event.
        if let current = mindSessionsById[sessionId], current.status == .unknownTurn,
           session.status != .unknownTurn, current.updatedAt >= session.updatedAt {
            return
        }
        mindSessionsById[sessionId] = session
        try? cache?.upsertMindSession(session)

        let existingPendingOrFailed: [MindTranscriptEntry] = (mindSessionDetailsById[sessionId]?.transcript ?? []).filter { entry in
            if case .userMessage(_, _, _, _, let state) = entry.kind {
                if case .confirmed = state { return false }
                return true
            }
            return false
        }

        let messages = result.messages.map { preservingMindResolution($0) }
        // The send response binds an operation to its message. Preserve that identity across snapshots.
        var localByMessage: [String: MindTranscriptEntry] = [:]
        for entry in mindSessionDetailsById[sessionId]?.transcript ?? [] {
            if let id = entry.messageId, case .userMessage(_, _, _, .some, .confirmed) = entry.kind {
                localByMessage[id] = entry
            }
        }
        var transcript = messages.map { MindTranscriptEntry(from: $0, local: localByMessage[$0.messageId]) }
        for pending in existingPendingOrFailed {
            if !transcript.contains(where: { $0.id == pending.id }) {
                transcript.append(pending)
            }
        }

        var active = mindSessionDetailsById[sessionId]?.activeDraft
        if let rows = result.activeMessages {
            if rows.isEmpty {
                if session.status != .running { active = nil }
            } else {
                var draft = MindActiveTurnDraft(sessionId: sessionId)
                draft.restore(rows)
                active = draft
            }
        }
        if let id = result.activeTurnId, active?.turnId != id {
            active = MindActiveTurnDraft(sessionId: sessionId, turnId: id)
        }
        let detail = MindSessionDetailState(
            sessionId: sessionId,
            messages: messages,
            transcript: transcript,
            pinnedFocus: result.pinnedFocus ?? session.pinnedFocus ?? [],
            unknownTurn: result.unknownTurn ?? session.unknownTurn,
            activeDraft: active,
            isSubscribed: activeSubscribedMindSessionIds.contains(sessionId),
            isStale: false,
            lastSyncedAt: session.updatedAt
        )
        mindSessionDetailsById[sessionId] = detail
        try? cache?.saveMindSessionDetail(detail)
    }

    public func applyKanbanBoardSnapshot(_ board: KotoKanbanBoardSnapshot) {
        kanbanBoard = board
        kanbanUnreadCount = board.unreadCount
        var nextTasks: [String: KotoKanbanTask] = [:]
        for task in board.tasks {
            nextTasks[task.taskId] = task
        }
        kanbanTasksById = nextTasks
        try? cache?.saveKanbanBoard(board)
    }

    public func markPendingMindUserMessageFailed(
        sessionId: String,
        clientActionId: String,
        error: KotoError
    ) {
        guard var detail = mindSessionDetailsById[sessionId] else { return }
        let targetId = Self.actionEntryId(clientActionId)
        guard let index = detail.transcript.firstIndex(where: { $0.id == targetId }) else { return }
        if case .userMessage(let text, let refs, let resolved, let actionId, .pending) = detail.transcript[index].kind {
            detail.transcript[index].kind = .userMessage(
                text: text,
                references: refs,
                resolvedReferences: resolved,
                clientActionId: actionId,
                deliveryState: .failed(error)
            )
            mindSessionDetailsById[sessionId] = detail
        }
    }

    // MARK: - Internal Mind & Kanban Event Reducers

    func mergeMindMessage(_ message: KotoMindMessage) {
        let session = message.sessionId
        var detail = mindSessionDetailsById[session] ?? MindSessionDetailState(sessionId: session)
        let entry = MindTranscriptEntry(from: message)
        if let i = detail.messages.firstIndex(where: { $0.messageId == message.messageId }) {
            detail.messages[i] = message
        } else {
            detail.messages.append(message)
        }
        if let i = detail.transcript.firstIndex(where: { $0.messageId == message.messageId }) {
            detail.transcript[i] = MindTranscriptEntry(from: message, local: detail.transcript[i])
        } else {
            detail.transcript.append(entry)
        }
        if message.role == .assistant, message.approval == nil, message.questionRequest == nil,
           let draft = detail.activeDraft, draft.turnId == message.turnId {
            detail.activeDraft = MindActiveTurnDraft(sessionId: session, turnId: draft.turnId)
        }
        mindSessionDetailsById[session] = detail
        try? cache?.saveMindSessionDetail(detail)
    }

    internal func reduceMindHubEvent(_ eventType: KotoHubEventType, frame: KotoEventFrame) {
        switch eventType {
        case .mindApprovalUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoMindApprovalUpdatedPayload.self, from: frame.payload) {
                mergeMindRequest(payload.approval.asMessage)
            }

        case .mindMessageAssistant, .mindMessageUser:
            if let payload = try? KotoJSONCodec.decode(KotoMindMessageAssistantPayload.self, from: frame.payload) {
                mergeMindMessage(payload.message)
            }

        case .mindSessionCreated, .mindSessionUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoMindSessionUpdatedPayload.self, from: frame.payload) {
                let session = payload.session
                if session.sessionId == mindBinding?.sessionId { Task { try? await self.refreshMindApprovals() } }
                mindSessionsById[session.sessionId] = session
                try? cache?.upsertMindSession(session)
                if var detail = mindSessionDetailsById[session.sessionId] {
                    if let pins = session.pinnedFocus {
                        detail.pinnedFocus = pins
                    }
                    detail.unknownTurn = session.unknownTurn
                    if !detail.pendingQuestions.isEmpty {
                        Task { try? await self.refreshMindQuestions(session.sessionId) }
                    }
                    mindSessionDetailsById[session.sessionId] = detail
                    try? cache?.saveMindSessionDetail(detail)
                }
            }

        case .mindSessionDeleted:
            if let payload = try? KotoJSONCodec.decode(KotoMindSessionDeletedPayload.self, from: frame.payload) {
                removeMindSessionLocally(sessionId: payload.sessionId)
            }

        case .mindSessionPinsUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoMindSessionPinsUpdatedPayload.self, from: frame.payload) {
                applyMindSessionPins(sessionId: payload.sessionId, pinnedFocus: payload.pinnedFocus)
            }

        case .mindTurnStarted:
            if case .string(let sessionId) = frame.payload["sessionId"] {
                let turnId: String?
                if case .string(let rawTurnId) = frame.payload["turnId"] {
                    turnId = rawTurnId
                } else {
                    turnId = nil
                }
                updateMindSessionStatusLocally(sessionId: sessionId, status: .running)
                var detail = mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
                detail.activeDraft = MindActiveTurnDraft(
                    sessionId: sessionId,
                    turnId: turnId,
                    text: "",
                    reasoning: "",
                    toolProgress: [],
                    statusMessage: nil,
                    updatedAt: frame.timestamp
                )
                mindSessionDetailsById[sessionId] = detail
            }

        case .mindTurnCompleted:
            if let payload = try? KotoJSONCodec.decode(KotoMindTurnCompletedPayload.self, from: frame.payload) {
                let sessionId = payload.sessionId
                var detail = mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
                if let active = detail.activeDraft?.turnId, let ended = payload.turnId, active != ended { return }
                detail.activeDraft = nil

                let rows = payload.timeline ?? payload.message.map { [$0] } ?? []
                for incoming in rows {
                    let message = preservingMindResolution(incoming)
                    if let index = detail.messages.firstIndex(where: { $0.messageId == message.messageId }) {
                        detail.messages[index] = message
                    } else {
                        detail.messages.append(message)
                    }
                    let entry = MindTranscriptEntry(from: message)
                    if let idx = detail.transcript.firstIndex(where: { $0.id == entry.id }) {
                        detail.transcript[idx] = entry
                    } else {
                        detail.transcript.append(entry)
                    }
                }
                if rows.isEmpty && (!payload.text.isEmpty || !(payload.reasoning ?? "").isEmpty) {
                    let entryId = payload.turnId.map { "turn:\($0)" } ?? "hubseq:\(frame.seq)"
                    let entry = MindTranscriptEntry(
                        id: entryId,
                        messageId: nil,
                        turnId: payload.turnId,
                        timestamp: frame.timestamp,
                        kind: .assistantMessage(
                            text: payload.text,
                            reasoning: payload.reasoning,
                            status: payload.status
                        )
                    )
                    if let idx = detail.transcript.firstIndex(where: { $0.id == entry.id }) {
                        detail.transcript[idx] = entry
                    } else {
                        detail.transcript.append(entry)
                    }
                }

                mindSessionDetailsById[sessionId] = detail
                try? cache?.saveMindSessionDetail(detail)
                updateMindSessionStatusLocally(
                    sessionId: sessionId,
                    status: payload.status == .error ? .error : .idle
                )
                // A turn started on another client has no local optimistic user row.
                if activeSubscribedMindSessionIds.contains(sessionId), let turn = payload.turnId,
                   !detail.transcript.contains(where: { entry in
                       if case .userMessage = entry.kind { return entry.turnId == turn }
                       return false
                   }) {
                    Task { try? await self.openMindSession(sessionId) }
                }
            }

        case .mindTurnUnknown:
            if let payload = try? KotoJSONCodec.decode(KotoMindTurnUnknownPayload.self, from: frame.payload) {
                let unknown = payload.unknownTurn
                let sessionId = unknown.sessionId
                if let existing = mindSessionsById[sessionId] {
                    let updated = KotoMindSession(
                        sessionId: existing.sessionId,
                        title: existing.title,
                        status: .unknownTurn,
                        messageCount: existing.messageCount,
                        model: existing.model,
                        provider: existing.provider,
                        reasoningEffort: existing.reasoningEffort,
                        unknownTurn: unknown,
                        linkedTaskIds: existing.linkedTaskIds,
                        pinnedFocus: existing.pinnedFocus,
                        createdAt: existing.createdAt,
                        updatedAt: frame.timestamp
                    )
                    mindSessionsById[sessionId] = updated
                    try? cache?.upsertMindSession(updated)
                }
                var detail = mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
                if activeSubscribedMindSessionIds.contains(sessionId) { Task { try? await self.openMindSession(sessionId) } }
                detail.unknownTurn = unknown
                detail.activeDraft = nil
                mindSessionDetailsById[sessionId] = detail
                try? cache?.saveMindSessionDetail(detail)
            }

        case .mindTurnResolvedUnknown:
            if let payload = try? KotoJSONCodec.decode(KotoMindPromptResolveUnknownResult.self, from: frame.payload) {
                applyMindTurnResolvedUnknown(payload)
            }

        case .mindSettingsUpdated:
            Task { try? await self.refreshMindBinding() }
        default:
            break
        }
    }

    internal func reduceMindEphemeralFrame(
        _ frame: KotoEphemeralFrame,
        into modified: inout [String: MindSessionDetailState]
    ) {
        let eventType = decodeEnum(KotoMindEphemeralEventType.self, rawValue: frame.event)
        let sessionIdFromChannel = Self.sessionId(fromChannel: frame.channel)

        switch eventType {
        case .mindMessageDelta:
            guard let payload = try? KotoJSONCodec.decode(KotoMindMessageDeltaPayload.self, from: frame.payload) else {
                return
            }
            let sessionId = sessionIdFromChannel ?? payload.sessionId
            var detail = modified[sessionId]
                ?? mindSessionDetailsById[sessionId]
                ?? MindSessionDetailState(sessionId: sessionId)
            var draft = detail.activeDraft ?? MindActiveTurnDraft(sessionId: sessionId, turnId: payload.turnId)
            if let turnId = payload.turnId {
                if draft.turnId != nil && draft.turnId != turnId {
                    draft = MindActiveTurnDraft(sessionId: sessionId, turnId: turnId)
                } else {
                    draft.turnId = turnId
                }
            }
            draft.append(payload)
            draft.updatedAt = frame.timestamp
            detail.activeDraft = draft
            modified[sessionId] = detail

        case .mindReasoningDelta:
            guard let payload = try? KotoJSONCodec.decode(KotoMindReasoningDeltaPayload.self, from: frame.payload) else {
                return
            }
            let sessionId = sessionIdFromChannel ?? payload.sessionId
            var detail = modified[sessionId]
                ?? mindSessionDetailsById[sessionId]
                ?? MindSessionDetailState(sessionId: sessionId)
            var draft = detail.activeDraft ?? MindActiveTurnDraft(sessionId: sessionId, turnId: payload.turnId)
            if let turnId = payload.turnId, draft.turnId == nil {
                draft.turnId = turnId
            }
            draft.reasoning += payload.delta
            draft.updatedAt = frame.timestamp
            detail.activeDraft = draft
            modified[sessionId] = detail

        case .mindToolProgress:
            guard let payload = try? KotoJSONCodec.decode(KotoMindToolProgressPayload.self, from: frame.payload) else {
                return
            }
            let sessionId = sessionIdFromChannel ?? payload.sessionId
            var detail = modified[sessionId]
                ?? mindSessionDetailsById[sessionId]
                ?? MindSessionDetailState(sessionId: sessionId)
            var draft = detail.activeDraft ?? MindActiveTurnDraft(sessionId: sessionId, turnId: payload.turnId)
            if let rows = payload.timeline { draft.restore(rows) }
            if let toolCallId = payload.toolCallId,
               let idx = draft.toolProgress.firstIndex(where: { $0.toolCallId == toolCallId }) {
                draft.toolProgress[idx] = payload
            } else {
                draft.toolProgress.append(payload)
            }
            draft.updatedAt = frame.timestamp
            detail.activeDraft = draft
            modified[sessionId] = detail

        case .mindStatusUpdate:
            let sessionId: String?
            if let fromChannel = sessionIdFromChannel {
                sessionId = fromChannel
            } else if case .string(let payloadSid) = frame.payload["sessionId"] {
                sessionId = payloadSid
            } else {
                sessionId = nil
            }
            guard let sessionId else { return }
            var detail = modified[sessionId]
                ?? mindSessionDetailsById[sessionId]
                ?? MindSessionDetailState(sessionId: sessionId)
            var draft = detail.activeDraft ?? MindActiveTurnDraft(sessionId: sessionId)
            if case .string(let msg) = frame.payload["message"] {
                draft.statusMessage = msg
            }
            draft.updatedAt = frame.timestamp
            detail.activeDraft = draft
            modified[sessionId] = detail

        case .unknown:
            break
        }
    }

    internal func reduceKanbanHubEvent(_ eventType: KotoHubEventType, frame: KotoEventFrame) {
        switch eventType {
        case .kanbanTaskCreated, .kanbanTaskUpdated, .kanbanTaskCommented, .kanbanTaskUnblocked:
            if let payload = try? KotoJSONCodec.decode(KotoKanbanTaskEventPayload.self, from: frame.payload) {
                if let unread = payload.unreadCount {
                    kanbanUnreadCount = unread
                }
                upsertKanbanTaskLocally(
                    payload.task,
                    latestEventId: payload.kanbanEventId,
                    updatedAt: frame.timestamp
                )
            }

        case .kanbanTaskDeleted:
            if let payload = try? KotoJSONCodec.decode(KotoKanbanTaskDeletedPayload.self, from: frame.payload) {
                if let unread = payload.unreadCount {
                    kanbanUnreadCount = unread
                }
                removeKanbanTaskLocally(
                    taskId: payload.taskId,
                    latestEventId: payload.kanbanEventId,
                    updatedAt: frame.timestamp
                )
            }

        case .kanbanBoardSynced:
            if let rawBoard = frame.payload["board"],
               let board = try? KotoJSONCodec.decode(KotoKanbanBoardSnapshot.self, from: rawBoard) {
                applyKanbanBoardSnapshot(board)
            } else {
                if case .int(let unread) = frame.payload["unreadCount"] {
                    kanbanUnreadCount = unread
                }
                if hubConnectionState.isConnected {
                    Task { @MainActor [weak self] in
                        _ = try? await self?.refreshKanbanBoard()
                    }
                }
            }

        default:
            break
        }
    }

    // MARK: - Internal Helpers

    internal func markAllMindSessionDetailsStaleLocally() {
        approvalRefreshGeneration += 1
        verifiedMindApprovals.removeAll()
        for (sessionId, var detail) in mindSessionDetailsById {
            detail.isStale = true
            mindSessionDetailsById[sessionId] = detail
        }
        try? cache?.markAllMindSessionDetailsStale()
    }

    internal func markAllMindSubscriptionsInactive() {
        for (sessionId, var detail) in mindSessionDetailsById {
            detail.isSubscribed = false
            mindSessionDetailsById[sessionId] = detail
        }
    }

    private func promotePendingMindUserMessage(
        sessionId: String,
        clientActionId: String,
        turnId: String?,
        messageId: String? = nil,
        status: KotoMindTurnStatus? = nil,
        resolvedReferences: [KotoMindResolvedReference]
    ) {
        guard var detail = mindSessionDetailsById[sessionId] else { return }
        let targetId = Self.actionEntryId(clientActionId)
        guard let idx = detail.transcript.firstIndex(where: { $0.id == targetId }) else { return }
        if case .userMessage(let text, let refs, _, let actionId, _) = detail.transcript[idx].kind {
            if let messageId, detail.transcript.contains(where: { $0.messageId == messageId }) {
                detail.transcript.remove(at: idx)
                mindSessionDetailsById[sessionId] = detail
                try? cache?.saveMindSessionDetail(detail)
                return
            }
            detail.transcript[idx].messageId = messageId
            detail.transcript[idx].inputStatus = status
            detail.transcript[idx].turnId = turnId
            detail.transcript[idx].kind = .userMessage(
                text: text,
                references: refs,
                resolvedReferences: resolvedReferences,
                clientActionId: actionId,
                deliveryState: .confirmed(seq: lastHubSeq)
            )
            mindSessionDetailsById[sessionId] = detail
            try? cache?.saveMindSessionDetail(detail)
        }
    }

    private func applyMindSessionPins(
        sessionId: String,
        pinnedFocus: [KotoMindPinnedFocusItem]
    ) {
        if let existing = mindSessionsById[sessionId] {
            let updated = KotoMindSession(
                sessionId: existing.sessionId,
                title: existing.title,
                status: existing.status,
                messageCount: existing.messageCount,
                model: existing.model,
                provider: existing.provider,
                reasoningEffort: existing.reasoningEffort,
                unknownTurn: existing.unknownTurn,
                linkedTaskIds: existing.linkedTaskIds,
                pinnedFocus: pinnedFocus,
                createdAt: existing.createdAt,
                updatedAt: existing.updatedAt
            )
            mindSessionsById[sessionId] = updated
            try? cache?.upsertMindSession(updated)
        }
        var detail = mindSessionDetailsById[sessionId] ?? MindSessionDetailState(sessionId: sessionId)
        detail.pinnedFocus = pinnedFocus
        mindSessionDetailsById[sessionId] = detail
        try? cache?.saveMindSessionDetail(detail)
    }

    private func applyMindTurnResolvedUnknown(_ result: KotoMindPromptResolveUnknownResult) {
        let sessionId = result.sessionId
        let stillUnknown = result.status == .unknownOutcome
        if let existing = mindSessionsById[sessionId] {
            let updated = KotoMindSession(
                sessionId: existing.sessionId,
                title: existing.title,
                status: stillUnknown ? .unknownTurn : .idle,
                messageCount: existing.messageCount,
                model: existing.model,
                provider: existing.provider,
                reasoningEffort: existing.reasoningEffort,
                unknownTurn: stillUnknown ? existing.unknownTurn : nil,
                linkedTaskIds: existing.linkedTaskIds,
                pinnedFocus: existing.pinnedFocus,
                createdAt: existing.createdAt,
                updatedAt: existing.updatedAt
            )
            mindSessionsById[sessionId] = updated
            try? cache?.upsertMindSession(updated)
        }
        if var detail = mindSessionDetailsById[sessionId] {
            if !stillUnknown {
                detail.unknownTurn = nil
            }
            mindSessionDetailsById[sessionId] = detail
            try? cache?.saveMindSessionDetail(detail)
        }
    }

    private func updateMindSessionStatusLocally(
        sessionId: String,
        status: KotoMindSessionStatus
    ) {
        guard let existing = mindSessionsById[sessionId], existing.status != status else { return }
        let updated = KotoMindSession(
            sessionId: existing.sessionId,
            title: existing.title,
            status: status,
            messageCount: existing.messageCount,
            model: existing.model,
            provider: existing.provider,
            reasoningEffort: existing.reasoningEffort,
            unknownTurn: status == .unknownTurn ? existing.unknownTurn : nil,
            linkedTaskIds: existing.linkedTaskIds,
            pinnedFocus: existing.pinnedFocus,
            createdAt: existing.createdAt,
            updatedAt: existing.updatedAt
        )
        mindSessionsById[sessionId] = updated
        try? cache?.upsertMindSession(updated)
    }

    private func removeMindSessionLocally(sessionId: String) {
        activeSubscribedMindSessionIds.remove(sessionId)
        mindSessionsById.removeValue(forKey: sessionId)
        mindSessionDetailsById.removeValue(forKey: sessionId)
        composerDrafts.removeValue(forKey: "mind:\(sessionId)")
        try? cache?.deleteMindSession(sessionId: sessionId)
    }

    private func upsertKanbanTaskLocally(
        _ task: KotoKanbanTask,
        latestEventId: Int? = nil,
        updatedAt: String? = nil
    ) {
        kanbanTasksById[task.taskId] = task
        rebuildAndPersistKanbanBoardSnapshot(
            latestEventId: latestEventId,
            updatedAt: updatedAt ?? task.updatedAt
        )
    }

    private func removeKanbanTaskLocally(
        taskId: String,
        latestEventId: Int? = nil,
        updatedAt: String? = nil
    ) {
        kanbanTasksById.removeValue(forKey: taskId)
        rebuildAndPersistKanbanBoardSnapshot(
            latestEventId: latestEventId,
            updatedAt: updatedAt ?? ISO8601DateFormatter().string(from: Date())
        )
    }

    private func rebuildAndPersistKanbanBoardSnapshot(
        latestEventId: Int?,
        updatedAt: String
    ) {
        let allTasks = kanbanTasks
        let columns: [KotoKanbanBoardColumn]
        if let existingColumns = kanbanBoard?.columns, !existingColumns.isEmpty {
            columns = existingColumns.map { col in
                let count = allTasks.filter { $0.status == col.status }.count
                return KotoKanbanBoardColumn(status: col.status, title: col.title, taskCount: count)
            }
        } else {
            let defaultStatuses: [(KotoKanbanTaskStatus, String)] = [
                (.triage, "Triage"),
                (.todo, "Todo"),
                (.ready, "Ready"),
                (.inProgress, "In Progress"),
                (.review, "Review"),
                (.scheduled, "Scheduled"),
                (.blocked, "Blocked"),
                (.done, "Done"),
                (.cancelled, "Cancelled"),
            ]
            columns = defaultStatuses.map { status, title in
                KotoKanbanBoardColumn(
                    status: status,
                    title: title,
                    taskCount: allTasks.filter { $0.status == status }.count
                )
            }
        }
        let snapshot = KotoKanbanBoardSnapshot(
            boardId: kanbanBoard?.boardId ?? "primary",
            columns: columns,
            tasks: allTasks,
            latestKanbanEventId: max(kanbanBoard?.latestKanbanEventId ?? 0, latestEventId ?? 0),
            unreadCount: kanbanUnreadCount,
            epochId: hubEpochId ?? kanbanBoard?.epochId ?? "hub-unknown",
            hubSeq: max(kanbanBoard?.hubSeq ?? 0, lastHubSeq),
            updatedAt: updatedAt
        )
        kanbanBoard = snapshot
        try? cache?.saveKanbanBoard(snapshot)
    }

    private static func mergeMindReferences(
        explicit: [KotoMindContextReferenceInput]?,
        inlineText: String
    ) -> [KotoMindContextReferenceInput] {
        var seen = Set<String>()
        var result: [KotoMindContextReferenceInput] = []
        for item in explicit ?? [] {
            let canonical = KotoURIParser.canonicalizeContextReferenceURI(item.uri) ?? item.uri
            if seen.insert(canonical).inserted {
                result.append(KotoMindContextReferenceInput(uri: canonical, label: item.label))
            }
        }
        for uri in KotoURIParser.extractInlineContextReferenceURIs(from: inlineText) {
            if seen.insert(uri).inserted {
                result.append(KotoMindContextReferenceInput(uri: uri))
            }
        }
        return result
    }
}

extension KotoMindApproval {
    public var hasExpired: Bool {
        guard let expiresAt else { return false }
        return (KotoStore.parseDispatchISO8601(expiresAt) ?? .distantPast) <= Date()
    }

    var asMessage: KotoMindMessage {
        .init(messageId: messageId, sessionId: sessionId, role: .assistant, approval: self,
              text: "", turnId: turnId, createdAt: createdAt)
    }
}

extension KotoStore {
    public var mindRequests: [KotoMindMessage] {
        guard let binding = mindBinding, let id = binding.sessionId,
              let detail = mindSessionDetailsById[id] else { return [] }
        var seen = Set<String>()
        return (detail.messages + (detail.activeDraft?.timeline ?? [])).filter {
            ($0.questionRequest != nil || ($0.approval != nil && $0.approval?.bindingId == binding.bindingId))
                && seen.insert($0.messageId).inserted
        }
    }

    public var pendingMindApprovalCount: Int {
        mindRequests.filter {
            $0.questionRequest?.status == .pending || ($0.approval?.status == .pending && $0.approval?.hasExpired == false)
        }.count
    }

    // A late history page or turn timeline cannot reopen a resolved approval.
    private func preservingMindResolution(_ row: KotoMindMessage) -> KotoMindMessage {
        guard let approval = row.approval, approval.status == .pending,
              let old = mindSessionDetailsById[row.sessionId]?.messages.first(where: { $0.messageId == row.messageId }),
              let prior = old.approval, prior.status != .pending || prior.decision != nil else { return row }
        return old
    }

    func mergeMindRequest(_ row: KotoMindMessage) {
        guard row.sessionId == mindBinding?.sessionId else { return }
        let previous = mindSessionDetailsById[row.sessionId]?.messages.first { $0.messageId == row.messageId }
        if let a = row.approval {
            guard a.bindingId == mindBinding?.bindingId, a.messageId == row.messageId,
                  a.sessionId == row.sessionId, a.turnId == row.turnId else { return }
            if preservingMindResolution(row) != row { return }
            if a.status != .pending {
                approvalActions.removeValue(forKey: row.messageId)
            }
            if a.status == .pending && a.actionable == true && isMindOnline {
                verifiedMindApprovals.insert(row.messageId)
            } else {
                verifiedMindApprovals.remove(row.messageId)
            }
        } else if let question = row.questionRequest {
            guard question.sessionId == row.sessionId else { return }
            if let old = previous?.questionRequest, old.status != .pending, question.status == .pending { return }
        } else { return }
        if previous != row {
            mergeMindMessage(row)
            if let a = row.approval, a.status != .pending {
                let status: KotoApprovalSnapshotStatus = switch a.status {
                case .approved: .approved
                case .denied: .rejected
                case .expired: .expired
                default: .cancelled
                }
                markApprovalTerminallyResolved(kind: .mindApproval, approvalId: row.messageId,
                    epochId: hubEpochId, hubSeq: lastHubSeq, status: status)
            } else if let q = row.questionRequest, q.status != .pending {
                markApprovalTerminallyResolved(kind: .mindQuestion, approvalId: row.messageId,
                    epochId: hubEpochId, hubSeq: lastHubSeq, status: q.status == .resolved ? .resolved : .cancelled)
            }
        }
    }

    public func refreshMindApprovals() async throws {
        guard let session = mindBinding?.sessionId else { return }
        let hub = try requireConnectedHubRouter()
        approvalRefreshGeneration += 1
        let generation = approvalRefreshGeneration
        let result: KotoMindApprovalListResult = try await hub.sendRequest(
            method: "mind.approval.list", params: KotoMindApprovalListParams())
        guard generation == approvalRefreshGeneration, session == mindBinding?.sessionId, isHubConnected else { return }
        verifiedMindApprovals.removeAll()
        for row in (result.approvals.map(\.asMessage) + result.questions).sorted(by: { $0.createdAt < $1.createdAt }) {
            mergeMindRequest(row)
        }
    }

    public func canRespond(_ request: KotoMindApproval) -> Bool {
        isMindOnline && !isGlobalPanicActive && request.status == .pending && !request.hasExpired
            && request.actionable == true && verifiedMindApprovals.contains(request.messageId)
            && !sendingMindApprovals.contains(request.messageId)
            && mindRequests.contains { $0.approval == request }
    }

    public func respondToMindApproval(_ request: KotoMindApproval, decision: KotoMindApprovalDecision) async throws {
        let hub = try requireConnectedHubRouter()
        guard canRespond(request), request.choices.contains(decision),
              [.deny, .once, .session, .always].contains(decision) else {
            throw KotoCoreError.wire(.init(code: .conflict, message: "请求已更新，请重新查看", retryable: false))
        }
        let id = request.messageId
        sendingMindApprovals.insert(id)
        defer { sendingMindApprovals.remove(id) }
        let previous = approvalActions[id]
        let action = previous.flatMap { $0.0 == decision ? $0.1 : nil } ?? UUID().uuidString
        approvalActions[id] = (decision, action)
        do {
            let response: KotoMindApprovalRespondResult = try await hub.sendRequest(method: "mind.approval.respond",
                params: KotoMindApprovalRespondParams(bindingId: request.bindingId, sessionId: request.sessionId,
                    turnId: request.turnId, requestId: request.requestId, decision: decision), clientActionId: action)
            verifiedMindApprovals.remove(id)
            mergeMindRequest(response.approval.asMessage)
        } catch {
            verifiedMindApprovals.remove(id)
            try? await refreshMindApprovals()
            throw error
        }
    }

    public func mindSkills(sessionId: String) async throws -> [KotoMindSkill] {
        let hub = try requireConnectedHubRouter()
        let result: KotoMindSkillListResult = try await hub.sendRequest(method: "mind.skill.list",
            params: KotoMindSkillListParams(sessionId: sessionId))
        return result.skills
    }
}
