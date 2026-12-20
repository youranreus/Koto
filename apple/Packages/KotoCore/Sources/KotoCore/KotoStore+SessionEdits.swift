import Foundation
import KotoProtocol

extension KotoStore {
    struct PendingSessionEdit {
        enum Change {
            case title(String)
            case status(KotoCodingSessionStatus)
        }
        let id: String
        let base: KotoCodingSession
        let change: Change
    }

    /// Match displaySession's optimistic overlay. A directory update may
    /// supersede the edit before the command reply reaches this client.
    public var pendingSessionEditIDs: Set<String> {
        Set(pendingSessionEdits.compactMap { id, edits in
            guard let current = sessionsById[id],
                  edits.contains(where: { $0.base == current }) else { return nil }
            return id
        })
    }

    // All three reversible session commands return the same authority envelope.
    private struct SessionEditResult: Decodable, Sendable {
        let session: KotoCodingSession
        let machineSeq: Int
        let epochId: String
    }

    func submitSessionEdit<Params: Encodable & Sendable>(
        sessionId: String, actionId: String, change: PendingSessionEdit.Change, method: String, params: Params
    ) async throws -> KotoCodingSession {
        guard let base = sessionsById[sessionId] else { throw KotoCoreError.readOnlyDisconnected }
        _ = try resolveExecutionRoute(forMachineId: base.machineId)
        pendingSessionEdits[sessionId, default: []].append(.init(id: actionId, base: base, change: change))
        defer {
            pendingSessionEdits[sessionId]?.removeAll { $0.id == actionId }
            if pendingSessionEdits[sessionId]?.isEmpty == true { pendingSessionEdits[sessionId] = nil }
        }
        func send() async throws -> SessionEditResult {
            try await sendRoutedMachineRequest(targetMachineId: base.machineId, method: method,
                                               params: params, clientActionId: actionId)
        }
        let result: SessionEditResult
        do {
            result = try await send()
        } catch let error as KotoCoreError {
            // A timeout does not tell us whether the Machine already committed.
            switch error {
            case .timeout: break
            case .wire(let failure) where failure.code == .timeout: break
            default: throw error
            }
            try Task.checkCancellation()
            result = try await send()
        }
        guard result.session.sessionId == sessionId, result.session.machineId == base.machineId else {
            throw KotoCoreError.decodingFailed("会话来源不一致")
        }
        // Directory updates and snapshots may have advanced during the RPC.
        // Keep their authoritative state and let the ordered stream converge.
        if sessionsById[sessionId] == base,
           !isLocalMachine(base.machineId) || (epochId == result.epochId && lastMachineSeq <= result.machineSeq) {
            sessionsById[sessionId] = result.session
            try? cache?.upsertSession(result.session)
        }
        return sessionsById[sessionId] ?? result.session
    }
}
