import Foundation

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
