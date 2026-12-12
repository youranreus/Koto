import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("KotoStore Panic Stop Reducers & Dual-Route Isolation (#53)")
@MainActor
struct PanicStopStoreTests {
    nonisolated private static func makeMachine(
        id: String,
        name: String,
        panicLocked: Bool = false,
        effectiveAuth: KotoAuthorizationLevel = .autoDispatch
    ) -> KotoMachineState {
        KotoMachineState(
            machineId: id,
            name: name,
            platform: "darwin",
            arch: "arm64",
            status: .online,
            epochId: "epoch-\(id)",
            machineSeq: 1,
            localCeiling: .autoDispatch,
            effectiveAuthorizationLevel: panicLocked ? .readOnly : effectiveAuth,
            maxRuntimeMode: .fullAccess,
            mindMaxRuntimeMode: .autoAcceptEdits,
            allowRemoteTerminal: false,
            panicLocked: panicLocked,
            startedAt: "2026-12-12T05:00:00.000Z"
        )
    }

    nonisolated private static func makeHubState(
        hubSeq: Int = 1,
        panicActive: Bool? = nil
    ) -> KotoHubState {
        KotoHubState(
            hubId: "hub-panic-test",
            status: .ok,
            epochId: "hub-epoch-1",
            hubSeq: hubSeq,
            protocolVersion: KotoProtocolMetadata.protocolVersion,
            connectedMachineCount: 2,
            connectedClientCount: 1,
            panicActive: panicActive,
            startedAt: "2026-12-12T05:00:00.000Z"
        )
    }

    @Test func hydratesAndReducesGlobalAndPerMachinePanicEventsWhileIsolatingLocalMachine() async throws {
        let store = KotoStore()
        let localMachine = Self.makeMachine(id: "mac-local", name: "Local Mac")
        let remoteMachine = Self.makeMachine(id: "mac-remote", name: "Remote Mac")

        // Hydrate local machine
        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-mac-local",
                machineSeq: 1,
                machine: localMachine,
                projects: [],
                generatedAt: "2026-12-12T05:01:00.000Z"
            ),
            markSessionDetailsStale: false
        )

        // Hydrate Hub directory snapshot with an active remote machine panic lock
        let remoteLock = KotoPanicLockState(
            active: true,
            scope: .machine,
            machineId: "mac-remote",
            reason: "offline_cli_panic",
            triggeredBy: "cli",
            source: .machineCli,
            triggeredAt: "2026-12-12T05:02:00.000Z"
        )
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 10,
                hub: Self.makeHubState(hubSeq: 10),
                machines: [remoteMachine],
                projects: [],
                machinePanics: [remoteLock],
                generatedAt: "2026-12-12T05:02:00.000Z"
            ),
            markRemoteSessionDetailsStale: false
        )

        #expect(store.isGlobalPanicActive == false)
        #expect(store.isMachinePanicLocked("mac-remote") == true)
        #expect(store.isMachinePanicLocked("mac-local") == false)

        // Hub global panic.triggered event activates globalPanic and locks all machines
        let globalTriggeredPayload = KotoPanicTriggeredPayload(
            panic: KotoPanicLockState(
                active: true,
                scope: .global,
                reason: "global_kill_switch",
                triggeredBy: "client-ios-1",
                source: .hubRpc,
                triggeredAt: "2026-12-12T05:03:00.000Z"
            ),
            cancelledProposalIds: ["prop-1"],
            interruptedSessionIds: ["sess-mind-1"],
            timestamp: "2026-12-12T05:03:00.000Z"
        )
        let globalFrame = KotoEventFrame(
            channel: "events",
            event: "panic.triggered",
            seq: 11,
            epochId: "hub-epoch-1",
            timestamp: "2026-12-12T05:03:00.000Z",
            payload: try KotoJSONCodec.encodeToObject(globalTriggeredPayload)
        )
        store.applyHubEvent(globalFrame)

        #expect(store.isGlobalPanicActive == true)
        #expect(store.isMachinePanicLocked("mac-local") == true)
        #expect(store.isMachinePanicLocked("mac-remote") == true)

        // Local Machine receives local panic.triggered event (e.g. offline CLI)
        let localLockedMachine = Self.makeMachine(id: "mac-local", name: "Local Mac", panicLocked: true)
        let localTriggeredPayload = KotoPanicTriggeredPayload(
            panic: KotoPanicLockState(
                active: true,
                scope: .machine,
                machineId: "mac-local",
                reason: "local_cli_panic",
                triggeredBy: "cli",
                source: .machineCli,
                triggeredAt: "2026-12-12T05:04:00.000Z"
            ),
            cancelledProposalIds: [],
            interruptedSessionIds: ["sess-local-mind"],
            machine: localLockedMachine,
            timestamp: "2026-12-12T05:04:00.000Z"
        )
        let localFrame = KotoEventFrame(
            channel: "events",
            event: "panic.triggered",
            seq: 2,
            epochId: "epoch-mac-local",
            timestamp: "2026-12-12T05:04:00.000Z",
            payload: try KotoJSONCodec.encodeToObject(localTriggeredPayload)
        )
        store.applyMachineEvent(localFrame)
        #expect(store.machine?.panicLocked == true)

        // Hub global panic.cleared clears globalPanic, while local Machine's panic.lock stays intact!
        let globalClearedPayload = KotoPanicClearedPayload(
            panic: KotoPanicLockState(
                active: false,
                scope: .global,
                reason: "all_clear",
                source: .hubRpc,
                clearedAt: "2026-12-12T05:05:00.000Z",
                clearedBy: "client-mac-1"
            ),
            timestamp: "2026-12-12T05:05:00.000Z"
        )
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "panic.cleared",
                seq: 12,
                epochId: "hub-epoch-1",
                timestamp: "2026-12-12T05:05:00.000Z",
                payload: try KotoJSONCodec.encodeToObject(globalClearedPayload)
            )
        )
        #expect(store.isGlobalPanicActive == false)
        #expect(store.isMachinePanicLocked("mac-local") == true)
        #expect(store.isMachinePanicLocked("mac-remote") == true)

        // unpairHub clears Hub panic state & remote machine locks while preserving local machine lock!
        await store.unpairHub()
        #expect(store.globalPanic == nil)
        #expect(store.machinePanicsById["mac-remote"] == nil)
        #expect(store.isMachinePanicLocked("mac-local") == true)

        // Local Machine panic.cleared unlocks local Machine
        let localUnlockedMachine = Self.makeMachine(id: "mac-local", name: "Local Mac", panicLocked: false)
        let localClearedPayload = KotoPanicClearedPayload(
            panic: KotoPanicLockState(
                active: false,
                scope: .machine,
                machineId: "mac-local",
                reason: "cli_panic_clear",
                source: .machineCli,
                clearedAt: "2026-12-12T05:06:00.000Z",
                clearedBy: "cli"
            ),
            machine: localUnlockedMachine,
            timestamp: "2026-12-12T05:06:00.000Z"
        )
        store.applyMachineEvent(
            KotoEventFrame(
                channel: "events",
                event: "panic.cleared",
                seq: 3,
                epochId: "epoch-mac-local",
                timestamp: "2026-12-12T05:06:00.000Z",
                payload: try KotoJSONCodec.encodeToObject(localClearedPayload)
            )
        )
        #expect(store.isMachinePanicLocked("mac-local") == false)
        #expect(store.machine?.panicLocked == false)
    }

    @Test func clearsStaleHubStatePanicActiveAndMachinePanicLockedOnPanicClearedEvent() async throws {
        let store = KotoStore()
        let remoteLocked = Self.makeMachine(id: "mac-remote", name: "Remote Mac", panicLocked: true)
        let hubWithPanic = KotoHubState(
            hubId: "hub-panic-test",
            status: .ok,
            epochId: "hub-epoch-1",
            hubSeq: 20,
            protocolVersion: KotoProtocolMetadata.protocolVersion,
            connectedMachineCount: 1,
            connectedClientCount: 1,
            panicActive: true,
            panicReason: "initial_global_panic",
            panicTriggeredAt: "2026-12-12T05:00:00.000Z",
            startedAt: "2026-12-12T05:00:00.000Z"
        )

        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 20,
                hub: hubWithPanic,
                machines: [remoteLocked],
                projects: [],
                globalPanic: KotoPanicLockState(
                    active: true,
                    scope: .global,
                    reason: "initial_global_panic",
                    source: .hubRpc,
                    triggeredAt: "2026-12-12T05:00:00.000Z"
                ),
                machinePanics: [],
                generatedAt: "2026-12-12T05:01:00.000Z"
            ),
            markRemoteSessionDetailsStale: false
        )

        #expect(store.isGlobalPanicActive == true)
        #expect(store.hubState?.panicActive == true)
        #expect(store.isMachinePanicLocked("mac-remote") == true)

        // Global panic.cleared arrives — MUST clear hubState.panicActive AND remote machine's panicLocked!
        let clearedPayload = KotoPanicClearedPayload(
            panic: KotoPanicLockState(
                active: false,
                scope: .global,
                reason: "all_clear",
                source: .hubRpc,
                clearedAt: "2026-12-12T05:05:00.000Z",
                clearedBy: "client-mac-1"
            ),
            machineResults: [
                KotoPanicMachineInterruptionSummary(
                    machineId: "mac-remote",
                    reachable: true,
                    locked: false,
                    interruptedSessionIds: []
                )
            ],
            timestamp: "2026-12-12T05:05:00.000Z"
        )
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "panic.cleared",
                seq: 21,
                epochId: "hub-epoch-1",
                timestamp: "2026-12-12T05:05:00.000Z",
                payload: try KotoJSONCodec.encodeToObject(clearedPayload)
            )
        )

        #expect(store.isGlobalPanicActive == false)
        #expect(store.hubState?.panicActive == false)
        #expect(store.hubState?.panicReason == nil)
        #expect(store.isMachinePanicLocked("mac-remote") == false)
        #expect(store.machinesById["mac-remote"]?.panicLocked == false)
    }

    @Test func routesLocalMachinePanicRpcsOverLoopbackAndIsolatesLocalStateFromHubResponses() async throws {
        final class RecordedMethods: @unchecked Sendable {
            private let lock = NSLock()
            private var _local: [String] = []
            private var _hub: [String] = []
            func recordLocal(_ method: String) { lock.withLock { _local.append(method) } }
            func recordHub(_ method: String) { lock.withLock { _hub.append(method) } }
            var local: [String] { lock.withLock { _local } }
            var hub: [String] { lock.withLock { _hub } }
        }

        let recorded = RecordedMethods()
        let localMachineId = "mac-local"
        let remoteMachineId = "mac-remote"

        let discovery = TestFixtures.makeDiscovery(machineId: localMachineId, epochId: "epoch-local")
        let discoveryReader = try MutableDiscoveryReader(discovery: discovery)

        let localDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .machine,
                        capabilities: ["stream-mux"],
                        epochId: "epoch-local"
                    )))
                case .sub(let sub):
                    let ack = KotoMachineSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "epoch-local",
                        machineSeq: 1
                    )
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    recorded.recordLocal(req.method)
                    switch req.method {
                    case "machine.directory.snapshot":
                        let snap = KotoMachineDirectorySnapshot(
                            epochId: "epoch-local",
                            machineSeq: 1,
                            machine: Self.makeMachine(id: localMachineId, name: "Local Mac"),
                            projects: [],
                            generatedAt: "2026-12-12T05:00:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "panic.trigger":
                        let lockedLocal = Self.makeMachine(id: localMachineId, name: "Local Mac", panicLocked: true)
                        let res = KotoPanicTriggerResult(
                            panic: KotoPanicLockState(
                                active: true,
                                scope: .machine,
                                machineId: localMachineId,
                                reason: "local_loopback_panic",
                                triggeredBy: "local_client",
                                source: .machineRpc,
                                triggeredAt: "2026-12-12T05:01:00.000Z"
                            ),
                            cancelledProposalIds: [],
                            interruptedSessionIds: [],
                            machineResults: [
                                KotoPanicMachineInterruptionSummary(
                                    machineId: localMachineId,
                                    reachable: true,
                                    locked: true,
                                    interruptedSessionIds: []
                                )
                            ],
                            machine: lockedLocal,
                            epochId: "epoch-local",
                            seq: 2
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "panic.status":
                        let res = KotoPanicStatusResult(
                            global: KotoPanicLockState(active: false, scope: .global),
                            machines: [
                                KotoPanicLockState(
                                    active: true,
                                    scope: .machine,
                                    machineId: localMachineId,
                                    reason: "local_loopback_panic",
                                    source: .machineRpc,
                                    triggeredAt: "2026-12-12T05:01:00.000Z"
                                )
                            ],
                            epochId: "epoch-local",
                            seq: 2
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "panic.clear":
                        let unlockedLocal = Self.makeMachine(id: localMachineId, name: "Local Mac", panicLocked: false)
                        let res = KotoPanicClearResult(
                            panic: KotoPanicLockState(
                                active: false,
                                scope: .machine,
                                machineId: localMachineId,
                                reason: "local_loopback_clear",
                                source: .machineRpc,
                                clearedAt: "2026-12-12T05:02:00.000Z",
                                clearedBy: "local_client"
                            ),
                            machineResults: [
                                KotoPanicMachineInterruptionSummary(
                                    machineId: localMachineId,
                                    reachable: true,
                                    locked: false,
                                    interruptedSessionIds: []
                                )
                            ],
                            machine: unlockedLocal,
                            epochId: "epoch-local",
                            seq: 3
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    default:
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
                    }
                default:
                    break
                }
            }
        }

        let hubCredential = HubCredential(
            hubId: "hub-panic-test",
            deviceId: "client-mac-1",
            role: .client,
            credential: "hub-token",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T05:00:00.000Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: hubCredential)
        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events"],
                        epochId: "hub-epoch-1"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "hub-epoch-1",
                        hubSeq: 10
                    )
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    recorded.recordHub(req.method)
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-epoch-1",
                            hubSeq: 10,
                            hub: Self.makeHubState(hubSeq: 10, panicActive: true),
                            machines: [Self.makeMachine(id: remoteMachineId, name: "Remote Mac", panicLocked: true)],
                            projects: [],
                            globalPanic: KotoPanicLockState(
                                active: true,
                                scope: .global,
                                reason: "initial_global",
                                source: .hubRpc,
                                triggeredAt: "2026-12-12T05:00:00.000Z"
                            ),
                            machinePanics: [],
                            generatedAt: "2026-12-12T05:00:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "panic.status":
                        // Hub returns an inactive lock for mac-local (which MUST be ignored!)
                        // and an active lock for mac-remote, plus global inactive.
                        let res = KotoPanicStatusResult(
                            global: KotoPanicLockState(active: false, scope: .global),
                            machines: [
                                KotoPanicLockState(
                                    active: false,
                                    scope: .machine,
                                    machineId: localMachineId,
                                    reason: "hub_stale_local_overwrite"
                                ),
                                KotoPanicLockState(
                                    active: true,
                                    scope: .machine,
                                    machineId: remoteMachineId,
                                    reason: "remote_locked",
                                    source: .hubRpc,
                                    triggeredAt: "2026-12-12T05:01:00.000Z"
                                ),
                            ],
                            epochId: "hub-epoch-1",
                            seq: 11
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "panic.trigger":
                        let isMachineScope = req.params?["scope"] == .string("machine")
                        let panic = isMachineScope
                            ? KotoPanicLockState(
                                active: true,
                                scope: .machine,
                                machineId: remoteMachineId,
                                reason: "remote_triggered",
                                source: .hubRpc,
                                triggeredAt: "2026-12-12T05:03:00.000Z"
                            )
                            : KotoPanicLockState(
                                active: true,
                                scope: .global,
                                reason: "global_triggered",
                                source: .hubRpc,
                                triggeredAt: "2026-12-12T05:03:00.000Z"
                            )
                        let res = KotoPanicTriggerResult(
                            panic: panic,
                            cancelledProposalIds: [],
                            interruptedSessionIds: [],
                            machineResults: [],
                            machine: isMachineScope
                                ? Self.makeMachine(id: remoteMachineId, name: "Remote Mac", panicLocked: true)
                                : nil,
                            epochId: "hub-epoch-1",
                            seq: 12
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "panic.clear":
                        let isMachineScope = req.params?["scope"] == .string("machine")
                        let panic = isMachineScope
                            ? KotoPanicLockState(
                                active: false,
                                scope: .machine,
                                machineId: remoteMachineId,
                                reason: "remote_cleared",
                                source: .hubRpc,
                                clearedAt: "2026-12-12T05:04:00.000Z",
                                clearedBy: "client-mac-1"
                            )
                            : KotoPanicLockState(
                                active: false,
                                scope: .global,
                                reason: "global_cleared",
                                source: .hubRpc,
                                clearedAt: "2026-12-12T05:04:00.000Z",
                                clearedBy: "client-mac-1"
                            )
                        let res = KotoPanicClearResult(
                            panic: panic,
                            machineResults: [
                                KotoPanicMachineInterruptionSummary(
                                    machineId: localMachineId,
                                    reachable: true,
                                    locked: false,
                                    interruptedSessionIds: []
                                ),
                                KotoPanicMachineInterruptionSummary(
                                    machineId: remoteMachineId,
                                    reachable: true,
                                    locked: false,
                                    interruptedSessionIds: []
                                ),
                            ],
                            machine: isMachineScope
                                ? Self.makeMachine(id: remoteMachineId, name: "Remote Mac", panicLocked: false)
                                : nil,
                            epochId: "hub-epoch-1",
                            seq: 13
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    default:
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
                    }
                default:
                    break
                }
            }
        }

        let localRouter = ConnectionRouter(
            discoveryReader: discoveryReader,
            dialer: localDialer,
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )
        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: hubDialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )
        let store = KotoStore(router: localRouter, hubRouter: hubRouter)
        store.start()
        defer { Task { await store.stop() } }

        let connected = await waitUntilMain {
            store.isLocalMachineConnected && store.isHubConnected && store.effectiveLocalMachineId == localMachineId && store.hubState != nil
        }
        #expect(connected)
        #expect(store.isGlobalPanicActive == true)
        #expect(store.hubState?.panicActive == true)

        // 1. Trigger panic on local Machine -> MUST route via local loopback router, NOT Hub!
        _ = try await store.triggerPanicStop(scope: .machine, machineId: localMachineId, reason: "local_btn")
        #expect(recorded.local.contains("panic.trigger"))
        #expect(!recorded.hub.contains("panic.trigger"))
        #expect(store.machine?.panicLocked == true)
        #expect(store.isMachinePanicLocked(localMachineId) == true)

        // 2. Fetch panic status for local Machine -> routes via local loopback router, NOT Hub!
        _ = try await store.fetchPanicStatus(machineId: localMachineId)
        #expect(recorded.local.contains("panic.status"))
        #expect(!recorded.hub.contains("panic.status"))

        // 3. Fetch global Hub panic status -> clears globalPanic & hubState.panicActive,
        //    sets remote lock, and MUST NOT overwrite local machine's panic lock!
        _ = try await store.fetchPanicStatus()
        #expect(recorded.hub.contains("panic.status"))
        #expect(store.isGlobalPanicActive == false)
        #expect(store.hubState?.panicActive == false)
        #expect(store.isMachinePanicLocked(remoteMachineId) == true)
        #expect(store.isMachinePanicLocked(localMachineId) == true)
        #expect(store.machine?.panicLocked == true)

        // 4. Global panic.clear via Hub -> clears remote machine lock & globalPanic,
        //    while leaving local machine lock untouched!
        _ = try await store.clearPanicStop(scope: .global, reason: "hub_global_clear")
        #expect(recorded.hub.contains("panic.clear"))
        #expect(store.isGlobalPanicActive == false)
        #expect(store.hubState?.panicActive == false)
        #expect(store.isMachinePanicLocked(remoteMachineId) == false)
        #expect(store.machinesById[remoteMachineId]?.panicLocked == false)
        #expect(store.isMachinePanicLocked(localMachineId) == true)
        #expect(store.machine?.panicLocked == true)

        // 5. Clear panic on local Machine -> routes via local loopback router!
        let hubClearCountBeforeLocal = recorded.hub.filter { $0 == "panic.clear" }.count
        _ = try await store.clearPanicStop(scope: .machine, machineId: localMachineId, reason: "local_clear")
        #expect(recorded.local.contains("panic.clear"))
        #expect(recorded.hub.filter { $0 == "panic.clear" }.count == hubClearCountBeforeLocal)
        #expect(store.isMachinePanicLocked(localMachineId) == false)
        #expect(store.machine?.panicLocked == false)

        // 6. Remote per-machine trigger + clear via Hub updates machinesById & isMachinePanicLocked cleanly
        _ = try await store.triggerPanicStop(scope: .machine, machineId: remoteMachineId, reason: "remote_only")
        #expect(store.isMachinePanicLocked(remoteMachineId) == true)
        #expect(store.machinesById[remoteMachineId]?.panicLocked == true)

        _ = try await store.clearPanicStop(scope: .machine, machineId: remoteMachineId, reason: "remote_only_clear")
        #expect(store.isMachinePanicLocked(remoteMachineId) == false)
        #expect(store.machinesById[remoteMachineId]?.panicLocked == false)
    }

    @Test func perMachineClearUnderActiveGlobalPanicKeepsMachineLockedCleanly() async throws {
        let remoteMachineId = "mac-remote"
        let hubCredential = HubCredential(
            hubId: "hub-global-panic-test",
            deviceId: "client-mac-1",
            role: .client,
            credential: "hub-token",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T05:00:00.000Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: hubCredential)
        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events"],
                        epochId: "hub-epoch-1"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "hub-epoch-1",
                        hubSeq: 10
                    )
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-epoch-1",
                            hubSeq: 10,
                            hub: Self.makeHubState(hubSeq: 10, panicActive: true),
                            machines: [Self.makeMachine(id: remoteMachineId, name: "Remote Mac", panicLocked: true)],
                            projects: [],
                            globalPanic: KotoPanicLockState(
                                active: true,
                                scope: .global,
                                reason: "global_lock_active",
                                source: .hubRpc,
                                triggeredAt: "2026-12-12T05:00:00.000Z"
                            ),
                            machinePanics: [
                                KotoPanicLockState(
                                    active: true,
                                    scope: .machine,
                                    machineId: remoteMachineId,
                                    reason: "machine_lock",
                                    source: .hubRpc,
                                    triggeredAt: "2026-12-12T05:01:00.000Z"
                                )
                            ],
                            generatedAt: "2026-12-12T05:02:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "panic.clear":
                        // Hub clears only the per-machine lock while Global Panic stays active,
                        // returning `locked: true` in `machineResults` and `machine: nil` (or still `panicLocked: true`).
                        let res = KotoPanicClearResult(
                            panic: KotoPanicLockState(
                                active: false,
                                scope: .machine,
                                machineId: remoteMachineId,
                                reason: "machine_clear_under_global",
                                source: .hubRpc,
                                clearedAt: "2026-12-12T05:03:00.000Z",
                                clearedBy: "client-mac-1"
                            ),
                            machineResults: [
                                KotoPanicMachineInterruptionSummary(
                                    machineId: remoteMachineId,
                                    reachable: true,
                                    locked: true,
                                    interruptedSessionIds: []
                                )
                            ],
                            machine: nil,
                            epochId: "hub-epoch-1",
                            seq: 11
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    default:
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
                    }
                default:
                    break
                }
            }
        }

        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: hubDialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )
        let store = KotoStore(hubRouter: hubRouter)
        store.start()
        defer { Task { await store.stop() } }

        let connected = await waitUntilMain {
            store.isHubConnected && store.isGlobalPanicActive && store.machinesById[remoteMachineId]?.panicLocked == true
        }
        #expect(connected)

        // 1. Per-machine clear RPC under active Global Panic removes per-machine lock
        //    but MUST keep `machinesById[remoteMachineId].panicLocked == true` and `isMachinePanicLocked == true`!
        _ = try await store.clearPanicStop(scope: .machine, machineId: remoteMachineId, reason: "try_machine_clear")
        #expect(store.isGlobalPanicActive == true)
        #expect(store.machinePanicsById[remoteMachineId] == nil)
        #expect(store.machinesById[remoteMachineId]?.panicLocked == true)
        #expect(store.isMachinePanicLocked(remoteMachineId) == true)

        // 2. Same invariant when `panic.cleared` Hub event arrives for that machine while Global Panic is active
        let machineClearedEvent = KotoPanicClearedPayload(
            panic: KotoPanicLockState(
                active: false,
                scope: .machine,
                machineId: remoteMachineId,
                reason: "machine_clear_under_global",
                source: .hubRpc,
                clearedAt: "2026-12-12T05:03:00.000Z",
                clearedBy: "client-mac-1"
            ),
            machineResults: [
                KotoPanicMachineInterruptionSummary(
                    machineId: remoteMachineId,
                    reachable: true,
                    locked: true,
                    interruptedSessionIds: []
                )
            ],
            machine: nil,
            timestamp: "2026-12-12T05:03:00.000Z"
        )
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "panic.cleared",
                seq: 11,
                epochId: "hub-epoch-1",
                timestamp: "2026-12-12T05:03:00.000Z",
                payload: try KotoJSONCodec.encodeToObject(machineClearedEvent)
            )
        )
        #expect(store.isGlobalPanicActive == true)
        #expect(store.machinesById[remoteMachineId]?.panicLocked == true)
        #expect(store.isMachinePanicLocked(remoteMachineId) == true)
    }
}
