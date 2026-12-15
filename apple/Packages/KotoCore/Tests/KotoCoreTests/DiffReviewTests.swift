import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Session diff review")
struct DiffReviewTests {
    private func summary(session: String = "a", base: String? = "trunk", first: String = "v1",
                         index: String = "staged1") -> KotoSessionDiffSummaryResult {
        KotoSessionDiffSummaryResult(
            baseRef: base, sessionId: session, cwd: "/repo", branch: "feature", isGitRepository: true,
            diffHash: first, files: ["a", "b", "c"].map { path in
                KotoGitDiffFileSummary(path: path, status: .modified, staged: true, unstaged: true,
                                       untracked: false, additions: 1, deletions: 1, diffHash: path == "a" ? first : "v1",
                                       stagedHash: index, unstagedHash: "unstaged1")
            }, totalAdditions: 3, totalDeletions: 3, stagedCount: 3, unstagedCount: 3,
            stagedHash: "index-group", unstagedHash: "worktree-group", generatedAt: "now"
        )
    }

    @Test("Scrolling follows files without triggering navigation, and late scroll events cannot replace a new scope")
    @MainActor
    func readingPosition() throws {
        let store = KotoStore()
        store.showWorkbenchTab(.diff, sessionID: "a")
        let id = try #require(store.sessionFilePanes["a"]?.workbench.diff.id)
        store.saveDiffPosition(path: "b", y: 74, targetID: id, sessionID: "a")
        let position = try #require(store.sessionFilePanes["a"]?.workbench.diff)
        #expect(position.id == id)
        #expect(position.path == "b")
        #expect(position.scrollY == 74)
        store.setWorkbenchDiffScope(.staged, sessionID: "a")
        store.saveDiffPosition(path: "c", y: 19, targetID: id, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.diff.path == "b")
        #expect(store.sessionFilePanes["a"]?.workbench.diff.scrollY == 0)
    }

    @Test("Branch comparison is read-only and resets the file target without changing the workspace")
    @MainActor
    func comparison() async throws {
        let store = KotoStore()
        store.showWorkbenchTab(.diff, sessionID: "a")
        store.showWorkbenchTab(.diff, sessionID: "b")
        store.selectWorkbenchDiff(path: "a", scope: .staged, sessionID: "a")
        store.setBranchComparison(true, baseRef: "trunk", sessionID: "a")
        let tabs = try #require(store.sessionFilePanes["a"]?.workbench)
        #expect(tabs.comparison?.baseRef == "trunk")
        #expect(tabs.diff.scope == .all)
        #expect(tabs.diff.path == nil)
        #expect(store.sessionFilePanes["b"]?.workbench.comparison == nil)
        let denied = KotoCoreError.wire(KotoError(
            code: .forbidden, message: "分支比较为只读，请切换到工作区后再操作", retryable: false
        ))
        await #expect(throws: denied) {
            try await store.performGitFileAction(sessionId: "a", path: "a", action: .stage)
        }
        await #expect(throws: denied) {
            try await store.checkoutSessionBranch(sessionId: "a", branch: "trunk")
        }
        await #expect(throws: denied) {
            try await store.commitAndPushSession(sessionId: "a", message: "no")
        }
        store.selectWorkbenchDiff(path: "a", scope: .all, sessionID: "a")
        store.setBranchComparison(true, baseRef: "other", sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.diff.path == nil)
        store.setBranchComparison(false, sessionID: "a")
        #expect(store.sessionFilePanes["a"]?.workbench.comparison == nil)
    }

    @Test("Scoped file patches must match the exact version being reviewed")
    func rejectRestagedPatch() {
        let original = summary(base: nil)
        for scope in [KotoGitFileScope.staged, .unstaged] {
            let target = KotoWorkbenchDiff(path: "a", scope: scope)
            func patch(_ version: String) -> KotoSessionDiffPatchResult {
                .init(sessionId: "a", diffHash: version, path: "a", scope: scope, patch: "+new",
                      isBinary: false, truncated: false, byteLength: 4, generatedAt: "now")
            }
            #expect(target.accepts(patch(scope == .staged ? "staged1" : "unstaged1"), in: original))
            #expect(!target.accepts(patch("newer"), in: original))
        }
    }

    @Test("A restaged index invalidates the entire displayed scope before a file can be marked")
    func rejectStaleScope() throws {
        let before = summary(base: nil)
        let first = try #require(before.files.first)
        for scope in [KotoGitFileScope.staged, .unstaged] {
            let target = KotoWorkbenchDiff(path: nil, scope: scope)
            func patch(_ version: String) -> KotoSessionDiffPatchResult {
                .init(sessionId: "a", diffHash: version, scope: scope, patch: "+change",
                      isBinary: false, truncated: false, byteLength: 7, generatedAt: "now")
            }
            let current = patch(scope == .staged ? "index-group" : "worktree-group")
            let stale = patch("new-index-group")
            #expect(target.accepts(current, in: before))
            #expect(!target.accepts(stale, in: before))
            #expect(target.canReview(first, patch: current, in: before))
            #expect(!target.canReview(first, patch: stale, in: before))
            #expect(!target.canReview(first, patch: nil, in: before))
        }
    }

    @Test("Only changed files require another review and both directions wrap until completion")
    func progress() {
        var review = KotoDiffReview()
        let target = KotoWorkbenchDiff(path: nil, scope: .all)
        let original = summary()
        review.toggle("b", in: original, target: target)
        let partial = review.progress(in: original, target: target)
        #expect(partial.remaining.map(\.path) == ["a", "c"])
        #expect(partial.jump(from: "a", backwards: true) == "c")
        #expect(partial.jump(from: "a", backwards: false) == "c")
        #expect(partial.jump(from: "b", backwards: true) == "a")
        #expect(partial.jump(from: "b", backwards: false) == "c")
        review.toggle("a", in: original, target: target)
        review.toggle("c", in: original, target: target)
        let done = review.progress(in: original, target: target)
        #expect(done.reviewed.count == 3)
        #expect(done.jump(from: nil, backwards: false) == nil)
        #expect(review.progress(in: summary(first: "v2"), target: target).remaining.map(\.path) == ["a"])
        #expect(review.progress(in: summary(session: "b"), target: target).reviewed.isEmpty)
        #expect(review.progress(in: summary(base: "other"), target: target).reviewed.isEmpty)
        let local = summary(base: nil)
        #expect(review.progress(in: local, target: target).reviewed.isEmpty)
        let staged = KotoWorkbenchDiff(path: nil, scope: .staged)
        review.toggle("a", in: local, target: staged)
        #expect(review.progress(in: local, target: target).reviewed.isEmpty)
        #expect(review.progress(in: summary(base: nil, first: "v2"), target: staged).reviewed == ["a"])
        #expect(review.progress(in: summary(base: nil, index: "staged2"), target: staged).reviewed.isEmpty)
    }
}
