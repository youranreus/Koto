import Foundation
import KotoProtocol

public struct VisibleReadTarget: Sendable, Equatable {
    let machineId: String
    let sessionId: String
    let epochId: String
    let seq: Int
}

struct SessionReadProgress: Sendable, Decodable {
    let machineId: String
    let sessionId: String
    let epochId: String
    let completedSeq: Int
    let readSeq: Int
}

extension KotoStore {
    private struct ProgressList: Decodable, Sendable {
        let items: [SessionReadProgress]
    }

    func mergeReadProgress(_ incoming: SessionReadProgress, fromEvent: Bool = false) {
        let id = incoming.sessionId
        guard incoming.readSeq >= 0, incoming.completedSeq >= incoming.readSeq,
              sessionsById[id]?.machineId == incoming.machineId else { return }
        if let old = readProgress[id], old.machineId == incoming.machineId {
            if old.epochId == incoming.epochId {
                readProgress[id] = SessionReadProgress(
                    machineId: incoming.machineId, sessionId: id, epochId: incoming.epochId,
                    completedSeq: max(old.completedSeq, incoming.completedSeq),
                    readSeq: max(old.readSeq, incoming.readSeq)
                )
                return
            }
            // Only an ordered directory event can replace an epoch mid-connection.
            guard fromEvent else { return }
        }
        readProgress[id] = incoming
    }

    func loadReadProgress(_ router: HubConnectionRouter) {
        resetReadProgress()
        guard hubConnectionState.connectedInfo?.negotiatedCapabilities.contains("readProgressV1") == true else { return }
        readListTask = Task { @MainActor [weak self] in
            guard let list: ProgressList = try? await router.sendRawRequest(method: "read.list"),
                  !Task.isCancelled, let self else { return }
            for row in list.items { self.mergeReadProgress(row) }
        }
    }

    func resetReadProgress() {
        readListTask?.cancel()
        readListTask = nil
        readProgress.removeAll()
    }

    public func hasUnreadReply(_ id: String) -> Bool {
        guard let progress = readProgress[id], sessionsById[id]?.machineId == progress.machineId else { return false }
        return progress.completedSeq > progress.readSeq
    }

    /// Capture the actual completed reply that can be marked after layout. A later
    /// directory update or a pending visual replay invalidates this target.
    public func visibleReadTarget(_ id: String) -> VisibleReadTarget? {
        guard !replaySuspended, hubConnectionState.isConnected, hasUnreadReply(id), !isReplayingSession(id),
              let progress = readProgress[id], let detail = sessionDetailsById[id],
              !detail.isStale, detail.epochId == progress.epochId, detail.lastSessionSeq >= progress.completedSeq,
              let end = detail.events.last(where: { $0.seq == progress.completedSeq }),
              end.event == "session.turn.completed", case .string(let turn) = end.payload["turnId"],
              detail.transcript.contains(where: {
                  guard $0.turnId == turn, let seq = $0.seq, seq <= end.seq,
                        case .assistantMessage(let text) = $0.kind else { return false }
                  return !text.isEmpty
              }) else { return nil }
        return VisibleReadTarget(machineId: progress.machineId, sessionId: id, epochId: progress.epochId, seq: end.seq)
    }

    public func markReplyRead(_ target: VisibleReadTarget) async {
        guard visibleReadTarget(target.sessionId) == target, let hubRouter,
              hubConnectionState.connectedInfo?.negotiatedCapabilities.contains("readProgressV1") == true else { return }
        let params: [String: KotoJSONValue] = [
            "sessionId": .string(target.sessionId), "machineId": .string(target.machineId),
            "epochId": .string(target.epochId), "seq": .int(target.seq)
        ]
        let action = UUID().uuidString
        for attempt in 0..<3 {
            guard !Task.isCancelled, visibleReadTarget(target.sessionId) == target else { return }
            do {
                let row: SessionReadProgress = try await hubRouter.sendRawRequest(
                    method: "read.advance", params: params, clientActionId: action
                )
                guard !Task.isCancelled, readProgress[target.sessionId]?.epochId == target.epochId,
                      row.sessionId == target.sessionId, row.machineId == target.machineId, row.epochId == target.epochId else { return }
                mergeReadProgress(row)
                return
            } catch {
                guard attempt < 2, (error as? KotoCoreError)?.kotoError?.retryable != false else { return }
                try? await Task.sleep(for: .milliseconds(500 << attempt))
            }
        }
    }
}
