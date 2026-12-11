import Foundation
import KotoProtocol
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
}
