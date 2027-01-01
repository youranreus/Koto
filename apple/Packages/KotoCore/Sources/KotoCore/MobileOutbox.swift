import Foundation
import KotoProtocol

public struct WaitingFile: Codable, Sendable, Equatable {
    public let id: UUID
    public let filename: String
    public let mime: String
    public let source: KotoAttachmentSource
    var receipt: KotoAttachmentMetadata?

    public init(id: UUID = UUID(), filename: String, mime: String, source: KotoAttachmentSource) {
        self.id = id
        self.filename = filename
        self.mime = mime
        self.source = source
    }
}

public struct WaitingText: Codable, Sendable, Identifiable, Equatable {
    public let id: String
    public let sessionId: String
    public let mind: Bool
    public let text: String
    let target: String
    let created: Date
    let turnId: String?
    public internal(set) var checking = false
    public internal(set) var retainForEditing = false
    var confirmed: Date?
    var mindReceipt: KotoMindSessionReceiptResult?
    var mindMessageID: String?
    var mindRetry: Bool?
    public var showsMindRetry: Bool { mindRetry == true && !retainForEditing && !requiresConfirmation(at: .now) }
    public var waitingForMindReply: Bool {
        if showsMindRetry && !checking { return true }
        switch mindReceipt?.status {
        case .streaming, .queued, .steered: return true
        default: return false
        }
    }

    public var rejectedMindDelivery: Bool { mindReceipt?.status == .error }

    var mindDeliveryState: TranscriptDeliveryState {
        if rejectedMindDelivery {
            return .failed(KotoError(code: .internalError, message: "发送失败，请稍后重试", retryable: true))
        }
        if !checking { return .pending }
        return mindReceipt == nil ? awaitingDelivery : .confirmed(seq: 0)
    }

    public internal(set) var files: [WaitingFile]?
    public internal(set) var attachments: [KotoAttachmentMetadata]?
    public internal(set) var references: [KotoMindContextReferenceInput]?
    public internal(set) var linkedTaskId: String?
    public internal(set) var tokens: [UUID: String]?

    func matchedMindEntry(in entries: [MindTranscriptEntry]) -> String? {
        let users = entries.filter {
            if case .userMessage(_, _, _, _, .confirmed) = $0.kind { return true }
            return false
        }
        if let exact = users.first(where: {
            if case .userMessage(_, _, _, let action, _) = $0.kind { return action == id }
            return false
        }) { return exact.id }

        if !rejectedMindDelivery, let mindMessageID { return users.first { $0.messageId == mindMessageID }?.id }

        // A steer shares its parent's turn. Never infer the sender from the text
        // or from the position of an ambiguous user message in a snapshot.
        guard !rejectedMindDelivery, let receipt = mindReceipt, let turn = receipt.turnId else { return nil }
        let candidates = users.filter { entry in
            guard entry.turnId == turn else { return false }
            if receipt.status == .steered { return entry.inputStatus == .steered }
            return entry.inputStatus == .complete || entry.inputStatus == nil ||
                (receipt.status == .queued && entry.inputStatus == .queued)
        }
        guard candidates.count == 1, let match = candidates.first,
              case .userMessage(_, _, _, nil, _) = match.kind else { return nil }
        return match.id
    }

    var awaitingDelivery: TranscriptDeliveryState {
        .failed(KotoError(code: .timeout, message: "尚未收到发送确认", retryable: true))
    }

    public func requiresConfirmation(at now: Date) -> Bool {
        let age = now.timeIntervalSince(confirmed ?? created)
        return age < 0 || age > 600
    }
}

extension KotoStore {
    public func enqueueText(_ text: String, sessionId: String, mind: Bool, draft: String? = nil, now: Date = .now,
                            files: [(WaitingFile, URL)] = [], attachments: [KotoAttachmentMetadata] = [],
                            tokens: [UUID: String] = [:], references: [KotoMindContextReferenceInput] = [], linkedTaskId: String? = nil) throws {
        let session = sessionsById[sessionId]
        guard let cache, hubCredential != nil,
              let target = mind ? mindBinding?.bindingId : session?.machineId,
              !mind || mindBinding?.sessionId == sessionId,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty || !attachments.isEmpty || !references.isEmpty
        else { throw KotoCoreError.readOnlyDisconnected }
        let turn = mind ? nil : sessionDetailsById[sessionId]?.activeTurn?.turnId ?? session?.activeTurnId
        let next = outbox + [WaitingText(id: UUID().uuidString, sessionId: sessionId, mind: mind,
                                         text: text, target: target, created: now, turnId: turn,
                                         files: files.map { $0.0 }, attachments: attachments, references: references, linkedTaskId: linkedTaskId, tokens: tokens)]
        do {
            try cache.stageWaitingFiles(files)
            try cache.saveOutbox(next, clearing: draft)
        } catch {
            cache.pruneWaitingFiles(keeping: outbox)
            throw error
        }
        outbox = next
        if let draft { composerDrafts[draft] = nil }
    }

    public func waitingFileURL(_ file: WaitingFile) throws -> URL {
        guard let cache, outbox.contains(where: { $0.files?.contains(file) == true }) else {
            throw CocoaError(.fileNoSuchFile)
        }
        return cache.waitingFileURL(file)
    }

    public func canReview(_ item: WaitingText) -> Bool {
        !submittingActions.contains(item.id)
    }

    public func returnToDraft(_ id: String, key: String, confirmUnknown: Bool = false) throws {
        guard let item = outbox.first(where: { $0.id == id }), canReview(item),
              !item.checking || item.rejectedMindDelivery ||
                (item.mindReceipt == nil && confirmUnknown && !confirmedInHistory(item)), let cache else { throw CancellationError() }
        let existing = composerDraft(for: key)
        let text = existing.isEmpty ? item.text : existing + "\n" + item.text
        try cache.saveComposerDraft(sessionId: key, text: text)
        composerDrafts[key] = text
        try replace(item, with: nil)
        removeFailedEntry(item)
    }

    // A staged file belongs to the queue. Transfer ownership in the same cache
    // write so pruning never deletes a file between rejection and explicit retry.
    public func prepareRejectedMindRetry(_ item: WaitingText, actionId: String) throws {
        guard item.rejectedMindDelivery, canReview(item), item.target == mindBinding?.bindingId else {
            throw CancellationError()
        }
        // Uploaded attachments can use the normal immediate submission path.
        // Local files need the queue's upload and receipt refresh.
        let retry = WaitingText(id: actionId, sessionId: item.sessionId, mind: true,
            text: item.text, target: item.target, created: .now, turnId: nil, mindRetry: true, files: item.files,
            attachments: item.attachments, references: item.references, linkedTaskId: item.linkedTaskId, tokens: item.tokens)
        try replace(item, with: item.files?.isEmpty == false ? retry : nil)
        removeFailedEntry(item)
    }

    public func cancelText(_ id: String) throws {
        guard let item = outbox.first(where: { $0.id == id }), !item.checking else { return }
        try replace(item, with: nil)
    }

    public func confirmText(_ id: String) throws {
        guard let item = outbox.first(where: { $0.id == id }), !item.checking else { return }
        var next = item
        next.confirmed = .now
        try replace(item, with: next)
    }

    private func replace(_ item: WaitingText, with updated: WaitingText?) throws {
        guard let cache, let index = outbox.firstIndex(of: item) else { throw CancellationError() }
        var next = outbox
        if let updated { next[index] = updated } else { next.remove(at: index) }
        try cache.saveOutbox(next)
        outbox = next
    }
}

extension KotoStore {
    // Record the original action ID before handing the request to the transport.
    // An interrupted process can then only query its receipt, never send it again.
    func trackDelivery(id: String, session: String, text: String, mind: Bool, attachments: [KotoAttachmentMetadata]? = nil, references: [KotoMindContextReferenceInput]? = nil, linkedTaskId: String? = nil) -> WaitingText? {
        guard router == nil, hubCredential != nil, let cache,
              let target = mind ? mindBinding?.bindingId : sessionsById[session]?.machineId,
              !outbox.contains(where: { $0.id == id }) else { return nil }
        let item = WaitingText(id: id, sessionId: session, mind: mind, text: text,
                               target: target, created: .now, turnId: nil, checking: true, attachments: attachments, references: references, linkedTaskId: linkedTaskId)
        guard (try? cache.saveOutbox(outbox + [item])) != nil else { return nil }
        submittingActions.insert(id)
        outbox.append(item)
        return item
    }

    func finishDelivery(_ item: WaitingText?, error: Error? = nil) {
        guard let item else { return }
        submittingActions.remove(item.id)
        if let error {
            if case KotoCoreError.decodingFailed = error { return }
            if error is CancellationError || Self.localizedCodingSendError(from: error).isUnknownSendOutcome { return }
        }
        try? replace(item, with: nil)
    }

    public func mindTimelineEntries(sessionId: String, transcript: [MindTranscriptEntry]) -> [MindTranscriptEntry] {
        var entries = transcript
        for item in outbox where (item.checking || item.showsMindRetry) && item.mind && item.sessionId == sessionId {
            let entryID = Self.actionEntryId(item.id)
            if let match = item.matchedMindEntry(in: entries) {
                if match != entryID { entries.removeAll { $0.id == entryID } }
                continue
            }
            let entry = MindTranscriptEntry(id: entryID, turnId: item.mindReceipt?.turnId,
                timestamp: item.created.ISO8601Format(),
                kind: .userMessage(text: item.text, references: item.references ?? [], resolvedReferences: [],
                    clientActionId: item.id, deliveryState: item.mindDeliveryState))
            if let index = entries.firstIndex(where: { $0.id == entryID }) {
                if item.mindReceipt != nil { entries[index] = entry }
            } else { entries.append(entry) }
        }
        return entries
    }

    public func resumeOutbox(checkingOnly actionID: String? = nil) async {
        guard !checkingOutbox, !isSyncingDirectory, isHubConnected, let hubRouter else { return }
        checkingOutbox = true
        defer { checkingOutbox = false }
        var visited = Set<String>()
        for item in outbox {
            if let actionID, item.id != actionID || !item.checking { continue }
            guard !Task.isCancelled, isHubConnected else { return }
            guard !item.retainForEditing, item.mindReceipt != nil || visited.insert(item.sessionId).inserted,
                  !submittingActions.contains(item.id) else { continue }
            do {
                if item.checking {
                    if item.mindReceipt != nil {
                        if !confirmedInHistory(item) { await updateHistory(item, via: hubRouter) }
                        guard confirmedInHistory(item) else { continue }
                        try replace(item, with: nil)
                        removeFailedEntry(item)
                        continue
                    }
                    if !confirmedInHistory(item), (try? await accepted(item, via: hubRouter)) != true {
                        guard outbox.contains(item) else { continue }
                        await refreshForConfirmation(item, via: hubRouter)
                        guard confirmedInHistory(item) else { continue }
                    }
                    guard outbox.contains(item) else { continue }
                    if !item.mind, !confirmedInHistory(item) {
                        // A positive receipt can precede the event. Keep the original bubble with
                        // no event cursor until the matching session.user_message arrives.
                        var detail = sessionDetailsById[item.sessionId] ?? SessionDetailState(sessionId: item.sessionId)
                        let id = Self.actionEntryId(item.id)
                        let entry = TranscriptEntry(
                            id: id, seq: nil, turnId: nil, timestamp: item.created.ISO8601Format(),
                            kind: .userMessage(text: item.text, attachments: (item.attachments ?? []) + (item.files ?? []).compactMap(\.receipt),
                                               clientActionId: item.id, deliveryState: .confirmed(seq: detail.lastSessionSeq),
                                               steered: item.turnId != nil)
                        )
                        if let index = detail.transcript.firstIndex(where: { $0.id == id }) {
                            detail.transcript[index] = entry
                        } else { detail.transcript.append(entry) }
                        sessionDetailsById[item.sessionId] = detail
                    }
                    try replace(item, with: nil)
                    removeFailedEntry(item)
                    await updateHistory(item, via: hubRouter)
                } else if !item.requiresConfirmation(at: .now) {
                    try await submit(item, via: hubRouter)
                }
            } catch {
                // Reads may retry. Once marked checking, writes cannot repeat.
            }
        }
    }

    private func removeFailedEntry(_ item: WaitingText) {
        let entry = Self.actionEntryId(item.id)
        if item.mind { _ = removeFailedMindUserMessage(sessionId: item.sessionId, entryId: entry) }
        else { _ = takeFailedUserMessage(sessionId: item.sessionId, entryId: entry) }
    }

    private func confirmedInHistory(_ item: WaitingText) -> Bool {
        if item.mind {
            return mindBinding?.bindingId == item.target &&
                item.matchedMindEntry(in: mindSessionDetailsById[item.sessionId]?.transcript ?? []) != nil
        }
        return sessionsById[item.sessionId]?.machineId == item.target && sessionDetailsById[item.sessionId]?.transcript.contains {
            if case .userMessage(_, _, let id, .confirmed, _) = $0.kind { return id == item.id }
            return false
        } == true
    }

    private func refreshForConfirmation(_ item: WaitingText, via hub: HubConnectionRouter) async {
        if item.mind {
            await updateHistory(item, via: hub)
        } else if let snapshot: KotoSessionSnapshot = try? await hub.proxyMachineRequest(machineId: item.target,
            method: "session.snapshot", params: KotoSessionSnapshotParams(sessionId: item.sessionId)),
            outbox.contains(item), snapshot.session.machineId == item.target, snapshot.session.sessionId == item.sessionId,
            sessionsById[item.sessionId]?.machineId == item.target {
            applySessionSnapshot(snapshot)
        }
    }

    private func accepted(_ item: WaitingText, via hub: HubConnectionRouter) async throws -> Bool {
        if item.mind {
            let receipt: KotoMindSessionReceiptResult = try await hub.sendRequest(
                method: "mind.session.receipt",
                params: KotoMindSessionReceiptParams(sessionId: item.sessionId, clientActionId: item.id))
            guard receipt.sessionId == item.sessionId, receipt.clientActionId == item.id else { return false }
            guard outbox.contains(item), mindBinding?.bindingId == item.target else { return false }
            switch receipt.status {
            case .error:
                var rejected = item
                rejected.mindReceipt = receipt
                rejected.retainForEditing = true
                try replace(item, with: rejected)
                removeFailedEntry(item)
                return false
            case .streaming, .queued, .steered, .complete, .interrupted: break
            default: guard receipt.confirmed else { return false }
            }
            var acknowledged = item
            acknowledged.mindReceipt = receipt
            try replace(item, with: acknowledged)
            removeFailedEntry(item)
            await updateHistory(acknowledged, via: hub)
            if confirmedInHistory(acknowledged) { try replace(acknowledged, with: nil) }
            return true
        }
        struct Receipt: Decodable { let status: String }
        let result: Receipt = try await hub.proxyMachineRequest(machineId: item.target, method: "session.prompt.get",
            params: ["sessionId": item.sessionId, "clientActionId": item.id])
        return result.status == "accepted"
    }

    private func updateHistory(_ item: WaitingText, via hub: HubConnectionRouter) async {
        if item.mind {
            if let detail = try? await hub.getMindSession(.init(sessionId: item.sessionId)),
               mindBinding?.bindingId == item.target { applyMindSessionDetail(detail) }
        } else {
            scheduleRemoteSessionRefresh(sessionId: item.sessionId, machineId: item.target, immediate: true)
        }
    }

    private func canDeliver(_ item: WaitingText) -> Bool {
        guard isHubConnected, !isGlobalPanicActive, !isSyncingDirectory, outbox.contains(item),
              !item.requiresConfirmation(at: .now) else { return false }
        if item.mind {
            return isMindOnline && mindBinding?.bindingId == item.target && mindBinding?.sessionId == item.sessionId
        }
        return machinesById[item.target]?.status == .online && !isMachinePanicLocked(item.target)
            && sessionsById[item.sessionId]?.machineId == item.target
    }

    private func submit(_ item: WaitingText, via hub: HubConnectionRouter) async throws {
        guard !isGlobalPanicActive else { return }
        var item = item
        var ids = item.attachments?.map(\.attachmentId) ?? []
        var tokens = item.tokens ?? [:]
        if item.mind { try await refreshMindBinding() }
        guard canDeliver(item) else { return }
        for (index, file) in (item.files ?? []).enumerated() {
            try Task.checkCancellation()
            guard canDeliver(item) else { return }
            let receipt: KotoAttachmentMetadata
            if let uploaded = file.receipt, uploaded.status == .available,
               let expiry = (try? Date(uploaded.expiresAt, strategy: .iso8601.time(includingFractionalSeconds: true)))
                    ?? (try? Date(uploaded.expiresAt, strategy: .iso8601)), expiry > Date() {
                receipt = uploaded
            } else {
                receipt = try await uploadAttachment(file: waitingFileURL(file), filename: file.filename, mimeType: file.mime,
                    source: file.source, target: item.mind ? .mindSession : .codingSession(machineId: item.target))
                var updated = item
                updated.files?[index].receipt = receipt
                try replace(item, with: updated)
                item = updated
            }
            ids.append(receipt.attachmentId)
            tokens[file.id] = receipt.attachmentId
        }
        guard canDeliver(item) else { return }
        let prompt = DraftAttachmentToken.resolved(item.text, receipts: tokens)
        if item.mind {
            let result = try await hub.getMindSession(.init(sessionId: item.sessionId))
            guard result.session.sessionId == item.sessionId, result.unknownTurn == nil,
                  result.session.unknownTurn == nil, result.session.status == .idle else { return }
        } else {
            let current: KotoSessionSnapshot = try await hub.proxyMachineRequest(machineId: item.target,
                method: "session.snapshot", params: KotoSessionSnapshotParams(sessionId: item.sessionId))
            guard current.session.machineId == item.target, current.session.sessionId == item.sessionId else { return }
            if let turn = item.turnId, current.activeTurn?.turnId != turn || !current.session.capabilities.steerTurn {
                var held = item
                held.retainForEditing = true
                try replace(item, with: held)
                return
            }
            if item.turnId == nil && current.activeTurn != nil { return }
        }
        try Task.checkCancellation()
        guard canDeliver(item) else { return }
        var sent = item
        sent.checking = true
        try replace(item, with: sent)
        submittingActions.insert(item.id)
        defer { submittingActions.remove(item.id) }
        do {
            if item.mind {
                let references = item.references ?? []
                let result = try await hub.sendMindMessage(.init(sessionId: item.sessionId, text: prompt,
                    attachmentIds: ids.isEmpty ? nil : ids, linkedTaskId: item.linkedTaskId,
                    references: references.isEmpty ? nil : references), clientActionId: item.id)
                guard result.sessionId == item.sessionId else { return }
                switch result.status {
                case .error, .streaming, .queued, .steered, .complete, .interrupted:
                    var updated = sent
                    updated.mindMessageID = result.messageId
                    updated.mindReceipt = .init(sessionId: item.sessionId, clientActionId: item.id,
                        confirmed: result.status != .error, status: result.status, turnId: result.turnId)
                    updated.retainForEditing = result.status == .error
                    try replace(sent, with: updated)
                    if !updated.rejectedMindDelivery {
                        await updateHistory(updated, via: hub)
                        if confirmedInHistory(updated) { try replace(updated, with: nil) }
                    }
                default: break
                }
                return
            } else {
                let _: KotoSessionPromptResult = try await hub.proxyMachineRequest(
                    machineId: item.target, method: item.turnId == nil ? "session.prompt" : "session.steer",
                    params: KotoSessionPromptParams(sessionId: item.sessionId, prompt: prompt.isEmpty ? "请查看附件。" : prompt,
                        attachmentIds: ids.isEmpty ? nil : ids,
                        deliveryMode: item.turnId == nil ? .queue : .steer, expectedTurnId: item.turnId),
                    clientActionId: item.id)
            }
        } catch KotoCoreError.wire(let error) {
            switch error.code {
            case .invalidRequest, .conflict, .notFound, .forbidden, .unauthorized, .rateLimited:
                // Explicit rejection, including an older peer with no session.steer.
                var held = item
                held.retainForEditing = true
                try replace(sent, with: held)
            default:
                throw KotoCoreError.wire(error)
            }
            return
        }
        try replace(sent, with: nil)
        await updateHistory(item, via: hub)
    }
}
