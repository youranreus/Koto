import Foundation
import KotoProtocol
import Network
import Testing
@testable import KotoCore

/// Lightweight real `NWListener` WebSocket server for deterministic zero-Node topology tests.
private final class RealTestWebSocketServer: @unchecked Sendable {
    private let listener: NWListener
    private let queue: DispatchQueue
    private let lock = NSLock()
    private var activeConnections: [ObjectIdentifier: NWConnection] = [:]
    private var acceptConnections = true
    private let onFrame: @Sendable (KotoWireFrame, @escaping @Sendable (KotoWireFrame) -> Void) -> Void

    private(set) var port: UInt16 = 0

    init(
        label: String,
        onFrame: @escaping @Sendable (KotoWireFrame, @escaping @Sendable (KotoWireFrame) -> Void) -> Void
    ) async throws {
        self.queue = DispatchQueue(label: label)
        self.onFrame = onFrame

        let wsOptions = NWProtocolWebSocket.Options()
        wsOptions.autoReplyPing = true
        let parameters = NWParameters.tcp
        parameters.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)
        self.listener = try NWListener(using: parameters, on: .any)

        self.port = try await withCheckedThrowingContinuation { continuation in
            final class Once: @unchecked Sendable { var resumed = false }
            let once = Once()

            self.listener.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    if !once.resumed, let port = self.listener.port?.rawValue {
                        once.resumed = true
                        continuation.resume(returning: port)
                    }
                case .failed(let error):
                    if !once.resumed {
                        once.resumed = true
                        continuation.resume(throwing: error)
                    }
                default:
                    break
                }
            }

            self.listener.newConnectionHandler = { [weak self] conn in
                self?.handleNewConnection(conn)
            }
            self.listener.start(queue: self.queue)
        }
    }

    func setAcceptingConnections(_ accept: Bool) {
        lock.withLock { acceptConnections = accept }
    }

    func broadcast(_ frame: KotoWireFrame) {
        let conns = lock.withLock { Array(activeConnections.values) }
        for conn in conns {
            Self.send(frame, over: conn)
        }
    }

    func dropAllConnections() {
        let conns = lock.withLock { () -> [NWConnection] in
            let list = Array(activeConnections.values)
            activeConnections.removeAll()
            return list
        }
        for conn in conns {
            conn.cancel()
        }
    }

    func stop() {
        setAcceptingConnections(false)
        dropAllConnections()
        listener.cancel()
    }

    private func handleNewConnection(_ conn: NWConnection) {
        let allowed = lock.withLock { acceptConnections }
        if !allowed {
            conn.cancel()
            return
        }
        let id = ObjectIdentifier(conn)
        lock.withLock { activeConnections[id] = conn }

        conn.stateUpdateHandler = { [weak self] state in
            if case .cancelled = state {
                self?.lock.withLock { _ = self?.activeConnections.removeValue(forKey: id) }
            } else if case .failed = state {
                self?.lock.withLock { _ = self?.activeConnections.removeValue(forKey: id) }
            }
        }
        conn.start(queue: queue)

        @Sendable func receiveNext() {
            conn.receiveMessage { [weak self] data, _, _, error in
                guard let self else { return }
                if error != nil {
                    self.lock.withLock { _ = self.activeConnections.removeValue(forKey: id) }
                    return
                }
                if let data, !data.isEmpty,
                   let frame = try? JSONDecoder().decode(KotoWireFrame.self, from: data) {
                    self.onFrame(frame) { reply in
                        Self.send(reply, over: conn)
                    }
                }
                receiveNext()
            }
        }
        receiveNext()
    }

    private static func send(_ frame: KotoWireFrame, over conn: NWConnection) {
        guard let encoded = try? JSONEncoder().encode(frame) else { return }
        let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
        let ctx = NWConnection.ContentContext(identifier: "ws-text", metadata: [metadata])
        conn.send(content: encoded, contentContext: ctx, isComplete: true, completion: .idempotent)
    }
}

/// Thread-safe state backing the simulated Hub in the real dual-Machine + Hub topology test.
private final class TopologyHubBackend: @unchecked Sendable {
    struct StoredHubEvent: Sendable {
        let seq: Int
        let machineId: String?
        let frame: KotoEventFrame
    }

    private let lock = NSLock()
    let epochId = "hub-topo-ep-1"
    var hubSeq = 2
    var machineA: KotoMachineState
    var machineB: KotoMachineState
    var projectA: KotoProject
    var projectB: KotoProject
    var sessionA: KotoCodingSession
    var sessionB: KotoCodingSession
    var events: [StoredHubEvent] = []
    var activeSubscriberExcluded: Set<String> = []
    var recordedSubExcludes: [[String]] = []
    var recordedSubAfterSeqs: [Int] = []
    var recordedProxyTargets: [(machineId: String, method: String)] = []
    var transcriptQueriesForB: Int = 0
    var diffSummaryQueriesForB: Int = 0

    init() {
        self.machineA = TestFixtures.makeMachineState(machineId: "machine-a", name: "Local Mac", status: .online, epochId: "local-ep-1", machineSeq: 1)
        self.machineB = TestFixtures.makeMachineState(machineId: "machine-b", name: "Remote Linux", status: .online, epochId: "remote-ep-1", machineSeq: 1)
        self.projectA = TestFixtures.makeProject(projectId: "proj-a", machineId: "machine-a", name: "Koto-Mac")
        self.projectB = TestFixtures.makeProject(projectId: "proj-b", machineId: "machine-b", name: "Koto-Linux")
        self.sessionA = TestFixtures.makeSession(sessionId: "sess-a", projectId: "proj-a", machineId: "machine-a", title: "Local Feature")
        self.sessionB = TestFixtures.makeSession(sessionId: "sess-b", projectId: "proj-b", machineId: "machine-b", title: "Remote Feature")
    }

    func appendEvent(event: String, machineId: String?, payload: [String: KotoJSONValue]) -> (StoredHubEvent, Bool) {
        lock.withLock {
            hubSeq += 1
            let frame = KotoEventFrame(
                channel: "events",
                event: event,
                seq: hubSeq,
                epochId: epochId,
                timestamp: "2026-12-11T12:00:0\(min(hubSeq, 9))Z",
                payload: payload
            )
            let record = StoredHubEvent(seq: hubSeq, machineId: machineId, frame: frame)
            events.append(record)
            let shouldSendLive = machineId.map { !activeSubscriberExcluded.contains($0) } ?? true
            return (record, shouldSendLive)
        }
    }

    func setMachineBStatus(_ status: KotoMachineStatus) -> (StoredHubEvent, Bool) {
        let updated = lock.withLock { () -> KotoMachineState in
            machineB = TestFixtures.makeMachineState(
                machineId: "machine-b",
                name: "Remote Linux",
                status: status,
                epochId: "remote-ep-1",
                machineSeq: machineB.machineSeq + 1
            )
            return machineB
        }
        let payload = try! KotoJSONCodec.encodeToObject(KotoMachineStatusChangedPayload(machine: updated))
        let eventName = status == .offline ? "machine.disconnected" : "machine.connected"
        return appendEvent(event: eventName, machineId: "machine-b", payload: payload)
    }

    func updateSessionBTitle(_ title: String) -> (StoredHubEvent, Bool) {
        let updated = lock.withLock { () -> KotoCodingSession in
            sessionB = TestFixtures.makeSession(
                sessionId: "sess-b",
                projectId: "proj-b",
                machineId: "machine-b",
                title: title,
                sessionSeq: sessionB.sessionSeq + 1,
                lastActivityAt: "2026-12-11T12:05:00Z"
            )
            return sessionB
        }
        let payload = try! KotoJSONCodec.encodeToObject(KotoSessionUpdatedPayload(session: updated))
        return appendEvent(event: "session.updated", machineId: "machine-b", payload: payload)
    }

    func handleFrame(_ frame: KotoWireFrame, send: @escaping @Sendable (KotoWireFrame) -> Void) {
        switch frame {
        case .hello:
            send(.helloAck(KotoHelloAckFrame(
                protocolVersion: KotoProtocolMetadata.protocolVersion,
                role: .hub,
                capabilities: ["stream-mux", "hub-events", "exclude-machine-ids", "cross-machine-proxy", "mind-sessions", "kanban-board"],
                epochId: epochId
            )))

        case .sub(let sub):
            guard sub.channel == "events" else {
                send(.res(KotoResFrame(id: sub.id, ok: true, result: .object(["status": .string("subscribed")]))))
                return
            }
            let (ack, replayFrames) = lock.withLock { () -> (KotoHubSubscribeAckResult, [KotoEventFrame]) in
                let excludes = sub.excludeMachineIds ?? []
                recordedSubExcludes.append(excludes)
                activeSubscriberExcluded = Set(excludes)
                let afterSeq = sub.afterSeq ?? 0
                recordedSubAfterSeqs.append(afterSeq)

                if sub.epochId == epochId && afterSeq > 0 && afterSeq < hubSeq {
                    let replay = events
                        .filter { $0.seq > afterSeq }
                        .filter { ev in
                            if let mid = ev.machineId, activeSubscriberExcluded.contains(mid) {
                                return false
                            }
                            return true
                        }
                        .map(\.frame)
                    let ack = KotoHubSubscribeAckResult(
                        status: "subscribed",
                        mode: .incremental,
                        epochId: epochId,
                        hubSeq: hubSeq,
                        replayCount: replay.count,
                        excludedMachineIds: excludes.isEmpty ? nil : excludes
                    )
                    return (ack, replay)
                }

                let ack = KotoHubSubscribeAckResult(
                    status: "subscribed",
                    mode: .upToDate,
                    epochId: epochId,
                    hubSeq: hubSeq,
                    excludedMachineIds: excludes.isEmpty ? nil : excludes
                )
                return (ack, [])
            }
            send(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
            for evFrame in replayFrames {
                send(.event(evFrame))
            }

        case .req(let req):
            switch req.method {
            case "hub.directory.snapshot":
                let params = try? KotoJSONCodec.decode(KotoHubEventsSubscribeParams.self, from: req.params ?? [:])
                let excluded = Set(params?.excludeMachineIds ?? [])
                let snap = lock.withLock { () -> KotoHubDirectorySnapshot in
                    let machines = [machineA, machineB].filter { !excluded.contains($0.machineId) }
                    let projects = [projectA, projectB].filter { !excluded.contains($0.machineId) }
                    let sessions = [sessionA, sessionB].filter { !excluded.contains($0.machineId) }
                    return KotoHubDirectorySnapshot(
                        epochId: epochId,
                        hubSeq: hubSeq,
                        hub: KotoHubState(
                            hubId: "hub-topo",
                            status: .ok,
                            epochId: epochId,
                            hubSeq: hubSeq,
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            connectedMachineCount: machines.filter { $0.status == .online }.count,
                            connectedClientCount: 1,
                            startedAt: "2026-12-11T10:00:00Z"
                        ),
                        machines: machines,
                        projects: projects,
                        sessions: sessions,
                        excludedMachineIds: excluded.isEmpty ? nil : Array(excluded),
                        generatedAt: "2026-12-11T11:00:00Z"
                    )
                }
                send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))

            case "mind.session.list":
                let res = KotoMindSessionListResult(sessions: [], epochId: epochId, hubSeq: lock.withLock { hubSeq })
                send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

            case "kanban.board.get":
                let board = KotoKanbanBoardSnapshot(
                    boardId: "primary",
                    columns: [KotoKanbanBoardColumn(status: .todo, title: "Todo", taskCount: 0)],
                    tasks: [],
                    latestKanbanEventId: 0,
                    unreadCount: 0,
                    epochId: epochId,
                    hubSeq: lock.withLock { hubSeq },
                    updatedAt: "2026-12-11T11:00:00Z"
                )
                send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanBoardGetResult(board: board)))))

            case "hub.session.transcript":
                let res = lock.withLock { () -> KotoHubSessionTranscriptResult in
                    transcriptQueriesForB += 1
                    return KotoHubSessionTranscriptResult(
                        sessionId: "sess-b",
                        machineId: "machine-b",
                        entries: [
                            KotoHubTranscriptEntry(
                                sessionId: "sess-b",
                                machineId: "machine-b",
                                sessionSeq: 1,
                                epochId: "remote-ep-1",
                                event: "session.user_message",
                                turnId: "t-b-1",
                                role: "user",
                                text: "Build Linux binary",
                                payload: try! KotoJSONCodec.encodeToObject(
                                    KotoSessionUserMessagePayload(
                                        sessionId: "sess-b",
                                        turnId: "t-b-1",
                                        text: "Build Linux binary"
                                    )
                                ),
                                timestamp: "2026-12-11T11:01:00Z"
                            ),
                            KotoHubTranscriptEntry(
                                sessionId: "sess-b",
                                machineId: "machine-b",
                                sessionSeq: 2,
                                epochId: "remote-ep-1",
                                event: "session.assistant_message",
                                turnId: "t-b-1",
                                role: "assistant",
                                text: "Linux binary built cleanly.",
                                payload: try! KotoJSONCodec.encodeToObject(
                                    KotoSessionAssistantMessagePayload(
                                        sessionId: "sess-b",
                                        turnId: "t-b-1",
                                        text: "Linux binary built cleanly."
                                    )
                                ),
                                timestamp: "2026-12-11T11:02:00Z"
                            ),
                        ],
                        totalCount: 2,
                        hasMore: false,
                        nextAfterSeq: 2
                    )
                }
                send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

            case "hub.session.diff_summary":
                let res = lock.withLock { () -> KotoHubSessionDiffSummaryResult in
                    diffSummaryQueriesForB += 1
                    return KotoHubSessionDiffSummaryResult(
                        summary: KotoHubSessionDiffSummaryRecord(
                            sessionId: "sess-b",
                            machineId: "machine-b",
                            projectId: "proj-b",
                            diffHash: "sha-b-1",
                            branch: "feat/linux",
                            files: [],
                            totalAdditions: 42,
                            totalDeletions: 7,
                            updatedAt: "2026-12-11T11:02:00Z"
                        ),
                        machineStatus: machineB.status,
                        stale: machineB.status == .offline
                    )
                }
                send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

            case "hub.machine.proxy":
                guard let proxy = try? KotoJSONCodec.decode(KotoHubMachineProxyParams.self, from: req.params ?? [:]) else {
                    return
                }
                let isBOffline = lock.withLock { () -> Bool in
                    recordedProxyTargets.append((proxy.machineId, proxy.method))
                    return proxy.machineId == "machine-b" && machineB.status == .offline
                }
                if isBOffline {
                    send(.res(KotoResFrame(
                        id: req.id,
                        ok: false,
                        error: KotoError(
                            code: .machineDisconnected,
                            message: "Target machine \"machine-b\" is offline",
                            retryable: true,
                            details: ["machineId": .string("machine-b")]
                        )
                    )))
                    return
                }
                if proxy.method == "session.rename",
                   let renameParams = try? KotoJSONCodec.decode(KotoSessionRenameParams.self, from: proxy.params ?? [:]) {
                    let updated = lock.withLock { () -> KotoCodingSession in
                        sessionB = TestFixtures.makeSession(
                            sessionId: renameParams.sessionId,
                            projectId: "proj-b",
                            machineId: "machine-b",
                            title: renameParams.title
                        )
                        return sessionB
                    }
                    let res = KotoSessionRenameResult(session: updated, epochId: "remote-ep-1", machineSeq: 9, sessionSeq: 3)
                    send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                }

            default:
                break
            }
        default:
            break
        }
    }

    func snapshotStats() -> (
        excludes: [[String]],
        afterSeqs: [Int],
        proxyTargets: [(machineId: String, method: String)],
        transcriptQueries: Int,
        diffQueries: Int
    ) {
        lock.withLock {
            (
                excludes: recordedSubExcludes,
                afterSeqs: recordedSubAfterSeqs,
                proxyTargets: recordedProxyTargets,
                transcriptQueries: transcriptQueriesForB,
                diffQueries: diffSummaryQueriesForB
            )
        }
    }
}

@Suite("Dual Machine + Hub + KotoCore Topology Integration")
struct DualTopologyIntegrationTests {
    @Test @MainActor func endToEndDualRouteIsolationOfflineReadOnlyAndReconnectIncrementalCatchUp() async throws {
        // 1. Spin up real local Machine A loopback WebSocket server
        let localMachineState = TestFixtures.makeMachineState(
            machineId: "machine-a",
            name: "Local Mac",
            status: .online,
            epochId: "local-ep-1",
            machineSeq: 1
        )
        let localProject = TestFixtures.makeProject(projectId: "proj-a", machineId: "machine-a", name: "Koto-Mac")
        let localSession = TestFixtures.makeSession(sessionId: "sess-a", projectId: "proj-a", machineId: "machine-a", title: "Local Feature")

        let localServer = try await RealTestWebSocketServer(label: "koto.test.topo.machine-a") { frame, send in
            switch frame {
            case .hello:
                send(.helloAck(KotoHelloAckFrame(
                    protocolVersion: KotoProtocolMetadata.protocolVersion,
                    role: .machine,
                    capabilities: ["stream-mux", "local-loopback", "projects", "sessions"],
                    epochId: "local-ep-1"
                )))
            case .sub(let sub):
                let ack = KotoMachineSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "local-ep-1", machineSeq: 1)
                send(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
            case .req(let req):
                if req.method == "machine.directory.snapshot" {
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: "local-ep-1",
                        machineSeq: 1,
                        machine: localMachineState,
                        projects: [localProject],
                        sessions: [localSession],
                        worktrees: [],
                        generatedAt: "2026-12-11T11:00:00Z"
                    )
                    send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                } else if req.method == "session.rename",
                          let params = try? KotoJSONCodec.decode(KotoSessionRenameParams.self, from: req.params ?? [:]) {
                    let renamed = TestFixtures.makeSession(
                        sessionId: params.sessionId,
                        projectId: "proj-a",
                        machineId: "machine-a",
                        title: params.title
                    )
                    let res = KotoSessionRenameResult(session: renamed, epochId: "local-ep-1", machineSeq: 2, sessionSeq: 1)
                    send(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                }
            default:
                break
            }
        }
        defer { localServer.stop() }

        // 2. Spin up real Hub WebSocket server indexing Machine A (local) + Machine B (remote)
        let hubBackend = TopologyHubBackend()
        let hubServer = try await RealTestWebSocketServer(label: "koto.test.topo.hub") { frame, send in
            hubBackend.handleFrame(frame, send: send)
        }
        defer { hubServer.stop() }

        // 3. Configure real KotoCore stack (Discovery + Keychain mock + ConnectionRouter + HubConnectionRouter + DualConnectionRouter + KotoStore + GRDB)
        let localDiscovery = TestFixtures.makeDiscovery(
            machineId: "machine-a",
            port: Int(localServer.port),
            wsUrl: "ws://127.0.0.1:\(localServer.port)/ws",
            loopbackToken: "local-tok-a",
            epochId: "local-ep-1"
        )
        let discoveryReader = try MutableDiscoveryReader(discovery: localDiscovery)
        let localRouter = ConnectionRouter(
            discoveryReader: discoveryReader,
            dialer: URLSessionLoopbackDialer(),
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .seconds(10), maxDelay: .seconds(10), jitterRatio: 0)
            )
        )

        let credStore = InMemoryHubCredentialStore(
            initialCredential: HubCredential(
                hubId: "hub-topo",
                deviceId: "client-mac-topo",
                role: .client,
                credential: "hub-tok-1",
                hubUrl: "http://127.0.0.1:\(hubServer.port)",
                wsUrl: "ws://127.0.0.1:\(hubServer.port)/ws",
                epochId: "hub-topo-ep-1",
                enrolledAt: "2026-12-11T10:00:00Z"
            )
        )
        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: URLSessionHubWebSocketDialer(),
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(40), maxDelay: .milliseconds(80), jitterRatio: 0)
            )
        )
        let dualRouter = DualConnectionRouter(
            localRouter: localRouter,
            hubRouter: hubRouter,
            localDiscoveryReader: discoveryReader
        )
        let db = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(
            dualRouter: dualRouter,
            credentialStore: credStore,
            cache: db,
            ephemeralFlushInterval: .zero
        )

        store.start()
        defer { Task { await store.stop() } }

        // Wait for BOTH local loopback and Hub to connect and hydrate both machines
        #expect(await waitUntilMain(timeout: .seconds(5)) {
            store.isLocalMachineConnected
                && store.isHubConnected
                && store.machinesById["machine-a"] != nil
                && store.machinesById["machine-b"] != nil
        })

        // Verify Hub subscribe ALWAYS passed excludeMachineIds: ["machine-a"]!
        let stats1 = hubBackend.snapshotStats()
        #expect(stats1.excludes.contains(where: { $0 == ["machine-a"] }))

        // 4. Emit a Machine A event on BOTH local loopback AND Hub -> MUST be consumed ONLY via loopback with zero duplicates!
        let localProj2 = TestFixtures.makeProject(projectId: "proj-a-2", machineId: "machine-a", name: "Koto-Mac-Extra")
        let localEventFrame = KotoEventFrame(
            channel: "events",
            event: "project.registered",
            seq: 2,
            epochId: "local-ep-1",
            timestamp: "2026-12-11T11:03:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoProjectRegisteredPayload(project: localProj2))
        )
        localServer.broadcast(.event(localEventFrame))

        // Also record the same Machine A event on Hub; Hub filters it out due to excludeMachineIds: ["machine-a"]!
        let (hubShadowA, shouldSendA) = hubBackend.appendEvent(
            event: "project.registered",
            machineId: "machine-a",
            payload: try KotoJSONCodec.encodeToObject(KotoProjectRegisteredPayload(project: localProj2))
        )
        #expect(shouldSendA == false)
        _ = hubShadowA

        #expect(await waitUntilMain(timeout: .seconds(3)) {
            store.projectsById["proj-a-2"] != nil && store.lastMachineSeq == 2
        })
        #expect(store.lastHubSeq == 2) // Hub did NOT deliver duplicate Machine A event!

        // 5. Verify writes route cleanly: local Machine A -> loopback, remote Machine B -> Hub proxy
        let renamedA = try await store.renameSession(sessionId: "sess-a", title: "Local Renamed")
        #expect(renamedA.title == "Local Renamed")
        let renamedB = try await store.renameSession(sessionId: "sess-b", title: "Remote Renamed")
        #expect(renamedB.title == "Remote Renamed")

        // 6. Disconnect remote Machine B from Hub:
        //    - machinesById["machine-b"].status transitions to .offline
        //    - Historical transcript & diff summary remain readable via Hub read-only index!
        //    - Writes targeting Machine B immediately fail with machine_disconnected!
        let (discEv, sendDisc) = hubBackend.setMachineBStatus(.offline)
        #expect(sendDisc == true)
        hubServer.broadcast(.event(discEv.frame))

        #expect(await waitUntilMain(timeout: .seconds(3)) {
            store.machinesById["machine-b"]?.status == KotoMachineStatus.offline
        })

        // History remains readable via openSession -> Hub indexed transcript & diff summary!
        try await store.openSession("sess-b")
        #expect(store.sessionDetailsById["sess-b"]?.transcript.count == 2)
        let diffRes = try await store.fetchRemoteSessionDiffSummary(sessionId: "sess-b")
        #expect(diffRes.summary?.totalAdditions == 42)
        #expect(diffRes.stale == true)

        // Writes targeting offline remote Machine B immediately fail with machine_disconnected!
        do {
            _ = try await store.renameSession(sessionId: "sess-b", title: "Should Fail Offline")
            Issue.record("Expected renameSession on offline remote Machine B to fail with machine_disconnected")
        } catch let error as KotoCoreError {
            #expect(error.kotoError?.code == .machineDisconnected)
        }

        // 7. Disconnect Client's Hub WSS while remote Machine B reconnects and updates session title on Hub,
        //    then reconnect Client's Hub WSS -> MUST perform incremental hubSeq catch-up and converge!
        hubServer.dropAllConnections()
        #expect(await waitUntilMain(timeout: .seconds(3)) { !store.isHubConnected })

        // While Hub is disconnected, Machine B comes back online and updates sess-b on Hub!
        _ = hubBackend.setMachineBStatus(.online)
        _ = hubBackend.updateSessionBTitle("Converged After Catch-Up")

        // Client HubConnectionRouter auto-reconnects and catches up incrementally from lastHubSeq!
        #expect(await waitUntilMain(timeout: .seconds(5)) {
            store.isHubConnected
                && store.machinesById["machine-b"]?.status == KotoMachineStatus.online
                && store.sessionsById["sess-b"]?.title == "Converged After Catch-Up"
        })

        let statsAfterCatchUp = hubBackend.snapshotStats()
        #expect(statsAfterCatchUp.afterSeqs.contains(where: { $0 >= 4 }))
        #expect(statsAfterCatchUp.transcriptQueries >= 1)
        #expect(statsAfterCatchUp.diffQueries >= 1)

        // 8. Drop local Machine A loopback while Hub stays CONNECTED:
        //    - Operations targeting local Machine A fail with .readOnlyDisconnected and NEVER touch Hub!
        localServer.setAcceptingConnections(false)
        localServer.dropAllConnections()
        #expect(await waitUntilMain(timeout: .seconds(3)) { !store.isLocalMachineConnected })
        #expect(store.isHubConnected)

        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            _ = try await store.renameSession(sessionId: "sess-a", title: "Must Never Route Via Hub")
        }

        // Verify ZERO Hub proxy calls ever targeted machine-a across the entire topology run!
        let finalStats = hubBackend.snapshotStats()
        let targetedMachineA = finalStats.proxyTargets.contains { $0.machineId == "machine-a" }
        let targetedMachineBRename = finalStats.proxyTargets.contains { target in
            target.machineId == "machine-b" && target.method == "session.rename"
        }
        #expect(targetedMachineA == false)
        #expect(targetedMachineBRename)

        await store.stop()
    }

    @Test @MainActor func coldStartEmptyCacheLocalLoopbackOfflineStillExcludesLocalMachineIdAndBlocksLocalWrites() async throws {
        // Hub server is online and knows BOTH machine-a (local) and machine-b (remote)
        let hubBackend = TopologyHubBackend()
        let hubServer = try await RealTestWebSocketServer(label: "koto.test.topo.coldstart.hub") { frame, send in
            hubBackend.handleFrame(frame, send: send)
        }
        defer { hubServer.stop() }

        // Local loopback daemon is OFFLINE (dialer always fails), but daemon.json on disk exposes machineId = "machine-a"
        let localDiscovery = TestFixtures.makeDiscovery(
            machineId: "machine-a",
            port: 59991,
            wsUrl: "ws://127.0.0.1:59991/ws",
            loopbackToken: "local-tok-offline",
            epochId: "local-ep-offline"
        )
        let discoveryReader = try MutableDiscoveryReader(discovery: localDiscovery)
        let failingLocalDialer = MockLoopbackDialer { _, _, _ in
            throw KotoCoreError.transportClosed("Local machine loopback is down")
        }
        let localRouter = ConnectionRouter(
            discoveryReader: discoveryReader,
            dialer: failingLocalDialer,
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .seconds(10), maxDelay: .seconds(10), jitterRatio: 0)
            )
        )

        let credStore = InMemoryHubCredentialStore(
            initialCredential: HubCredential(
                hubId: "hub-topo",
                deviceId: "client-mac-cold",
                role: .client,
                credential: "hub-tok-cold",
                hubUrl: "http://127.0.0.1:\(hubServer.port)",
                wsUrl: "ws://127.0.0.1:\(hubServer.port)/ws",
                epochId: "hub-topo-ep-1",
                enrolledAt: "2026-12-11T10:00:00Z"
            )
        )
        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: URLSessionHubWebSocketDialer()
        )

        // Brand-new EMPTY GRDB cache, passing router + hubRouter directly (without pre-built DualConnectionRouter)
        let emptyDB = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(
            router: localRouter,
            hubRouter: hubRouter,
            credentialStore: credStore,
            cache: emptyDB,
            ephemeralFlushInterval: .zero
        )

        // Before connecting, both links are down -> global isReadOnly == true
        #expect(store.isReadOnly == true)
        #expect(store.isLocalMachineReadOnly == true)
        #expect(store.localMachineId == "machine-a")

        store.start()
        defer { Task { await store.stop() } }

        // Wait for Hub to connect and hydrate remote Machine B while local Machine A stays offline
        #expect(await waitUntilMain(timeout: .seconds(5)) {
            store.isHubConnected && store.machinesById["machine-b"] != nil
        })

        #expect(store.isLocalMachineConnected == false)
        #expect(store.isHubConnected == true)
        // Hub is connected -> Client as a whole is NOT read-only, while local Machine IS read-only!
        #expect(store.isReadOnly == false)
        #expect(store.isLocalMachineReadOnly == true)
        #expect(store.isMachineReadOnly("machine-a") == true)
        #expect(store.isMachineReadOnly("machine-b") == false)

        // Hub subscribe MUST have excluded "machine-a" even on cold start with empty cache and loopback down!
        let stats = hubBackend.snapshotStats()
        #expect(stats.excludes.contains(where: { $0 == ["machine-a"] }))
        #expect(store.machinesById["machine-a"] == nil)

        // Operations targeting local "machine-a" MUST strictly throw .readOnlyDisconnected and NEVER route to .hubProxy!
        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            _ = try await store.registerProject(rootPath: "/Users/dev/Local", name: "Local", machineId: "machine-a")
        }
        let statsAfterLocalAttempt = hubBackend.snapshotStats()
        let attemptedMachineAProxy = statsAfterLocalAttempt.proxyTargets.contains { $0.machineId == "machine-a" }
        #expect(attemptedMachineAProxy == false)

        // Meanwhile remote Machine B over Hub works cleanly!
        let renamedB = try await store.renameSession(sessionId: "sess-b", title: "Remote Works Cold Start")
        #expect(renamedB.title == "Remote Works Cold Start")
        let coldStartStats = hubBackend.snapshotStats()
        let coldStartRenamedB = coldStartStats.proxyTargets.contains { target in
            target.machineId == "machine-b" && target.method == "session.rename"
        }
        #expect(coldStartRenamedB)

        await store.stop()
    }
}
