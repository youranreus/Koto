import Foundation
import KotoProtocol

/// A cut in the display, independent of the durable, contiguous event cursor.
/// The suffix after this cut may include live text received while catching up.
struct VisibleReplay {
    let afterSeq: Int
    let draft: ActiveTurnDraft?
    var budget = 0

    static func suffix(visible: String, authoritative: String) -> Substring {
        // A modifier or combining mark can extend the last displayed
        // Character. Finish that Character without skipping the new text.
        guard authoritative.hasPrefix(visible) || authoritative.utf8.starts(with: visible.utf8) else { return "" }
        return authoritative.dropFirst(visible.count)
    }

    func project(_ detail: SessionDetailState) -> (visible: SessionDetailState, remaining: Int) {
        var available = budget
        var remaining = 0
        var previousText = draft?.text ?? ""
        var previousThinking = draft?.thinking ?? ""
        func clip(_ text: String, previous: inout String, turn: String?) -> String {
            let sameTurn = turn != nil && turn == draft?.turnId
            defer { if sameTurn { previous = "" } }
            let suffix = Self.suffix(visible: sameTurn ? previous : "", authoritative: text)
            let count = suffix.count
            if available >= count {
                available -= count
                return text
            }
            remaining += count - available
            let end = suffix.index(suffix.startIndex, offsetBy: available)
            available = 0
            return String(text[..<end])
        }
        var visible = detail
        var cut: Int?
        for (index, entry) in detail.transcript.enumerated() where (entry.seq ?? 0) > afterSeq {
            let kind: TranscriptEntryKind
            switch entry.kind {
            case .assistantMessage(let text):
                kind = .assistantMessage(text: clip(text, previous: &previousText, turn: entry.turnId))
            case .thinking(let text):
                kind = .thinking(text: clip(text, previous: &previousThinking, turn: entry.turnId))
            default: continue
            }
            if remaining > 0, cut == nil {
                visible.transcript[index].kind = kind
                cut = index + 1
            }
        }
        if var current = detail.activeDraft {
            current.thinking = clip(current.thinking, previous: &previousThinking, turn: current.turnId)
            current.text = clip(current.text, previous: &previousText, turn: current.turnId)
            visible.activeDraft = current
        }
        if let cut {
            visible.transcript.removeSubrange(cut...)
            visible.activeDraft = nil
        }
        return (visible, remaining)
    }
}

extension KotoStore {
    public func isReplayingSession(_ id: String) -> Bool {
        visibleReplays[id] != nil
    }

    public func displaySessionDetail(_ id: String) -> SessionDetailState? {
        guard let detail = sessionDetailsById[id], let replay = visibleReplays[id] else {
            return sessionDetailsById[id]
        }
        return replay.project(detail).visible
    }

    func beginVisibleReplayIfNeeded(_ detail: SessionDetailState) {
        let id = detail.sessionId
        guard activeSubscribedSessionIds.contains(id), let old = sessionDetailsById[id],
              let epoch = old.epochId, detail.epochId == epoch else {
            stopVisibleReplay(id)
            return
        }
        guard visibleReplays[id] == nil else { return }
        let replay = VisibleReplay(afterSeq: old.lastSessionSeq, draft: old.activeDraft)
        guard replay.project(detail).remaining > 0 else { return }
        visibleReplays[id] = replay
        runVisibleReplay(id)
    }

    func runVisibleReplay(_ id: String) {
        guard !replaySuspended, replayTasks[id] == nil else { return }
        replayTasks[id] = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
                guard let self, var replay = self.visibleReplays[id],
                      let current = self.sessionDetailsById[id] else { return }
                let remaining = replay.project(current).remaining
                guard remaining > 1 else {
                    self.stopVisibleReplay(id)
                    return
                }
                replay.budget += min(remaining - 1, max(2, remaining / 12))
                self.visibleReplays[id] = replay
            }
        }
    }

    func stopVisibleReplay(_ id: String) {
        replayTasks.removeValue(forKey: id)?.cancel()
        visibleReplays[id] = nil
    }

    public func suspendVisibleReplay(_ paused: Bool) {
        replaySuspended = paused
        if paused {
            for task in replayTasks.values { task.cancel() }
            replayTasks.removeAll()
        } else {
            for id in visibleReplays.keys { runVisibleReplay(id) }
        }
    }
}

extension KotoStore {
    /// Keep only the two most recently viewed remote sessions warm.
    public func retainRecentSession(_ id: String) {
        guard activeSubscribedSessionIds.contains(id) else { return }
        forgetRecentSession(id)
        recentSessionOrder.append(id)
        recentSessionTasks[id] = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
            self?.recentSessionTasks[id] = nil
            await self?.closeSession(id)
        }
        if recentSessionOrder.count > 2 { expireRecentSession(recentSessionOrder[0]) }
    }

    public func releaseRecentSessions() {
        for id in recentSessionOrder { expireRecentSession(id) }
    }

    private func expireRecentSession(_ id: String) {
        recentSessionOrder.removeAll { $0 == id }
        recentSessionTasks[id]?.cancel()
        recentSessionTasks[id] = Task { @MainActor [weak self] in
            guard !Task.isCancelled else { return }
            self?.recentSessionTasks[id] = nil
            await self?.closeSession(id)
        }
    }

    func forgetRecentSession(_ id: String) {
        recentSessionOrder.removeAll { $0 == id }
        recentSessionTasks.removeValue(forKey: id)?.cancel()
    }
}
