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

    @Test func reopenUnlocksRowWhenDirectoryConfirmsBeforeReply() {
        let store = KotoStore()
        let base = Self.makeSession(id: "s", machineId: "b", projectId: "q", title: "test", status: .settled)
        store.sessionsById["s"] = base
        store.pendingSessionEdits["s"] = [.init(id: "first", base: base, change: .status(.idle))]
        #expect(store.sessions.first?.status == .idle)
        #expect(store.pendingSessionEditIDs == ["s"])

        let reopened = Self.makeSession(id: "s", machineId: "b", projectId: "q", title: "test", status: .idle)
        store.sessionsById["s"] = reopened
        #expect(store.pendingSessionEditIDs.isEmpty)
        store.pendingSessionEdits["s"]?.append(.init(id: "second", base: reopened, change: .status(.settled)))
        store.pendingSessionEdits["s"]?.removeAll { $0.id == "first" }
        #expect(store.pendingSessionEditIDs == ["s"])
        store.pendingSessionEdits["s"] = nil
        #expect(store.pendingSessionEditIDs.isEmpty)
        #expect(store.sessions.first?.status == .idle)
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

    enum FirstReply: CaseIterable, Sendable { case accepted, rejected, lostAccepted, queuedLostAccepted, lostRejected, deleted, unsupported, expired }

    @Test(arguments: FirstReply.allCases, [true, false])
    func firstSendReconcilesThroughHubAfterRelaunch(reply: FirstReply, attachmentOnly: Bool) async throws {
        let accepted = reply == .accepted || reply == .lostAccepted || reply == .queuedLostAccepted
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let recorder = HubProxyRecorder()
        let session = Self.makeSession(id: "created", machineId: "b", projectId: "q", title: "电脑标题")
        let credential = HubCredential(
            hubId: "hub", deviceId: "ios", role: .client, credential: "token",
            hubUrl: "https://hub.koto.test", wsUrl: "wss://hub.koto.test/ws",
            epochId: "epoch", enrolledAt: "2026-12-12T06:00:00.000Z"
        )
        let catalog = KotoHarnessCatalogSnapshot(harnesses: [
            .init(harnessId: .codex, displayName: "Codex", enabled: true, status: .ready, models: [
                .init(id: "m", name: "M", supportedThinkingLevels: [.init(value: "high", label: "High")])
            ], capabilities: TestFixtures.makeCapabilities())
        ], updatedAt: "2026-12-12T06:00:00.000Z")
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(.init(protocolVersion: KotoProtocolMetadata.protocolVersion,
                                                        role: .hub, capabilities: ["stream-mux"], epochId: "epoch")))
                case .req(let req):
                    guard req.method == "hub.machine.proxy",
                          case .string(let machine) = req.params?["machineId"],
                          case .string(let method) = req.params?["method"],
                          case .object(let params) = req.params?["params"] else {
                        conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([:]))))
                        return
                    }
                    if method == "harness.catalog.get" {
                        let result = KotoHarnessCatalogGetResult(catalog: catalog, epochId: "epoch", machineSeq: 1)
                        if let object = try? KotoJSONCodec.encodeToObject(result) {
                            conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object(object))))
                        }
                        return
                    }
                    recorder.recordProxy(machineId: machine, method: method)
                    if method == "session.create" {
                        #expect(req.clientActionId != nil)
                        #expect(params["projectId"] == .string("q"))
                        #expect(params["prompt"] == .string(attachmentOnly ? "请查看附件。" : "hello"))
                        if attachmentOnly { #expect(params["attachmentIds"] == .array([.string("original")])) }
                        #expect(params["model"] == .string("m"))
                        #expect(params["thinkingLevel"] == .string("high"))
                        #expect(params["runtimeMode"] == .string("auto-accept-edits"))
                        if reply == .rejected {
                            conn.pushServerFrame(.res(.init(id: req.id, ok: false, error: .init(
                                code: .forbidden, message: "denied", retryable: false
                            ))))
                            return
                        }
                        if reply == .accepted {
                            let turn = KotoSessionTurn(turnId: "t", sessionId: "created", status: .running,
                                prompt: attachmentOnly ? "请查看附件。" : "hello", runtimeMode: .autoAcceptEdits,
                                interactionMode: .default, clientActionId: req.clientActionId, createdAt: session.createdAt)
                            let result = KotoSessionCreateResult(session: session, turn: turn, epochId: "epoch",
                                                                 machineSeq: 2, sessionSeq: 1)
                            if let object = try? KotoJSONCodec.encodeToObject(result) {
                                conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object(object))))
                            }
                            return
                        }
                        conn.pushServerFrame(.res(.init(id: req.id, ok: false, error: .init(
                            code: .timeout, message: "lost", retryable: true, details: ["sessionId": .string("created")]
                        ))))
                    } else if method == "session.creation.get", let object = try? KotoJSONCodec.encodeToObject(session) {
                        #expect(params["clientActionId"] != nil)
                        if reply == .deleted {
                            conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([
                                "deleted": .bool(true), "firstTurnAccepted": .bool(true)
                            ]))))
                            return
                        }
                        if reply == .unsupported {
                            conn.pushServerFrame(.res(.init(id: req.id, ok: false, error: .init(
                                code: .invalidRequest, message: "unknown method", retryable: false
                            ))))
                            return
                        }
                        conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([
                            "session": .object(object), "firstTurnAccepted": .bool(accepted)
                        ]))))
                    }
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "epoch", hubSeq: 0)
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(.init(id: sub.id, ok: true, result: .object(obj))))
                    }
                default: break
                }
            }
        }
        let router = HubConnectionRouter(credentialStore: InMemoryHubCredentialStore(initialCredential: credential), dialer: dialer)
        let transport = MockAttachmentHTTPTransport { request in
            let file = KotoAttachmentMetadata(
                attachmentId: "original", filename: "a.txt", mimeType: "text/plain", kind: .text,
                sizeBytes: 1, sha256: String(repeating: "a", count: 64), status: .available,
                createdAt: "2026-12-10T10:00:00.000Z", expiresAt: reply == .expired ? "2020-01-01T00:00:00.000Z" : "2099-01-09T10:00:00.000Z"
            )
            return (try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: file)),
                    HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!)
        }
        let client = KotoAttachmentClient(discoveryReader: FailingDiscoveryReader(), transport: transport, cacheDirectory: nil)
        let store = KotoStore(hubRouter: router, attachmentClient: client)
        await store.configureHubAttachmentEndpoint(.init(baseURL: URL(string: "https://hub.koto.test")!, bearerToken: "token"))
        store.start()
        await waitUntil { store.isHubConnected }
        store.machinesById["b"] = Self.makeMachine(id: "b", name: "Mac", status: .online)
        store.projectsById["q"] = TestFixtures.makeProject(projectId: "q", machineId: "b")
        store.harnessCatalogsByMachineId["b"] = catalog
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "a", project: "p", harness: .codex)
        if attachmentOnly || reply == .expired {
            try draft.add(Data([42]), filename: "a.txt", mime: "text/plain", source: .upload)
        }
        if !attachmentOnly { draft.text = "hello" }
        #expect(!draft.canSend(using: store))
        #expect(draft.target?.machine == "a")
        draft.target = .init(machine: "b", project: "q", harness: .codex)
        if !draft.files.isEmpty {
            #expect(!draft.canSend(using: store))
            try await draft.upload(using: store)
        }
        draft.mode = .autoAcceptEdits
        draft.model = "m"
        draft.thinking = "high"
        store.machinesById["b"] = Self.makeMachine(id: "b", name: "Mac", status: .offline)
        #expect(await draft.send(using: store) == .rejected)
        store.machinesById["b"] = Self.makeMachine(id: "b", name: "Mac", status: .online)
        #expect(recorder.proxiedMethods.isEmpty)
        let photo = try #require(draft.beginPhotoImport())
        #expect(!draft.canSend(using: store))
        draft.target = .init(machine: "a", project: "p", harness: .codex)
        #expect(draft.target?.machine == "b")
        #expect(draft.endPhotoImport(photo))
        draft.mode = .fullAccess
        #expect(!draft.canSend(using: store))
        draft.mode = .autoAcceptEdits
        if reply == .expired {
            #expect(await draft.send(using: store) == .rejected)
            #expect(recorder.proxiedMethods.isEmpty)
            try await draft.upload(using: store)
            #expect(await transport.requestCount() == 2)
            await store.stop()
            return
        }
        if reply == .queuedLostAccepted {
            store.hubCredential = credential
            store.machinesById["b"] = Self.makeMachine(id: "b", name: "Mac", status: .offline)
            #expect(await draft.send(using: store) == .pending)
            #expect(recorder.proxiedMethods.isEmpty)
            store.machinesById["b"] = Self.makeMachine(id: "b", name: "Mac", status: .online)
            let queued = NewCodingDraft(directory: directory)
            #expect(await queued.confirm(using: store) == .pending)
            #expect(!queued.waitingForConnection)
        }
        let outcome = await draft.send(using: store)
        if reply == .accepted || reply == .rejected {
            #expect(outcome == (accepted ? .accepted("created") : .rejected))
            #expect(store.sessions.count == (accepted ? 1 : 0))
            #expect(NewCodingDraft(directory: directory).hasContent == !accepted)
            #expect(recorder.proxiedMethods.map(\.machineId) == ["b"])
            await store.stop()
            return
        }
        #expect(outcome == .pending)
        #expect(await draft.send(using: store) == .pending)
        if reply == .deleted || reply == .unsupported {
            let restored = NewCodingDraft(directory: directory)
            _ = await restored.confirm(using: store)
            #expect(restored.rejection != nil)
            #expect((restored.pendingID != nil) == (reply == .unsupported))
            #expect(restored.hasContent == (reply == .unsupported))
            #expect(store.sessions.isEmpty)
            #expect(!restored.canSend(using: store))
            await store.stop()
            return
        }
        store.sessionsById["created"] = session
        if !accepted { store.setComposerDraft("later", for: "created") }
        let resumed = NewCodingDraft(directory: directory)
        #expect(resumed.pendingID == draft.pendingID)
        #expect(await resumed.confirm(using: store) == (accepted ? .accepted("created") : .retry("created")))
        #expect(store.sessions.map(\.sessionId) == ["created"])
        // Never auto-refill the composer on partial failure; keep existing composer draft untouched
        // and record an inline `.failed` user message bubble instead (ADR 0027).
        #expect(store.composerDraft(for: "created") == (accepted ? "" : "later"))
        #expect(recorder.proxiedMethods.map(\.machineId) == ["b", "b"])
        #expect(recorder.proxiedMethods.map(\.method) == ["session.create", "session.creation.get"])
        let reopened = NewCodingDraft(directory: directory)
        #expect(store.sessionDetailsById["created"]?.transcript.count ?? 0 == 1)
        if !accepted {
            let failedEntry = try #require(store.sessionDetailsById["created"]?.transcript.first)
            if case .userMessage(let text, let atts, _, .failed(let err), _) = failedEntry.kind {
                #expect(text == (attachmentOnly ? "请查看附件。" : "hello"))
                #expect(atts.count == (attachmentOnly ? 1 : 0))
                #expect(err.message == "会话已创建，但消息未发送，请重试或退回编辑")
            } else {
                Issue.record("Expected inline .failed userMessage on partial failure, got \(failedEntry.kind)")
            }
        }
        if accepted {
            let id = try #require(draft.pendingID)
            let payload = KotoSessionUserMessagePayload(sessionId: "created", turnId: "turn-1",
                                                        text: draft.prompt, clientActionId: id)
            store.applySessionEvent(.init(channel: "session:created", event: "session.user_message", seq: 1,
                                          epochId: "epoch", timestamp: session.createdAt,
                                          payload: try KotoJSONCodec.encodeToObject(payload), clientActionId: id))
            #expect(store.sessionDetailsById["created"]?.transcript.count == 1)
            #expect(store.sessionDetailsById["created"]?.transcript.first?.turnId == "turn-1")
        }
        if !accepted && attachmentOnly {
            let file = try #require(reopened.retryFiles(for: "created").first)
            #expect(try reopened.bytes(file) == Data([42]))
            let metadata = try #require(file.metadata)
            let later = KotoAttachmentMetadata(
                attachmentId: "later", filename: "b.txt", mimeType: "text/plain", kind: .text,
                sizeBytes: 1, sha256: String(repeating: "b", count: 64), status: .available,
                createdAt: metadata.createdAt, expiresAt: metadata.expiresAt
            )
            let merged = reopened.restoringAttachments(for: "created", into: [later])
            #expect(merged.map(\.attachmentId) == ["original", "later"])
            #expect(reopened.restoringAttachments(for: "created", into: merged) == merged)
            let retry = try await reopened.retryAttachments(for: "created", selected: [metadata], using: store)
            #expect(retry.count == 1)
            #expect(await transport.requestCount() == 2)
            reopened.removeRetryAttachment(metadata.attachmentId, for: "created")
            #expect(NewCodingDraft(directory: directory).retryFiles(for: "created").isEmpty)
        }
        #expect(reopened.pendingID == nil)
        #expect(!reopened.hasContent)
        #expect(reopened.lastMachine == (accepted ? "b" : nil))
        await store.stop()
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
        // WITHOUT speculatively overwriting authoritative `session.status` before `session.updated` arrives!
        recorder.setReturnAlreadyResolved(true)
        try await store.respondToRuntimeRequest(
            sessionId: "sess-online-rr",
            requestId: "rr-remote-1",
            decision: .accept
        )
        #expect(store.pendingRuntimeRequests.isEmpty)
        #expect(store.sessionsById["sess-online-rr"]?.pendingRuntimeRequestCount == 0)
        #expect(store.sessionsById["sess-online-rr"]?.status == .awaitingApproval)
        #expect(store.lastNotice == TransientNotice.alreadyResolvedOnAnotherDevice(requestId: "rr-remote-1"))
        #expect(store.lastNotice?.id == "already_resolved:rr-remote-1")
        #expect(store.lastNotice?.message == "已在另一台设备处理")

        await store.stop()
    }

    @Test func hydrateActiveSessionOverviewsPopulatesDiffStatsAndSummariesWithoutHammeringOfflineMachines() async throws {
        let recorder = HubProxyRecorder()
        let onlineMachine = Self.makeMachine(id: "mac-online", name: "Mac Studio", status: .online)
        let offlineMachine = Self.makeMachine(id: "mac-offline", name: "MacBook Air", status: .offline)

        let projectOnline = TestFixtures.makeProject(projectId: "proj-online", machineId: "mac-online", name: "Koto")
        let projectOffline = TestFixtures.makeProject(projectId: "proj-offline", machineId: "mac-offline", name: "Docs")

        let activeOnlineSession = Self.makeSession(
            id: "sess-active-online",
            machineId: "mac-online",
            projectId: "proj-online",
            title: "Build iOS diff view",
            status: .running
        )
        let activeOfflineSession = Self.makeSession(
            id: "sess-active-offline",
            machineId: "mac-offline",
            projectId: "proj-offline",
            title: "Offline architecture review",
            status: .idle
        )
        let settledSession = Self.makeSession(
            id: "sess-settled",
            machineId: "mac-online",
            projectId: "proj-online",
            title: "Already finished",
            status: .settled
        )

        let credential = HubCredential(
            hubId: "hub-ios-overview-test",
            deviceId: "ios-dev-2",
            role: .client,
            credential: "tok-ios-2",
            hubUrl: "https://hub.koto.test",
            wsUrl: "wss://hub.koto.test/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T06:00:00.000Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: credential)

        final class HubRPCounter: @unchecked Sendable {
            private let lock = NSLock()
            private var _diffSummaryCalls: [String] = []
            private var _transcriptCalls: [String] = []

            func recordDiffSummary(_ sessionId: String) {
                lock.withLock { _diffSummaryCalls.append(sessionId) }
            }

            func recordTranscript(_ sessionId: String) {
                lock.withLock { _transcriptCalls.append(sessionId) }
            }

            var diffSummaryCalls: [String] { lock.withLock { _diffSummaryCalls } }
            var transcriptCalls: [String] { lock.withLock { _transcriptCalls } }
        }
        let hubCounter = HubRPCounter()

        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    let ack = KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events"],
                        epochId: "hub-epoch-1"
                    )
                    conn.pushServerFrame(.helloAck(ack))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "hub-epoch-1",
                        hubSeq: 5
                    )
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-epoch-1",
                            hubSeq: 5,
                            hub: KotoHubState(
                                hubId: "hub-ios-overview-test",
                                status: .ok,
                                epochId: "hub-epoch-1",
                                hubSeq: 5,
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                connectedMachineCount: 1,
                                connectedClientCount: 1,
                                startedAt: "2026-12-12T06:00:00.000Z"
                            ),
                            machines: [onlineMachine, offlineMachine],
                            projects: [projectOnline, projectOffline],
                            sessions: [activeOnlineSession, activeOfflineSession, settledSession],
                            generatedAt: "2026-12-12T06:05:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "hub.session.diff_summary":
                        let sessionId: String
                        if case .string(let sid) = req.params?["sessionId"] {
                            sessionId = sid
                        } else {
                            sessionId = ""
                        }
                        hubCounter.recordDiffSummary(sessionId)
                        let summary = KotoHubSessionDiffSummaryRecord(
                            sessionId: sessionId,
                            machineId: sessionId == "sess-active-offline" ? "mac-offline" : "mac-online",
                            projectId: sessionId == "sess-active-offline" ? "proj-offline" : "proj-online",
                            diffHash: "hash-\(sessionId)",
                            branch: "feature/ios",
                            files: [
                                KotoSessionDiffFileSummary(
                                    path: "Sources/File.swift",
                                    status: .modified,
                                    additions: sessionId == "sess-active-offline" ? 12 : 48,
                                    deletions: sessionId == "sess-active-offline" ? 3 : 9
                                ),
                            ],
                            totalAdditions: sessionId == "sess-active-offline" ? 12 : 48,
                            totalDeletions: sessionId == "sess-active-offline" ? 3 : 9,
                            updatedAt: "2026-12-12T06:05:00.000Z"
                        )
                        let isOffline = (sessionId == "sess-active-offline")
                        let res = KotoHubSessionDiffSummaryResult(
                            summary: summary,
                            machineStatus: isOffline ? .offline : .online,
                            stale: isOffline
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "hub.session.content":
                        let first = req.params?["index"] == .int(0)
                        let data = first ? "eyJ0ZXh0IjoiQ29tcGw=" : "ZXRlIGhpc3RvcnkiLCJzZXNzaW9uSWQiOiJzZXNzLWFjdGl2ZS1vZmZsaW5lIiwidHVybklkIjoidHVybi1vZmYtMSJ9"
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(["data": .string(data)]))))
                    case "hub.session.transcript":
                        let sessionId: String
                        if case .string(let sid) = req.params?["sessionId"] {
                            sessionId = sid
                        } else {
                            sessionId = ""
                        }
                        hubCounter.recordTranscript(sessionId)
                        let params = try! KotoJSONCodec.decode(KotoHubSessionTranscriptParams.self, from: req.params ?? [:])
                        let seq = params.afterSeq == 4 ? 9 : 4
                        let entry = KotoHubTranscriptEntry(
                            sessionId: sessionId,
                            machineId: "mac-offline",
                            sessionSeq: seq,
                            epochId: "epoch-mac-offline",
                            event: "session.assistant_message",
                            turnId: "turn-off-1",
                            role: "assistant",
                            text: "Cached offline summary from Hub SQLite index",
                            payload: [
                                "sessionId": .string(sessionId),
                                "turnId": .string("turn-off-1"),
                                "text": .string("Cached offline summary from Hub SQLite index"),
                                "contentRef": .object(["partCount": .int(2), "bytes": .int(83),
                                    "sha256": .string("7117e870b2cb1d6a8634973c2b0d9ac2420761e280323485458bf5f5118efc86")]),
                            ],
                            timestamp: "2026-12-12T06:04:00.000Z"
                        )
                        let res = KotoHubSessionTranscriptResult(
                            sessionId: sessionId,
                            machineId: "mac-offline",
                            entries: [entry],
                            totalCount: 2,
                            hasMore: seq == 4
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "hub.machine.proxy":
                        guard case .string(let targetMachineId) = req.params?["machineId"],
                              case .string(let proxiedMethod) = req.params?["method"] else {
                            return
                        }
                        recorder.recordProxy(machineId: targetMachineId, method: proxiedMethod)
                        if proxiedMethod == "session.snapshot" {
                            let assistantEvent = KotoEventFrame(
                                channel: "session:sess-active-online",
                                event: "session.assistant_message",
                                seq: 4,
                                epochId: "epoch-mac-online",
                                timestamp: "2026-12-12T06:05:00.000Z",
                                payload: [
                                    "sessionId": .string("sess-active-online"),
                                    "turnId": .string("turn-1"),
                                    "text": .string("Live online session summary"),
                                ]
                            )
                            let snap = KotoSessionSnapshot(
                                epochId: "epoch-mac-online",
                                sessionSeq: 4,
                                session: activeOnlineSession,
                                queuedTurns: [],
                                pendingRuntimeRequests: [],
                                recentEvents: [assistantEvent],
                                generatedAt: "2026-12-12T06:05:00.000Z"
                            )
                            if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                            }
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

        await waitUntil { store.isHubConnected && store.sessionsById["sess-active-online"] != nil }

        // Hydrate active unopened sessions (defaults skip settled sessions and never proxy to offline machines)
        await store.hydrateActiveSessionOverviews(maxSessions: 10)

        // Online active session hydrated via snapshot + Hub diff index
        #expect(store.remoteIndexedDiffSummariesBySessionId["sess-active-online"]?.totalAdditions == 48)
        #expect(store.sessionDetailsById["sess-active-online"]?.transcript.isEmpty == false)

        // Offline active session hydrated strictly from Hub SQLite index (ZERO proxy calls to mac-offline!)
        #expect(store.remoteIndexedDiffSummariesBySessionId["sess-active-offline"]?.totalAdditions == 12)
        #expect(store.sessionDetailsById["sess-active-offline"]?.transcript.isEmpty == false)
        #expect(recorder.proxiedMethods.filter { $0.machineId == "mac-offline" }.isEmpty)
        #expect(hubCounter.transcriptCalls == ["sess-active-offline"])

        // Settled session was not hydrated in default active-only mode
        #expect(store.remoteIndexedDiffSummariesBySessionId["sess-settled"] == nil)

        // Deduplication: repeating hydration with unchanged sessionSeq issues zero additional RPCs
        let diffCallCountBefore = hubCounter.diffSummaryCalls.count
        let proxyCountBefore = recorder.proxiedMethods.count
        await store.hydrateActiveSessionOverviews(maxSessions: 10)
        #expect(hubCounter.diffSummaryCalls.count == diffCallCountBefore)
        #expect(recorder.proxiedMethods.count == proxyCountBefore)

        // Opening the session follows the sequence cursor across non-contiguous pages.
        try await store.openSession("sess-active-offline")
        #expect(store.sessionDetailsById["sess-active-offline"]?.events.first?.payload["text"] == .string("Complete history"))
        #expect(store.sessionDetailsById["sess-active-offline"]?.events.map(\.seq) == [4, 9])
        #expect(hubCounter.transcriptCalls.count == 3)
        #expect(recorder.proxiedMethods.allSatisfy { $0.machineId != "mac-offline" })

        await store.stop()
    }
}
