import Foundation
import Testing
import KotoProtocol
@testable import KotoCore

@MainActor
struct TerminalRecoveryTests {
    @Test func restoresOnlyKnownTerminalsOnTheirOriginalMachineAndSession() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let first = KotoTerminalRecovery(defaults: defaults)
        let id = UUID()
        var record = KotoTerminalRecord(id: id, machineID: "a", sessionID: "s", name: "构建", cwd: "web", atBottom: true)
        first.save(record)
        let restored = KotoTerminalRecovery(defaults: try #require(UserDefaults(suiteName: suite)))
        #expect(restored.records(machineID: "a", sessionID: "other").isEmpty)
        #expect(restored.records(machineID: "b", sessionID: "s").isEmpty)
        #expect(restored.records(machineID: "a", sessionID: "s") == [record])
        record.pendingClose = true
        restored.save(record)
        #expect(first.records(machineID: "a", sessionID: "s") == [record])
        first.remove(id)
        #expect(restored.records(machineID: "a", sessionID: "s").isEmpty)
    }

    @Test(arguments: ["stale", "forbidden", "offline"])
    func retriesPendingCloseByInstanceAfterLostStreamAndTimeout(_ scenario: String) async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let recovery = KotoTerminalRecovery(defaults: defaults)
        let reader = try MutableDiscoveryReader(discovery: TestFixtures.makeDiscovery())
        let conn = MockLoopbackConnection { frame, connection in
            switch frame {
            case .hello:
                connection.pushServerFrame(.helloAck(.init(
                    protocolVersion: KotoProtocolMetadata.protocolVersion, role: .machine,
                    capabilities: ["stream-mux", "local-loopback", "pty"], epochId: "epoch-1"
                )))
            case .req(let req):
                func fail(_ code: KotoErrorCode) {
                    connection.pushServerFrame(.res(.init(id: req.id, ok: false,
                        error: .init(code: code, message: "test", retryable: code == .timeout))))
                }
                switch req.method {
                case "pty.attach":
                    let attempts = connection.sentFrames.filter { if case .req(let r) = $0 { return r.method == "pty.attach" }; return false }
                    if attempts.count == 1 { fail(.timeout); return }
                    let result = KotoPtySpawnResult(ptyId: "new", channel: "pty:new", sessionId: "sess-1",
                        cwd: "/tmp", shell: "/bin/sh", cols: 80, rows: 24, pid: 42, startedAt: "2026-12-10T18:00:00Z")
                    connection.pushServerFrame(.res(.init(id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(result))))
                case "pty.close":
                    let fresh = req.params?["ptyId"] == .string("new")
                    if !fresh && scenario == "forbidden" { fail(.forbidden); return }
                    connection.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([
                        "closed": .bool(fresh), "ptyId": .string(fresh ? "new" : "old")
                    ]))))
                default: break
                }
            default: break
            }
        }
        let store = KotoStore(router: ConnectionRouter(discoveryReader: reader, dialer: MockLoopbackDialer { _, _, _ in conn }))
        store.start()
        try #require(await waitUntilMain { store.connectionState.isConnected })
        let session = TestFixtures.makeSession()
        store.applyDirectorySnapshot(.init(epochId: "epoch-1", machineSeq: 1, machine: TestFixtures.makeMachineState(),
            projects: [TestFixtures.makeProject()], sessions: [session], generatedAt: "2026-12-10T10:00:00Z"), markSessionDetailsStale: false)
        let record = KotoTerminalRecord(id: UUID(), machineID: session.machineId, sessionID: session.sessionId,
                                        name: "测试", cwd: nil, atBottom: true)
        recovery.requestClose(record, streamID: scenario == "offline" ? nil : "old", store: store)
        #expect(recovery.records(machineID: session.machineId, sessionID: session.sessionId).first?.pendingClose == true)
        #expect(await waitUntilMain { recovery.records(machineID: session.machineId, sessionID: session.sessionId).isEmpty })
        #expect(conn.sentFrames.contains { frame in
            if case .req(let r) = frame { return r.method == "pty.close" && r.params?["ptyId"] == .string("new") }
            return false
        })
        await store.stop()
    }
}
