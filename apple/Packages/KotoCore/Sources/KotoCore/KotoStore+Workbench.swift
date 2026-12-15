import Foundation
import KotoProtocol

public enum KotoWorkbenchTab: Hashable, Sendable {
    case file(String?)
    case diff
    case terminal(UUID)
}

public struct KotoWorkbenchDiff: Equatable, Sendable {
    public let id = UUID()
    public let path: String?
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
        return cacheHash(in: summary).map { $0 == patch.diffHash } ?? true
    }

    public func files(in summary: KotoSessionDiffSummaryResult) -> [KotoGitDiffFileSummary] {
        summary.files.filter { file in
            switch scope {
            case .staged: return file.staged
            case .unstaged: return file.unstaged || file.untracked
            default: return true
            }
        }
    }
}

public struct KotoWorkbenchTabs: Equatable, Sendable {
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
        if tab == .diff { diff = KotoWorkbenchDiff(path: nil, scope: .all) }
        pinned.remove(tab)
        scrollPositions[tab] = nil
        if selected == tab { selected = order.indices.contains(index) ? order[index] : order.last }
    }
}

extension KotoStore {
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
