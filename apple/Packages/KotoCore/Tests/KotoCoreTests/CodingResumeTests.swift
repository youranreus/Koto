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
            .ephemeral(.init(subscriptionId: id, channel: sub.channel, event: "session.caught_up", payload: [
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
        socket.pushServerFrame(.ephemeral(.init(subscriptionId: sub.id, channel: sub.channel, event: "session.caught_up", payload: [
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

extension CodingResumeTests {
    @MainActor @Test func editsAreOptimisticAndLateResponsesCannotRollBackDirectory() async throws {
        let socket = connection()
        let router = try await connected(socket)
        defer { Task { await router.stop() } }
        let store = KotoStore(hubRouter: router, cache: nil)
        store.hubConnectionState = await router.state
        let original = TestFixtures.makeSession(machineId: "remote")
        let id = original.sessionId
        store.sessionsById[id] = original
        let settle = Task { try await store.settleSession(sessionId: id) }
        try #require(await waitUntil { socket.sentFrames.count >= 2 })
        guard case .req(let first) = socket.sentFrames.last else { Issue.record("No settle"); return }
        #expect(store.sessions.first?.status == .settled)
        #expect(store.sessionsById[id]?.status == .idle)
        socket.pushServerFrame(.res(.init(id: first.id, ok: false,
                                           error: .init(code: .conflict, message: "conflict", retryable: false))))
        await #expect(throws: KotoCoreError.self) { try await settle.value }
        #expect(store.sessions.first?.status == .idle)

        let edit = Task { try await store.renameSession(sessionId: id, title: "Local") }
        try #require(await waitUntil { socket.sentFrames.count >= 3 })
        guard case .req(let rename) = socket.sentFrames.last else { Issue.record("No rename"); return }
        #expect(store.displaySession(id)?.title == "Local")
        let latest = TestFixtures.makeSession(machineId: "remote", title: "Newer")
        store.applyHubEvent(.init(channel: "events", event: "session.updated", seq: 1, epochId: "hub-epoch",
                                  timestamp: latest.updatedAt, payload: try KotoJSONCodec.encodeToObject(KotoSessionUpdatedPayload(session: latest))))
        let oldResult = KotoSessionRenameResult(session: TestFixtures.makeSession(machineId: "remote", title: "Local"),
                                                epochId: "machine", machineSeq: 1, sessionSeq: 0)
        socket.pushServerFrame(.res(.init(id: rename.id, ok: true, result: try KotoJSONCodec.encodeToValue(oldResult))))
        _ = try await edit.value
        #expect(store.displaySession(id)?.title == "Newer")
    }
}

extension CodingResumeTests {
    @MainActor @Test func newestPageAppearsBeforeRemoteHistoryFinishes() async throws {
        let session = TestFixtures.makeSession(sessionId: "long", machineId: "remote", sessionSeq: 300)
        let events: [KotoEventFrame] = try (101...300).map { seq in
            let message = KotoSessionAssistantMessagePayload(sessionId: "long", turnId: "t-\(seq)", text: "reply \(seq)")
            return .init(channel: "session:long", event: "session.assistant_message", seq: seq,
                         epochId: "m", timestamp: session.updatedAt, payload: try KotoJSONCodec.encodeToObject(message))
        }
        let page = KotoSessionSnapshot(epochId: "m", sessionSeq: 300, session: session, queuedTurns: [],
                                       pendingRuntimeRequests: [], recentEvents: events, generatedAt: session.createdAt)
        let result = try KotoJSONCodec.encodeToValue(page)
        let socket = MockLoopbackConnection { frame, conn in
            switch frame {
            case .hello:
                conn.pushServerFrame(.helloAck(.init(protocolVersion: 1, role: .hub, capabilities: [], epochId: "hub-epoch")))
            case .req(let req) where req.method == "hub.machine.proxy":
                conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: result)))
            default: break
            }
        }
        let router = try await connected(socket)
        defer { Task { await router.stop() } }
        let store = KotoStore(hubRouter: router)
        store.hubConnectionState = await router.state
        store.sessionsById["long"] = session
        let open = Task { try await store.openSession("long") }
        defer { open.cancel() }
        try #require(await waitUntil { socket.sentFrames.contains { frame in
            if case .req(let req) = frame { return req.method == "hub.session.transcript" }
            return false
        } })
        #expect(store.sessionDetailsById["long"]?.transcript.last?.kind == .assistantMessage(text: "reply 300"))
    }
}

extension CodingResumeTests {
    @MainActor @Test func readAdvancesOnlyToDisplayedCompletionAndNeverRegresses() async throws {
        let socket = MockLoopbackConnection { frame, conn in
            if case .hello = frame {
                conn.pushServerFrame(.helloAck(.init(protocolVersion: 1, role: .hub,
                    capabilities: ["readProgressV1"], epochId: "hub-epoch")))
            }
        }
        let router = try await connected(socket)
        defer { Task { await router.stop() } }
        let store = KotoStore(hubRouter: router)
        store.hubConnectionState = await router.state
        let session = TestFixtures.makeSession(sessionId: "one", machineId: "remote", sessionSeq: 4)
        store.sessionsById["one"] = session
        func progress(_ completed: Int, _ read: Int) -> [String: KotoJSONValue] {
            ["machineId": .string("remote"), "sessionId": .string("one"), "epochId": .string("m"),
             "completedSeq": .int(completed), "readSeq": .int(read)]
        }
        func update(_ index: Int, _ completed: Int, _ read: Int) {
            store.applyHubEvent(.init(channel: "events", event: "read.updated", seq: index, epochId: "hub-epoch",
                                     timestamp: session.updatedAt, payload: progress(completed,read)))
        }
        update(1, 4, 0)
        #expect(store.hasUnreadReply("one"))
        #expect(store.visibleReadTarget("one") == nil)
        let entry = TranscriptEntry(id: "seq:3", seq: 3, turnId: "turn", timestamp: session.updatedAt,
                                    kind: .assistantMessage(text: "hello"))
        let end = KotoEventFrame(channel: "session:one", event: "session.turn.completed", seq: 4, epochId: "m",
                                 timestamp: session.updatedAt, payload: ["turnId": .string("turn")])
        store.sessionDetailsById["one"] = SessionDetailState(sessionId: "one", epochId: "m", lastSessionSeq: 4,
                                                              events: [end], transcript: [entry])
        store.readTrackingSuspended = true
        #expect(store.visibleReadTarget("one") == nil)
        store.readTrackingSuspended = false
        let target = try #require(store.visibleReadTarget("one"))
        let action = Task { await store.markReplyRead(target) }
        try #require(await waitUntil { socket.sentFrames.count >= 2 })
        guard case .req(let req) = socket.sentFrames.last else { Issue.record("No read request"); return }
        #expect(req.method == "read.advance")
        #expect(req.params?["seq"] == .int(4))
        #expect(req.clientActionId != nil)
        update(2, 9, 0)
        socket.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object(progress(4,4)))))
        await action.value
        #expect(store.hasUnreadReply("one"))
        #expect(store.visibleReadTarget("one") == nil)
        update(3, 9, 9)
        update(4, 9, 4)
        #expect(!store.hasUnreadReply("one"))
    }
}

extension CodingResumeTests {
    @MainActor @Test func timedOutMessageKeepsItsActionIDWhenRetried() async throws {
        let socket = connection()
        let router = try await connected(socket, timeout: .milliseconds(100))
        defer { Task { await router.stop() } }
        let store = KotoStore(hubRouter: router)
        store.hubConnectionState = await router.state
        store.sessionsById["one"] = TestFixtures.makeSession(sessionId: "one", machineId: "remote")
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.sendPrompt(sessionId: "one", prompt: "hello", clientActionId: "stable")
        }
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.retryFailedUserMessage(sessionId: "one", entryId: "action:stable")
        }
        let ids = socket.sentFrames.compactMap { frame -> String? in
            guard case .req(let req) = frame else { return nil }
            return req.clientActionId
        }
        #expect(ids == ["stable", "stable"])
        #expect(store.sessionDetailsById["one"]?.transcript.map(\.id) == ["action:stable"])
    }
}

extension CodingResumeTests {
    @MainActor @Test func cancellationNeverSendsAnUnscopedStop() async throws {
        let socket = connection()
        let router = try await connected(socket, timeout: .milliseconds(100))
        defer { Task { await router.stop() } }
        let store = KotoStore(hubRouter: router)
        store.hubConnectionState = await router.state
        store.sessionsById["one"] = TestFixtures.makeSession(sessionId: "one", machineId: "remote")
        await #expect(throws: KotoCoreError.self) { _ = try await store.cancelTurn(sessionId: "one") }
        #expect(socket.sentFrames.count == 1)
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.cancelTurn(sessionId: "one", turnId: "original-turn")
        }
        guard case .req(let req) = socket.sentFrames.last,
              case .object(let params) = req.params?["params"] else { Issue.record("Missing cancel"); return }
        #expect(params["turnId"] == .string("original-turn"))
    }
}

extension CodingResumeTests {
    @MainActor @Test func lateFramesCannotCrossASubscriptionBoundary() async throws {
        struct Fixtures: Decodable {
            let chunks: [KotoEphemeralFrame]
            let events: [KotoEventFrame]
        }
        var root = URL(fileURLWithPath: #filePath)
        while root.path != "/" && root.lastPathComponent != "apple" { root.deleteLastPathComponent() }
        let url = root.deletingLastPathComponent().appendingPathComponent("packages/protocol/fixtures/session-subscription.json")
        let sample = try JSONDecoder().decode(Fixtures.self, from: Data(contentsOf: url))
        let router = try await connected(connection())
        defer { Task { await router.stop() } }
        let store = KotoStore(hubRouter: router)
        store.hubConnectionState = await router.state
        store.sessionsById["one"] = TestFixtures.makeSession(sessionId: "one", machineId: "remote")
        store.activeSubscribedSessionIds.insert("one")
        store.remoteSubscriptionIds["one"] = "old"
        store.remoteStreamEpochs["one"] = "m"
        await store.handleHubRouterIncoming(.ephemeral(sample.chunks[0]))
        store.remoteSubscriptionIds["one"] = "current"
        for frame in sample.chunks { await store.handleHubRouterIncoming(.ephemeral(frame)) }
        store.ephemeralBatcher?.flushNow()
        #expect(store.sessionDetailsById["one"]?.activeDraft?.text == "新")
        for frame in sample.events { await store.handleHubRouterIncoming(.event(frame)) }
        #expect(store.sessionDetailsById["one"]?.lastSessionSeq == 1)
        #expect(store.sessionDetailsById["one"]?.transcript.last?.kind == .assistantMessage(text: "新"))
    }
}

extension CodingResumeTests {
    @MainActor @Test func sharedReadProgressKeepsBothWatermarksMonotone() throws {
        struct Step: Decodable {
            let completedSeq: Int
            let readSeq: Int
            let expectedCompleted: Int
            let expectedRead: Int
        }
        var root = URL(fileURLWithPath: #filePath)
        while root.path != "/" && root.lastPathComponent != "apple" { root.deleteLastPathComponent() }
        let url = root.deletingLastPathComponent().appendingPathComponent("packages/protocol/fixtures/read-progress.json")
        let store = KotoStore()
        store.sessionsById["one"] = TestFixtures.makeSession(sessionId: "one", machineId: "m")
        for row in try JSONDecoder().decode([Step].self, from: Data(contentsOf: url)) {
            store.mergeReadProgress(.init(machineId: "m", sessionId: "one", epochId: "e",
                                          completedSeq: row.completedSeq, readSeq: row.readSeq), fromEvent: true)
            #expect(store.readProgress["one"]?.completedSeq == row.expectedCompleted)
            #expect(store.readProgress["one"]?.readSeq == row.expectedRead)
        }
    }
}
