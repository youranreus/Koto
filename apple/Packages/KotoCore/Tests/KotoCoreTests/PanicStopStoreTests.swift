import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("KotoStore Panic Stop Reducers & Dual-Route Isolation (#53)")
@MainActor
struct PanicStopStoreTests {
    private static func makeMachine(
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

    private static func makeHubState(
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
}
