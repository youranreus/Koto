import Foundation

public enum KotoWorkbenchTab: Hashable, Sendable {
    case file(String?)
    case diff
    case terminal
}

public struct KotoWorkbenchTabs: Equatable, Sendable {
    public private(set) var order: [KotoWorkbenchTab] = []
    public private(set) var selected: KotoWorkbenchTab?
    public internal(set) var scrollPositions: [KotoWorkbenchTab: Int] = [:]
    public fileprivate(set) var pinned: Set<KotoWorkbenchTab> = []

    mutating func show(_ tab: KotoWorkbenchTab) {
        if !order.contains(tab) { order.append(tab) }
        selected = tab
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
        pinned.remove(tab)
        scrollPositions[tab] = nil
        if selected == tab { selected = order.indices.contains(index) ? order[index] : order.last }
    }
}

extension KotoStore {
    public func moveWorkbenchTab(_ tab: KotoWorkbenchTab, to target: KotoWorkbenchTab, sessionID: String) {
        sessionFilePanes[sessionID]?.workbench.move(tab, to: target)
    }

    public func toggleWorkbenchPin(_ tab: KotoWorkbenchTab, sessionID: String) {
        guard var pane = sessionFilePanes[sessionID], pane.workbench.order.contains(tab) else { return }
        if !pane.workbench.pinned.insert(tab).inserted { pane.workbench.pinned.remove(tab) }
        sessionFilePanes[sessionID] = pane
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
        if case .file(let path?) = tab, !pane.tabs.contains(where: { $0.path == path }) { return }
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
        if pane.workbench.selected == tab {
            pane.requestID = nil
            pane.pendingLocation = nil
            pane.failure = nil
        }
        pane.workbench.close(tab)
        sessionFilePanes[sessionID] = pane
    }
}
