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
}
