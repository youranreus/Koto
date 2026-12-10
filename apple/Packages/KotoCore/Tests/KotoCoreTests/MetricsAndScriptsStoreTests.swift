import Foundation
import KotoCore
import KotoProtocol
import Testing

@Suite("Machine Performance Metrics Ephemeral Reduction")
struct MetricsAndScriptsStoreTests {
    @Test("KotoStore reduces machine.metrics.updated ephemeral frames on events channel")
    @MainActor
    func storeReducesMachineMetricsEphemeralFrames() throws {
        let store = KotoStore()
        #expect(store.machineMetrics == nil)
        #expect(store.isMachineMetricsSubscribed == false)

        let snapshot = KotoMachineMetricsSnapshot(
            machineId: "machine-local",
            cpuUsagePercent: 34.2,
            cpuCoreCount: 12,
            loadAverage1m: 2.15,
            memoryUsedBytes: 12_884_901_888,
            memoryTotalBytes: 34_359_738_368,
            memoryUsagePercent: 37.5,
            diskUsedBytes: 420_000_000_000,
            diskTotalBytes: 1_000_000_000_000,
            diskUsagePercent: 42.0,
            diskMountPath: "/",
            sampledAt: "2026-12-10T10:00:00.000Z"
        )
        let payload = try KotoJSONCodec.encodeToObject(snapshot)
        let frame = KotoEphemeralFrame(
            type: "ephemeral",
            channel: "events",
            event: "machine.metrics.updated",
            payload: payload,
            chunkIndex: 0,
            timestamp: snapshot.sampledAt
        )

        store.applyEphemeralBatch([frame])
        #expect(store.machineMetrics == snapshot)
    }

    @Test("KotoStore rolls back wantsMachineMetricsSubscribed when subscribe RPC fails")
    @MainActor
    func storeRollsBackMachineMetricsPreferenceOnSubscribeFailure() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50191, loopbackToken: "tok-metrics-fail", epochId: "epoch-1")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(
                        KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .machine,
                            capabilities: ["stream-mux", "metrics"],
                            epochId: "epoch-1"
                        )
                    ))
                case .sub(let sub) where sub.channel == "events":
                    let ack = KotoMachineSubscribeAckResult(mode: .upToDate, epochId: "epoch-1", machineSeq: 1)
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req) where req.method == "machine.directory.snapshot":
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: "epoch-1",
                        machineSeq: 1,
                        machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                        projects: [],
                        sessions: [],
                        generatedAt: "2026-12-10T10:00:00Z"
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                case .req(let req) where req.method == "machine.metrics.subscribe":
                    conn.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: false,
                        error: KotoError(code: .internalError, message: "Metrics monitor unavailable", retryable: true)
                    )))
                default:
                    break
                }
            }
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        let store = KotoStore(router: router)
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain { !store.isReadOnly && store.machine != nil })
        #expect(store.wantsMachineMetricsSubscribed == false)
        #expect(store.isMachineMetricsSubscribed == false)

        await #expect(throws: KotoCoreError.self) {
            try await store.setMachineMetricsEnabled(true)
        }

        #expect(store.wantsMachineMetricsSubscribed == false)
        #expect(store.isMachineMetricsSubscribed == false)
    }
}
