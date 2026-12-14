import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Harness catalog, config update, and session model/thinking reduction")
@MainActor
struct HarnessCatalogStoreTests {
    @Test func failedStrategySavePreservesDraftAndRestoresConfirmedSelection() async throws {
        let store = KotoStore(cache: try KotoCacheDatabase(inMemory: true))
        let original = TestFixtures.makeSession()
        let id = original.sessionId
        store.sessionsById[id] = original
        store.setComposerDraft("Keep this", for: id)
        let save = store.stageStrategy(sessionId: id, interactionMode: .plan)
        #expect(store.displaySession(id)?.interactionMode == .plan)
        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            _ = try await store.sendPrompt(sessionId: id, prompt: "Keep this")
        }
        _ = await save.result
        #expect(store.displaySession(id) == original)
        #expect(store.composerDraft(for: id) == "Keep this")
    }

    private static func makeSampleCatalog(
        codexEnabled: Bool = true,
        antigravityDefaultModel: String? = "gemini-4-neon",
        fromCache: Bool = false
    ) -> KotoHarnessCatalogSnapshot {
        let caps = TestFixtures.makeCapabilities()
        return KotoHarnessCatalogSnapshot(
            harnesses: [
                KotoHarnessCatalogEntry(
                    harnessId: .antigravity,
                    displayName: "Antigravity",
                    enabled: true,
                    status: .ready,
                    resolvedCliPath: "/Users/dev/.local/bin/agy",
                    version: "1.5.28",
                    defaultModel: antigravityDefaultModel,
                    defaultThinkingLevel: "high",
                    detectedDefaultModel: "gemini-4-neon",
                    detectedDefaultThinkingLevel: "high",
                    models: [
                        KotoHarnessModelInfo(
                            id: "gemini-4-neon",
                            name: "Gemini 4 Neon",
                            isDefault: true,
                            supportedThinkingLevels: [
                                KotoHarnessThinkingOption(value: "low", label: "Low"),
                                KotoHarnessThinkingOption(value: "medium", label: "Medium"),
                                KotoHarnessThinkingOption(value: "high", label: "High"),
                                KotoHarnessThinkingOption(value: "xhigh", label: "Extra"),
                            ],
                            defaultThinkingLevel: "high"
                        ),
                        KotoHarnessModelInfo(
                            id: "claude-opus-5-5",
                            name: "Claude Opus 5.5",
                            isDefault: false,
                            supportedThinkingLevels: [
                                KotoHarnessThinkingOption(value: "low", label: "Low"),
                                KotoHarnessThinkingOption(value: "medium", label: "Medium"),
                                KotoHarnessThinkingOption(value: "high", label: "High"),
                            ],
                            defaultThinkingLevel: "high"
                        ),
                    ],
                    capabilities: caps,
                    probedAt: "2026-12-11T08:00:00Z",
                    fromCache: fromCache
                ),
                KotoHarnessCatalogEntry(
                    harnessId: .codex,
                    displayName: "Codex",
                    enabled: codexEnabled,
                    status: .ready,
                    resolvedCliPath: "/Users/dev/.local/bin/codex",
                    version: "0.175.0",
                    defaultModel: "gpt-6-luna",
                    defaultThinkingLevel: "medium",
                    detectedDefaultModel: "gpt-6-luna",
                    detectedDefaultThinkingLevel: "medium",
                    models: [
                        KotoHarnessModelInfo(
                            id: "gpt-6-luna",
                            name: "GPT-6-Luna",
                            isDefault: true,
                            supportedThinkingLevels: [
                                KotoHarnessThinkingOption(value: "low", label: "Low"),
                                KotoHarnessThinkingOption(value: "medium", label: "Medium"),
                                KotoHarnessThinkingOption(value: "high", label: "High"),
                            ],
                            defaultThinkingLevel: "medium"
                        ),
                    ],
                    capabilities: caps,
                    probedAt: "2026-12-11T08:00:00Z",
                    fromCache: fromCache
                ),
            ],
            updatedAt: "2026-12-11T08:00:00Z",
            fromCache: fromCache
        )
    }

    @Test func directorySnapshotPersistsHarnessCatalogForOfflineReadOnlyHydration() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let onlineStore = KotoStore(cache: cache)
        let catalog = Self.makeSampleCatalog(fromCache: false)
        let session = KotoCodingSession(
            sessionId: "sess-cat-1",
            projectId: "proj-1",
            machineId: "machine-local",
            harnessId: .antigravity,
            harnessSessionId: "agy-1",
            title: "Catalog Hydration",
            cwd: "/Users/dev/Koto",
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            model: "gemini-4-neon",
            thinkingLevel: "high",
            origin: .user,
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 1,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-11T08:00:00Z",
            updatedAt: "2026-12-11T08:00:00Z",
            lastActivityAt: "2026-12-11T08:00:00Z"
        )

        onlineStore.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-1",
                machineSeq: 5,
                machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 5),
                projects: [TestFixtures.makeProject()],
                sessions: [session],
                harnessCatalog: catalog,
                generatedAt: "2026-12-11T08:00:00Z"
            ),
            markSessionDetailsStale: false
        )

        #expect(onlineStore.harnesses.count == 2)
        #expect(onlineStore.harnessEntry(for: .antigravity)?.models.count == 2)

        // Cold-start offline store reads cached harness catalog without any network connection
        let offlineStore = KotoStore(cache: cache)
        #expect(offlineStore.isReadOnly == true)
        #expect(offlineStore.harnessCatalog == catalog)
        #expect(offlineStore.availableThinkingLevels(for: "sess-cat-1").map(\.value) == ["low", "medium", "high", "xhigh"])
    }

    @Test func harnessCatalogUpdatedEventAndSessionStrategyModelThinkingReduction() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(cache: cache)
        let initialSession = KotoCodingSession(
            sessionId: "sess-strat-model",
            projectId: "proj-1",
            machineId: "machine-local",
            harnessId: .antigravity,
            harnessSessionId: "agy-2",
            title: "Model Switching",
            cwd: "/tmp/wt/model-branch",
            worktreeId: "wt-1",
            worktreePath: "/tmp/wt/model-branch",
            branch: "feat/model-switch",
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            model: "gemini-4-neon",
            thinkingLevel: "xhigh",
            availableThinkingLevels: [
                KotoHarnessThinkingOption(value: "low", label: "Low"),
                KotoHarnessThinkingOption(value: "medium", label: "Medium"),
                KotoHarnessThinkingOption(value: "high", label: "High"),
                KotoHarnessThinkingOption(value: "xhigh", label: "Extra"),
            ],
            origin: .user,
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 1,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-11T08:00:00Z",
            updatedAt: "2026-12-11T08:00:00Z",
            lastActivityAt: "2026-12-11T08:00:00Z"
        )

        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-1",
                machineSeq: 1,
                machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                projects: [TestFixtures.makeProject()],
                sessions: [initialSession],
                harnessCatalog: Self.makeSampleCatalog(codexEnabled: true),
                generatedAt: "2026-12-11T08:00:00Z"
            ),
            markSessionDetailsStale: false
        )

        // Apply live harness.catalog.updated event
        let updatedCatalog = Self.makeSampleCatalog(codexEnabled: false, antigravityDefaultModel: "claude-opus-5-5")
        store.applyMachineEvent(KotoEventFrame(
            channel: "events",
            event: "harness.catalog.updated",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-11T08:01:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoHarnessCatalogUpdatedPayload(catalog: updatedCatalog))
        ))
        #expect(store.harnessEntry(for: .codex)?.enabled == false)
        #expect(store.harnessEntry(for: .antigravity)?.defaultModel == "claude-opus-5-5")

        // Apply session.strategy.updated changing model & shrinking availableThinkingLevels
        let strategyPayload = KotoSessionStrategyUpdatedPayload(
            sessionId: "sess-strat-model",
            runtimeMode: .autoAcceptEdits,
            interactionMode: .plan,
            model: "claude-opus-5-5",
            thinkingLevel: "high",
            availableThinkingLevels: [
                KotoHarnessThinkingOption(value: "low", label: "Low"),
                KotoHarnessThinkingOption(value: "medium", label: "Medium"),
                KotoHarnessThinkingOption(value: "high", label: "High"),
            ]
        )
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-strat-model",
            event: "session.strategy.updated",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-11T08:02:00Z",
            payload: try KotoJSONCodec.encodeToObject(strategyPayload)
        ))

        let updatedSession = try #require(store.sessionsById["sess-strat-model"])
        #expect(updatedSession.model == "claude-opus-5-5")
        #expect(updatedSession.thinkingLevel == "high")
        #expect(updatedSession.runtimeMode == .autoAcceptEdits)
        #expect(updatedSession.interactionMode == .plan)
        // Worktree & branch fields are preserved across strategy updates
        #expect(updatedSession.branch == "feat/model-switch")
        #expect(updatedSession.worktreeId == "wt-1")
        #expect(updatedSession.worktreePath == "/tmp/wt/model-branch")
        #expect(store.availableThinkingLevels(for: "sess-strat-model").map(\.value) == ["low", "medium", "high"])

        // Verify persisted in cache for next cold start
        let hydrated = try cache.loadHydrationState()
        #expect(hydrated.harnessCatalog?.harnesses.first(where: { $0.harnessId == .codex })?.enabled == false)
        #expect(hydrated.sessions.first(where: { $0.sessionId == "sess-strat-model" })?.model == "claude-opus-5-5")
    }

    @Test func storeRefreshCatalogUpdateConfigAndStrategyRPCsOverConnectionRouter() async throws {
        let discovery = TestFixtures.makeDiscovery(epochId: "epoch-1")
        let initialCatalog = Self.makeSampleCatalog(codexEnabled: true, fromCache: true)
        let refreshedCatalog = Self.makeSampleCatalog(codexEnabled: false, antigravityDefaultModel: "claude-opus-5-5", fromCache: false)
        let updatedConfig = KotoMachineConfigView(
            name: "MacBook Pro",
            localCeiling: .readOnly,
            maxRuntimeMode: .autoAcceptEdits,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            harnesses: [
                KotoHarnessConfigRecord(
                    harnessId: .codex,
                    enabled: false,
                    cliPath: "/opt/bin/codex",
                    defaultModel: "gpt-6-luna",
                    defaultThinkingLevel: "high"
                )
            ]
        )
        let updatedSession = KotoCodingSession(
            sessionId: "sess-rpc-1",
            projectId: "proj-1",
            machineId: "machine-local",
            harnessId: .codex,
            harnessSessionId: "codex-1",
            title: "Codex RPC",
            cwd: "/Users/dev/Koto",
            status: .idle,
            runtimeMode: .autoAcceptEdits,
            interactionMode: .default,
            model: "gpt-6-luna",
            thinkingLevel: "high",
            origin: .user,
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 2,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-11T08:00:00Z",
            updatedAt: "2026-12-11T08:03:00Z",
            lastActivityAt: "2026-12-11T08:03:00Z"
        )

        let conn = MockLoopbackConnection { frame, connection in
            switch frame {
            case .hello:
                connection.pushServerFrame(.helloAck(KotoHelloAckFrame(
                    role: .machine,
                    capabilities: ["stream-mux", "harness-catalog"],
                    epochId: "epoch-1",
                    heartbeatIntervalMs: 60_000
                )))
            case .sub(let sub):
                if sub.channel == "events" {
                    let ack = KotoMachineSubscribeAckResult(
                        mode: .upToDate,
                        epochId: "epoch-1",
                        machineSeq: 1
                    )
                    connection.pushServerFrame(.res(KotoResFrame(
                        id: sub.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(ack)
                    )))
                }
            case .req(let req):
                switch req.method {
                case "machine.directory.snapshot":
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: "epoch-1",
                        machineSeq: 1,
                        machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                        projects: [TestFixtures.makeProject()],
                        sessions: [],
                        harnessCatalog: initialCatalog,
                        generatedAt: "2026-12-11T08:00:00Z"
                    )
                    connection.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(snap)
                    )))
                case "machine.config.get":
                    connection.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(KotoMachineConfigGetResult(config: updatedConfig))
                    )))
                case "machine.config.update":
                    connection.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(KotoMachineConfigUpdateResult(config: updatedConfig))
                    )))
                case "harness.catalog.refresh":
                    let res = KotoHarnessCatalogRefreshResult(
                        catalog: refreshedCatalog,
                        epochId: "epoch-1",
                        machineSeq: 2
                    )
                    connection.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(res)
                    )))
                case "session.prompt":
                    let turn = KotoSessionTurn(
                        turnId: "confirmed", sessionId: updatedSession.sessionId, status: .running,
                        prompt: "Send once", runtimeMode: updatedSession.runtimeMode,
                        interactionMode: updatedSession.interactionMode, createdAt: updatedSession.createdAt
                    )
                    let result = KotoSessionPromptResult(
                        sessionId: updatedSession.sessionId, turn: turn, queued: false,
                        epochId: "epoch-1", sessionSeq: 3
                    )
                    connection.pushServerFrame(.res(KotoResFrame(
                        id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(result)
                    )))
                case "session.strategy.update":
                    let res = KotoSessionStrategyUpdateResult(
                        session: updatedSession,
                        epochId: "epoch-1",
                        machineSeq: 3,
                        sessionSeq: 2
                    )
                    connection.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(res)
                    )))
                default:
                    break
                }
            default:
                break
            }
        }

        let router = ConnectionRouter(
            discoveryReader: try MutableDiscoveryReader(discovery: discovery),
            dialer: MockLoopbackDialer { _, _, _ in conn }
        )
        let cache = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(router: router, cache: cache)
        store.start()
        defer { Task { await store.stop() } }

        // Wait for connected & initial snapshot hydrated
        let connected = await waitUntilMain { store.connectionState.isConnected && store.harnessCatalog != nil }
        #expect(connected)
        #expect(store.harnessCatalog?.fromCache == true)

        // Refresh catalog via RPC
        let refreshed = try await store.refreshHarnessCatalog()
        #expect(refreshed.fromCache == false)
        #expect(store.isRefreshingHarnessCatalog == false)
        #expect(store.harnessEntry(for: .codex)?.enabled == false)

        // Update local machine config via RPC
        let cfg = try await store.updateMachineConfig(
            harnesses: [
                KotoHarnessConfigPatch(
                    harnessId: .codex,
                    enabled: false,
                    cliPath: "/opt/bin/codex",
                    defaultModel: "gpt-6-luna",
                    defaultThinkingLevel: "high"
                )
            ]
        )
        #expect(cfg.harnesses?.first?.cliPath == "/opt/bin/codex")
        #expect(store.machineConfig == updatedConfig)

        // Update session strategy with model & thinkingLevel via RPC
        let session = try await store.updateSessionStrategy(
            sessionId: "sess-rpc-1",
            runtimeMode: .autoAcceptEdits,
            model: "gpt-6-luna",
            thinkingLevel: "high"
        )
        #expect(session.model == "gpt-6-luna")
        #expect(session.thinkingLevel == "high")
        #expect(store.sessionsById["sess-rpc-1"]?.model == "gpt-6-luna")
        let first = store.stageStrategy(sessionId: session.sessionId, runtimeMode: .auto)
        let latest = store.stageStrategy(sessionId: session.sessionId, runtimeMode: .fullAccess)
        let second = store.stageStrategy(sessionId: session.sessionId, interactionMode: .plan)
        #expect(store.displaySession(session.sessionId)?.runtimeMode == .fullAccess)
        #expect(store.displaySession(session.sessionId)?.interactionMode == .plan)
        #expect(store.sessionsById[session.sessionId]?.runtimeMode == .autoAcceptEdits)
        _ = try await store.sendPrompt(sessionId: session.sessionId, prompt: "Send once")
        try await first.value
        try await latest.value
        try await second.value
        let saves = conn.sentFrames.compactMap { frame -> KotoReqFrame? in
            guard case .req(let req) = frame, req.method == "session.strategy.update" else { return nil }
            return req
        }
        let methods = conn.sentFrames.compactMap { frame -> String? in
            guard case .req(let req) = frame, req.method.hasPrefix("session.") else { return nil }
            return req.method
        }
        #expect(methods == ["session.strategy.update", "session.strategy.update", "session.prompt"])
        // One direct update, then one combined save for all three selections.
        #expect(saves.count == 2)
        #expect(saves.last?.params?["runtimeMode"] == .string("full-access"))
        #expect(saves.last?.params?["interactionMode"] == .string("plan"))
        #expect(store.displaySession(session.sessionId) == updatedSession)
    }
}
