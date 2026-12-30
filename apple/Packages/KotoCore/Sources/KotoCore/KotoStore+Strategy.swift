import Foundation
import KotoProtocol

extension KotoStore {
    struct StrategyBatch {
        let id: UUID
        let completion: Task<Void, Error>
        var sealed = false
        var runtimeMode: KotoRuntimeMode?
        var interactionMode: KotoInteractionMode?
        var model: String?
        var thinkingLevel: String?
        var contextWindow: String?
        var fastMode: Bool?
    }

    /// Overlay unconfirmed choices only for presentation. Cache and replay always use server state.
    public func displaySession(_ id: String) -> KotoCodingSession? {
        guard let session = sessionsById[id] else { return nil }
        let configured = (strategyBatches[id] ?? []).reduce(session) { displayCopy($0, edit: $1) }
        guard let edits = pendingSessionEdits[id] else { return configured }
        return edits.reduce(configured) { current, pending in
            guard pending.base == session else { return current }
            switch pending.change {
            case .title(let title): return displayCopy(current, title: title)
            case .status(let status): return displayCopy(current, status: status)
            }
        }
    }

    private func displayCopy(_ s: KotoCodingSession, edit: StrategyBatch? = nil,
                             title: String? = nil, status: KotoCodingSessionStatus? = nil) -> KotoCodingSession {
        let switchingModel = edit?.model != nil && edit?.model != s.model
        return KotoCodingSession(
            sideChat: s.sideChat,
            sessionId: s.sessionId, projectId: s.projectId, machineId: s.machineId,
            harnessId: s.harnessId, harnessSessionId: s.harnessSessionId, title: title ?? s.title,
            cwd: s.cwd, worktreeId: s.worktreeId, worktreePath: s.worktreePath, branch: s.branch,
            status: status ?? s.status, runtimeMode: edit?.runtimeMode ?? s.runtimeMode,
            interactionMode: edit?.interactionMode ?? s.interactionMode,
            model: edit?.model ?? s.model, contextWindow: edit?.contextWindow ?? (switchingModel ? nil : s.contextWindow), fastMode: edit?.fastMode ?? s.fastMode,
            thinkingLevel: edit?.thinkingLevel ?? (switchingModel ? nil : s.thinkingLevel),
            availableThinkingLevels: switchingModel ? nil : s.availableThinkingLevels, origin: s.origin,
            sourceMindSessionId: s.sourceMindSessionId, sourceDispatchProposalId: s.sourceDispatchProposalId,
            handoffFromSessionId: s.handoffFromSessionId, handoffSource: s.handoffSource,
            capabilities: s.capabilities, sessionSeq: s.sessionSeq, activeTurnId: s.activeTurnId,
            queuedTurnCount: s.queuedTurnCount, pendingRuntimeRequestCount: s.pendingRuntimeRequestCount,
            harnessLoaded: s.harnessLoaded, createdAt: s.createdAt, updatedAt: s.updatedAt,
            lastActivityAt: s.lastActivityAt
        )
    }

    public func stageStrategy(
        sessionId: String, runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil, model: String? = nil, thinkingLevel: String? = nil,
        contextWindow: String? = nil, fastMode: Bool? = nil
    ) -> Task<Void, Error> {
        var queue = strategyBatches[sessionId] ?? []
        var batch: StrategyBatch
        if let last = queue.last, !last.sealed {
            batch = queue.removeLast()
        } else {
            let id = UUID()
            let previous = queue.last?.completion
            let task = Task<Void, Error> {
                _ = await previous?.result
                guard var head = self.strategyBatches[sessionId]?.first, head.id == id else {
                    throw CancellationError()
                }
                head.sealed = true
                self.strategyBatches[sessionId]?[0] = head
                defer {
                    self.strategyBatches[sessionId]?.removeFirst()
                    if self.strategyBatches[sessionId]?.isEmpty == true {
                        self.strategyBatches.removeValue(forKey: sessionId)
                    }
                }
                _ = try await self.updateSessionStrategy(
                    sessionId: sessionId, runtimeMode: head.runtimeMode, interactionMode: head.interactionMode,
                    model: head.model, thinkingLevel: head.thinkingLevel, contextWindow: head.contextWindow, fastMode: head.fastMode
                )
            }
            batch = StrategyBatch(id: id, completion: task)
        }
        batch.runtimeMode = runtimeMode ?? batch.runtimeMode
        batch.interactionMode = interactionMode ?? batch.interactionMode
        if let model, model != batch.model {
            batch.model = model
            batch.contextWindow = nil
            if let session = sessionsById[sessionId],
               harnessEntry(for: session.harnessId, machineId: session.machineId)?
                .models.first(where: { $0.id == model })?.supportsFastMode != true {
                batch.fastMode = false
            }
            batch.thinkingLevel = nil
        }
        batch.thinkingLevel = thinkingLevel ?? batch.thinkingLevel
        batch.contextWindow = contextWindow ?? batch.contextWindow
        batch.fastMode = fastMode ?? batch.fastMode
        queue.append(batch)
        strategyBatches[sessionId] = queue
        return batch.completion
    }
}
