import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Worktree Store, Cache & Conflict Parsing")
struct WorktreeStoreTests {
    @Test("KotoStore reduces directory snapshot and worktree.created/removed events with GRDB persistence")
    @MainActor
    func worktreeReductionAndCacheHydration() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(router: nil, cache: cache)

        let wt1 = KotoManagedWorktree(
            worktreeId: "wt-1",
            projectId: "proj-1",
            machineId: "machine-1",
            slug: "feat-alpha",
            path: "/Users/dev/.koto/worktrees/proj-1/feat-alpha",
            branch: "feat/alpha",
            baseBranch: "main",
            status: .active,
            isDirty: false,
            setupCommand: "pnpm install",
            setupExitCode: 0,
            setupOutput: "ok",
            createdAt: "2026-12-10T10:00:00.000Z",
            updatedAt: "2026-12-10T10:00:00.000Z"
        )

        let snapshot = KotoMachineDirectorySnapshot(
            epochId: "epoch-1",
            machineSeq: 1,
            machine: KotoMachineState(
                machineId: "machine-1",
                name: "Dev Mac",
                platform: "darwin",
                arch: "arm64",
                status: .online,
                epochId: "epoch-1",
                machineSeq: 1,
                localCeiling: .readOnly,
                maxRuntimeMode: .approvalRequired,
                mindMaxRuntimeMode: .approvalRequired,
                allowRemoteTerminal: false,
                startedAt: "2026-12-10T09:00:00.000Z"
            ),
            projects: [],
            sessions: [],
            worktrees: [wt1],
            generatedAt: "2026-12-10T10:00:00.000Z"
        )

        store.applyDirectorySnapshot(snapshot, markSessionDetailsStale: false)
        #expect(store.worktrees(forProjectId: "proj-1").count == 1)
        #expect(store.worktreesById["wt-1"]?.branch == "feat/alpha")

        // Hydrate a second store from the same GRDB cache
        let hydratedStore = KotoStore(router: nil, cache: cache)
        #expect(hydratedStore.worktreesById["wt-1"]?.path == wt1.path)

        // Apply worktree.created live event
        let wt2 = KotoManagedWorktree(
            worktreeId: "wt-2",
            projectId: "proj-1",
            machineId: "machine-1",
            slug: "feat-beta",
            path: "/Users/dev/.koto/worktrees/proj-1/feat-beta",
            branch: "feat/beta",
            status: .active,
            createdAt: "2026-12-10T10:05:00.000Z",
            updatedAt: "2026-12-10T10:05:00.000Z"
        )
        let createdPayload = try KotoJSONCodec.encodeToObject(KotoWorktreeCreatedPayload(worktree: wt2))
        store.applyMachineEvent(
            KotoEventFrame(
                channel: "events",
                event: "worktree.created",
                seq: 2,
                epochId: "epoch-1",
                timestamp: "2026-12-10T10:05:00.000Z",
                payload: createdPayload
            )
        )
        #expect(store.worktrees(forProjectId: "proj-1").count == 2)

        // Apply worktree.removed live event
        let removedPayload = try KotoJSONCodec.encodeToObject(
            KotoWorktreeRemovedPayload(
                worktreeId: "wt-1",
                projectId: "proj-1",
                machineId: "machine-1",
                path: wt1.path,
                branch: wt1.branch
            )
        )
        store.applyMachineEvent(
            KotoEventFrame(
                channel: "events",
                event: "worktree.removed",
                seq: 3,
                epochId: "epoch-1",
                timestamp: "2026-12-10T10:06:00.000Z",
                payload: removedPayload
            )
        )
        #expect(store.worktrees(forProjectId: "proj-1").count == 1)
        #expect(store.worktreesById["wt-1"] == nil)
        #expect(store.worktreesById["wt-2"] != nil)
    }

    @Test("WorktreeDirtyConflict extracts dirty metadata from conflict KotoError")
    func dirtyConflictExtraction() {
        let dirtyError = KotoCoreError.wire(
            KotoError(
                code: .conflict,
                message: "Managed Worktree has uncommitted changes",
                retryable: false,
                details: [
                    "reason": .string("worktree_dirty"),
                    "worktreeId": .string("wt-99"),
                    "path": .string("/Users/dev/.koto/worktrees/p1/feat-x"),
                    "branch": .string("feat/x"),
                    "changedFilesCount": .int(3),
                    "dirtySummary": .string("M src/a.ts\n?? b.ts"),
                ]
            )
        )

        let parsed = WorktreeDirtyConflict.extract(from: dirtyError)
        #expect(parsed != nil)
        #expect(parsed?.worktreeId == "wt-99")
        #expect(parsed?.branch == "feat/x")
        #expect(parsed?.changedFilesCount == 3)
        #expect(parsed?.dirtySummary == "M src/a.ts\n?? b.ts")

        let unrelatedError = KotoCoreError.wire(
            KotoError(code: .notFound, message: "Not found", retryable: false)
        )
        #expect(WorktreeDirtyConflict.extract(from: unrelatedError) == nil)
    }

    @Test("ConnectionRouterConfiguration exposes 60s worktree timeout and worktrees capability")
    func routerWorktreeConfiguration() {
        let config = ConnectionRouterConfiguration()
        #expect(config.defaultRPCTimeout == .seconds(15))
        #expect(config.worktreeRPCTimeout == .seconds(60))
        #expect(config.capabilities.contains("worktrees"))
    }
}
