import Foundation
import KotoProtocol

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

    public func requiresConfirmation(at now: Date) -> Bool {
        let age = now.timeIntervalSince(confirmed ?? created)
        return age < 0 || age > 600
    }
}

extension KotoStore {
    public func enqueueText(_ text: String, sessionId: String, mind: Bool, draft: String? = nil, now: Date = .now) throws {
        let session = sessionsById[sessionId]
        guard let cache, hubCredential != nil,
              let target = mind ? mindBinding?.bindingId : session?.machineId,
              !mind || mindBinding?.sessionId == sessionId,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { throw KotoCoreError.readOnlyDisconnected }
        let turn = mind ? nil : sessionDetailsById[sessionId]?.activeTurn?.turnId ?? session?.activeTurnId
        let next = outbox + [WaitingText(id: UUID().uuidString, sessionId: sessionId, mind: mind,
                                         text: text, target: target, created: now, turnId: turn)]
        try cache.saveOutbox(next, clearing: draft)
        outbox = next
        if let draft { composerDrafts[draft] = nil }
    }

    public func returnToDraft(_ id: String, key: String) throws {
        guard let item = outbox.first(where: { $0.id == id }), !item.checking, let cache else { return }
        let existing = composerDraft(for: key)
        let text = existing.isEmpty ? item.text : existing + "\n" + item.text
        try cache.saveComposerDraft(sessionId: key, text: text)
        composerDrafts[key] = text
        try cancelText(id)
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
    func trackDelivery(id: String, session: String, text: String, mind: Bool) -> WaitingText? {
        guard router == nil, hubCredential != nil, let cache,
              let target = mind ? mindBinding?.bindingId : sessionsById[session]?.machineId,
              !outbox.contains(where: { $0.id == id }) else { return nil }
        let item = WaitingText(id: id, sessionId: session, mind: mind, text: text,
                               target: target, created: .now, turnId: nil, checking: true)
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

    public func resumeOutbox() async {
        guard !checkingOutbox, !isSyncingDirectory, isHubConnected, let hubRouter else { return }
        checkingOutbox = true
        defer { checkingOutbox = false }
        var visited = Set<String>()
        for item in outbox {
            guard !Task.isCancelled, isHubConnected else { return }
            guard visited.insert(item.sessionId).inserted, !item.retainForEditing,
                  !submittingActions.contains(item.id) else { continue }
            do {
                if item.checking {
                    if try await accepted(item, via: hubRouter) {
                        try replace(item, with: nil)
                        let entry = Self.actionEntryId(item.id)
                        if item.mind { _ = removeFailedMindUserMessage(sessionId: item.sessionId, entryId: entry) }
                        else { _ = takeFailedUserMessage(sessionId: item.sessionId, entryId: entry) }
                        await updateHistory(item, via: hubRouter)
                    }
                } else if !item.requiresConfirmation(at: .now) {
                    try await submit(item, via: hubRouter)
                }
            } catch {
                // Reads may retry. Once marked checking, writes cannot repeat.
            }
        }
    }

    private func accepted(_ item: WaitingText, via hub: HubConnectionRouter) async throws -> Bool {
        if item.mind {
            let receipt: KotoMindSessionReceiptResult = try await hub.sendRequest(
                method: "mind.session.receipt",
                params: KotoMindSessionReceiptParams(sessionId: item.sessionId, clientActionId: item.id))
            guard receipt.sessionId == item.sessionId, receipt.clientActionId == item.id else { return false }
            switch receipt.status {
            case .streaming, .queued, .steered, .complete, .interrupted: return true
            default: return receipt.confirmed
            }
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

    private func submit(_ item: WaitingText, via hub: HubConnectionRouter) async throws {
        guard !isGlobalPanicActive else { return }
        if item.mind {
            try await refreshMindBinding()
            guard isMindOnline, mindBinding?.bindingId == item.target, mindBinding?.sessionId == item.sessionId else { return }
            let result = try await hub.getMindSession(.init(sessionId: item.sessionId))
            guard result.session.sessionId == item.sessionId, result.unknownTurn == nil,
                  result.session.unknownTurn == nil, result.session.status == .idle else { return }
        } else {
            guard machinesById[item.target]?.status == .online, !isMachinePanicLocked(item.target),
                  sessionsById[item.sessionId]?.machineId == item.target else { return }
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
        guard isHubConnected, !isSyncingDirectory, !isGlobalPanicActive, !item.requiresConfirmation(at: .now),
              item.mind ? mindBinding?.bindingId == item.target : !isMachinePanicLocked(item.target) else { return }
        var sent = item
        sent.checking = true
        try replace(item, with: sent)
        do {
            if item.mind {
                _ = try await hub.sendMindMessage(.init(sessionId: item.sessionId, text: item.text), clientActionId: item.id)
            } else {
                let _: KotoSessionPromptResult = try await hub.proxyMachineRequest(
                    machineId: item.target, method: item.turnId == nil ? "session.prompt" : "session.steer",
                    params: KotoSessionPromptParams(sessionId: item.sessionId, prompt: item.text,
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
