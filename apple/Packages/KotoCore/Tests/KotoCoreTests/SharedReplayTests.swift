import Foundation
import KotoCore
import KotoProtocol
import Testing

private struct SharedVectors: Decodable {
    struct Snapshot: Decodable {
        let name: String
        let snapshot: KotoSessionSnapshot
    }

    struct State: Decodable, Equatable {
        let seq: Int
        let draft: String
        let pending: Int
        let replies: [String]
    }

    struct Step: Decodable {
        let frame: String
        let expect: State
    }

    struct Replay: Decodable {
        let initial: String
        let timedOutApproval: KotoSessionRuntimeRequestRespondParams
        let forbidden: [String]
        let fallback: KotoSessionSnapshot
        let incompatibleAck: KotoHelloAckFrame
        let unknownDisplay: String
        let unknownDecision: String
        let frames: [String: KotoWireFrame]
        let steps: [Step]
    }

    let sessionSnapshots: [Snapshot]
    let clientReplay: Replay

    static func load() throws -> Self {
        var root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while root.path != "/" {
            let url = root.appendingPathComponent("packages/protocol/fixtures/golden-vectors.json")
            if FileManager.default.fileExists(atPath: url.path) {
                return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
            }
            root.deleteLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }
}

@Suite("Shared client replay")
@MainActor
struct SharedReplayTests {
    @Test func incrementalSession() throws {
        let vectors = try SharedVectors.load()
        let replay = vectors.clientReplay
        let initial = try #require(vectors.sessionSnapshots.first { $0.name == replay.initial }?.snapshot)
        let store = KotoStore()
        store.applySessionSnapshot(initial)
        for (index, step) in replay.steps.enumerated() {
            if step.frame == "fallback" {
                store.applySessionSnapshot(replay.fallback)
            } else {
                switch try #require(replay.frames[step.frame]) {
                case .event(let event): store.applySessionEvent(event)
                case .ephemeral(let chunk): store.applyEphemeralBatch([chunk])
                default: Issue.record("Unexpected frame at step \(index)")
                }
            }
            let detail = try #require(store.sessionDetailsById[initial.session.sessionId])
            let state = SharedVectors.State(
                seq: detail.lastSessionSeq,
                draft: detail.activeDraft?.text ?? "",
                pending: detail.pendingRuntimeRequests.count,
                replies: detail.transcript.compactMap {
                    if case .assistantMessage(let text) = $0.kind { return text }
                    return nil
                }
            )
            #expect(state == step.expect, "Step \(index): \(step.frame)")
        }
    }

    @Test func gapRequestsMissingEventsWithoutReplayingWrites() async throws {
        let vectors = try SharedVectors.load()
        let replay = vectors.clientReplay
        let initial = try #require(vectors.sessionSnapshots.first { $0.name == replay.initial }?.snapshot)
        let epoch = initial.epochId
        let session = initial.session
        let reader = try MutableDiscoveryReader(discovery: TestFixtures.makeDiscovery(
            machineId: session.machineId, epochId: epoch
        ))
        let directory = KotoMachineDirectorySnapshot(
            epochId: epoch, machineSeq: 1,
            machine: TestFixtures.makeMachineState(machineId: session.machineId, epochId: epoch, machineSeq: 1),
            projects: [], sessions: [session], generatedAt: initial.generatedAt
        )
        let connection = MockLoopbackConnection { frame, server in
            switch frame {
            case .hello:
                server.pushServerFrame(.helloAck(KotoHelloAckFrame(
                    protocolVersion: KotoProtocolMetadata.protocolVersion, role: .machine,
                    capabilities: ["sessions"], epochId: epoch
                )))
            case .req(let req) where req.method == "session.runtime_request.respond":
                server.pushServerFrame(.res(KotoResFrame(
                    id: req.id, ok: false,
                    error: KotoError(code: .timeout, message: "timeout", retryable: true)
                )))
            case .sub(let sub) where sub.channel == "events":
                let ack = KotoMachineSubscribeAckResult(mode: .upToDate, epochId: epoch, machineSeq: 1)
                server.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try? KotoJSONCodec.encodeToValue(ack))))
            case .sub(let sub) where sub.channel == "session:\(session.sessionId)":
                let ack = KotoSessionSubscribeAckResult(
                    mode: .incremental, epochId: epoch, sessionId: session.sessionId,
                    sessionSeq: 7, replayCount: 2, hasActiveTurn: true
                )
                server.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try? KotoJSONCodec.encodeToValue(ack))))
                for key in ["thinking", "reply"] {
                    if let frame = replay.frames[key] { server.pushServerFrame(frame) }
                }
            default: break
            }
        }
        let dialer = MockLoopbackDialer { _, _, _ in connection }
        let store = KotoStore(router: ConnectionRouter(discoveryReader: reader, dialer: dialer))
        store.applyDirectorySnapshot(directory, markSessionDetailsStale: false)
        store.applySessionSnapshot(initial)
        store.start()
        defer { Task { await store.stop() } }
        try #require(await waitUntilMain { !store.isReadOnly })
        let action = replay.timedOutApproval
        do {
            try await store.respondToRuntimeRequest(
                sessionId: action.sessionId, requestId: action.requestId,
                decision: action.decision, selectedOptionId: action.selectedOptionId
            )
            Issue.record("Expected a timeout")
        } catch KotoCoreError.wire(let error) {
            #expect(error.code == .timeout)
        }
        #expect(store.pendingRuntimeRequestsById[action.requestId] != nil)
        connection.pushServerFrame(try #require(replay.frames["resolved"]))
        connection.pushServerFrame(try #require(replay.frames["reply"]))
        #expect(await waitUntilMain {
            store.sessionDetailsById[session.sessionId]?.events.suffix(3).map(\.seq) == [5, 6, 7]
        })
        let cursors = connection.sentFrames.compactMap { frame -> Int? in
            guard case .sub(let sub) = frame, sub.channel == "session:\(session.sessionId)" else { return nil }
            return sub.afterSeq
        }
        #expect(cursors == [5])
        #expect(store.pendingRuntimeRequestsById[action.requestId] == nil)
        let writes = connection.sentFrames.compactMap { frame -> String? in
            guard case .req(let request) = frame, replay.forbidden.contains(request.method) else { return nil }
            return request.method
        }
        #expect(writes == ["session.runtime_request.respond"])
    }

    @Test func preservesUnknownEnumValues() throws {
        let replay = try SharedVectors.load().clientReplay
        let display = try JSONDecoder().decode(KotoToolCallStatus.self, from: JSONEncoder().encode(replay.unknownDisplay))
        let decision = try JSONDecoder().decode(KotoRuntimeRequestDecision.self, from: JSONEncoder().encode(replay.unknownDecision))
        #expect(display == .unknown(replay.unknownDisplay))
        #expect(decision == .unknown(replay.unknownDecision))
    }

    @Test func incompatibleMajorStopsBeforeRPC() async throws {
        let ack = try SharedVectors.load().clientReplay.incompatibleAck
        let reader = try MutableDiscoveryReader(discovery: TestFixtures.makeDiscovery())
        let connection = MockLoopbackConnection { frame, server in
            if case .hello = frame { server.pushServerFrame(.helloAck(ack)) }
        }
        let dialer = MockLoopbackDialer { _, _, _ in connection }
        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        await router.start()
        let stopped = await waitUntil {
            if case .incompatible(let error) = await router.state {
                return error.code == .protocolIncompatible && !error.retryable
            }
            return false
        }
        #expect(stopped)
        #expect(connection.isClosed)
        #expect(connection.sentFrames.count == 1)
        #expect(dialer.attempts.count == 1)
        await router.stop()
    }
}
