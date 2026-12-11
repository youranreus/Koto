import Foundation
import KotoProtocol
import Network
import Testing
@testable import KotoCore

@Suite("ConnectionRouter")
struct ConnectionRouterTests {
    @Test func completesHandshakeNegotiatesCapabilitiesAndMultiplexesControlRPC() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50001, loopbackToken: "tok-alpha", epochId: "epoch-a")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello(let hello):
                    #expect(hello.role == .client)
                    #expect(hello.protocolVersion == KotoProtocolMetadata.protocolVersion)
                    let ack = KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .machine,
                        capabilities: ["stream-mux", "local-loopback", "projects"],
                        epochId: "epoch-a",
                        heartbeatIntervalMs: 30_000
                    )
                    conn.pushServerFrame(.helloAck(ack))

                case .req(let req):
                    if req.method == "machine.status" {
                        let result = KotoMachineStatusResult(machine: TestFixtures.makeMachineState(epochId: "epoch-a"))
                        let encoded = try! KotoJSONCodec.encodeToValue(result)
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                    }
                default:
                    break
                }
            }
        }

        let router = ConnectionRouter(
            discoveryReader: reader,
            dialer: dialer,
            configuration: ConnectionRouterConfiguration(
                capabilities: ["stream-mux", "projects", "extra-cap"],
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(20), maxDelay: .milliseconds(50))
            )
        )

        await router.start()
        defer { Task { await router.stop() } }

        let connected = await waitUntil {
            await router.state.isConnected
        }
        #expect(connected)

        let state = await router.state
        guard case .connected(let info) = state else {
            Issue.record("Expected connected state, got \(state)")
            return
        }
        #expect(info.machineId == "machine-local")
        #expect(info.epochId == "epoch-a")
        #expect(info.negotiatedCapabilities == ["stream-mux", "projects"])
        #expect(dialer.attempts.first?.headers["Authorization"] == "Bearer tok-alpha")

        let status = try await router.fetchMachineStatus()
        #expect(status.machine.machineId == "machine-local")
        #expect(status.machine.epochId == "epoch-a")

        await router.stop()
    }

    @Test func reconnectsAndRereadsRotatedDaemonJSONOnDisconnect() async throws {
        let discovery1 = TestFixtures.makeDiscovery(
            ownerId: "owner-1",
            port: 50010,
            loopbackToken: "tok-1",
            epochId: "epoch-1"
        )
        let discovery2 = TestFixtures.makeDiscovery(
            ownerId: "owner-2",
            port: 50020,
            loopbackToken: "tok-2",
            epochId: "epoch-2"
        )
        let reader = try MutableDiscoveryReader(discovery: discovery1)

        final class Box: @unchecked Sendable {
            var firstConn: MockLoopbackConnection?
        }
        let box = Box()

        let dialer = MockLoopbackDialer { url, _, attempt in
            let epoch = attempt == 1 ? "epoch-1" : "epoch-2"
            let conn = MockLoopbackConnection { frame, c in
                if case .hello = frame {
                    let ack = KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .machine,
                        capabilities: ["stream-mux", "local-loopback"],
                        epochId: epoch
                    )
                    c.pushServerFrame(.helloAck(ack))
                }
            }
            if attempt == 1 {
                box.firstConn = conn
            }
            #expect(url.host == "127.0.0.1")
            return conn
        }

        let router = ConnectionRouter(
            discoveryReader: reader,
            dialer: dialer,
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(25), maxDelay: .milliseconds(50), jitterRatio: 0)
            )
        )

        await router.start()
        defer { Task { await router.stop() } }

        #expect(await waitUntil { await router.state.connectedInfo?.ownerId == "owner-1" })

        // Rotate daemon.json (simulating koto-machine restart on a new port + token + epoch) and drop connection 1
        try reader.setDiscovery(discovery2)
        box.firstConn?.simulateDisconnect()

        #expect(await waitUntil { await router.state.connectedInfo?.ownerId == "owner-2" })

        let info = await router.state.connectedInfo
        #expect(info?.epochId == "epoch-2")
        #expect(dialer.attempts.count >= 2)
        #expect(dialer.attempts[0].url.port == 50010)
        #expect(dialer.attempts[0].headers["Authorization"] == "Bearer tok-1")
        #expect(dialer.attempts[1].url.port == 50020)
        #expect(dialer.attempts[1].headers["Authorization"] == "Bearer tok-2")

        await router.stop()
    }

    @Test func stopsReconnectingPermanentlyOnProtocolIncompatible() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50030, loopbackToken: "tok-incompat")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                if case .hello = frame {
                    let ack = KotoHelloAckFrame(
                        protocolVersion: 99,
                        role: .machine,
                        capabilities: [],
                        epochId: "epoch-99",
                        error: KotoError(
                            code: .protocolIncompatible,
                            message: "Major version mismatch: expected 99",
                            retryable: false
                        )
                    )
                    conn.pushServerFrame(.helloAck(ack))
                }
            }
        }

        let router = ConnectionRouter(
            discoveryReader: reader,
            dialer: dialer,
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )

        await router.start()
        defer { Task { await router.stop() } }

        let reachedIncompatible = await waitUntil {
            if case .incompatible = await router.state { return true }
            return false
        }
        #expect(reachedIncompatible)

        // Wait longer than backoff delay to prove reconnect loop stays permanently stopped
        try await Task.sleep(for: .milliseconds(80))
        #expect(dialer.attempts.count == 1)

        if case .incompatible(let err) = await router.state {
            #expect(err.code == .protocolIncompatible)
            #expect(err.retryable == false)
        } else {
            Issue.record("Expected terminal .incompatible state")
        }

        await router.stop()
    }

    @Test func realLoopbackWebSocketServerHandshakeAndRPCRoundtrip() async throws {
        // Spin up a real 127.0.0.1 WebSocket server using Network.framework (zero Node dependency!)
        let token = "real-loopback-token-\(UUID().uuidString)"
        let expectedAuth = "Bearer \(token)"

        let wsOptions = NWProtocolWebSocket.Options()
        wsOptions.autoReplyPing = true
        let parameters = NWParameters.tcp
        parameters.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)

        let listener = try NWListener(using: parameters, on: .any)
        let queue = DispatchQueue(label: "koto.test.loopback.ws")

        let receivedAuthHeader = LockedBox<String?>(nil)

        let readyPort: UInt16 = try await withCheckedThrowingContinuation { continuation in
            final class Once: @unchecked Sendable {
                var resumed = false
            }
            let once = Once()

            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if !once.resumed, let port = listener.port?.rawValue {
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

            listener.newConnectionHandler = { connection in
                connection.start(queue: queue)

                @Sendable func receiveNext() {
                    connection.receiveMessage { data, context, _, error in
                        if let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata,
                           let req = meta.additionalServerHeaders {
                            _ = req
                        }
                        guard error == nil, let data, !data.isEmpty else { return }

                        if let frame = try? JSONDecoder().decode(KotoWireFrame.self, from: data) {
                            let responseFrame: KotoWireFrame?
                            switch frame {
                            case .hello:
                                responseFrame = .helloAck(
                                    KotoHelloAckFrame(
                                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                                        role: .machine,
                                        capabilities: ["stream-mux", "local-loopback"],
                                        epochId: "real-epoch-1"
                                    )
                                )
                            case .req(let req) where req.method == "machine.status":
                                let result = KotoMachineStatusResult(
                                    machine: TestFixtures.makeMachineState(epochId: "real-epoch-1")
                                )
                                let jsonValue = try? KotoJSONCodec.encodeToValue(result)
                                responseFrame = .res(KotoResFrame(id: req.id, ok: true, result: jsonValue))
                            default:
                                responseFrame = nil
                            }

                            if let responseFrame, let encoded = try? JSONEncoder().encode(responseFrame) {
                                let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
                                let ctx = NWConnection.ContentContext(identifier: "ws-text", metadata: [metadata])
                                connection.send(content: encoded, contentContext: ctx, isComplete: true, completion: .idempotent)
                            }
                        }
                        receiveNext()
                    }
                }
                receiveNext()
            }

            listener.start(queue: queue)
        }
        defer { listener.cancel() }

        // Write real daemon.json to a temp directory
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("koto-real-ws-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let daemonURL = tempDir.appendingPathComponent("daemon.json")
        let discovery = TestFixtures.makeDiscovery(
            port: Int(readyPort),
            wsUrl: "ws://127.0.0.1:\(readyPort)/ws",
            loopbackToken: token,
            epochId: "real-epoch-1"
        )
        try JSONEncoder().encode(discovery).write(to: daemonURL)

        let router = ConnectionRouter(
            discoveryReader: FileDaemonDiscoveryReader(daemonJSONURL: daemonURL),
            dialer: URLSessionLoopbackDialer(),
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(50), maxDelay: .milliseconds(200))
            )
        )

        await router.start()
        defer { Task { await router.stop() } }

        let connected = await waitUntil(timeout: .seconds(5)) {
            await router.state.isConnected
        }
        #expect(connected)
        #expect(await router.state.connectedInfo?.epochId == "real-epoch-1")

        let status = try await router.fetchMachineStatus()
        #expect(status.machine.epochId == "real-epoch-1")
        _ = expectedAuth
        _ = receivedAuthHeader

        await router.stop()
    }

    @Test func repliesToIncomingKotoPingHeartbeatRequest() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50040, loopbackToken: "tok-ping", epochId: "epoch-ping")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        let capturedConn = LockedBox<MockLoopbackConnection?>(nil)
        let receivedPong = LockedBox<KotoResFrame?>(nil)

        let dialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    let ack = KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .machine,
                        capabilities: ["stream-mux", "local-loopback"],
                        epochId: "epoch-ping",
                        heartbeatIntervalMs: 15_000
                    )
                    c.pushServerFrame(.helloAck(ack))
                case .res(let res):
                    if res.id == "hb-ping-42" {
                        receivedPong.set(res)
                    }
                default:
                    break
                }
            }
            capturedConn.set(conn)
            return conn
        }

        let router = ConnectionRouter(
            discoveryReader: reader,
            dialer: dialer,
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(20), maxDelay: .milliseconds(50))
            )
        )

        await router.start()
        defer { Task { await router.stop() } }

        #expect(await waitUntil { await router.state.isConnected })

        capturedConn.get()?.pushServerFrame(
            .req(KotoReqFrame(id: "hb-ping-42", method: "$koto.ping", params: ["ts": .double(12345)]))
        )

        let gotPong = await waitUntil {
            receivedPong.get() != nil
        }
        #expect(gotPong)

        let pong = try #require(receivedPong.get())
        #expect(pong.id == "hb-ping-42")
        #expect(pong.ok == true)
        if case .object(let obj) = pong.result {
            #expect(obj["pong"] == .bool(true))
            if case .double(let ts) = obj["ts"] {
                #expect(ts > 0)
            } else {
                Issue.record("Expected numeric ts in pong result")
            }
        } else {
            Issue.record("Expected object result in pong response")
        }

        await router.stop()
    }
}

private final class LockedBox<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: T

    init(_ value: T) {
        self.value = value
    }

    func set(_ newValue: T) {
        lock.withLock { value = newValue }
    }

    func get() -> T {
        lock.withLock { value }
    }
}
