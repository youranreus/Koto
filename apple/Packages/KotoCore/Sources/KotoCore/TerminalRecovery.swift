import Foundation
import KotoProtocol

/// A local bookmark for a live process. Never persist input, output or a transport stream ID.
public struct KotoTerminalRecord: Codable, Equatable, Sendable {
    public let id: UUID
    public let machineID: String
    public let sessionID: String
    public let name: String
    public let cwd: String?
    public let atBottom: Bool
    public var pendingClose = false

    public init(id: UUID, machineID: String, sessionID: String, name: String, cwd: String?, atBottom: Bool) {
        self.id = id
        self.machineID = machineID
        self.sessionID = sessionID
        self.name = name
        self.cwd = cwd
        self.atBottom = atBottom
    }
}

@MainActor
public struct KotoTerminalRecovery {
    private let defaults: UserDefaults
    private let key = "workbench.liveTerminals.v1"

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private var saved: [KotoTerminalRecord] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([KotoTerminalRecord].self, from: data)) ?? []
    }

    public func records(machineID: String, sessionID: String) -> [KotoTerminalRecord] {
        saved.filter { $0.machineID == machineID && $0.sessionID == sessionID }
    }

    public func save(_ record: KotoTerminalRecord) {
        var items = saved
        if let index = items.firstIndex(where: { $0.id == record.id }) {
            items[index] = record
        } else {
            items.append(record)
        }
        defaults.set(try? JSONEncoder().encode(items), forKey: key)
    }

    public func remove(_ id: UUID) {
        defaults.set(try? JSONEncoder().encode(saved.filter { $0.id != id }), forKey: key)
    }
}

extension KotoStore {
    public func attachPty(_ record: KotoTerminalRecord) async throws -> KotoPtySpawnResult {
        guard sessionsById[record.sessionID]?.machineId == record.machineID,
              canUseInteractiveTerminal(forSessionId: record.sessionID) else {
            throw KotoCoreError.readOnlyDisconnected
        }
        let params = KotoPtyAttachParams(sessionId: record.sessionID, instanceId: record.id.uuidString)
        let result: KotoPtySpawnResult = try await sendRoutedMachineRequest(
            targetMachineId: record.machineID, method: "pty.attach", params: params
        )
        guard result.sessionId == record.sessionID else { throw KotoCoreError.decodingFailed("终端会话不匹配") }
        return result
    }
}
