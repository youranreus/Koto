import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("KotoIOS Multi-Machine Coding Session, Approval Hydration & Read-Only Diff (#57)")
@MainActor
struct IOSCodingSessionAndApprovalStoreTests {
    private final class HubProxyRecorder: @unchecked Sendable {
        private let lock = NSLock()
        private var _proxiedMethods: [(machineId: String, method: String)] = []
        private var _diffPatchFetchCount: Int = 0
        private var _returnAlreadyResolved: Bool = false

        func recordProxy(machineId: String, method: String) {
            lock.withLock {
                _proxiedMethods.append((machineId, method))
                if method == "session.diff.patch" {
                    _diffPatchFetchCount += 1
                }
            }
        }

        func setReturnAlreadyResolved(_ value: Bool) {
            lock.withLock { _returnAlreadyResolved = value }
        }

        func consumeAlreadyResolved() -> Bool {
            lock.withLock {
                let v = _returnAlreadyResolved
                _returnAlreadyResolved = false
                return v
            }
        }

        var proxiedMethods: [(machineId: String, method: String)] {
            lock.withLock { _proxiedMethods }
        }

        var diffPatchFetchCount: Int {
            lock.withLock { _diffPatchFetchCount }
        }
    }

    nonisolated private static func makeMachine(
        id: String,
        name: String,
        status: KotoMachineStatus
    ) -> KotoMachineState {
        KotoMachineState(
            machineId: id,
            name: name,
            platform: "darwin",
            arch: "arm64",
            status: status,
            epochId: "epoch-\(id)",
            machineSeq: 1,
            localCeiling: .approveRequired,
            maxRuntimeMode: .autoAcceptEdits,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            startedAt: "2026-12-12T06:00:00.000Z"
        )
    }

    nonisolated private static func makeSession(
        id: String,
        machineId: String,
        projectId: String,
        title: String,
        status: KotoCodingSessionStatus = .running,
        pendingRuntimeRequestCount: Int = 0
    ) -> KotoCodingSession {
        KotoCodingSession(
            sessionId: id,
            projectId: projectId,
            machineId: machineId,
            harnessId: .codex,
            harnessSessionId: "codex-\(id)",
            title: title,
            cwd: "/Users/dev/Koto",
            branch: "feature/ios-monitoring",
            status: status,
            runtimeMode: .approvalRequired,
            interactionMode: .`default`,
            origin: .mind,
            sourceMindSessionId: "mind-src-1",
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 4,
            activeTurnId: status == .running ? "turn-1" : nil,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: pendingRuntimeRequestCount,
            harnessLoaded: true,
            createdAt: "2026-12-12T06:00:00.000Z",
            updatedAt: "2026-12-12T06:05:00.000Z",
            lastActivityAt: "2026-12-12T06:05:00.000Z"
        )
    }

    private func waitUntil(
        timeout: Duration = .seconds(3),
        condition: @MainActor () -> Bool
    ) async {
        let clock = ContinuousClock()
        let deadline = clock.now + timeout
        while !condition() && clock.now < deadline {
            try? await Task.sleep(for: .milliseconds(15))
        }
    }

    @Test func hydratePendingRuntimeRequestsAndConvergeAlreadyResolvedOverHubProxy() async throws {
        let recorder = HubProxyRecorder()
        let onlineMachine = Self.makeMachine(id: "mac-online", name: "Mac Studio", status: .online)
        let offlineMachine = Self.makeMachine(id: "mac-offline", name: "MacBook Air", status: .offline)

        let projectOnline = TestFixtures.makeProject(projectId: "proj-online", machineId: "mac-online", name: "Koto")
        let projectOffline = TestFixtures.makeProject(projectId: "proj-offline", machineId: "mac-offline", name: "Koto")

        let sessionOnline = Self.makeSession(
            id: "sess-online-rr",
            machineId: "mac-online",
            projectId: "proj-online",
            title: "Run migration script",
            status: .awaitingApproval,
            pendingRuntimeRequestCount: 1
        )
        let sessionOffline = Self.makeSession(
            id: "sess-offline-rr",
            machineId: "mac-offline",
            projectId: "proj-offline",
            title: "Offline build check",
            status: .awaitingApproval,
            pendingRuntimeRequestCount: 1
        )
        let pendingReq = TestFixtures.makeRuntimeRequest(
            requestId: "rr-remote-1",
            sessionId: "sess-online-rr",
            turnId: "turn-1",
            status: .pending
        )

        let credential = HubCredential(
            hubId: "hub-ios-test",
            deviceId: "ios-dev-1",
            role: .client,
            credential: "tok-ios-1",
            hubUrl: "https://hub.koto.test",
            wsUrl: "wss://hub.koto.test/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T06:00:00.000Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: credential)

        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    let ack = KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "dispatch-proposals"],
                        epochId: "hub-epoch-1"
                    )
                    conn.pushServerFrame(.helloAck(ack))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "hub-epoch-1",
                        hubSeq: 10
                    )
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-epoch-1",
                            hubSeq: 10,
                            hub: KotoHubState(
                                hubId: "hub-ios-test",
                                status: .ok,
                                epochId: "hub-epoch-1",
                                hubSeq: 10,
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                connectedMachineCount: 1,
                                connectedClientCount: 1,
                                startedAt: "2026-12-12T06:00:00.000Z"
                            ),
                            machines: [onlineMachine, offlineMachine],
                            projects: [projectOnline, projectOffline],
                            sessions: [sessionOnline, sessionOffline],
                            generatedAt: "2026-12-12T06:05:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "mind.session.list":
                        let list = KotoMindSessionListResult(sessions: [], epochId: "hub-epoch-1", hubSeq: 10)
                        if let obj = try? KotoJSONCodec.encodeToObject(list) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "kanban.board.get":
                        let board = KotoKanbanBoardGetResult(
                            board: KotoKanbanBoardSnapshot(
                                boardId: "main",
                                columns: [],
                                tasks: [],
                                latestKanbanEventId: 0,
                                unreadCount: 0,
                                epochId: "hub-epoch-1",
                                hubSeq: 10,
                                updatedAt: "2026-12-12T06:00:00.000Z"
                            )
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(board) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "dispatch.proposal.list":
                        let list = KotoDispatchProposalListResult(
                            proposals: [],
                            pendingCount: 0,
                            totalCount: 0,
                            epochId: "hub-epoch-1",
                            hubSeq: 10
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(list) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "hub.machine.proxy":
                        guard case .string(let targetMachineId) = req.params?["machineId"],
                              case .string(let proxiedMethod) = req.params?["method"] else {
                            return
                        }
                        recorder.recordProxy(machineId: targetMachineId, method: proxiedMethod)

                        if targetMachineId == "mac-offline" {
                            conn.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: false,
                                error: KotoError(
                                    code: .machineDisconnected,
                                    message: "Target machine offline",
                                    retryable: false
                                )
                            )))
                            return
                        }

                        switch proxiedMethod {
                        case "session.snapshot":
                            let snap = KotoSessionSnapshot(
                                epochId: "epoch-mac-online",
                                sessionSeq: 4,
                                session: sessionOnline,
                                queuedTurns: [],
                                pendingRuntimeRequests: [pendingReq],
                                recentEvents: [],
                                generatedAt: "2026-12-12T06:05:00.000Z"
                            )
                            if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                            }
                        case "session.runtime_request.respond":
                            if recorder.consumeAlreadyResolved() {
                                conn.pushServerFrame(.res(KotoResFrame(
                                    id: req.id,
                                    ok: false,
                                    error: KotoError(
                                        code: .alreadyResolved,
                                        message: "Runtime request already resolved on another device",
                                        retryable: false
                                    )
                                )))
                                return
                            }
                            let resolvedReq = TestFixtures.makeRuntimeRequest(
                                requestId: "rr-remote-1",
                                sessionId: "sess-online-rr",
                                status: .resolved,
                                decision: .accept
                            )
                            let res = KotoSessionRuntimeRequestRespondResult(
                                sessionId: "sess-online-rr",
                                request: resolvedReq,
                                epochId: "epoch-mac-online",
                                sessionSeq: 5
                            )
                            if let obj = try? KotoJSONCodec.encodeToObject(res) {
                                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                            }
                        case "session.diff.patch":
                            let patchRes = KotoSessionDiffPatchResult(
                                sessionId: "sess-online-rr",
                                diffHash: "hash-abc-123",
                                path: "Sources/App.swift",
                                scope: .all,
                                patch: "diff --git a/Sources/App.swift b/Sources/App.swift\n@@ -1 +1 @@\n-old\n+new\n",
                                isBinary: false,
                                truncated: false,
                                byteLength: 72,
                                generatedAt: "2026-12-12T06:05:00.000Z"
                            )
                            if let obj = try? KotoJSONCodec.encodeToObject(patchRes) {
                                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                            }
                        default:
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
                        }
                    default:
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
                    }
                default:
                    break
                }
            }
        }

        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: hubDialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )
        let store = KotoStore(hubRouter: hubRouter, cache: nil)
        store.start()

        await waitUntil { store.isHubConnected && store.sessionsById["sess-online-rr"] != nil }
        #expect(store.pendingRuntimeRequestCount == 2)
        #expect(store.pendingRuntimeRequests.isEmpty)

        // Hydrate pending runtime requests across online machines; offline machine is skipped cleanly
        await store.hydratePendingRuntimeRequests()

        #expect(store.pendingRuntimeRequests.count == 1)
        #expect(store.pendingRuntimeRequests.first?.requestId == "rr-remote-1")
        #expect(store.isSessionWritable("sess-online-rr") == true)
        #expect(store.isSessionWritable("sess-offline-rr") == false)

        // Offline target Machine protects writes while preserving composer draft
        store.setComposerDraft("Offline draft preserved", for: "sess-offline-rr")
        do {
            _ = try await store.sendPrompt(sessionId: "sess-offline-rr", prompt: "Should fail", clearDraft: true)
            Issue.record("Expected offline target machine sendPrompt to throw")
        } catch {
            // Expected read-only rejection for offline remote Machine
        }
        #expect(store.composerDraft(for: "sess-offline-rr") == "Offline draft preserved")

        // On-demand Diff patch fetch over Hub proxy caches by diffHash
        let firstPatch = try await store.fetchSessionDiffPatch(
            sessionId: "sess-online-rr",
            diffHash: "hash-abc-123",
            path: "Sources/App.swift",
            scope: .all
        )
        let secondPatch = try await store.fetchSessionDiffPatch(
            sessionId: "sess-online-rr",
            diffHash: "hash-abc-123",
            path: "Sources/App.swift",
            scope: .all
        )
        #expect(firstPatch.patch == secondPatch.patch)
        #expect(recorder.diffPatchFetchCount == 1)
        #expect(store.diffPatchCacheHitCount >= 1)

        // Concurrent CAS `already_resolved` on Runtime Request silently collapses card, updates session badge & emits toast
        recorder.setReturnAlreadyResolved(true)
        try await store.respondToRuntimeRequest(
            sessionId: "sess-online-rr",
            requestId: "rr-remote-1",
            decision: .accept
        )
        #expect(store.pendingRuntimeRequests.isEmpty)
        #expect(store.sessionsById["sess-online-rr"]?.pendingRuntimeRequestCount == 0)
        #expect(store.lastNotice == TransientNotice.alreadyResolvedOnAnotherDevice(requestId: "rr-remote-1"))
        #expect(store.lastNotice?.message == "已在另一台设备处理")

        await store.stop()
    }
}
