import Foundation
import Testing
import KotoProtocol
@testable import KotoCore

@Suite("PTY Binary Frame Codec & ConnectionRouter PTY Routing")
struct PtyRouterTests {
    @Test func remoteTerminalLinksDoNotOpenLocalServices() throws {
        for host in ["localhost", "LOCALHOST.", "dev.localhost", "127.0.0.1", "127.1", "0.0.0.0",
                     "2130706433", "[::1]", "[::]", "[::ffff:127.0.0.1]", "[0:0:0:0:0:0:0:1]"] {
            let url = try #require(URL(string: "http://\(host):3000"))
            #expect(!KotoTerminalLink.canOpen(url, isLocal: false))
            #expect(KotoTerminalLink.canOpen(url, isLocal: true))
        }
        #expect(KotoTerminalLink.canOpen(try #require(URL(string: "https://example.com")), isLocal: false))
        #expect(!KotoTerminalLink.canOpen(URL(fileURLWithPath: "/tmp/example"), isLocal: false))
    }


    @Test("PtyBinaryFrameCodec round-trips DATA, CREDIT, and CLOSE frames")
    func codecRoundTrips() throws {
        let payload = Data("hello \u{001B}[32mworld\u{001B}[0m\r\n".utf8)
        let dataBytes = try PtyBinaryFrameCodec.encodeData(ptyId: "pty_1", payload: payload)
        #expect(dataBytes[0] == PtyBinaryFrameCodec.version)
        #expect(dataBytes[1] == 0x00)
        #expect(try PtyBinaryFrameCodec.decode(dataBytes) == .data(ptyId: "pty_1", payload: payload))

        let creditBytes = try PtyBinaryFrameCodec.encodeCredit(ptyId: "pty_1", creditBytes: 131_072)
        #expect(creditBytes[1] == 0x01)
        #expect(try PtyBinaryFrameCodec.decode(creditBytes) == .credit(ptyId: "pty_1", creditBytes: 131_072))

        let closeClean = try PtyBinaryFrameCodec.encodeClose(ptyId: "pty_1")
        #expect(closeClean[1] == 0x02)
        #expect(try PtyBinaryFrameCodec.decode(closeClean) == .close(ptyId: "pty_1", error: nil))

        let err = KotoError(code: .slowConsumer, message: "credit window exhausted", retryable: true)
        let closeErr = try PtyBinaryFrameCodec.encodeClose(ptyId: "pty_1", error: err)
        #expect(try PtyBinaryFrameCodec.decode(closeErr) == .close(ptyId: "pty_1", error: err))
    }

    @Test("PtyBinaryFrameCodec rejects malformed frames")
    func codecRejectsMalformed() throws {
        #expect(throws: KotoCoreError.self) {
            _ = try PtyBinaryFrameCodec.decode(Data([1, 0]))
        }
        #expect(throws: KotoCoreError.self) {
            // Wrong version
            _ = try PtyBinaryFrameCodec.decode(Data([99, 0, 0, 5]) + Data("pty:1".utf8))
        }
        #expect(throws: KotoCoreError.self) {
            // Non-pty streamId
            _ = try PtyBinaryFrameCodec.decode(Data([1, 0, 0, 7]) + Data("control".utf8))
        }
        #expect(throws: KotoCoreError.self) {
            // Zero credit
            _ = try PtyBinaryFrameCodec.encodeCredit(ptyId: "p1", creditBytes: 0)
        }
        #expect(PtyBinaryFrameCodec.parsePtyId(from: "pty:pty_1") == "pty_1")
        #expect(PtyBinaryFrameCodec.parsePtyId(from: "pty:") == nil)
        #expect(PtyBinaryFrameCodec.parsePtyId(from: "control") == nil)
    }

    @Test("ConnectionRouter buffers early PTY binary DATA, exited, and close events arriving before subscribePty")
    func routerBuffersEarlyPtyEventsBeforeSubscribe() async throws {
        let reader = try MutableDiscoveryReader(discovery: TestFixtures.makeDiscovery())
        let capturedConn = LockedBox<MockLoopbackConnection?>(nil)

        let dialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, connection in
                if case .hello = frame {
                    connection.pushServerFrame(
                        .helloAck(
                            KotoHelloAckFrame(
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                role: .machine,
                                capabilities: ["stream-mux", "local-loopback", "pty"],
                                epochId: "epoch-early",
                                heartbeatIntervalMs: nil
                            )
                        )
                    )
                }
            }
            capturedConn.set(conn)
            return conn
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        await router.start()
        defer { Task { await router.stop() } }

        let connected = await waitUntil {
            await router.state.isConnected
        }
        #expect(connected)
        guard let conn = capturedConn.get() else {
            Issue.record("Expected active mock connection")
            return
        }

        // Push initial banner DATA + pty.exited + binary CLOSE BEFORE subscribePty is called
        let banner1 = Data("Welcome to zsh\r\n".utf8)
        let banner2 = Data("prompt% ".utf8)
        let exitPayload = KotoPtyExitedPayload(
            ptyId: "pty_early",
            sessionId: "sess-early",
            exitCode: 0,
            reason: .exited,
            exitedAt: "2026-12-10T18:05:00Z"
        )
        let exitObj = try KotoJSONCodec.encodeToObject(exitPayload)

        conn.pushServerBinary(try PtyBinaryFrameCodec.encodeData(ptyId: "pty_early", payload: banner1))
        conn.pushServerBinary(try PtyBinaryFrameCodec.encodeData(ptyId: "pty_early", payload: banner2))
        conn.pushServerFrame(
            .ephemeral(
                KotoEphemeralFrame(
                    channel: "pty:pty_early",
                    event: "pty.exited",
                    payload: exitObj
                )
            )
        )
        conn.pushServerBinary(try PtyBinaryFrameCodec.encodeClose(ptyId: "pty_early"))

        // Let the router ingest all pre-subscription frames
        try await Task.sleep(for: .milliseconds(50))

        // Subscribe AFTER frames have already arrived
        let stream = await router.subscribePty(ptyId: "pty_early")
        var delivered: [PtyStreamEvent] = []
        for await event in stream {
            delivered.append(event)
        }

        #expect(delivered == [
            .data(banner1),
            .data(banner2),
            .exited(exitPayload),
            .closed(nil),
        ])

        await router.stop()
    }

    @Test("ConnectionRouter routes PTY RPCs, binary I/O, credit replenishment, exit events, and disconnect cleanup")
    func routerPtyEndToEndAndDisconnectCleanup() async throws {
        let reader = try MutableDiscoveryReader(discovery: TestFixtures.makeDiscovery())
        let capturedConn = LockedBox<MockLoopbackConnection?>(nil)

        let dialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, connection in
                switch frame {
                case .hello:
                    connection.pushServerFrame(
                        .helloAck(
                            KotoHelloAckFrame(
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                role: .machine,
                                capabilities: ["stream-mux", "local-loopback", "pty"],
                                epochId: "epoch-1",
                                heartbeatIntervalMs: nil
                            )
                        )
                    )
                case .req(let req):
                    switch req.method {
                    case "pty.spawn":
                        let result = KotoPtySpawnResult(
                            ptyId: "pty_42",
                            channel: "pty:pty_42",
                            sessionId: "sess-1",
                            projectId: "proj-1",
                            cwd: "/tmp/repo",
                            shell: "/bin/zsh",
                            cols: 100,
                            rows: 30,
                            pid: 1234,
                            startedAt: "2026-12-10T18:00:00Z"
                        )
                        let encoded = (try? KotoJSONCodec.encodeToObject(result)).map { KotoJSONValue.object($0) }
                        connection.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                    case "pty.resize":
                        let result = KotoPtyResizeResult(ptyId: "pty_42", cols: 140, rows: 45)
                        let encoded = (try? KotoJSONCodec.encodeToObject(result)).map { KotoJSONValue.object($0) }
                        connection.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                    case "machine.status":
                        let result = KotoMachineStatusResult(machine: TestFixtures.makeMachineState())
                        let encoded = (try? KotoJSONCodec.encodeToObject(result)).map { KotoJSONValue.object($0) }
                        connection.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: encoded)))
                    default:
                        break
                    }
                default:
                    break
                }
            }
            capturedConn.set(conn)
            return conn
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        await router.start()
        defer { Task { await router.stop() } }

        let connected = await waitUntil {
            await router.state.isConnected
        }
        #expect(connected)
        guard let conn = capturedConn.get() else {
            Issue.record("Expected active mock connection")
            return
        }

        let generation = await router.ptyGeneration
        // Spawn PTY
        let spawned = try await router.spawnPty(
            KotoPtySpawnParams(sessionId: "sess-1", cols: 100, rows: 30)
        )
        #expect(spawned.ptyId == "pty_42")
        #expect(spawned.cols == 100)

        let ptyEvents = await router.subscribePty(ptyId: spawned.ptyId)
        let receivedEvents = LockedBox<[PtyStreamEvent]>([])
        let consumerTask = Task {
            for await ev in ptyEvents {
                receivedEvents.mutate { $0.append(ev) }
            }
        }
        defer { consumerTask.cancel() }

        // Send keyboard input -> verify encoded binary DATA frame
        try await router.sendPtyInput(ptyId: spawned.ptyId, data: Data("ls -la\n".utf8))
        let sentBinaries = conn.sentBinaryFrames
        #expect(sentBinaries.count == 1)
        #expect(try PtyBinaryFrameCodec.decode(sentBinaries[0]) == .data(ptyId: "pty_42", payload: Data("ls -la\n".utf8)))

        // Push 160 KiB of high-frequency binary PTY output while concurrently issuing control RPCs
        let chunk = Data(repeating: 0x41, count: 16 * 1024)
        let encodedChunk = try PtyBinaryFrameCodec.encodeData(ptyId: "pty_42", payload: chunk)
        for _ in 0..<10 {
            conn.pushServerBinary(encodedChunk)
        }

        let status = try await router.fetchMachineStatus()
        #expect(status.machine.machineId == "machine-local")

        let resized = try await router.resizePty(KotoPtyResizeParams(ptyId: "pty_42", cols: 140, rows: 45))
        #expect(resized.cols == 140)
        #expect(resized.rows == 45)

        // Verify credit replenishment frame was sent back to machine once >= 128 KiB received
        let creditSent = await waitUntil {
            conn.sentBinaryFrames.contains { raw in
                if case .credit(let ptyId, let bytes) = try? PtyBinaryFrameCodec.decode(raw) {
                    return ptyId == "pty_42" && bytes >= PtyBinaryFrameCodec.defaultCreditReplenishThreshold
                }
                return false
            }
        }
        #expect(creditSent)

        // Verify pty.exited ephemeral event routing
        let exitPayload = KotoPtyExitedPayload(
            ptyId: "pty_42",
            sessionId: "sess-1",
            exitCode: 0,
            reason: .exited,
            exitedAt: "2026-12-10T18:02:00Z"
        )
        let exitObj = try KotoJSONCodec.encodeToObject(exitPayload)
        conn.pushServerFrame(
            .ephemeral(
                KotoEphemeralFrame(
                    channel: "pty:pty_42",
                    event: "pty.exited",
                    payload: exitObj
                )
            )
        )

        let sawExit = await waitUntil {
            receivedEvents.get().contains { ev in
                if case .exited(let p) = ev {
                    return p.ptyId == "pty_42" && p.exitCode == 0
                }
                return false
            }
        }
        #expect(sawExit)

        // Simulate disconnect -> verify PTY stream receives .closed and terminates
        conn.simulateDisconnect()
        let sawClosed = await waitUntil {
            receivedEvents.get().contains { ev in
                if case .closed(let err) = ev {
                    return err?.code == .machineDisconnected
                }
                return false
            }
        }
        #expect(sawClosed)
        // An RPC may return right before disconnect while the consumer has
        // yet to subscribe. The old stream must never wait on a new socket.
        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            _ = try await router.subscribePty(ptyId: "pty_late", generation: generation)
        }

        await router.stop()
    }
}

private final class LockedBox<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) {
        self.value = value
    }

    func get() -> Value {
        lock.withLock { value }
    }

    func set(_ newValue: Value) {
        lock.withLock { value = newValue }
    }

    func mutate(_ block: (inout Value) -> Void) {
        lock.withLock { block(&value) }
    }
}
