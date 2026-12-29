import Foundation
import KotoProtocol

extension KotoStore {
    public func subscriptionUsage(
        machine: String, harness: KotoHarnessId, force: Bool = false, cacheOnly: Bool = false
    ) async throws -> KotoSubscriptionUsage {
        try await sendRoutedMachineRequest(
            targetMachineId: machine, method: "harness.usage.read",
            params: KotoSubscriptionUsageParams(cacheOnly: cacheOnly, harnessId: harness, force: force)
        )
    }

    public func compactContext(session: KotoCodingSession) async throws -> Bool {
        let result: KotoSessionCompactResult = try await sendRoutedMachineRequest(
            targetMachineId: session.machineId, method: "session.compact",
            params: KotoSessionCompactParams(sessionId: session.sessionId), clientActionId: UUID().uuidString
        )
        return result.accepted
    }
}
