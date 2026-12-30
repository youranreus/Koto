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
