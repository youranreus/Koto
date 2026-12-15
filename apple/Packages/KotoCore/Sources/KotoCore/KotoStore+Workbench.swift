import Foundation
import KotoProtocol

public enum KotoWorkbenchTab: Hashable, Sendable {
    case file(String?)
    case diff
    case terminal(UUID)
}

public struct KotoWorkbenchDiff: Equatable, Sendable {
    public let id = UUID()
    public fileprivate(set) var path: String?
    public let scope: KotoGitFileScope
    public fileprivate(set) var scrollY = 0

    public func cacheHash(in summary: KotoSessionDiffSummaryResult) -> String? {
        // Partial staging can change the index without changing the combined workspace diff.
        guard scope == .all else { return nil }
        guard let path else { return summary.diffHash }
        return summary.files.first(where: { $0.path == path })?.diffHash
    }

    public func hasChanges(in summary: KotoSessionDiffSummaryResult) -> Bool {
        files(in: summary).contains { path == nil || $0.path == path }
    }

    public func accepts(_ patch: KotoSessionDiffPatchResult, in summary: KotoSessionDiffSummaryResult) -> Bool {
        guard patch.sessionId == summary.sessionId, patch.path == path, patch.scope == scope,
              hasChanges(in: summary) else { return false }
        if let path {
            guard let file = summary.files.first(where: { $0.path == path }) else { return false }
            // Older machines lack per-side hashes. Keep reading their patches,
            // but never record an unverified review against a combined hash.
            return file.version(for: scope).map { $0 == patch.diffHash } ?? true
        }
        return scopeVersion(in: summary).map { $0 == patch.diffHash } ?? true
    }

    private func scopeVersion(in summary: KotoSessionDiffSummaryResult) -> String? {
        switch scope {
        case .all: summary.diffHash
        case .staged: summary.stagedHash
        case .unstaged: summary.unstagedHash
        case .unknown: nil
        }
    }

    public func canReview(
        _ file: KotoGitDiffFileSummary,
        patch: KotoSessionDiffPatchResult?,
        in summary: KotoSessionDiffSummaryResult
    ) -> Bool {
        guard let version = file.version(for: scope) else { return false }
        // A combined workspace hash cannot authenticate either side of the index.
        // Wait for a verified scoped patch before enabling marks on its rows.
        if scope == .all { return true }
        guard let patch, patch.sessionId == summary.sessionId, patch.path == path,
              patch.scope == scope else { return false }
        if let path { return file.path != path || patch.diffHash == version }
        return patch.diffHash == scopeVersion(in: summary)
    }

    public func files(in summary: KotoSessionDiffSummaryResult) -> [KotoGitDiffFileSummary] {
        summary.files.filter { file in
            switch scope {
            case .staged: return file.staged
            case .unstaged: return file.unstaged || file.untracked
            case .all: return true
            case .unknown: return false
            }
        }
    }
}

public struct KotoBranchComparison: Equatable, Sendable {
    public let baseRef: String?
    public fileprivate(set) var summary: KotoSessionDiffSummaryResult?
    fileprivate var request: UUID?
}

public struct KotoWorkbenchTabs: Equatable, Sendable {
    public fileprivate(set) var comparison: KotoBranchComparison?
    public fileprivate(set) var onlyUnreviewed = false
    public private(set) var order: [KotoWorkbenchTab] = []
    public private(set) var selected: KotoWorkbenchTab?
    public internal(set) var scrollPositions: [KotoWorkbenchTab: Int] = [:]
    public fileprivate(set) var diff = KotoWorkbenchDiff(path: nil, scope: .all)
    public private(set) var pinned: Set<KotoWorkbenchTab> = []

    mutating func show(_ tab: KotoWorkbenchTab) {
        if !order.contains(tab) { order.append(tab) }
        selected = tab
    }

    mutating func openFile(_ path: String, pin: Bool) -> String? {
        let tab = KotoWorkbenchTab.file(path)
        var replaced: String?
        if !order.contains(tab) {
            let empty = selected == .file(nil) ? order.firstIndex(of: .file(nil)) : nil
            let preview = order.firstIndex {
                if case .file(.some) = $0 { return !pinned.contains($0) }
                return false
            }
            if let index = empty ?? (pin ? nil : preview) {
                let old = order[index]
                if case .file(let previous) = old { replaced = previous }
                scrollPositions[old] = nil
                if pinned.remove(old) != nil { pinned.insert(tab) }
                order[index] = tab
                if let empty, let preview, !pin, !pinned.contains(tab), empty != preview {
                    if case .file(let previous) = order[preview] { replaced = previous }
                    close(order[preview])
                }
            }
        }
        show(tab)
        if pin { pinned.insert(tab) }
        return replaced
    }

    mutating func togglePin(_ tab: KotoWorkbenchTab) {
        guard order.contains(tab), !pinned.insert(tab).inserted else { return }
        // Only one file may be replaced by the next preview.
        if case .file(.some) = tab {
            for other in order {
                if case .file(.some) = other { pinned.insert(other) }
            }
        }
        pinned.remove(tab)
    }

    mutating func move(_ tab: KotoWorkbenchTab, to target: KotoWorkbenchTab) {
        guard let old = order.firstIndex(of: tab), let new = order.firstIndex(of: target) else { return }
        order.remove(at: old)
        order.insert(tab, at: new)
        pinned.insert(tab)
    }

    mutating func close(_ tab: KotoWorkbenchTab) {
        guard let index = order.firstIndex(of: tab) else { return }
        order.remove(at: index)
        if tab == .diff {
            diff = KotoWorkbenchDiff(path: nil, scope: .all)
            comparison = nil
            onlyUnreviewed = false
        }
        pinned.remove(tab)
        scrollPositions[tab] = nil
        if selected == tab { selected = order.indices.contains(index) ? order[index] : order.last }
    }
}

extension KotoStore {
    public func setBranchComparison(_ enabled: Bool, baseRef: String? = nil, sessionID: String) {
        guard var pane = sessionFilePanes[sessionID], pane.workbench.order.contains(.diff) else { return }
        pane.workbench.comparison = enabled ? KotoBranchComparison(baseRef: baseRef) : nil
        pane.workbench.diff = KotoWorkbenchDiff(path: nil, scope: .all)
        pane.workbench.onlyUnreviewed = false
        pane.workbench.scrollPositions[.diff] = nil
        sessionFilePanes[sessionID] = pane
    }

    public func setOnlyUnreviewed(_ enabled: Bool, sessionID: String) {
        sessionFilePanes[sessionID]?.workbench.onlyUnreviewed = enabled
    }

    public func refreshBranchComparison(sessionID: String) async throws {
        guard let comparison = sessionFilePanes[sessionID]?.workbench.comparison else { return }
        let request = UUID()
        sessionFilePanes[sessionID]?.workbench.comparison?.request = request
        let summary: KotoSessionDiffSummaryResult = try await sendRoutedMachineRequest(
            targetMachineId: sessionsById[sessionID]?.machineId,
            method: "session.diff.summary",
            params: KotoSessionDiffSummaryParams(compare: true, baseRef: comparison.baseRef, sessionId: sessionID)
        )
        guard sessionFilePanes[sessionID]?.workbench.comparison?.request == request else { throw CancellationError() }
        guard summary.sessionId == sessionID, let base = summary.baseRef,
              comparison.baseRef == nil || comparison.baseRef == base else {
            throw KotoCoreError.decodingFailed("未能读取所选分支的变更")
        }
        sessionFilePanes[sessionID]?.workbench.comparison?.summary = summary
    }

    func requireWorkspaceGitAccess(_ sessionID: String) throws {
        if let pane = sessionFilePanes[sessionID], pane.isVisible,
           pane.workbench.selected == .diff, pane.workbench.comparison != nil {
            throw KotoCoreError.wire(KotoError(
                code: .forbidden, message: "分支比较为只读，请切换到工作区后再操作", retryable: false
            ))
        }
    }

    public func setWorkbenchDiffScope(_ scope: KotoGitFileScope, sessionID: String) {
        guard let current = sessionFilePanes[sessionID]?.workbench.diff, current.scope != scope else { return }
        var path = current.path
        if let summary = diffSummariesBySessionId[sessionID],
           !KotoWorkbenchDiff(path: path, scope: scope).hasChanges(in: summary) {
            path = nil
        }
        selectWorkbenchDiff(path: path, scope: scope, sessionID: sessionID)
    }

    public func selectWorkbenchDiff(path: String?, scope: KotoGitFileScope, sessionID: String) {
        guard let tabs = sessionFilePanes[sessionID]?.workbench, tabs.order.contains(.diff),
              tabs.diff.path != path || tabs.diff.scope != scope else { return }
        sessionFilePanes[sessionID]?.workbench.diff = KotoWorkbenchDiff(path: path, scope: scope)
    }

    /// Follow the reader without issuing another navigation request.
    public func saveDiffPosition(path: String, y: Int, targetID: UUID, sessionID: String) {
        guard var target = sessionFilePanes[sessionID]?.workbench.diff, target.id == targetID,
              y >= 0, target.path != path || target.scrollY != y else { return }
        target.path = path
        target.scrollY = y
        sessionFilePanes[sessionID]?.workbench.diff = target
    }

    public func saveDiffScroll(_ y: Int, targetID: UUID, sessionID: String) {
        guard let tabs = sessionFilePanes[sessionID]?.workbench, tabs.diff.id == targetID,
              tabs.diff.scrollY != y, y >= 0 else { return }
        sessionFilePanes[sessionID]?.workbench.diff.scrollY = y
    }

    public func moveWorkbenchTab(_ tab: KotoWorkbenchTab, to target: KotoWorkbenchTab, sessionID: String) {
        sessionFilePanes[sessionID]?.workbench.move(tab, to: target)
    }

    public func toggleWorkbenchPin(_ tab: KotoWorkbenchTab, sessionID: String) {
        sessionFilePanes[sessionID]?.workbench.togglePin(tab)
    }

    public func saveWorkbenchScroll(_ line: Int, tab: KotoWorkbenchTab, sessionID: String) {
        guard let pane = sessionFilePanes[sessionID], pane.workbench.order.contains(tab),
              pane.workbench.scrollPositions[tab] != line else { return }
        sessionFilePanes[sessionID]?.workbench.scrollPositions[tab] = line
    }

    public func revealWorkbench(sessionID: String) {
        sessionFilePanes[sessionID, default: .init()].isVisible = true
    }

    public func showWorkbenchTab(_ tab: KotoWorkbenchTab, sessionID: String) {
        var pane = sessionFilePanes[sessionID] ?? .init()
        if case .file(let path?) = tab {
            guard pane.tabs.contains(where: { $0.path == path }) else { return }
            pane.browser.reveal(path, directory: false)
        }
        pane.workbench.show(tab)
        pane.requestID = nil
        pane.pendingLocation = nil
        pane.failure = nil
        pane.isVisible = true
        sessionFilePanes[sessionID] = pane
    }

    public func closeWorkbenchTab(_ tab: KotoWorkbenchTab, sessionID: String) {
        guard var pane = sessionFilePanes[sessionID] else { return }
        if case .file(let path?) = tab { pane.tabs.removeAll { $0.path == path } }
        let wasSelected = pane.workbench.selected == tab
        if wasSelected {
            pane.requestID = nil
            pane.pendingLocation = nil
            pane.failure = nil
        }
        pane.workbench.close(tab)
        if wasSelected, let path = pane.selectedPath {
            pane.browser.reveal(path, directory: false)
        }
        sessionFilePanes[sessionID] = pane
    }
}
