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

extension KotoTerminalRecovery {
    private static var closing: Set<UUID> = []

    /// Persist intent before any I/O. A lost stream can never prove that the process ended.
    public func requestClose(_ record: KotoTerminalRecord, streamID: String?, store: KotoStore) {
        guard Self.closing.insert(record.id).inserted else { return }
        var pending = record
        pending.pendingClose = true
        save(pending)
        Task { [weak store] in
            defer { Self.closing.remove(record.id) }
            var candidate = streamID
            var delay = 1
            while !Task.isCancelled, store != nil {
                if let store, await closeIfPossible(record, streamID: candidate, store: store) {
                    remove(record.id)
                    return
                }
                candidate = nil
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                delay = min(15, delay * 2)
            }
        }
    }

    private func closeIfPossible(_ record: KotoTerminalRecord, streamID: String?, store: KotoStore) async -> Bool {
        guard let session = store.sessionsById[record.sessionID], session.machineId == record.machineID else {
            return false
        }
        if session.status == .settled || session.status == .archived { return true }
        guard store.isSessionWritable(record.sessionID) else { return false }

        func close(_ stream: String) async -> Bool {
            let result = try? await store.closePty(.init(ptyId: stream), machineId: record.machineID)
            await store.closePtyStream(ptyId: stream, machineId: record.machineID)
            return result?.closed == true
        }
        if let streamID, await close(streamID) { return true }
        do {
            let current = try await store.attachPty(record)
            return await close(current.ptyId)
        } catch KotoCoreError.wire(let failure) where failure.code == .notFound || failure.code == .forbidden {
            // Only the instance-level check can confirm expiration or revoked access.
            return true
        } catch {
            return false
        }
    }
}
