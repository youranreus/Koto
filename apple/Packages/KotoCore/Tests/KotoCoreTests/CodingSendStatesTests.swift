import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Coding Session Send & Working States (#170)")
@MainActor
struct CodingSendStatesTests {
    @Test func harnessLifecycleEventsPropagateHarnessLoadedAndIgnoreStaleSeq() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession(
            sessionId: "sess-1",
            status: .idle,
            sessionSeq: 5,
            harnessLoaded: true
        )
        store.sessionsById["sess-1"] = session
        store.sessionDetailsById["sess-1"] = SessionDetailState(
            sessionId: "sess-1",
            epochId: "epoch-1",
            lastSessionSeq: 5
        )

        // Stale unloaded event (seq < sessionSeq) must not regress harnessLoaded
        let staleUnloadPayload = try KotoJSONCodec.encodeToObject(
            KotoSessionHarnessLifecyclePayload(
                sessionId: "sess-1",
                harnessId: .codex,
                reason: "idle"
            )
        )
        store.applySessionEvent(
            KotoEventFrame(
                channel: "session:sess-1",
                event: "session.harness.unloaded",
                seq: 4,
                epochId: "epoch-1",
                timestamp: "2026-12-23T09:00:00.000Z",
                payload: staleUnloadPayload
            )
        )
        #expect(store.sessionsById["sess-1"]?.harnessLoaded == true)

        // Authoritative unloaded event flips harnessLoaded to false
        store.applySessionEvent(
            KotoEventFrame(
                channel: "session:sess-1",
                event: "session.harness.unloaded",
                seq: 6,
                epochId: "epoch-1",
                timestamp: "2026-12-23T09:01:00.000Z",
                payload: staleUnloadPayload
            )
        )
        #expect(store.sessionsById["sess-1"]?.harnessLoaded == false)
        #expect(store.sessionsById["sess-1"]?.sessionSeq == 6)

        // Authoritative resumed event flips harnessLoaded back to true
        let resumedPayload = try KotoJSONCodec.encodeToObject(
            KotoSessionHarnessLifecyclePayload(
                sessionId: "sess-1",
                harnessId: .codex,
                reason: "prompt"
            )
        )
        store.applySessionEvent(
            KotoEventFrame(
                channel: "session:sess-1",
                event: "session.harness.resumed",
                seq: 7,
                epochId: "epoch-1",
                timestamp: "2026-12-23T09:02:00.000Z",
                payload: resumedPayload
            )
        )
        #expect(store.sessionsById["sess-1"]?.harnessLoaded == true)
        #expect(store.sessionsById["sess-1"]?.sessionSeq == 7)
    }

    @Test func steeredUserMessagePropagatesFlagAndLegacyJSONDecodesSafely() throws {
        // Legacy cached JSON written before `steered` existed must still decode as steered == false
        let legacyJSON = """
        {
          "userMessage": {
            "text": "legacy prompt",
            "attachments": [],
            "clientActionId": "act-legacy",
            "deliveryState": { "confirmed": { "seq": 3 } }
          }
        }
        """
        let decoded = try JSONDecoder().decode(TranscriptEntryKind.self, from: Data(legacyJSON.utf8))
        if case .userMessage(let text, _, let actionId, .confirmed(let seq), let steered) = decoded {
            #expect(text == "legacy prompt")
            #expect(actionId == "act-legacy")
            #expect(seq == 3)
            #expect(steered == false)
        } else {
            Issue.record("Expected decoded userMessage, got \(decoded)")
        }

        // In-place promotion of pending steer message carries steered == true
        let store = KotoStore()
        store.sessionsById["sess-steer"] = TestFixtures.makeSession(sessionId: "sess-steer", status: .running)
        let pendingId = KotoStore.actionEntryId("act-steer-1")
        store.sessionDetailsById["sess-steer"] = SessionDetailState(
            sessionId: "sess-steer",
            epochId: "epoch-1",
            lastSessionSeq: 1,
            transcript: [
                TranscriptEntry(
                    id: pendingId,
                    seq: nil,
                    turnId: nil,
                    timestamp: "2026-12-23T09:00:00.000Z",
                    kind: .userMessage(
                        text: "顺便跑一下测试",
                        attachments: [],
                        clientActionId: "act-steer-1",
                        deliveryState: .pending
                    )
                )
            ]
        )

        let steerPayload = try KotoJSONCodec.encodeToObject(
            KotoSessionUserMessagePayload(
                sessionId: "sess-steer",
                turnId: "turn-1",
                text: "顺便跑一下测试",
                steered: true,
                clientActionId: "act-steer-1"
            )
        )
        store.applySessionEvent(
            KotoEventFrame(
                channel: "session:sess-steer",
                event: "session.user_message",
                seq: 2,
                epochId: "epoch-1",
                timestamp: "2026-12-23T09:00:01.000Z",
                payload: steerPayload,
                clientActionId: "act-steer-1"
            )
        )

        let promoted = try #require(store.sessionDetailsById["sess-steer"]?.transcript.first(where: { $0.id == pendingId }))
        if case .userMessage(let text, _, _, .confirmed(let seq), let steered) = promoted.kind {
            #expect(text == "顺便跑一下测试")
            #expect(seq == 2)
            #expect(steered == true)
        } else {
            Issue.record("Expected promoted steered userMessage, got \(promoted.kind)")
        }
    }

    @Test func sendPromptFailureUsesLocalizedChineseCopyAndDistinguishesUnknownOutcome() {
        let forbidden = KotoStore.localizedCodingSendError(
            from: KotoCoreError.wire(.init(code: .forbidden, message: "Permission denied by policy", retryable: false))
        )
        #expect(forbidden.code == .forbidden)
        #expect(forbidden.message == "权限不足，无法发送此消息")
        #expect(!forbidden.isUnknownSendOutcome)

        let conflict = KotoStore.localizedCodingSendError(
            from: KotoCoreError.wire(.init(code: .conflict, message: "Turn already ended", retryable: false))
        )
        #expect(conflict.code == .conflict)
        #expect(conflict.message == "当前回复已结束或状态已变更，请重试")
        #expect(!conflict.isUnknownSendOutcome)

        let timedOut = KotoStore.localizedCodingSendError(
            from: KotoCoreError.timeout("RPC timed out after 30s")
        )
        #expect(timedOut.code == .timeout)
        #expect(timedOut.message == "连接中断或回执延迟，发送结果尚未确认")
        #expect(timedOut.isUnknownSendOutcome)

        let disconnected = KotoStore.localizedCodingSendError(
            from: KotoCoreError.transportClosed("Socket closed unexpectedly")
        )
        #expect(disconnected.code == .machineDisconnected)
        #expect(disconnected.message == "连接中断或回执延迟，发送结果尚未确认")
        #expect(disconnected.isUnknownSendOutcome)

        let generic = KotoStore.localizedCodingSendError(from: URLError(.cannotConnectToHost))
        #expect(generic.code == .internalError)
        #expect(generic.message == "消息发送失败，请重试")
        #expect(!generic.isUnknownSendOutcome)
    }

    @Test func takeFailedUserMessageRemovesFailedEntryAndReturnsPayloadForEditBack() throws {
        let store = KotoStore()
        let attachment = KotoAttachmentMetadata(
            attachmentId: "att-1",
            filename: "log.txt",
            mimeType: "text/plain",
            kind: .text,
            sizeBytes: 12,
            sha256: String(repeating: "a", count: 64),
            status: .available,
            createdAt: "2026-12-23T09:00:00.000Z",
            expiresAt: "2099-01-01T00:00:00.000Z"
        )
        store.sessionDetailsById["sess-edit"] = SessionDetailState(
            sessionId: "sess-edit",
            transcript: [
                TranscriptEntry(
                    id: "seq:1",
                    seq: 1,
                    turnId: "t1",
                    timestamp: "2026-12-23T09:00:00.000Z",
                    kind: .userMessage(text: "已确认消息", attachments: [], clientActionId: nil, deliveryState: .confirmed(seq: 1))
                )
            ]
        )

        let entryId = store.recordFailedUserMessage(
            sessionId: "sess-edit",
            text: "失败后退回编辑",
            attachments: [attachment],
            clientActionId: "act-fail-edit",
            error: KotoError(code: .forbidden, message: "权限不足，无法发送此消息", retryable: false)
        )
        #expect(entryId == KotoStore.actionEntryId("act-fail-edit"))
        #expect(store.sessionDetailsById["sess-edit"]?.transcript.count == 2)

        // Never removes confirmed messages
        #expect(store.takeFailedUserMessage(sessionId: "sess-edit", entryId: "seq:1") == nil)

        // Removes failed entry and returns exact text & attachments
        let taken = try #require(store.takeFailedUserMessage(sessionId: "sess-edit", entryId: entryId))
        #expect(taken.text == "失败后退回编辑")
        #expect(taken.attachments == [attachment])
        #expect(store.sessionDetailsById["sess-edit"]?.transcript.map(\.id) == ["seq:1"])
        #expect(store.takeFailedUserMessage(sessionId: "sess-edit", entryId: entryId) == nil)
    }

    @Test func newCodingDraftReturnPendingToDraftClearsActionAndPreservesContent() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let credential = HubCredential(
            hubId: "hub", deviceId: "ios", role: .client, credential: "token",
            hubUrl: "https://hub.koto.test", wsUrl: "wss://hub.koto.test/ws",
            epochId: "epoch", enrolledAt: "2026-12-23T09:00:00.000Z"
        )
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(.init(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub, capabilities: ["stream-mux"], epochId: "epoch"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "epoch", hubSeq: 0)
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(.init(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    // Simulate unknown outcome (timeout wire error on session.create)
                    conn.pushServerFrame(.res(.init(
                        id: req.id, ok: false,
                        error: .init(code: .timeout, message: "timeout", retryable: true)
                    )))
                default:
                    break
                }
            }
        }
        let router = HubConnectionRouter(credentialStore: InMemoryHubCredentialStore(initialCredential: credential), dialer: dialer)
        let store = KotoStore(hubRouter: router)
        store.start()
        defer { Task { await store.stop() } }
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(3)
        while !store.isHubConnected && clock.now < deadline {
            try? await Task.sleep(for: .milliseconds(15))
        }
        store.machinesById["mac-1"] = KotoMachineState(
            machineId: "mac-1", name: "Mac", platform: "darwin", arch: "arm64", status: .online,
            epochId: "epoch-mac-1", machineSeq: 1, localCeiling: .approveRequired,
            maxRuntimeMode: .autoAcceptEdits, mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false, startedAt: "2026-12-23T09:00:00.000Z"
        )
        store.projectsById["proj-1"] = TestFixtures.makeProject(projectId: "proj-1", machineId: "mac-1")
        store.harnessCatalogsByMachineId["mac-1"] = .init(
            harnesses: [.init(harnessId: .claude, displayName: "Claude", enabled: true, status: .ready, models: [], capabilities: TestFixtures.makeCapabilities())],
            updatedAt: "2026-12-23T09:00:00.000Z"
        )

        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "mac-1", project: "proj-1", harness: .claude)
        draft.text = "帮我重构这里"

        let result = await draft.send(using: store)
        #expect(result == .pending)
        #expect(draft.pendingID != nil)

        draft.returnPendingToDraft()
        #expect(draft.pendingID == nil)
        #expect(draft.rejection == nil)
        #expect(draft.text == "帮我重构这里")
        #expect(draft.target == .init(machine: "mac-1", project: "proj-1", harness: .claude))

        let reloaded = NewCodingDraft(directory: directory)
        #expect(reloaded.pendingID == nil)
        #expect(reloaded.text == "帮我重构这里")
    }

    @Test func reconcileUnknownUserMessagePromotesCommittedOrMarksAbsentAsRetryable() async throws {
        final class SnapshotFlag: @unchecked Sendable {
            private let lock = NSLock()
            private var _includeCommitted = false
            var includeCommitted: Bool {
                get { lock.withLock { _includeCommitted } }
                set { lock.withLock { _includeCommitted = newValue } }
            }
        }
        let flag = SnapshotFlag()
        let session = TestFixtures.makeSession(sessionId: "sess-rec", machineId: "mac-1", status: .idle, sessionSeq: 1)
        let credential = HubCredential(
            hubId: "hub", deviceId: "ios", role: .client, credential: "token",
            hubUrl: "https://hub.koto.test", wsUrl: "wss://hub.koto.test/ws",
            epochId: "epoch", enrolledAt: "2026-12-23T09:00:00.000Z"
        )
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(.init(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub, capabilities: ["stream-mux"], epochId: "epoch"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "epoch", hubSeq: 0)
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(.init(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    guard req.method == "hub.machine.proxy",
                          case .string(let method) = req.params?["method"] else {
                        conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([:]))))
                        return
                    }
                    if method == "session.snapshot" {
                        var events: [KotoEventFrame] = []
                        if flag.includeCommitted,
                           let payload = try? KotoJSONCodec.encodeToObject(
                            KotoSessionUserMessagePayload(
                                sessionId: "sess-rec",
                                turnId: "turn-2",
                                text: "确认是否送达",
                                clientActionId: "act-commit"
                            )
                           ) {
                            events.append(KotoEventFrame(
                                channel: "session:sess-rec",
                                event: "session.user_message",
                                seq: 2,
                                epochId: "epoch",
                                timestamp: "2026-12-23T09:05:00.000Z",
                                payload: payload,
                                clientActionId: "act-commit"
                            ))
                        }
                        let snap = KotoSessionSnapshot(
                            epochId: "epoch",
                            sessionSeq: flag.includeCommitted ? 2 : 1,
                            session: session,
                            activeTurn: nil,
                            queuedTurns: [],
                            pendingRuntimeRequests: [],
                            recentEvents: events,
                            draftSnapshot: nil,
                            generatedAt: "2026-12-23T09:05:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object(obj))))
                        }
                    } else {
                        conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([:]))))
                    }
                default:
                    break
                }
            }
        }
        let router = HubConnectionRouter(credentialStore: InMemoryHubCredentialStore(initialCredential: credential), dialer: dialer)
        let store = KotoStore(hubRouter: router)
        store.start()
        defer { Task { await store.stop() } }
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(3)
        while !store.isHubConnected && clock.now < deadline {
            try? await Task.sleep(for: .milliseconds(15))
        }
        store.machinesById["mac-1"] = KotoMachineState(
            machineId: "mac-1", name: "Mac", platform: "darwin", arch: "arm64", status: .online,
            epochId: "epoch", machineSeq: 1, localCeiling: .approveRequired,
            maxRuntimeMode: .autoAcceptEdits, mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false, startedAt: "2026-12-23T09:00:00.000Z"
        )
        store.sessionsById["sess-rec"] = session

        // Case 1: absent on server -> transitions unknown outcome to retryable failure
        let absentEntryId = store.recordFailedUserMessage(
            sessionId: "sess-rec",
            text: "未送达的消息",
            clientActionId: "act-absent",
            error: KotoError(code: .timeout, message: "连接中断或回执延迟，发送结果尚未确认", retryable: true)
        )
        flag.includeCommitted = false
        let foundAbsent = try await store.reconcileUnknownUserMessage(sessionId: "sess-rec", entryId: absentEntryId)
        #expect(foundAbsent == false)
        let afterAbsent = try #require(store.sessionDetailsById["sess-rec"]?.transcript.first(where: { $0.id == absentEntryId }))
        if case .userMessage(_, _, _, .failed(let err), _) = afterAbsent.kind {
            #expect(!err.isUnknownSendOutcome)
            #expect(err.message == "已核对，消息未送达，可重试或退回编辑")
        } else {
            Issue.record("Expected retryable failed entry, got \(String(describing: afterAbsent.kind))")
        }

        // Case 2: committed on server -> promotes to confirmed(seq: 2)
        let commitEntryId = store.recordFailedUserMessage(
            sessionId: "sess-rec",
            text: "确认是否送达",
            clientActionId: "act-commit",
            error: KotoError(code: .timeout, message: "连接中断或回执延迟，发送结果尚未确认", retryable: true)
        )
        flag.includeCommitted = true
        let foundCommitted = try await store.reconcileUnknownUserMessage(sessionId: "sess-rec", entryId: commitEntryId)
        #expect(foundCommitted == true)
        let afterCommitted = try #require(store.sessionDetailsById["sess-rec"]?.transcript.first(where: { $0.id == commitEntryId }))
        if case .userMessage(_, _, _, .confirmed(let seq), _) = afterCommitted.kind {
            #expect(seq == 2)
        } else {
            Issue.record("Expected confirmed entry, got \(String(describing: afterCommitted.kind))")
        }
    }

    @Test func retryAfterReconcilingUnknownCodingMessagePreservesClientActionIdWhileExplicitFailureMintsFresh() async throws {
        final class PromptRecorder: @unchecked Sendable {
            private let lock = NSLock()
            private var _actionIds: [String] = []
            func record(_ id: String) { lock.withLock { _actionIds.append(id) } }
            var actionIds: [String] { lock.withLock { _actionIds } }
        }
        let recorder = PromptRecorder()
        let session = TestFixtures.makeSession(sessionId: "sess-idemp", machineId: "mac-1", status: .idle, sessionSeq: 1)
        let credential = HubCredential(
            hubId: "hub", deviceId: "ios", role: .client, credential: "token",
            hubUrl: "https://hub.koto.test", wsUrl: "wss://hub.koto.test/ws",
            epochId: "epoch", enrolledAt: "2026-12-23T09:00:00.000Z"
        )
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(.init(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub, capabilities: ["stream-mux"], epochId: "epoch"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "epoch", hubSeq: 0)
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(.init(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    guard req.method == "hub.machine.proxy",
                          case .string(let method) = req.params?["method"] else {
                        conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([:]))))
                        return
                    }
                    if method == "session.snapshot" {
                        let snap = KotoSessionSnapshot(
                            epochId: "epoch",
                            sessionSeq: 1,
                            session: session,
                            activeTurn: nil,
                            queuedTurns: [],
                            pendingRuntimeRequests: [],
                            recentEvents: [],
                            draftSnapshot: nil,
                            generatedAt: "2026-12-23T09:05:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object(obj))))
                        }
                    } else if method == "session.prompt" {
                        let sentActionId: String?
                        if case .string(let actionId) = req.params?["clientActionId"] {
                            sentActionId = actionId
                            recorder.record(actionId)
                        } else if let actionId = req.clientActionId {
                            sentActionId = actionId
                            recorder.record(actionId)
                        } else {
                            sentActionId = nil
                        }
                        let turn = KotoSessionTurn(
                            turnId: "turn-retry",
                            sessionId: "sess-idemp",
                            status: .running,
                            prompt: "retry",
                            runtimeMode: .approvalRequired,
                            interactionMode: .`default`,
                            clientActionId: sentActionId,
                            createdAt: "2026-12-23T09:05:00.000Z"
                        )
                        let result = KotoSessionPromptResult(
                            sessionId: "sess-idemp",
                            turn: turn,
                            queued: false,
                            steered: false,
                            epochId: "epoch",
                            sessionSeq: 2
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(result) {
                            conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object(obj))))
                        }
                    } else {
                        conn.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object([:]))))
                    }
                default:
                    break
                }
            }
        }
        let router = HubConnectionRouter(credentialStore: InMemoryHubCredentialStore(initialCredential: credential), dialer: dialer)
        let store = KotoStore(hubRouter: router)
        store.start()
        defer { Task { await store.stop() } }
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(3)
        while !store.isHubConnected && clock.now < deadline {
            try? await Task.sleep(for: .milliseconds(15))
        }
        store.machinesById["mac-1"] = KotoMachineState(
            machineId: "mac-1", name: "Mac", platform: "darwin", arch: "arm64", status: .online,
            epochId: "epoch", machineSeq: 1, localCeiling: .approveRequired,
            maxRuntimeMode: .autoAcceptEdits, mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false, startedAt: "2026-12-23T09:00:00.000Z"
        )
        store.sessionsById["sess-idemp"] = session

        // 1. Unknown outcome -> reconcile absent -> retry MUST preserve original clientActionId
        let unknownEntryId = store.recordFailedUserMessage(
            sessionId: "sess-idemp",
            text: "幂等重试测试",
            clientActionId: "act-orig-unknown",
            error: KotoError(code: .timeout, message: "连接中断或回执延迟，发送结果尚未确认", retryable: true)
        )
        let confirmed = try await store.reconcileUnknownUserMessage(sessionId: "sess-idemp", entryId: unknownEntryId)
        #expect(confirmed == false)
        let reconciled = try #require(store.sessionDetailsById["sess-idemp"]?.transcript.first(where: { $0.id == unknownEntryId }))
        if case .userMessage(_, _, _, .failed(let err), _) = reconciled.kind {
            #expect(!err.isUnknownSendOutcome)
            #expect(err.shouldPreserveClientActionIdOnRetry)
        } else {
            Issue.record("Expected reconciled failed entry")
        }

        _ = try await store.retryFailedUserMessage(
            sessionId: "sess-idemp",
            entryId: unknownEntryId,
            clientActionId: "act-should-not-replace"
        )
        #expect(recorder.actionIds == ["act-orig-unknown"])

        // 2. Explicit failure -> retry uses the new clientActionId
        let explicitEntryId = store.recordFailedUserMessage(
            sessionId: "sess-idemp",
            text: "显式失败重试",
            clientActionId: "act-orig-explicit",
            error: KotoError(code: .forbidden, message: "权限不足，无法发送此消息", retryable: false)
        )
        _ = try await store.retryFailedUserMessage(
            sessionId: "sess-idemp",
            entryId: explicitEntryId,
            clientActionId: "act-fresh-retry"
        )
        #expect(recorder.actionIds == ["act-orig-unknown", "act-fresh-retry"])
    }

    @Test func newCodingPartialFailureRecordsInlineFailedBubbleWithoutRefillingComposer() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let createdSession = TestFixtures.makeSession(
            sessionId: "sess-partial",
            projectId: "proj-1",
            machineId: "mac-1",
            status: .idle,
            sessionSeq: 1
        )
        let credential = HubCredential(
            hubId: "hub", deviceId: "ios", role: .client, credential: "token",
            hubUrl: "https://hub.koto.test", wsUrl: "wss://hub.koto.test/ws",
            epochId: "epoch", enrolledAt: "2026-12-23T09:00:00.000Z"
        )
        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(.init(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub, capabilities: ["stream-mux"], epochId: "epoch"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "epoch", hubSeq: 0)
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(.init(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    conn.pushServerFrame(.res(.init(
                        id: req.id, ok: false,
                        error: .init(
                            code: .internalError,
                            message: "first turn rejected",
                            retryable: true,
                            details: [
                                "sessionId": .string("sess-partial"),
                                "firstTurnAccepted": .bool(false),
                            ]
                        )
                    )))
                default:
                    break
                }
            }
        }
        let router = HubConnectionRouter(credentialStore: InMemoryHubCredentialStore(initialCredential: credential), dialer: dialer)
        let store = KotoStore(hubRouter: router)
        store.start()
        defer { Task { await store.stop() } }
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(3)
        while !store.isHubConnected && clock.now < deadline {
            try? await Task.sleep(for: .milliseconds(15))
        }
        store.machinesById["mac-1"] = KotoMachineState(
            machineId: "mac-1", name: "Mac", platform: "darwin", arch: "arm64", status: .online,
            epochId: "epoch", machineSeq: 1, localCeiling: .approveRequired,
            maxRuntimeMode: .autoAcceptEdits, mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false, startedAt: "2026-12-23T09:00:00.000Z"
        )
        store.projectsById["proj-1"] = TestFixtures.makeProject(projectId: "proj-1", machineId: "mac-1")
        store.sessionsById["sess-partial"] = createdSession
        store.harnessCatalogsByMachineId["mac-1"] = .init(
            harnesses: [.init(harnessId: .claude, displayName: "Claude", enabled: true, status: .ready, models: [], capabilities: TestFixtures.makeCapabilities())],
            updatedAt: "2026-12-23T09:00:00.000Z"
        )

        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "mac-1", project: "proj-1", harness: .claude)
        draft.text = "首轮失败不要自动回填输入框"

        let result = await draft.send(using: store)
        #expect(result == .retry("sess-partial"))
        // Composer MUST remain empty (no auto-refill)
        #expect(store.composerDraft(for: "sess-partial").isEmpty)
        // Inline `.failed` user message bubble MUST be recorded in the new session transcript
        let failedEntry = try #require(store.sessionDetailsById["sess-partial"]?.transcript.first)
        if case .userMessage(let text, _, _, .failed(let err), _) = failedEntry.kind {
            #expect(text == "首轮失败不要自动回填输入框")
            #expect(err.message == "会话已创建，但消息未发送，请重试或退回编辑")
        } else {
            Issue.record("Expected inline .failed user message, got \(failedEntry.kind)")
        }
    }

    @Test func liveUserMessageSeedsActiveTurnBeforeTurnStartedArrives() {
        let store = KotoStore()
        let session = TestFixtures.makeSession(sessionId: "sess-live-gap", status: .idle)
        store.sessionsById["sess-live-gap"] = session
        store.sessionDetailsById["sess-live-gap"] = SessionDetailState(
            sessionId: "sess-live-gap",
            epochId: "epoch-1",
            lastSessionSeq: 1,
            transcript: [
                TranscriptEntry(
                    id: KotoStore.actionEntryId("act-1"),
                    seq: nil,
                    turnId: nil,
                    timestamp: "2026-12-23T12:00:00Z",
                    kind: .userMessage(
                        text: "hello",
                        attachments: [],
                        clientActionId: "act-1",
                        deliveryState: .pending
                    )
                )
            ]
        )

        let userEvent = KotoEventFrame(
            type: "event",
            channel: "session:sess-live-gap",
            event: "session.user_message",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-23T12:00:01Z",
            payload: [
                "sessionId": .string("sess-live-gap"),
                "turnId": .string("turn-2"),
                "text": .string("hello"),
                "clientActionId": .string("act-1"),
            ],
            clientActionId: "act-1"
        )
        store.applySessionEvent(userEvent)

        let detail = store.sessionDetailsById["sess-live-gap"]
        #expect(detail?.activeTurn?.turnId == "turn-2")
        #expect(detail?.activeTurn?.status == .running)
        if case .userMessage(_, _, _, .confirmed(let seq), _) = detail?.transcript.first?.kind {
            #expect(seq == 2)
        } else {
            Issue.record("Expected pending user message to promote to .confirmed(seq: 2)")
        }
    }
}
