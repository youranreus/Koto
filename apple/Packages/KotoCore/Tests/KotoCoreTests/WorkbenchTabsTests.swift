import Foundation
import Testing
import KotoCore

@MainActor
struct WorkbenchTabsTests {
    let terminalID = UUID()

    @Test func terminalInstancesKeepDistinctIdentityAcrossDockChanges() async {
        let store = KotoStore()
        let first = KotoWorkbenchTab.terminal(terminalID)
        let second = KotoWorkbenchTab.terminal(UUID())
        store.showWorkbenchTab(.diff, sessionID: "a")
        store.showWorkbenchTab(first, sessionID: "a")
        store.showWorkbenchTab(second, sessionID: "a")
        store.showWorkbenchTab(first, sessionID: "b")
        store.closeWorkbenchTab(first, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.order == [.diff, second])
        #expect(store.sessionFilePanes["b"]?.workbench.selected == first)
        store.showWorkbenchTab(first, sessionID: "a")
        store.closeWorkbenchTab(first, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.selected == second)
    }

    @Test func switchingSessionsKeepsOrderAndClosingSelectsNeighbour() async {
        let store = KotoStore()
        store.showWorkbenchTab(.file(nil), sessionID: "a")
        store.showWorkbenchTab(.diff, sessionID: "a")
        store.showWorkbenchTab(.terminal(terminalID), sessionID: "a")
        store.showWorkbenchTab(.diff, sessionID: "a")
        await store.closeSession("a")
        store.showWorkbenchTab(.terminal(terminalID), sessionID: "b")
        #expect(store.sessionFilePanes["a"]?.workbench.order == [.file(nil), .diff, .terminal(terminalID)])
        #expect(store.sessionFilePanes["a"]?.workbench.selected == .diff)
        store.closeWorkbenchTab(.diff, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.selected == .terminal(terminalID))
        store.closeWorkbenchTab(.terminal(terminalID), sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.selected == .file(nil))
        #expect(store.sessionFilePanes["b"]?.workbench.selected == .terminal(terminalID))
    }

    @Test func movingPinsAndRetainsSelectionAndScroll() async {
        let store = KotoStore()
        store.showWorkbenchTab(.diff, sessionID: "a")
        store.showWorkbenchTab(.terminal(terminalID), sessionID: "a")
        store.moveWorkbenchTab(.diff, to: .terminal(terminalID), sessionID: "a")
        store.saveWorkbenchScroll(42, tab: .diff, sessionID: "a")
        store.hideSessionFiles(sessionID: "a")
        await store.closeSession("a")
        let tabs = store.sessionFilePanes["a"]?.workbench
        #expect(tabs?.order == [.terminal(terminalID), .diff])
        #expect(tabs?.selected == .terminal(terminalID))
        #expect(tabs?.pinned == [.diff])
        #expect(tabs?.scrollPositions[.diff] == 42)
        store.closeWorkbenchTab(.diff, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.scrollPositions[.diff] == nil)
    }

    @Test func restoresReviewTargetScopeAndBodyOffsetWithoutAcceptingOldScrollEvents() async throws {
        let store = KotoStore()
        store.showWorkbenchTab(.diff, sessionID: "a")
        store.selectWorkbenchDiff(path: "a.swift", scope: .staged, sessionID: "a")
        let target = try #require(store.sessionFilePanes["a"]?.workbench.diff)
        store.saveDiffScroll(720, targetID: target.id, sessionID: "a")
        await store.closeSession("a")
        store.showWorkbenchTab(.diff, sessionID: "b")
        #expect(store.sessionFilePanes["b"]?.workbench.diff.path == nil)
        let restored = try #require(store.sessionFilePanes["a"]?.workbench.diff)
        #expect(restored.path == "a.swift")
        #expect(restored.scope == .staged)
        #expect(restored.scrollY == 720)
        store.selectWorkbenchDiff(path: "a.swift", scope: .unstaged, sessionID: "a")
        store.saveDiffScroll(100, targetID: target.id, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.diff.scrollY == 0)
        store.closeWorkbenchTab(.diff, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.diff.path == nil)
    }
}

extension WorkbenchTabsTests {
    @Test func bulkCloseKeepsEveryTerminal() {
        let first = KotoWorkbenchTab.terminal(terminalID)
        let second = KotoWorkbenchTab.terminal(UUID())
        for (action, expected) in [
            (KotoWorkbenchClose.others, [first, .diff, second]),
            (.right, [.file(nil), first, .diff, second]),
            (.all, [first, second])
        ] {
            let store = KotoStore()
            for tab in [KotoWorkbenchTab.file(nil), first, .diff, second] {
                store.showWorkbenchTab(tab, sessionID: "a")
            }
            store.closeWorkbenchTabs(action, relativeTo: .diff, sessionID: "a")
            #expect(store.sessionFilePanes["a"]?.workbench.order == expected)
            #expect(store.sessionFilePanes["a"]?.workbench.selected == second)
        }
    }
}
