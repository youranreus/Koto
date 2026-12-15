import Foundation
import KotoProtocol

protocol KotoPtyTransport: Actor {
    var ptyGeneration: UUID { get }
    func subscribePty(ptyId: String) -> AsyncStream<PtyStreamEvent>
    func sendPtyInput(ptyId: String, data: Data) async throws
    func closePtyStream(ptyId: String, error: KotoError?) async
}

extension KotoPtyTransport {
    func subscribePty(ptyId: String, generation: UUID) throws -> AsyncStream<PtyStreamEvent> {
        guard generation == ptyGeneration else { throw KotoCoreError.readOnlyDisconnected }
        return subscribePty(ptyId: ptyId)
    }
}

extension ConnectionRouter: KotoPtyTransport {}
extension HubConnectionRouter: KotoPtyTransport {}

extension KotoStore {
    public func spawnPty(_ params: KotoPtySpawnParams, machineId: String? = nil) async throws -> KotoPtySpawnResult {
        if let id = params.sessionId {
            guard canUseInteractiveTerminal(forSessionId: id),
                  let target = sessionsById[id]?.machineId, machineId == nil || target == machineId else {
                throw KotoCoreError.readOnlyDisconnected
            }
            return try await sendRoutedMachineRequest(targetMachineId: target, method: "pty.spawn", params: params)
        }
        return try await sendRoutedMachineRequest(targetMachineId: machineId, method: "pty.spawn", params: params)
    }

    public func resizePty(_ params: KotoPtyResizeParams, machineId: String? = nil) async throws -> KotoPtyResizeResult {
        try await sendRoutedMachineRequest(targetMachineId: machineId, method: "pty.resize", params: params)
    }

    public func closePty(_ params: KotoPtyCloseParams, machineId: String? = nil) async throws -> KotoPtyCloseResult {
        try await sendRoutedMachineRequest(targetMachineId: machineId, method: "pty.close", params: params)
    }

    private func ptyTransport(_ machineId: String?) throws -> any KotoPtyTransport {
        switch try resolveExecutionRoute(forMachineId: machineId) {
        case .localLoopback: try requireWritableRouter()
        case .hubProxy: try requireConnectedHubRouter()
        }
    }

    public func ptyGeneration(machineId: String) async throws -> UUID {
        try await ptyTransport(machineId).ptyGeneration
    }

    public func subscribePty(ptyId: String, machineId: String? = nil, generation: UUID? = nil) async throws -> AsyncStream<PtyStreamEvent> {
        let transport = try ptyTransport(machineId)
        if let generation { return try await transport.subscribePty(ptyId: ptyId, generation: generation) }
        return await transport.subscribePty(ptyId: ptyId)
    }

    public func sendPtyInput(ptyId: String, data: Data, machineId: String? = nil) async throws {
        try await ptyTransport(machineId).sendPtyInput(ptyId: ptyId, data: data)
    }

    public func closePtyStream(ptyId: String, machineId: String? = nil) async {
        try? await ptyTransport(machineId).closePtyStream(ptyId: ptyId, error: nil)
    }
}
