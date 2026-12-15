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
}
