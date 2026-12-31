import Foundation
import KotoProtocol
import Network
import os
import Testing
@testable import KotoCore

@Suite("HubConnectionRouter & DualConnectionRouter")
struct DualConnectionRouterTests {
    private func makeHubCredential(
        hubId: String = "hub-1",
        deviceId: String = "client-mac-1",
        credential: String = "hub-secret-token",
        hubUrl: String = "https://hub.example.com",
        wsUrl: String = "wss://hub.example.com/ws",
        epochId: String = "hub-epoch-1"
    ) -> HubCredential {
        HubCredential(
            hubId: hubId,
            deviceId: deviceId,
            role: .client,
            credential: credential,
            hubUrl: hubUrl,
            wsUrl: wsUrl,
            epochId: epochId,
            enrolledAt: "2026-12-11T10:00:00Z"
        )
    }

    @Test func hubDialerEnforcesWssForRemoteHostsAndAllowsLoopbackWS() async throws {
        let dialer = URLSessionHubWebSocketDialer()

        await #expect(throws: KotoCoreError.self) {
            _ = try await dialer.dial(
                url: URL(string: "ws://hub.example.com/ws")!,
                headers: ["Authorization": "Bearer tok"]
            )
        }

        await #expect(throws: KotoCoreError.self) {
            _ = try await dialer.dial(
                url: URL(string: "https://hub.example.com/ws")!,
                headers: ["Authorization": "Bearer tok"]
            )
        }
    }

    @Test func hubRouterStopsReconnectingPermanentlyOnProtocolMajorVersionMismatch() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let dialer = MockLoopbackDialer { _, headers, _ in
            #expect(headers["Authorization"] == "Bearer hub-secret-token")
            return MockLoopbackConnection { frame, conn in
                if case .hello(let hello) = frame {
                    #expect(hello.role == .client)
                    #expect(hello.deviceId == "client-mac-1")
                    let ack = KotoHelloAckFrame(
                        protocolVersion: 99,
                        role: .hub,
                        capabilities: [],
                        epochId: "hub-epoch-99",
                        error: KotoError(
                            code: .protocolIncompatible,
                            message: "Hub requires protocol v99",
                            retryable: false
                        )
                    )
                    conn.pushServerFrame(.helloAck(ack))
                }
            }
        }

        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: dialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )

        await hubRouter.start()
        defer { Task { await hubRouter.stop() } }

        let incompatible = await waitUntil {
            if case .incompatible = await hubRouter.state { return true }
            return false
        }
        #expect(incompatible)

        try await Task.sleep(for: .milliseconds(80))
        #expect(dialer.attempts.count == 1)

        if case .incompatible(let err) = await hubRouter.state {
            #expect(err.code == .protocolIncompatible)
            #expect(err.retryable == false)
        } else {
            Issue.record("Expected terminal Hub .incompatible state")
        }

        await hubRouter.stop()
    }

    @Test func hubRouterDetectsVersionMismatchEvenWithoutAckErrorAndStops() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                if case .hello = frame {
                    let ack = KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion + 1,
                        role: .hub,
                        capabilities: ["stream-mux"],
                        epochId: "hub-epoch-2"
                    )
                    conn.pushServerFrame(.helloAck(ack))
                }
            }
        }

        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: dialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )

        await hubRouter.start()
        defer { Task { await hubRouter.stop() } }

        #expect(await waitUntil {
            if case .incompatible = await hubRouter.state { return true }
            return false
        })

        try await Task.sleep(for: .milliseconds(60))
        #expect(dialer.attempts.count == 1)
        await hubRouter.stop()
    }

    @Test func dualRouterForcesExcludeLocalMachineIdOnHubSubscribeAndNeverFallsBackLocalToHub() async throws {
        let localDiscovery = TestFixtures.makeDiscovery(machineId: "machine-local", port: 51001, epochId: "local-epoch-1")
        let discoveryReader = try MutableDiscoveryReader(discovery: localDiscovery)

        final class CapturedFrames: @unchecked Sendable {
            private let lock = NSLock()
            var localConn: MockLoopbackConnection?
            var hubSubFrames: [KotoSubFrame] = []
            var hubReqFrames: [KotoReqFrame] = []

            func recordHubSub(_ sub: KotoSubFrame) {
                lock.withLock { hubSubFrames.append(sub) }
            }

            func recordHubReq(_ req: KotoReqFrame) {
                lock.withLock { hubReqFrames.append(req) }
            }

            func setLocalConn(_ conn: MockLoopbackConnection) {
                lock.withLock { localConn = conn }
            }

            func disconnectLocal() {
                lock.withLock { localConn }?.simulateDisconnect()
            }
        }
        let captured = CapturedFrames()

        let localDialer = MockLoopbackDialer { _, _, attempt in
            if attempt > 1 {
                throw KotoCoreError.transportClosed("Local machine offline")
            }
            let conn = MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .machine,
                        capabilities: ["stream-mux", "local-loopback"],
                        epochId: "local-epoch-1"
                    )))
                case .req(let req):
                    if req.method == "machine.status" {
                        let res = KotoMachineStatusResult(machine: TestFixtures.makeMachineState(machineId: "machine-local"))
                        c.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: true,
                            result: try! KotoJSONCodec.encodeToValue(res)
                        )))
                    }
                default:
                    break
                }
            }
            captured.setLocalConn(conn)
            return conn
        }

        let hubCredStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "exclude-machine-ids", "cross-machine-proxy"],
                        epochId: "hub-epoch-1"
                    )))
                case .sub(let sub):
                    captured.recordHubSub(sub)
                    let ack = KotoHubSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "hub-epoch-1",
                        hubSeq: 10,
                        excludedMachineIds: sub.excludeMachineIds
                    )
                    c.pushServerFrame(.res(KotoResFrame(
                        id: sub.id,
                        ok: true,
                        result: try! KotoJSONCodec.encodeToValue(ack)
                    )))
                case .req(let req):
                    captured.recordHubReq(req)
                    if req.method == "hub.machine.proxy" {
                        let proxyParams = try! KotoJSONCodec.decode(KotoHubMachineProxyParams.self, from: req.params ?? [:])
                        let res = KotoMachineStatusResult(
                            machine: TestFixtures.makeMachineState(machineId: proxyParams.machineId, name: "Remote Linux")
                        )
                        c.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: true,
                            result: try! KotoJSONCodec.encodeToValue(res)
                        )))
                    }
                default:
                    break
                }
            }
        }

        let localRouter = ConnectionRouter(
            discoveryReader: discoveryReader,
            dialer: localDialer,
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .seconds(10), maxDelay: .seconds(10), jitterRatio: 0)
            )
        )
        let hubRouter = HubConnectionRouter(
            credentialStore: hubCredStore,
            dialer: hubDialer
        )
        let dualRouter = DualConnectionRouter(
            localRouter: localRouter,
            hubRouter: hubRouter,
            localDiscoveryReader: discoveryReader
        )

        await dualRouter.start()
        defer { Task { await dualRouter.stop() } }

        #expect(await waitUntil {
            let localConnected = await localRouter.state.isConnected
            let hubConnected = await hubRouter.state.isConnected
            return localConnected && hubConnected
        })

        // 1. Hub subscribe MUST pass excludeMachineIds: ["machine-local"]
        let subOutcome = try await dualRouter.subscribeHubEvents(afterSeq: 0, epochId: nil)
        guard case .subscribed(let ack) = subOutcome else {
            Issue.record("Expected subscribed outcome")
            return
        }
        #expect(ack.excludedMachineIds == ["machine-local"])
        #expect(captured.hubSubFrames.last?.excludeMachineIds == ["machine-local"])

        // 2. Local RPC routes over local loopback; remote RPC routes via Hub proxy
        let localStatus: KotoMachineStatusResult = try await dualRouter.sendMachineRequest(
            targetMachineId: "machine-local",
            method: "machine.status"
        )
        #expect(localStatus.machine.machineId == "machine-local")
        #expect(captured.hubReqFrames.isEmpty)

        let remoteStatus: KotoMachineStatusResult = try await dualRouter.sendMachineRequest(
            targetMachineId: "machine-remote",
            method: "machine.status"
        )
        #expect(remoteStatus.machine.machineId == "machine-remote")
        #expect(captured.hubReqFrames.count == 1)
        #expect(captured.hubReqFrames.first?.method == "hub.machine.proxy")

        // 3. Drop local loopback while Hub remains CONNECTED -> local target MUST fail readOnlyDisconnected and NEVER touch Hub!
        captured.disconnectLocal()
        #expect(await waitUntil { await !localRouter.state.isConnected })
        #expect(await hubRouter.state.isConnected)

        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            let _: KotoMachineStatusResult = try await dualRouter.sendMachineRequest(
                targetMachineId: "machine-local",
                method: "machine.status"
            )
        }
        // Hub must NOT have received any proxied request for machine-local!
        #expect(captured.hubReqFrames.count == 1)

        // Meanwhile remote Machine over Hub STILL works!
        let remoteStatus2: KotoMachineStatusResult = try await dualRouter.sendMachineRequest(
            targetMachineId: "machine-remote",
            method: "machine.status"
        )
        #expect(remoteStatus2.machine.machineId == "machine-remote")
        #expect(captured.hubReqFrames.count == 2)

        await dualRouter.stop()
    }

    @Test func hubRouterTreatsInvalidHubEndpointAsTerminalAndStopsReconnecting() async throws {
        let credStore = InMemoryHubCredentialStore(
            initialCredential: makeHubCredential(
                hubUrl: "https://hub.example.com",
                wsUrl: "ws://hub.example.com/ws"
            )
        )
        let dialer = MockLoopbackDialer { url, _, _ in
            try URLSessionHubWebSocketDialer.validateHubWSURL(url)
            return MockLoopbackConnection()
        }

        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: dialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )

        await hubRouter.start()
        defer { Task { await hubRouter.stop() } }

        let stoppedDisconnected = await waitUntil {
            await hubRouter.state == .disconnected && dialer.attempts.count == 1
        }
        #expect(stoppedDisconnected)

        // Ensure it stopped permanently instead of retrying indefinitely
        try await Task.sleep(for: .milliseconds(80))
        #expect(dialer.attempts.count == 1)
        #expect(await hubRouter.state == .disconnected)
        await hubRouter.stop()
    }

    @Test func hubRouterMapsHTTP401And403WebSocketUpgradeRejectionToUnauthorizedAndStops() async throws {
        final class HTTPStatusRejectingTCPServer: @unchecked Sendable {
            private let listener: NWListener
            private let queue: DispatchQueue
            private let lock = NSLock()
            private let statusLine: String
            private var _connectionCount: Int = 0
            private(set) var port: UInt16 = 0

            var connectionCount: Int {
                lock.withLock { _connectionCount }
            }

            init(label: String, statusLine: String) async throws {
                self.queue = DispatchQueue(label: label)
                self.statusLine = statusLine
                self.listener = try NWListener(using: .tcp, on: .any)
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
                        case .failed(let err):
                            if !once.resumed {
                                once.resumed = true
                                continuation.resume(throwing: err)
                            }
                        default:
                            break
                        }
                    }
                    self.listener.newConnectionHandler = { [weak self] conn in
                        self?.handle(conn)
                    }
                    self.listener.start(queue: self.queue)
                }
            }

            private func handle(_ conn: NWConnection) {
                lock.withLock { _connectionCount += 1 }
                conn.start(queue: queue)
                conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [statusLine] _, _, _, _ in
                    let response = Data("\(statusLine)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
                    conn.send(content: response, completion: .contentProcessed { _ in
                        conn.cancel()
                    })
                }
            }

            func stop() {
                listener.cancel()
            }
        }

        for (statusLine, expectedCode) in [
            ("HTTP/1.1 401 Unauthorized", KotoErrorCode.unauthorized),
            ("HTTP/1.1 403 Forbidden", KotoErrorCode.forbidden),
        ] {
            let server = try await HTTPStatusRejectingTCPServer(
                label: "koto.test.http-reject.\(expectedCode)",
                statusLine: statusLine
            )
            defer { server.stop() }

            let credStore = InMemoryHubCredentialStore(
                initialCredential: makeHubCredential(
                    hubUrl: "http://127.0.0.1:\(server.port)",
                    wsUrl: "ws://127.0.0.1:\(server.port)/ws"
                )
            )
            let hubRouter = HubConnectionRouter(
                credentialStore: credStore,
                dialer: URLSessionHubWebSocketDialer(),
                configuration: HubConnectionRouterConfiguration(
                    backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(15), maxDelay: .milliseconds(30), jitterRatio: 0)
                )
            )

            await hubRouter.start()
            defer { Task { await hubRouter.stop() } }

            let becameUnauthorized = await waitUntil(timeout: .seconds(3)) {
                if case .unauthorized = await hubRouter.state { return true }
                return false
            }
            #expect(becameUnauthorized)

            if case .unauthorized(let err) = await hubRouter.state {
                #expect(err.code == expectedCode)
                #expect(err.retryable == false)
            } else {
                Issue.record("Expected .unauthorized state for \(statusLine)")
            }

            // Must stop reconnecting permanently
            try await Task.sleep(for: .milliseconds(100))
            #expect(server.connectionCount == 1)
            await hubRouter.stop()
        }
    }

    @Test func hubRouterCancelsInFlightRPCImmediatelyAndGuardsGenerationAcrossRapidRestart() async throws {
        final class SlowClosingConnection: LoopbackWebSocketConnection, @unchecked Sendable {
            let incomingMessages: AsyncThrowingStream<LoopbackTransportMessage, Error>
            private let continuation: AsyncThrowingStream<LoopbackTransportMessage, Error>.Continuation
            private let lock = NSLock()
            private var _closeCodes: [(Int, String?)] = []
            private let onFrame: @Sendable (KotoWireFrame, SlowClosingConnection) -> Void
            private let closeDelay: Duration

            var closeCodes: [(Int, String?)] {
                lock.withLock { _closeCodes }
            }

            init(
                closeDelay: Duration = .zero,
                onFrame: @escaping @Sendable (KotoWireFrame, SlowClosingConnection) -> Void
            ) {
                self.closeDelay = closeDelay
                self.onFrame = onFrame
                var captured: AsyncThrowingStream<LoopbackTransportMessage, Error>.Continuation?
                self.incomingMessages = AsyncThrowingStream { cont in
                    captured = cont
                }
                self.continuation = captured!
            }

            func send(_ message: LoopbackTransportMessage) async throws {
                if case .text(let text) = message, let data = text.data(using: .utf8) {
                    let frame = try JSONDecoder().decode(KotoWireFrame.self, from: data)
                    onFrame(frame, self)
                }
            }

            func sendPing() async throws {}

            func close(code: Int, reason: String?) async {
                lock.withLock { _closeCodes.append((code, reason)) }
                if closeDelay > .zero {
                    try? await Task.sleep(for: closeDelay)
                }
                continuation.finish()
            }

            func pushServerFrame(_ frame: KotoWireFrame) {
                guard let data = try? JSONEncoder().encode(frame),
                      let text = String(data: data, encoding: .utf8) else {
                    return
                }
                continuation.yield(.text(text))
            }
        }

        final class ConnBox: @unchecked Sendable {
            private let lock = NSLock()
            var connections: [SlowClosingConnection] = []
            func append(_ c: SlowClosingConnection) { lock.withLock { connections.append(c) } }
            func all() -> [SlowClosingConnection] { lock.withLock { connections } }
        }
        let connBox = ConnBox()

        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let dialer = MockLoopbackDialer { _, _, attempt in
            // Not used via MockLoopbackConnection; we wrap with a custom dialer below
            MockLoopbackConnection()
        }
        _ = dialer

        final class CustomSlowDialer: LoopbackWebSocketDialer, @unchecked Sendable {
            private let lock = NSLock()
            private var attempt = 0
            private let connBox: ConnBox

            init(connBox: ConnBox) {
                self.connBox = connBox
            }

            func dial(url: URL, headers: [String: String]) async throws -> any LoopbackWebSocketConnection {
                let currentAttempt = lock.withLock { () -> Int in
                    attempt += 1
                    return attempt
                }
                let conn = SlowClosingConnection(closeDelay: currentAttempt == 1 ? .milliseconds(40) : .zero) { frame, c in
                    switch frame {
                    case .hello:
                        c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .hub,
                            capabilities: ["stream-mux"],
                            epochId: "hub-ep-\(currentAttempt)",
                            heartbeatIntervalMs: 5000
                        )))
                    case .req(let req):
                        if req.method == "hub.status" && currentAttempt == 1 {
                            // Deliberately never respond on attempt 1 to test caller cancellation
                            return
                        }
                        if req.method == "hub.status" {
                            let status = KotoHubStatusResult(
                                hub: KotoHubState(
                                    hubId: "hub-1",
                                    status: .ok,
                                    epochId: "hub-ep-\(currentAttempt)",
                                    hubSeq: 5,
                                    protocolVersion: KotoProtocolMetadata.protocolVersion,
                                    connectedMachineCount: 1,
                                    connectedClientCount: 1,
                                    startedAt: "2026-12-11T10:00:00Z"
                                )
                            )
                            c.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: true,
                                result: try! KotoJSONCodec.encodeToValue(status)
                            )))
                        }
                    default:
                        break
                    }
                }
                connBox.append(conn)
                return conn
            }
        }

        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: CustomSlowDialer(connBox: connBox),
            configuration: HubConnectionRouterConfiguration(
                defaultRPCTimeout: .seconds(60)
            )
        )

        await hubRouter.start()
        defer { Task { await hubRouter.stop() } }

        #expect(await waitUntil { await hubRouter.state.isConnected })

        // 1. Cancel an in-flight RPC whose timeout is 60s -> MUST resume immediately with CancellationError!
        let clock = ContinuousClock()
        let startInstant = clock.now
        let rpcTask = Task {
            try await hubRouter.fetchHubStatus()
        }
        try await Task.sleep(for: .milliseconds(25))
        rpcTask.cancel()
        do {
            _ = try await rpcTask.value
            Issue.record("Expected cancelled RPC to throw CancellationError")
        } catch is CancellationError {
            // Expected!
        } catch {
            Issue.record("Expected CancellationError, got \(error)")
        }
        let elapsed = startInstant.duration(to: clock.now)
        #expect(elapsed < .seconds(1))

        // 2. Restart while gen-1 closes slowly & heartbeat cancels -> gen-2 MUST connect cleanly without clobbering
        await hubRouter.restart()
        #expect(await waitUntil {
            await hubRouter.state.connectedInfo?.epochId == "hub-ep-2"
        })

        // Verify gen-1 was closed cleanly (client_stopped), NEVER by cancelled heartbeat (heartbeat_timeout)!
        let firstConnCloseReasons = connBox.all().first?.closeCodes.compactMap(\.1) ?? []
        #expect(!firstConnCloseReasons.contains("heartbeat_timeout"))

        // Verify gen-2 stays connected and serves RPCs cleanly after gen-1 finishes unwinding
        try await Task.sleep(for: .milliseconds(60))
        #expect(await hubRouter.state.isConnected)
        let status = try await hubRouter.fetchHubStatus()
        #expect(status.hub.epochId == "hub-ep-2")

        await hubRouter.stop()
    }
}

extension DualConnectionRouterTests {
    @Test func hubMeasuresOnlyAuthenticatedPongs() async throws {
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                if case .hello(let hello) = frame {
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: hello.protocolVersion, role: .hub, capabilities: [],
                        epochId: "hub", heartbeatIntervalMs: 20)))
                }
            }
        }
        let router = HubConnectionRouter(
            credentialStore: InMemoryHubCredentialStore(initialCredential: makeHubCredential(deviceId: UUID().uuidString)),
            dialer: dialer)
        await router.start()
        let measured = await waitUntil { await router.diagnostics().samples.count >= 2 }
        #expect(measured)
        await router.stop()
        let snapshot = await router.diagnostics()
        #expect(snapshot.reconnects1h == 0)
        #expect(snapshot.disconnects24h == 0)
        #expect(snapshot.peakMs != nil)
    }
}

extension DualConnectionRouterTests {
    @Test func hubExitsStalledPingAndCountsOneRecovery() async throws {
        let dialer = MockLoopbackDialer { _, _, attempt in
            let connection = MockLoopbackConnection { frame, conn in
                if case .hello(let hello) = frame {
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: hello.protocolVersion, role: .hub, capabilities: [],
                        epochId: "hub", heartbeatIntervalMs: 20)))
                }
            }
            if attempt <= 1 { connection.pingDelay = .seconds(10) }
            return connection
        }
        let router = HubConnectionRouter(
            credentialStore: InMemoryHubCredentialStore(initialCredential: makeHubCredential(deviceId: UUID().uuidString)),
            dialer: dialer)
        await router.start()
        let measured = await waitUntil { await router.diagnostics().reconnects1h == 1 }
        #expect(measured)
        await router.stop()
        let snapshot = await router.diagnostics()
        #expect(snapshot.reconnects1h == 1)
        #expect(snapshot.disconnects24h == 1)
        #expect(snapshot.events.contains { $0.reason == .heartbeat_timeout })
    }
}

extension DualConnectionRouterTests {
    @Test func proxyTimingBelongsOnlyToItsTarget() async throws {
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello(let hello):
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: hello.protocolVersion, role: .hub, capabilities: [], epochId: "hub")))
                case .req(let request):
                    conn.pushServerFrame(.res(KotoResFrame(id: request.id, ok: true,
                        hubMs: 23, machineMs: 13, targetMachineId: "remote", result: .bool(true))))
                default: break
                }
            }
        }
        let router = HubConnectionRouter(
            credentialStore: InMemoryHubCredentialStore(initialCredential: makeHubCredential()), dialer: dialer)
        await router.start()
        defer { Task { await router.stop() } }
        let ready = await waitUntil { await router.state.isConnected }
        #expect(ready)
        let _: Bool = try await router.proxyMachineRequest(machineId: "remote", method: "session.snapshot", params: ["sessionId":"s"])
        let timing = await router.requestTiming(for: "remote")
        #expect(timing?.hubMs == 23)
        #expect(timing?.machineMs == 13)
        #expect(await router.requestTiming(for: "other") == nil)
    }

    @Test func hubHeartbeatSkipsPingsWhileInboundFramesArrive() async throws {
        let connectionBox = OSAllocatedUnfairLock<MockLoopbackConnection?>(initialState: nil)
        let dialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, conn in
                if case .hello(let hello) = frame {
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: hello.protocolVersion, role: .hub, capabilities: [],
                        epochId: "hub", heartbeatIntervalMs: 50)))
                }
            }
            connectionBox.withLock { $0 = conn }
            return conn
        }
        let router = HubConnectionRouter(
            credentialStore: InMemoryHubCredentialStore(initialCredential: makeHubCredential(deviceId: UUID().uuidString)),
            dialer: dialer)
        await router.start()
        defer { Task { await router.stop() } }
        let connected = await waitUntil { await router.state.isConnected }
        try #require(connected)
        let connection = try #require(connectionBox.withLock { $0 })

        // Keep sending inbound events every 15ms (well within 50ms interval): must not send any pings.
        for seq in 1...10 {
            try await Task.sleep(for: .milliseconds(15))
            connection.pushServerFrame(.event(KotoEventFrame(
                channel: "events",
                event: "hub.status_changed",
                seq: seq,
                epochId: "hub",
                timestamp: "2026-12-31T00:00:00Z",
                payload: [:]
            )))
        }

        #expect(connection.pingCount == 0)
        #expect(await router.diagnostics().samples.isEmpty)
        #expect(await router.diagnostics().reconnects1h == 0)

        // Once traffic goes idle, heartbeat probe activates.
        let probed = await waitUntil { connection.pingCount >= 1 }
        #expect(probed)
    }

    @Test func hubHeartbeatResetsSilenceCountOnInboundFrameDuringStalledPing() async throws {
        let firstConnectionBox = OSAllocatedUnfairLock<MockLoopbackConnection?>(initialState: nil)
        let dialer = MockLoopbackDialer { _, _, attempt in
            let conn = MockLoopbackConnection { frame, conn in
                if case .hello(let hello) = frame {
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: hello.protocolVersion, role: .hub, capabilities: [],
                        epochId: "hub", heartbeatIntervalMs: 30)))
                }
            }
            if attempt <= 1 {
                conn.pingDelay = .seconds(10)
                firstConnectionBox.withLock { $0 = conn }
            }
            return conn
        }
        let router = HubConnectionRouter(
            credentialStore: InMemoryHubCredentialStore(initialCredential: makeHubCredential(deviceId: UUID().uuidString)),
            dialer: dialer)
        await router.start()
        defer { Task { await router.stop() } }
        let connected = await waitUntil { await router.state.isConnected }
        try #require(connected)
        let firstConnection = try #require(firstConnectionBox.withLock { $0 })

        // Wait for idle probe to start and stall inside sendPing().
        let pingStarted = await waitUntil { firstConnection.pingCount >= 1 }
        try #require(pingStarted)

        // Keep pushing inbound frames faster than the 30ms period for ~160ms (> 3 * 30ms):
        // silence count must keep resetting so the connection stays open.
        for seq in 1...10 {
            try await Task.sleep(for: .milliseconds(15))
            firstConnection.pushServerFrame(.event(KotoEventFrame(
                channel: "events",
                event: "hub.status_changed",
                seq: seq,
                epochId: "hub",
                timestamp: "2026-12-31T00:00:00Z",
                payload: [:]
            )))
        }

        #expect(!firstConnection.isClosed)
        #expect(await router.diagnostics().reconnects1h == 0)

        // Once inbound frames stop completely, watchdog closes after 3 silent periods.
        let recovered = await waitUntil { await router.diagnostics().reconnects1h == 1 }
        #expect(recovered)
        let snapshot = await router.diagnostics()
        #expect(snapshot.events.contains { $0.reason == .heartbeat_timeout })
    }

    @Test func hubHeartbeatFallsBackToDefaultIntervalWhenHelloAckOmitsIt() async throws {
        #expect(HubConnectionRouterConfiguration().defaultHeartbeatIntervalMs == 15_000)

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                if case .hello(let hello) = frame {
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: hello.protocolVersion, role: .hub, capabilities: [],
                        epochId: "hub", heartbeatIntervalMs: nil)))
                }
            }
        }
        let router = HubConnectionRouter(
            credentialStore: InMemoryHubCredentialStore(initialCredential: makeHubCredential(deviceId: UUID().uuidString)),
            dialer: dialer,
            configuration: HubConnectionRouterConfiguration(defaultHeartbeatIntervalMs: 20))
        await router.start()
        defer { Task { await router.stop() } }
        let measured = await waitUntil { await router.diagnostics().samples.count >= 2 }
        #expect(measured)
    }
}
