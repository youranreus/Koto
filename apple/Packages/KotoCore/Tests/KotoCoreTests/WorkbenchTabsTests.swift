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
