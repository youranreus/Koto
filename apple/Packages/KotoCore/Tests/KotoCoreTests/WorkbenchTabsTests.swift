import Testing
import KotoCore

@MainActor
struct WorkbenchTabsTests {
    @Test func switchingSessionsKeepsOrderAndClosingSelectsNeighbour() async {
        let store = KotoStore()
        store.showWorkbenchTab(.file(nil), sessionID: "a")
        store.showWorkbenchTab(.diff, sessionID: "a")
        store.showWorkbenchTab(.terminal, sessionID: "a")
        store.showWorkbenchTab(.diff, sessionID: "a")
        await store.closeSession("a")
        store.showWorkbenchTab(.terminal, sessionID: "b")
        #expect(store.sessionFilePanes["a"]?.workbench.order == [.file(nil), .diff, .terminal])
        #expect(store.sessionFilePanes["a"]?.workbench.selected == .diff)
        store.closeWorkbenchTab(.diff, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.selected == .terminal)
        store.closeWorkbenchTab(.terminal, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.selected == .file(nil))
        #expect(store.sessionFilePanes["b"]?.workbench.selected == .terminal)
    }

    @Test func movingPinsAndRetainsSelectionAndScroll() async {
        let store = KotoStore()
        store.showWorkbenchTab(.diff, sessionID: "a")
        store.showWorkbenchTab(.terminal, sessionID: "a")
        store.moveWorkbenchTab(.diff, to: .terminal, sessionID: "a")
        store.saveWorkbenchScroll(42, tab: .diff, sessionID: "a")
        store.hideSessionFiles(sessionID: "a")
        await store.closeSession("a")
        let tabs = store.sessionFilePanes["a"]?.workbench
        #expect(tabs?.order == [.terminal, .diff])
        #expect(tabs?.selected == .terminal)
        #expect(tabs?.pinned == [.diff])
        #expect(tabs?.scrollPositions[.diff] == 42)
        store.closeWorkbenchTab(.diff, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.scrollPositions[.diff] == nil)
    }
}
