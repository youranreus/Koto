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
        let save = store.stageStrategy(sessionId: id, interactionMode: .plan, fastMode: true)
        let beforeSend = try #require(store.pendingStrategySave(for: id))
        #expect(store.displaySession(id)?.fastMode == true)
        #expect(store.displaySession(id)?.model == original.model)
        #expect(store.displaySession(id)?.thinkingLevel == original.thinkingLevel)
        #expect(store.displaySession(id)?.interactionMode == .plan)
        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            _ = try await store.sendPrompt(sessionId: id, prompt: "Keep this")
        }
        _ = await save.result
        await #expect(throws: KotoCoreError.readOnlyDisconnected) { try await beforeSend.value }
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
                case "session.compact":
                    connection.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true,
                                                                result: .object(["accepted": .bool(true)]))))
                case "harness.usage.read":
                    connection.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([
                        "status": .string("ready"), "windows": .array([.object([
                            "id": .string("weekly"), "usedPercent": .int(37),
                            "resetsAt": .string("2026-12-18T08:00:00Z")
                        ])])
                    ]))))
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
        let usage = try await store.subscriptionUsage(machine: session.machineId, harness: session.harnessId)
        #expect(usage.windows.first?.usedPercent == 37)
        #expect(usage.windows.first?.resetsAt == "2026-12-18T08:00:00Z")
        _ = try await store.subscriptionUsage(machine: session.machineId, harness: session.harnessId, cacheOnly: true)
        let reads = conn.sentFrames.compactMap { frame -> KotoReqFrame? in
            guard case .req(let req) = frame, req.method == "harness.usage.read" else { return nil }
            return req
        }
        #expect(reads.last?.params?["cacheOnly"] == .bool(true))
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

        store.setComposerDraft("继续修改", for: session.sessionId)
        let accepted = try await store.compactContext(session: session)
        #expect(accepted)
        #expect(store.composerDraft(for: session.sessionId) == "继续修改")
        let requests = conn.sentFrames.compactMap { frame -> KotoReqFrame? in
            guard case .req(let req) = frame, req.method.hasPrefix("session.") else { return nil }
            return req
        }
        #expect(requests.dropFirst(methods.count).map(\.method) == ["session.compact"])
        #expect(requests.last?.params?["sessionId"] == .string("sess-rpc-1"))
        #expect(requests.last?.clientActionId != nil)
    }

    @Test func strategyPolicyRespectsCursorSupportedRuntimeModesCanSwitchAndDefaultFallback() {
        let cursorCaps = KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: false,
            listSessions: false,
            cancelTurn: true,
            steerTurn: true,
            requestPermission: false,
            thinkingStream: true,
            planStream: true,
            diffStream: false,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false,
            availableModes: ["auto", "full-access"],
            supportedRuntimeModes: [.auto, .fullAccess],
            canSwitchRuntimeMode: false,
            requiresCliPath: false
        )

        // availableModes must not conflate .approvalRequired with .fullAccess
        #expect(KotoStrategyPolicy.supports(.approvalRequired, availableModes: ["auto", "full-access"]) == false)
        #expect(KotoStrategyPolicy.supports(.autoAcceptEdits, availableModes: ["auto", "full-access"]) == false)
        #expect(KotoStrategyPolicy.supports(.auto, availableModes: ["auto", "full-access"]) == true)
        #expect(KotoStrategyPolicy.supports(.fullAccess, availableModes: ["auto", "full-access"]) == true)
        // Legacy ACP "default" still supports approvalRequired and fullAccess
        #expect(KotoStrategyPolicy.supports(.approvalRequired, availableModes: ["default", "accept-edits"]) == true)
        #expect(KotoStrategyPolicy.supports(.fullAccess, availableModes: ["default", "accept-edits"]) == true)

        // Capability-aware checks respect supportedRuntimeModes and canSwitchRuntimeMode
        #expect(KotoStrategyPolicy.supports(.approvalRequired, capabilities: cursorCaps) == false)
        #expect(KotoStrategyPolicy.supports(.autoAcceptEdits, capabilities: cursorCaps) == false)
        #expect(KotoStrategyPolicy.supports(.auto, capabilities: cursorCaps) == true)
        #expect(KotoStrategyPolicy.supports(.fullAccess, capabilities: cursorCaps) == true)
        #expect(KotoStrategyPolicy.canSwitchRuntimeMode(capabilities: cursorCaps) == false)
        #expect(KotoStrategyPolicy.canSwitchRuntimeMode(capabilities: TestFixtures.makeCapabilities()) == true)
        #expect(KotoStrategyPolicy.canSwitchRuntimeMode(for: .cursor, capabilities: nil) == false)

        // Default runtime mode converges to .auto when ceiling >= .auto, and blocks (nil) when ceiling < .auto
        #expect(
            KotoStrategyPolicy.defaultRuntimeMode(
                for: .cursor,
                capabilities: cursorCaps,
                ceiling: .fullAccess
            ) == .auto
        )
        #expect(
            KotoStrategyPolicy.defaultRuntimeMode(
                for: .cursor,
                capabilities: cursorCaps,
                ceiling: .auto
            ) == .auto
        )
        #expect(
            KotoStrategyPolicy.defaultRuntimeMode(
                for: .cursor,
                capabilities: cursorCaps,
                ceiling: .fullAccess,
                preferred: .fullAccess
            ) == .fullAccess
        )
        #expect(
            KotoStrategyPolicy.defaultRuntimeMode(
                for: .cursor,
                capabilities: cursorCaps,
                ceiling: .auto,
                preferred: .fullAccess
            ) == .auto
        )
        #expect(
            KotoStrategyPolicy.defaultRuntimeMode(
                for: .cursor,
                capabilities: cursorCaps,
                ceiling: .autoAcceptEdits
            ) == nil
        )
        #expect(
            KotoStrategyPolicy.defaultRuntimeMode(
                for: .cursor,
                capabilities: cursorCaps,
                ceiling: .approvalRequired
            ) == nil
        )
    }

    @Test func cursorCatalogSkillsAndConnectionRouterCapabilitiesAreSupported() throws {
        // ConnectionRouter advertises "cursor" capability by default
        let config = ConnectionRouterConfiguration()
        #expect(config.capabilities.contains("cursor"))

        // HarnessSkillCacheKey normalizes .cursor distinctly from other harnesses
        let cursorKey = HarnessSkillCacheKey(machineKey: "m1", harnessId: .cursor, cwd: "/repo")
        let claudeKey = HarnessSkillCacheKey(machineKey: "m1", harnessId: .claude, cwd: "/repo")
        #expect(cursorKey.harnessKey == "cursor")
        #expect(cursorKey != claudeKey)

        // Store persists and hydrates .cursor catalog entries with authSource and capabilities
        let cache = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(cache: cache)
        let cursorEntry = KotoHarnessCatalogEntry(
            harnessId: .cursor,
            displayName: "Grok Build",
            enabled: true,
            status: .ready,
            version: "1.7.0",
            authSource: .apiKey,
            defaultModel: "grok-build-auto",
            defaultThinkingLevel: "high",
            models: [
                KotoHarnessModelInfo(
                    id: "grok-build-auto",
                    name: "Grok Build Auto",
                    isDefault: true,
                    supportedThinkingLevels: [
                        KotoHarnessThinkingOption(value: "medium", label: "中"),
                        KotoHarnessThinkingOption(value: "high", label: "高"),
                    ],
                    defaultThinkingLevel: "high"
                )
            ],
            capabilities: KotoHarnessCapabilities(
                resumeSession: true,
                loadSession: false,
                listSessions: false,
                cancelTurn: true,
                steerTurn: true,
                requestPermission: false,
                thinkingStream: true,
                planStream: true,
                diffStream: false,
                imageInput: true,
                embeddedContext: true,
                rewindCheckpoint: false,
                availableModes: ["auto", "full-access"],
                supportedRuntimeModes: [.auto, .fullAccess],
                canSwitchRuntimeMode: false,
                requiresCliPath: false
            )
        )
        let catalog = KotoHarnessCatalogSnapshot(
            harnesses: [cursorEntry],
            updatedAt: "2026-12-24T10:00:00Z",
            fromCache: false
        )
        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-cursor",
                machineSeq: 1,
                machine: TestFixtures.makeMachineState(epochId: "epoch-cursor", machineSeq: 1),
                projects: [TestFixtures.makeProject()],
                sessions: [],
                harnessCatalog: catalog,
                generatedAt: "2026-12-24T10:00:00Z"
            ),
            markSessionDetailsStale: false
        )

        let entry = try #require(store.harnessEntry(for: .cursor))
        #expect(entry.displayName == "Grok Build")
        #expect(entry.authSource == .apiKey)
        #expect(entry.capabilities.supportedRuntimeModes == [.auto, .fullAccess])
        #expect(entry.capabilities.canSwitchRuntimeMode == false)
        #expect(entry.capabilities.requiresCliPath == false)
    }
}
