import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Coding Session resume through Hub")
struct CodingResumeTests {
    private func connected(_ connection: MockLoopbackConnection, timeout: Duration = .seconds(2)) async throws -> HubConnectionRouter {
        let credential = HubCredential(hubId: "hub", deviceId: "viewer", role: .client,
                                       credential: "example", hubUrl: "https://hub.example.com",
                                       wsUrl: "wss://hub.example.com/ws", epochId: "hub-epoch",
                                       enrolledAt: "2026-12-11T10:00:00Z")
        let router = HubConnectionRouter(credentialStore: InMemoryHubCredentialStore(initialCredential: credential),
                                         dialer: MockLoopbackDialer { _, _, _ in connection },
                                         configuration: .init(defaultRPCTimeout: timeout))
        await router.start()
        try #require(await waitUntil { await router.state.isConnected })
        return router
    }

    private func connection(v2: Bool = true) -> MockLoopbackConnection {
        MockLoopbackConnection { frame, socket in
            if case .hello = frame {
                socket.pushServerFrame(.helloAck(.init(protocolVersion: 1, role: .hub,
                    capabilities: v2 ? ["sessionResumeV2"] : [], epochId: "hub-epoch")))
            }
        }
    }

    @Test func emptyReplayWaitsForMatchingMarker() async throws {
        let socket = connection()
        let router = try await connected(socket)
        defer { Task { await router.stop() } }
        let pending = Task { try await router.resumeCodingSession(sessionId: "one", afterSeq: 4, epochId: "m") }
        try #require(await waitUntil { socket.sentFrames.count >= 2 })
        guard case .sub(let sub) = socket.sentFrames.last else { Issue.record("Missing subscription"); return }
        let ack = KotoSessionSubscribeAckResult(mode: .upToDate, epochId: "m", sessionId: "one",
                                                sessionSeq: 4, hasActiveTurn: false)
        socket.pushServerFrame(.res(.init(id: sub.id, ok: true, result: try KotoJSONCodec.encodeToValue(ack))))
        func marker(_ id: String) -> KotoWireFrame {
            .ephemeral(.init(channel: sub.channel, event: "session.caught_up", payload: [
                "sessionId": .string("one"), "epochId": .string("m"), "subscriptionId": .string(id), "throughSeq": .int(4)
            ]))
        }
        socket.pushServerFrame(marker("obsolete"))
        socket.pushServerFrame(.req(.init(id:"probe",method:"$koto.ping")))
        try #require(await waitUntil { socket.sentFrames.count >= 3 })
        #expect(await router.inFlightRequestCount == 1)
        socket.pushServerFrame(marker(sub.id))
        try await pending.value
        #expect(await router.inFlightRequestCount == 0)
    }
}

extension CodingResumeTests {
    @MainActor @Test func storeDisplaysSnapshotBeforeAckAndRequiresAppliedBoundary() async throws {
        let session = TestFixtures.makeSession(sessionId: "one", machineId: "remote")
        let snapshot = KotoSessionSnapshot(epochId: "m", sessionSeq: 0, session: session, queuedTurns: [],
                                           pendingRuntimeRequests: [], recentEvents: [], generatedAt: session.createdAt)
        let result = try KotoJSONCodec.encodeToValue(snapshot)
        let socket = MockLoopbackConnection { frame, conn in
            switch frame {
            case .hello:
                conn.pushServerFrame(.helloAck(.init(protocolVersion: 1, role: .hub,
                    capabilities: ["sessionResumeV2"], epochId: "hub-epoch")))
            case .req(let req):
                conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: result)))
            default: break
            }
        }
        let router = try await connected(socket, timeout: .milliseconds(500))
        defer { Task { await router.stop() } }
        let store = KotoStore(hubRouter: router, cache: nil)
        store.hubConnectionState = await router.state
        store.sessionsById["one"] = session
        let events = await router.events()
        let consumer = Task { @MainActor in
            for await event in events {
                if case .ephemeral = event { await store.handleHubRouterIncoming(event) }
            }
        }
        defer { consumer.cancel() }
        try await store.openSession("one")
        try #require(await waitUntil { socket.sentFrames.count >= 3 })
        guard case .sub(let sub) = socket.sentFrames.last else { Issue.record("Missing subscription"); return }
        #expect(store.sessionDetailsById["one"]?.epochId == "m")
        #expect(store.sessionDetailsById["one"]?.isSubscribed == false)
        let ack = KotoSessionSubscribeAckResult(mode: .upToDate, epochId: "m", sessionId: "one",
                                                sessionSeq: 0, hasActiveTurn: false)
        socket.pushServerFrame(.res(.init(id: sub.id, ok: true, result: try KotoJSONCodec.encodeToValue(ack))))
        socket.pushServerFrame(.ephemeral(.init(channel: sub.channel, event: "session.caught_up", payload: [
            "sessionId": .string("one"), "epochId": .string("m"), "subscriptionId": .string(sub.id), "throughSeq": .int(0)
        ])))
        #expect(await waitUntilMain { store.sessionDetailsById["one"]?.isSubscribed == true })
        await store.closeSession("one")
    }
}

extension CodingResumeTests {
    @Test func timeoutCancellationAndLegacyFallback() async throws {
        let socket = connection()
        let router = try await connected(socket, timeout: .milliseconds(150))
        defer { Task { await router.stop() } }
        await #expect(throws: KotoCoreError.self) {
            try await router.resumeCodingSession(sessionId: "one", afterSeq: 0, epochId: "m")
        }
        let pending = Task { try await router.resumeCodingSession(sessionId: "one", afterSeq: 0, epochId: "m") }
        try #require(await waitUntil { await router.inFlightRequestCount == 1 })
        try await router.unsubscribe(channel: "session:one")
        await #expect(throws: CancellationError.self) { try await pending.value }
        #expect(await router.inFlightRequestCount == 0)
        let legacy = try await connected(connection(v2: false))
        defer { Task { await legacy.stop() } }
        try await legacy.resumeCodingSession(sessionId: "one", afterSeq: 0, epochId: "m")
        #expect(await legacy.inFlightRequestCount == 0)
    }
}
