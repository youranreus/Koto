import Foundation
import KotoProtocol

public struct KotoSubscriptionUsage: Decodable, Sendable {
    public struct Window: Decodable, Sendable, Identifiable {
        public let id: String
        public let group: String?
        public let usedPercent: Double
        public let windowDurationMins: Int?
        public let resetsAt: String?
    }

    public let status: String
    public let windows: [Window]
}

extension KotoStore {
    public func subscriptionUsage(machine: String, harness: KotoHarnessId, force: Bool = false) async throws -> KotoSubscriptionUsage {
        struct Params: Encodable { let harnessId: KotoHarnessId; let force: Bool }
        return try await sendRoutedMachineRequest(targetMachineId: machine, method: "harness.usage.read",
                                                  params: Params(harnessId: harness, force: force))
    }
}

extension KotoStore {
    public func compactContext(session: KotoCodingSession) async throws -> Bool {
        let result: KotoSessionCompactResult = try await sendRoutedMachineRequest(
            targetMachineId: session.machineId, method: "session.compact",
            params: KotoSessionCompactParams(sessionId: session.sessionId), clientActionId: UUID().uuidString
        )
        return result.accepted
    }
}
