import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("DaemonDiscovery & ReconnectBackoff")
struct DaemonDiscoveryTests {
    @Test func readsValidLoopbackDaemonJSONFromDisk() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("koto-discovery-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let daemonURL = tempDir.appendingPathComponent("daemon.json")
        let discovery = TestFixtures.makeDiscovery(port: 51234, loopbackToken: "tok-disk-123")
        let encoded = try JSONEncoder().encode(discovery)
        try encoded.write(to: daemonURL)

        let reader = FileDaemonDiscoveryReader(daemonJSONURL: daemonURL)
        let endpoint = try reader.readEndpoint()
        #expect(endpoint.discovery == discovery)
        #expect(endpoint.wsURL.absoluteString == "ws://127.0.0.1:51234/ws")
    }

    @Test func rejectsNonLoopbackAndHubFallbackURLs() {
        let badHost = TestFixtures.makeDiscovery(host: "hub.koto.example", wsUrl: "wss://hub.koto.example/ws")
        #expect(throws: KotoCoreError.self) {
            _ = try LoopbackDiscoveryValidator.validate(badHost)
        }

        let localhost = TestFixtures.makeDiscovery(host: "localhost", wsUrl: "ws://localhost:49152/ws")
        #expect(throws: KotoCoreError.self) {
            _ = try LoopbackDiscoveryValidator.validate(localhost)
        }

        let wssScheme = TestFixtures.makeDiscovery(host: "127.0.0.1", port: 49152, wsUrl: "wss://127.0.0.1:49152/ws")
        #expect(throws: KotoCoreError.self) {
            _ = try LoopbackDiscoveryValidator.validate(wssScheme)
        }

        let portMismatch = TestFixtures.makeDiscovery(host: "127.0.0.1", port: 49152, wsUrl: "ws://127.0.0.1:49153/ws")
        #expect(throws: KotoCoreError.self) {
            _ = try LoopbackDiscoveryValidator.validate(portMismatch)
        }

        let emptyToken = TestFixtures.makeDiscovery(loopbackToken: "   ")
        #expect(throws: KotoCoreError.self) {
            _ = try LoopbackDiscoveryValidator.validate(emptyToken)
        }
    }

    @Test func reconnectBackoffComputesExponentialDelayWithDeterministicJitter() {
        let policy = ReconnectBackoffPolicy(
            initialDelay: .milliseconds(200),
            maxDelay: .seconds(2),
            multiplier: 2.0,
            jitterRatio: 0.25
        )

        // Neutral jitter (0.5 -> factor 1.0)
        #expect(policy.delay(forAttempt: 1, randomUnit: { 0.5 }) == .milliseconds(200))
        #expect(policy.delay(forAttempt: 2, randomUnit: { 0.5 }) == .milliseconds(400))
        #expect(policy.delay(forAttempt: 3, randomUnit: { 0.5 }) == .milliseconds(800))
        #expect(policy.delay(forAttempt: 5, randomUnit: { 0.5 }) == .seconds(2))

        // Lower bound jitter (0.0 -> factor 0.75)
        #expect(policy.delay(forAttempt: 1, randomUnit: { 0.0 }) == .milliseconds(150))
        // Upper bound jitter (1.0 -> factor 1.25)
        #expect(policy.delay(forAttempt: 1, randomUnit: { 1.0 }) == .milliseconds(250))
    }
}
