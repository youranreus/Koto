import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

private final class AtomicCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var _value: Int = 0

    var value: Int {
        lock.withLock { _value }
    }

    @discardableResult
    func increment() -> Int {
        lock.withLock {
            _value += 1
            return _value
        }
    }
}

@Suite("Diff Patch Cache & Line Quote Formatting")
struct DiffPatchCacheTests {
    @Test("Only complete lines of a truncated patch are available for review")
    func truncatedReview() {
        let version = KotoSessionDiffPatchResult(
            sessionId: "session", diffHash: "v", scope: .all, patch: "@@ -1 +1,2 @@\n-old\n+new\n+par",
            isBinary: false, truncated: true, byteLength: 50, generatedAt: "2026-12-10T10:00:00.000Z"
        )
        #expect(version.reviewPatch == "@@ -1 +1,2 @@\n-old\n+new\n")
    }

    @Test("DiffPatchCache hits by diffHash and evicts LRU entries")
    func diffPatchCacheHitsAndEvictsLRU() {
        var cache = DiffPatchCache(maxEntries: 2)

        let k1 = DiffPatchCacheKey(sessionId: "sess-1", diffHash: "hash-1", path: "a.swift", scope: .all)
        let k2 = DiffPatchCacheKey(sessionId: "sess-1", diffHash: "hash-2", path: "b.swift", scope: .all)
        let k3 = DiffPatchCacheKey(sessionId: "sess-1", diffHash: "hash-3", path: "c.swift", scope: .all)

        let p1 = KotoSessionDiffPatchResult(
            sessionId: "sess-1",
            diffHash: "hash-1",
            path: "a.swift",
            scope: .all,
            patch: "diff --git a/a.swift b/a.swift\n",
            isBinary: false,
            truncated: false,
            byteLength: 31,
            generatedAt: "2026-12-10T10:00:00.000Z"
        )
        let p2 = KotoSessionDiffPatchResult(
            sessionId: "sess-1",
            diffHash: "hash-2",
            path: "b.swift",
            scope: .all,
            patch: "diff --git a/b.swift b/b.swift\n",
            isBinary: false,
            truncated: false,
            byteLength: 31,
            generatedAt: "2026-12-10T10:00:00.000Z"
        )
        let p3 = KotoSessionDiffPatchResult(
            sessionId: "sess-1",
            diffHash: "hash-3",
            path: "c.swift",
            scope: .all,
            patch: "diff --git a/c.swift b/c.swift\n",
            isBinary: false,
            truncated: false,
            byteLength: 31,
            generatedAt: "2026-12-10T10:00:00.000Z"
        )

        #expect(cache.get(k1) == nil)
        #expect(cache.missCount == 1)

        cache.set(p1, for: k1)
        cache.set(p2, for: k2)
        // Touch k1 so k2 becomes least-recently-used
        #expect(cache.get(k1)?.patch == p1.patch)
        #expect(cache.hitCount == 1)

        cache.set(p3, for: k3)
        #expect(cache.count == 2)
        #expect(cache.peek(k1) != nil)
        #expect(cache.peek(k2) == nil)
        #expect(cache.peek(k3) != nil)
    }

    @Test("DiffLineSelectionQuote formats and injects structured code quotes into composer draft")
    func diffLineQuoteFormattingAndInjection() throws {
        let quote = DiffLineSelectionQuote(
            path: "Sources/App.swift",
            startLine: 45,
            endLine: 42,
            side: .additions,
            snippet: "let x = 1\nlet y = 2",
            diffHash: "abc"
        )
        #expect(quote.startLine == 42)
        #expect(quote.endLine == 45)
        #expect(quote.side == .additions)
        #expect(quote.displayBadge == "Sources/App.swift:L42-L45")

        let injectedEmpty = quote.injectIntoDraft("")
        #expect(injectedEmpty.contains("> `Sources/App.swift:L42-L45`"))
        #expect(injectedEmpty.contains("let x = 1\nlet y = 2"))

        let injectedExisting = quote.injectIntoDraft("请帮我检查这段逻辑")
        #expect(injectedExisting.hasPrefix("请帮我检查这段逻辑\n\n> `Sources/App.swift:L42-L45`"))

        let oldSingleLine = DiffLineSelectionQuote(
            path: "Sources/Old.swift",
            startLine: 10,
            endLine: 10,
            side: .deletions,
            snippet: "oldCall()"
        )
        #expect(oldSingleLine.displayBadge == "Sources/Old.swift:L10 (old)")
        #expect(oldSingleLine.formattedComposerQuote().contains("`Sources/Old.swift:L10` (old)"))

        // Verify JSON decoding from @koto/diff-web bridge payload
        let bridgeJSON = Data(#"{"path":"src/a.ts","startLine":3,"endLine":4,"side":"deletions","snippet":"old()"}"#.utf8)
        let decoded = try JSONDecoder().decode(DiffLineSelectionQuote.self, from: bridgeJSON)
        #expect(decoded.side == .deletions)
        #expect(decoded.displayBadge == "src/a.ts:L3-L4 (old)")
    }

    @Test("KotoStore caches diff patches by diffHash and skips redundant RPCs")
    @MainActor
    func storeCachesPatchesByDiffHash() async throws {
        let patchRequestCount = AtomicCounter()
        let summaryRequests = AtomicCounter()
        let discovery = TestFixtures.makeDiscovery(epochId: "epoch-diff")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    let ack = KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .machine,
                        capabilities: ["stream-mux", "git-diff"],
                        epochId: "epoch-diff"
                    )
                    conn.pushServerFrame(.helloAck(ack))

                case .sub(let sub):
                    let ack = KotoMachineSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "epoch-diff",
                        machineSeq: 0
                    )
                    if let encoded = try? KotoJSONCodec.encodeToValue(ack) {
                        conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: encoded)))
                    }

                case .req(let req):
                    if req.method == "machine.config.get" {
                        let cfg = KotoMachineConfigGetResult(
                            config: KotoMachineConfigView(
                                name: "Dev Mac",
                                localCeiling: .readOnly,
                                maxRuntimeMode: .approvalRequired,
                                mindMaxRuntimeMode: .approvalRequired,
                                allowRemoteTerminal: false
                            )
                        )
                        if let encoded = try? KotoJSONCodec.encodeToValue(cfg) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                        }
                    } else if req.method == "session.diff.summary" {
                        if req.params?["compare"] == .bool(true) {
                            let base = req.params?["baseRef"] ?? .string("refs/heads/trunk")
                            guard case .string(let name) = base else { return }
                            let comparison = KotoSessionDiffSummaryResult(
                                baseRef: name, sessionId: "sess-1", cwd: "/repo", isGitRepository: true,
                                diffHash: "branches", files: [], totalAdditions: 0, totalDeletions: 0,
                                stagedCount: 0, unstagedCount: 0, generatedAt: "2026-12-10T10:01:00.000Z"
                            )
                            if let value = try? KotoJSONCodec.encodeToValue(comparison) {
                                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: value)))
                            }
                            return
                        }
                        guard summaryRequests.increment() == 2 else { return }
                        let ids = conn.sentFrames.compactMap { frame -> String? in
                            guard case .req(let request) = frame, request.method == "session.diff.summary" else { return nil }
                            return request.id
                        }
                        for (id, hash) in zip(ids.reversed(), ["new", "old"]) {
                            let summary = KotoSessionDiffSummaryResult(
                                sessionId: "sess-1", cwd: "/repo", isGitRepository: true, diffHash: hash,
                                files: [], totalAdditions: 0, totalDeletions: 0, stagedCount: 0,
                                unstagedCount: 0, generatedAt: "2026-12-10T10:01:00.000Z"
                            )
                            if let value = try? KotoJSONCodec.encodeToValue(summary) {
                                conn.pushServerFrame(.res(KotoResFrame(id: id, ok: true, result: value)))
                            }
                        }
                    } else if req.method == "session.diff.patch" {
                        let count = patchRequestCount.increment()
                        let requestedHash: String
                        if case .string(let h) = req.params?["diffHash"] {
                            requestedHash = h == "evicted" ? "current" : h
                        } else {
                            requestedHash = "hash-auto"
                        }
                        let requestedScope: KotoGitFileScope
                        let requestedScopeLabel: String
                        if case .string(let s) = req.params?["scope"] {
                            requestedScopeLabel = s
                            switch s {
                            case "staged":
                                requestedScope = .staged
                            case "unstaged":
                                requestedScope = .unstaged
                            case "all":
                                requestedScope = .all
                            default:
                                requestedScope = .unknown(s)
                            }
                        } else {
                            requestedScope = .all
                            requestedScopeLabel = "all"
                        }
                        let patchResult = KotoSessionDiffPatchResult(
                            sessionId: "sess-1",
                            diffHash: requestedScope == .all ? requestedHash : "computed-\(requestedScopeLabel)-\(count)",
                            path: "src/main.swift",
                            scope: requestedScope,
                            patch: "diff --git a/src/main.swift b/src/main.swift\n+// call \(count) (\(requestedScopeLabel))\n",
                            isBinary: false,
                            truncated: false,
                            byteLength: 60,
                            generatedAt: "2026-12-10T10:00:00.000Z"
                        )
                        if let encoded = try? KotoJSONCodec.encodeToValue(patchResult) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                        }
                    } else if req.method == "session.git.file_action" {
                        #expect(req.params?["expectedVersion"] == .string("reviewed-index-and-worktree"))
                        let summary = KotoSessionDiffSummaryResult(
                            sessionId: "sess-1",
                            cwd: "/tmp/repo",
                            branch: "main",
                            isGitRepository: true,
                            diffHash: "hash-after-stage",
                            files: [
                                KotoGitDiffFileSummary(
                                    path: "src/main.swift",
                                    status: .modified,
                                    staged: true,
                                    unstaged: false,
                                    untracked: false,
                                    additions: 1,
                                    deletions: 0,
                                    diffHash: "hash-v2"
                                ),
                            ],
                            totalAdditions: 1,
                            totalDeletions: 0,
                            stagedCount: 1,
                            unstagedCount: 0,
                            generatedAt: "2026-12-10T10:01:00.000Z"
                        )
                        let actionRes = KotoSessionGitFileActionResult(
                            sessionId: "sess-1",
                            path: "src/main.swift",
                            action: .stage,
                            summary: summary,
                            epochId: "epoch-diff",
                            sessionSeq: 5
                        )
                        if let encoded = try? KotoJSONCodec.encodeToValue(actionRes) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                        }
                    }

                default:
                    break
                }
            }
        }

        let router = ConnectionRouter(
            discoveryReader: reader,
            dialer: dialer
        )
        let store = KotoStore(router: router, cache: nil)
        store.start()

        let connected = await waitUntilMain { store.connectionState.isConnected }
        #expect(connected)

        let older = Task { try await store.refreshSessionDiffSummary(sessionId: "sess-1") }
        try #require(await waitUntilMain { summaryRequests.value == 1 })
        let newer = try await store.refreshSessionDiffSummary(sessionId: "sess-1")
        _ = try? await older.value
        #expect(newer.diffHash == "new")
        #expect(store.diffSummariesBySessionId["sess-1"]?.diffHash == "new")

        store.showWorkbenchTab(.diff, sessionID: "sess-1")
        store.selectWorkbenchDiff(path: "unchanged.swift", scope: .all, sessionID: "sess-1")
        let selection = try #require(store.sessionFilePanes["sess-1"]?.workbench.diff)
        #expect(!selection.hasChanges(in: newer))
        #expect(selection.path == "unchanged.swift")

        // First fetch -> miss -> 1 RPC
        let first = try await store.fetchSessionDiffPatch(
            sessionId: "sess-1",
            diffHash: "hash-v1",
            path: "src/main.swift",
            scope: .all
        )
        #expect(first.patch.contains("// call 1"))
        #expect(patchRequestCount.value == 1)
        #expect(store.diffPatchCacheMissCount == 1)
        #expect(store.diffPatchCacheHitCount == 0)

        // Second fetch with SAME diffHash -> cache hit -> NO extra RPC!
        let second = try await store.fetchSessionDiffPatch(
            sessionId: "sess-1",
            diffHash: "hash-v1",
            path: "src/main.swift",
            scope: .all
        )
        #expect(second.patch == first.patch)
        #expect(patchRequestCount.value == 1)
        #expect(store.diffPatchCacheHitCount == 1)

        // Third fetch with NEW diffHash -> miss -> 2nd RPC
        let third = try await store.fetchSessionDiffPatch(
            sessionId: "sess-1",
            diffHash: "hash-v2",
            path: "src/main.swift",
            scope: .all
        )
        #expect(third.patch.contains("// call 2"))
        #expect(patchRequestCount.value == 2)
        #expect(store.diffPatchCacheMissCount == 2)

        // Scoped fetches (.staged / .unstaged) keyed by summary diffHash cache separately and hit on repeat
        let stagedFirst = try await store.fetchSessionDiffPatch(
            sessionId: "sess-1",
            diffHash: "summary-hash-1",
            path: "src/main.swift",
            scope: .staged
        )
        #expect(stagedFirst.patch.contains("(staged)"))
        #expect(patchRequestCount.value == 3)

        let unstagedFirst = try await store.fetchSessionDiffPatch(
            sessionId: "sess-1",
            diffHash: "summary-hash-1",
            path: "src/main.swift",
            scope: .unstaged
        )
        #expect(unstagedFirst.patch.contains("(unstaged)"))
        #expect(patchRequestCount.value == 4)

        let stagedSecond = try await store.fetchSessionDiffPatch(
            sessionId: "sess-1",
            diffHash: "summary-hash-1",
            path: "src/main.swift",
            scope: .staged
        )
        #expect(stagedSecond.patch == stagedFirst.patch)
        #expect(patchRequestCount.value == 4)

        // File-level git action updates diffSummariesBySessionId
        let actionResult = try await store.performGitFileAction(
            sessionId: "sess-1",
            path: "src/main.swift",
            action: .stage, expectedVersion: "reviewed-index-and-worktree"
        )
        #expect(actionResult.summary.stagedCount == 1)

        #expect(!selection.hasChanges(in: actionResult.summary))
        #expect(store.sessionFilePanes["sess-1"]?.workbench.diff.path == "unchanged.swift")
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.fetchSessionDiffPatch(sessionId: "sess-1", path: "unchanged.swift")
        }
        #expect(store.cachedDiffPatch(sessionId: "sess-1", diffHash: "hash-auto", path: "src/main.swift") == nil)
        #expect(store.diffSummariesBySessionId["sess-1"]?.diffHash == "hash-after-stage")

        // Partial staging can change the index while leaving the combined workspace patch untouched.
        for scope in [KotoGitFileScope.staged, .unstaged] {
            store.selectWorkbenchDiff(path: "src/main.swift", scope: scope, sessionID: "sess-1")
            let target = try #require(store.sessionFilePanes["sess-1"]?.workbench.diff)
            let before = try await store.fetchSessionDiffPatch(
                sessionId: "sess-1", diffHash: target.cacheHash(in: actionResult.summary), path: target.path, scope: scope
            )
            let after = try await store.fetchSessionDiffPatch(
                sessionId: "sess-1", diffHash: target.cacheHash(in: actionResult.summary), path: target.path, scope: scope
            )
            #expect(before.patch != after.patch)
            store.selectWorkbenchDiff(path: nil, scope: scope, sessionID: "sess-1")
            let whole = try #require(store.sessionFilePanes["sess-1"]?.workbench.diff)
            #expect(whole.cacheHash(in: actionResult.summary) == nil)
        }
        store.selectWorkbenchDiff(path: "src/main.swift", scope: .all, sessionID: "sess-1")
        #expect(store.sessionFilePanes["sess-1"]?.workbench.diff.cacheHash(in: actionResult.summary) == "hash-v2")

        store.setWorkbenchDiffScope(.unstaged, sessionID: "sess-1")
        let unstaged = try #require(store.sessionFilePanes["sess-1"]?.workbench.diff)
        #expect(unstaged.files(in: actionResult.summary).isEmpty)
        #expect(unstaged.path == nil)
        store.setWorkbenchDiffScope(.staged, sessionID: "sess-1")
        let staged = try #require(store.sessionFilePanes["sess-1"]?.workbench.diff)
        #expect(staged.files(in: actionResult.summary).map(\.path) == ["src/main.swift"])
        #expect(!staged.accepts(first, in: actionResult.summary))
        store.selectWorkbenchDiff(path: "src/main.swift", scope: .all, sessionID: "sess-1")
        let all = try #require(store.sessionFilePanes["sess-1"]?.workbench.diff)
        #expect(!all.accepts(first, in: actionResult.summary))
        #expect(all.accepts(third, in: actionResult.summary))

        // The worktree changed after the summary. A cache miss must not alias newer bytes to an older hash.
        let current = try await store.fetchSessionDiffPatch(
            sessionId: "sess-1", diffHash: "evicted", path: "src/main.swift"
        )
        #expect(current.diffHash == "current")
        #expect(store.cachedDiffPatch(sessionId: "sess-1", diffHash: "evicted", path: "src/main.swift") == nil)
        store.setBranchComparison(true, sessionID: "sess-1")
        try await store.refreshBranchComparison(sessionID: "sess-1")
        #expect(store.sessionFilePanes["sess-1"]?.workbench.comparison?.summary?.baseRef == "refs/heads/trunk")
        store.setBranchComparison(true, baseRef: "refs/heads/release", sessionID: "sess-1")
        try await store.refreshBranchComparison(sessionID: "sess-1")
        #expect(store.sessionFilePanes["sess-1"]?.workbench.comparison?.summary?.baseRef == "refs/heads/release")
        #expect(store.diffSummariesBySessionId["sess-1"]?.diffHash == "hash-after-stage")
        await store.stop()
    }
}
