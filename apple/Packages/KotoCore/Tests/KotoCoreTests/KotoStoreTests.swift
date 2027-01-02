import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("KotoStore Layered Seq & Reducers")
@MainActor
struct KotoStoreTests {
    @Test func snapshotReplayPreservesItems() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession()
        let now = "2027-01-03T00:00:00Z"
        let frames = try (1...1500).map { seq in
            let item = seq == 1500 ? 1 : seq
            let payload = KotoSessionAssistantMessagePayload(itemId: "m\(item)", sessionId: session.sessionId,
                turnId: "t", text: "message \(seq)")
            return KotoEventFrame(channel: "session:\(session.sessionId)", event: "session.assistant_message",
                seq: seq, epochId: "e", timestamp: now, payload: try KotoJSONCodec.encodeToObject(payload))
        }
        let snapshot = KotoSessionSnapshot(epochId: "e", sessionSeq: 1500, session: session,
            queuedTurns: [], pendingRuntimeRequests: [], recentEvents: frames, generatedAt: now)
        store.applySessionSnapshot(snapshot)
        let rows = try #require(store.sessionDetailsById[session.sessionId]?.transcript)
        #expect(rows.count == 1499)
        #expect(rows.first?.seq == 1500)
        #expect(rows.first?.afterSeq == 1)
        #expect(rows.last?.seq == 1499)
    }

    @Test func replyImagesSurviveLiveEventsAndLegacyCache() throws {
        let store = KotoStore()
        let file = KotoAttachmentMetadata(
            attachmentId: "tenant", filename: "tenant.png", mimeType: "image/png", kind: .image,
            sizeBytes: 1200, sha256: String(repeating: "a", count: 64), status: .available,
            createdAt: "2026-12-29T10:00:00Z", expiresAt: "2027-01-05T10:00:00Z"
        )
        for itemId in [nil, "reply"] as [String?] {
            let payload = KotoSessionAssistantMessagePayload(
                attachments: [file],
                imageRefs: [.init(offset: 4, attachmentId: "tenant"), .init(offset: 0, attachmentId: "unknown")],
                itemId: itemId, sessionId: "session", turnId: "turn", text: "🔍\n\n![租户功能新版](hosting-maps/tenant.png)"
            )
            let event = KotoEventFrame(channel: "session:session", event: "session.assistant_message",
                seq: 175, epochId: "epoch", timestamp: file.createdAt, payload: try KotoJSONCodec.encodeToObject(payload))
            var detail = SessionDetailState(sessionId: "session")
            store.reduceSessionEvent(event, into: &detail)
            let images = try #require(detail.transcript.first?.replyImages)
            #expect(images.count == 1)
            #expect(images.first?.offsets == [4])
            #expect(images.first?.file == file)
            detail.transcript[0].replyImages = nil
            let legacy = try JSONDecoder().decode(SessionDetailState.self, from: JSONEncoder().encode(detail))
            #expect(KotoStore.restoreReplyImages(legacy).transcript.first?.replyImages == images)
        }
    }

    @Test func reducesIncrementalMachineSeqEventsAndDeduplicatesOldSeqs() throws {
        let store = KotoStore()
        let project1 = TestFixtures.makeProject(projectId: "proj-1", name: "Alpha")
        let project1Updated = TestFixtures.makeProject(projectId: "proj-1", name: "Alpha Renamed")
        let session1 = TestFixtures.makeSession(sessionId: "sess-1", projectId: "proj-1", title: "Initial")

        let ev1 = KotoEventFrame(
            channel: "events",
            event: "project.registered",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:01:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoProjectRegisteredPayload(project: project1))
        )
        let ev2 = KotoEventFrame(
            channel: "events",
            event: "project.updated",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:02:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoProjectUpdatedPayload(project: project1Updated))
        )
        let ev3 = KotoEventFrame(
            channel: "events",
            event: "session.created",
            seq: 3,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:03:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoSessionCreatedPayload(session: session1))
        )

        store.applyMachineEvent(ev1)
        store.applyMachineEvent(ev2)
        store.applyMachineEvent(ev3)
        // Re-applying older seq 1 must be ignored (no revert to "Alpha")
        store.applyMachineEvent(ev1)

        #expect(store.epochId == "epoch-1")
        #expect(store.lastMachineSeq == 3)
        #expect(store.projectsById["proj-1"]?.name == "Alpha Renamed")
        #expect(store.sessionsById["sess-1"]?.title == "Initial")

        let ev4 = KotoEventFrame(
            channel: "events",
            event: "project.removed",
            seq: 4,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:04:00Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoProjectRemovedPayload(projectId: "proj-1", machineId: "machine-local", rootPath: "/Users/dev/Koto")
            )
        )
        store.applyMachineEvent(ev4)
        #expect(store.projectsById["proj-1"] == nil)
        #expect(store.lastMachineSeq == 4)
    }

    @Test func epochChangeTriggersResyncRequiredAndMarksSessionDetailsStale() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession(sessionId: "sess-1", sessionSeq: 5)

        // Seed initial epoch-1 snapshot and a hydrated session detail
        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-1",
                machineSeq: 10,
                machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 10),
                projects: [TestFixtures.makeProject(projectId: "proj-1")],
                sessions: [session],
                generatedAt: "2026-12-10T10:05:00Z"
            ),
            markSessionDetailsStale: false
        )
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "epoch-1",
                sessionSeq: 5,
                session: session,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [],
                recentEvents: [],
                draftSnapshot: nil,
                generatedAt: "2026-12-10T10:05:00Z"
            )
        )
        #expect(store.sessionDetailsById["sess-1"]?.isStale == false)

        // Receive sync.resync_required with new epoch-2
        let newSnapshot = KotoMachineDirectorySnapshot(
            epochId: "epoch-2",
            machineSeq: 2,
            machine: TestFixtures.makeMachineState(epochId: "epoch-2", machineSeq: 2),
            projects: [TestFixtures.makeProject(projectId: "proj-2", name: "Beta")],
            sessions: [session],
            generatedAt: "2026-12-10T10:10:00Z"
        )
        let resyncPayload = KotoResyncRequiredPayload(
            reason: .epochMismatch,
            expectedEpochId: "epoch-2",
            requestedEpochId: "epoch-1",
            latestMachineSeq: 2,
            snapshot: newSnapshot
        )
        let resyncEvent = KotoEventFrame(
            channel: "events",
            event: "sync.resync_required",
            seq: 2,
            epochId: "epoch-2",
            timestamp: "2026-12-10T10:10:00Z",
            payload: try KotoJSONCodec.encodeToObject(resyncPayload)
        )

        store.applyMachineEvent(resyncEvent)

        #expect(store.epochId == "epoch-2")
        #expect(store.lastMachineSeq == 2)
        #expect(store.projectsById["proj-1"] == nil)
        #expect(store.projectsById["proj-2"]?.name == "Beta")
        #expect(store.sessionDetailsById["sess-1"]?.isStale == true)
        #expect(store.lastNotice == .resyncedDirectory(reason: .epochMismatch))
    }

    @Test func generationSpeedRespectsOrderAndExplicitClear() throws {
        let store = KotoStore(ephemeralFlushInterval: .zero)
        let sample = KotoGenerationSpeed(turnId: "t", tps: 12, generationMs: 500, outputTokens: 6, estimated: false)
        let encoded = try KotoJSONCodec.encodeToValue(sample)
        func send(_ value: KotoJSONValue, _ second: Int) {
            let timestamp = "2027-01-02T10:00:0\(second)Z"
            store.enqueueEphemeral(KotoEphemeralFrame(
                channel: "session:s", event: "turn.generation_speed",
                payload: ["sessionId": .string("s"), "turnId": .string("t"),
                          "generationSpeed": value, "updatedAt": .string(timestamp)],
                timestamp: timestamp
            ))
        }
        send(encoded, 2)
        #expect(store.sessionDetailsById["s"]?.generationSpeed == sample)
        send(.null, 1)
        #expect(store.sessionDetailsById["s"]?.generationSamples == [12])
        send(.null, 3)
        send(encoded, 2)
        #expect(store.sessionDetailsById["s"]?.generationSpeed == nil)
        #expect(store.sessionDetailsById["s"]?.generationSamples == nil)
    }

    @Test func turnDraftSnapshotContinuesIntoEphemeralDeltasWithChunkDeduplicationAndBatching() throws {
        // Use a large flush interval so we can assert batching explicitly via flushPendingEphemerals()
        let store = KotoStore(ephemeralFlushInterval: .seconds(10))

        // 1. turn_draft_snapshot flushes immediately
        let draftSnapshot = KotoTurnDraftSnapshotPayload(
            sessionId: "sess-1",
            turnId: "turn-1",
            text: "Hello ",
            thinking: "Plan: ",
            toolCalls: [],
            chunkIndex: 5,
            updatedAt: "2026-12-10T10:00:01Z"
        )
        store.enqueueEphemeral(
            KotoEphemeralFrame(
                channel: "session:sess-1",
                event: "turn_draft_snapshot",
                payload: try KotoJSONCodec.encodeToObject(draftSnapshot),
                chunkIndex: 5,
                timestamp: "2026-12-10T10:00:01Z"
            )
        )

        #expect(store.sessionDetailsById["sess-1"]?.activeDraft?.text == "Hello ")
        #expect(store.sessionDetailsById["sess-1"]?.activeDraft?.lastChunkIndex == 5)

        // 2. Stale delta (chunkIndex 5 <= 5) + valid deltas (6, 7) + tool call delta (8) are batched
        store.enqueueEphemeral(
            KotoEphemeralFrame(
                channel: "session:sess-1",
                event: "turn.text_delta",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoTurnStreamDeltaPayload(sessionId: "sess-1", turnId: "turn-1", delta: "DUPLICATE", chunkIndex: 5)
                ),
                chunkIndex: 5
            )
        )
        store.enqueueEphemeral(
            KotoEphemeralFrame(
                channel: "session:sess-1",
                event: "turn.text_delta",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoTurnStreamDeltaPayload(sessionId: "sess-1", turnId: "turn-1", delta: "World!", chunkIndex: 6)
                ),
                chunkIndex: 6
            )
        )
        store.enqueueEphemeral(
            KotoEphemeralFrame(
                channel: "session:sess-1",
                event: "turn.thinking_delta",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoTurnStreamDeltaPayload(sessionId: "sess-1", turnId: "turn-1", delta: "step 1", chunkIndex: 7)
                ),
                chunkIndex: 7
            )
        )
        store.enqueueEphemeral(
            KotoEphemeralFrame(
                channel: "session:sess-1",
                event: "turn.tool_call_delta",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoTurnToolCallDeltaPayload(
                        sessionId: "sess-1",
                        turnId: "turn-1",
                        toolCall: KotoToolCallSummary(toolCallId: "tc-9", title: "read_file", status: .inProgress),
                        chunkIndex: 8
                    )
                ),
                chunkIndex: 8
            )
        )

        // Not flushed yet (batched!)
        #expect(store.sessionDetailsById["sess-1"]?.activeDraft?.text == "Hello ")

        // Flush batch
        store.flushPendingEphemerals()

        let draft = store.sessionDetailsById["sess-1"]?.activeDraft
        #expect(draft?.text == "Hello World!")
        #expect(draft?.thinking == "Plan: step 1")
        #expect(draft?.toolCalls.count == 1)
        #expect(draft?.toolCalls.first?.toolCallId == "tc-9")
        #expect(draft?.lastChunkIndex == 8)

        // Authoritative turn.completed clears activeDraft
        let turnEnded = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.turn.completed",
            seq: 12,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:00:05Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionTurnEndedPayload(
                    sessionId: "sess-1",
                    turnId: "turn-1",
                    status: .completed,
                    completedAt: "2026-12-10T10:00:05Z"
                )
            )
        )
        store.applySessionEvent(turnEnded)
        #expect(store.sessionDetailsById["sess-1"]?.activeDraft == nil)
    }

    @Test func clientActionIdPendingBubblePromotesInPlaceAndShowsFailureStateOnRPCError() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50100, loopbackToken: "tok-prompt", epochId: "epoch-1")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        final class ServerState: @unchecked Sendable {
            var shouldFailPrompt = false
            var nextSeq = 7
        }
        let serverState = ServerState()

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(
                        KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .machine,
                            capabilities: ["stream-mux", "sessions"],
                            epochId: "epoch-1"
                        )
                    ))
                case .sub(let sub) where sub.channel == "events":
                    let ack = KotoMachineSubscribeAckResult(mode: .upToDate, epochId: "epoch-1", machineSeq: 1)
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req) where req.method == "machine.directory.snapshot":
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: "epoch-1",
                        machineSeq: 1,
                        machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                        projects: [TestFixtures.makeProject()],
                        sessions: [TestFixtures.makeSession()],
                        generatedAt: "2026-12-10T10:00:00Z"
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                case .req(let req) where req.method == "session.prompt":
                    if serverState.shouldFailPrompt {
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: false,
                            error: KotoError(code: .conflict, message: "Daemon is draining", retryable: true)
                        )))
                    } else {
                        let actionId = req.clientActionId!
                        let promptText: String
                        if case .string(let value) = req.params?["prompt"] {
                            promptText = value
                        } else {
                            promptText = "Ship it"
                        }
                        let seq = serverState.nextSeq
                        serverState.nextSeq += 1
                        let turn = KotoSessionTurn(
                            turnId: "turn-\(seq)",
                            sessionId: "sess-1",
                            status: .running,
                            prompt: promptText,
                            runtimeMode: .approvalRequired,
                            interactionMode: .default,
                            clientActionId: actionId,
                            createdAt: "2026-12-10T10:05:00Z"
                        )
                        let res = KotoSessionPromptResult(
                            sessionId: "sess-1",
                            turn: turn,
                            queued: false,
                            epochId: "epoch-1",
                            sessionSeq: seq
                        )
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                        // Push authoritative session.user_message with matching clientActionId
                        let userEvent = KotoEventFrame(
                            channel: "session:sess-1",
                            event: "session.user_message",
                            seq: seq,
                            epochId: "epoch-1",
                            timestamp: "2026-12-10T10:05:00Z",
                            payload: try! KotoJSONCodec.encodeToObject(
                                KotoSessionUserMessagePayload(
                                    sessionId: "sess-1",
                                    turnId: "turn-\(seq)",
                                    text: promptText,
                                    clientActionId: actionId
                                )
                            ),
                            clientActionId: actionId
                        )
                        conn.pushServerFrame(.event(userEvent))
                    }
                default:
                    break
                }
            }
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        let store = KotoStore(router: router)
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain { !store.isReadOnly && store.machine != nil })

        // 1. Happy path: pending bubble promotes IN-PLACE on authoritative event
        store.setComposerDraft("Ship it", for: "sess-1")
        let actionId1 = "act-promote-1"
        _ = try await store.sendPrompt(sessionId: "sess-1", prompt: "Ship it", clientActionId: actionId1)
        #expect(store.composerDraft(for: "sess-1") == "")

        let promoted = await waitUntilMain {
            guard let entry = store.sessionDetailsById["sess-1"]?.transcript.first(where: { $0.id == "action:\(actionId1)" }),
                  case .userMessage(_, _, _, .confirmed(let seq), _) = entry.kind else {
                return false
            }
            return seq == 7
        }
        #expect(promoted)
        // Only 1 bubble — promoted in-place, never duplicated!
        let userBubbles = store.sessionDetailsById["sess-1"]?.transcript.filter { $0.id == "action:\(actionId1)" } ?? []
        #expect(userBubbles.count == 1)

        // 2. Failure path: RPC error marks the pending bubble as .failed
        serverState.shouldFailPrompt = true
        let actionId2 = "act-fail-2"
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.sendPrompt(sessionId: "sess-1", prompt: "Will fail", clientActionId: actionId2)
        }
        let failedEntry = store.sessionDetailsById["sess-1"]?.transcript.first { $0.id == "action:\(actionId2)" }
        if case .userMessage(let text, _, let cid, .failed(let err), _) = failedEntry?.kind {
            #expect(text == "Will fail")
            #expect(cid == actionId2)
            #expect(err.code == .conflict)
        } else {
            Issue.record("Expected failed user message bubble, got \(String(describing: failedEntry))")
        }

        // 3. Retry path: retrying the failed bubble resends with a fresh action id without wiping current composer draft
        store.setComposerDraft("Unrelated draft in composer", for: "sess-1")
        serverState.shouldFailPrompt = false
        _ = try await store.retryFailedUserMessage(sessionId: "sess-1", entryId: "action:\(actionId2)")
        #expect(store.composerDraft(for: "sess-1") == "Unrelated draft in composer")

        let retriedConfirmed = await waitUntilMain {
            let transcript = store.sessionDetailsById["sess-1"]?.transcript ?? []
            let oldStillPresent = transcript.contains { $0.id == "action:\(actionId2)" }
            let confirmedRetry = transcript.contains { entry in
                if case .userMessage(let text, _, _, .confirmed, _) = entry.kind {
                    return text == "Will fail"
                }
                return false
            }
            return !oldStillPresent && confirmedRetry
        }
        #expect(retriedConfirmed)

        await store.stop()
    }

    @Test func runtimeRequestResolvedEventAndAlreadyResolvedErrorEliminateGhostCards() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50200, loopbackToken: "tok-rr", epochId: "epoch-1")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(
                        KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .machine,
                            capabilities: ["stream-mux", "runtime-requests"],
                            epochId: "epoch-1"
                        )
                    ))
                case .sub(let sub) where sub.channel == "events":
                    let ack = KotoMachineSubscribeAckResult(mode: .upToDate, epochId: "epoch-1", machineSeq: 1)
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req) where req.method == "machine.directory.snapshot":
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: "epoch-1",
                        machineSeq: 1,
                        machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                        projects: [],
                        sessions: [TestFixtures.makeSession()],
                        generatedAt: "2026-12-10T10:00:00Z"
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                case .req(let req) where req.method == "session.runtime_request.respond":
                    // Simulate another device winning CAS first
                    conn.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: false,
                        error: KotoError(
                            code: .alreadyResolved,
                            message: "RuntimeRequest already resolved",
                            retryable: false
                        )
                    )))
                default:
                    break
                }
            }
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        let store = KotoStore(router: router)
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain { !store.isReadOnly })

        // Create two pending RuntimeRequests via authoritative events
        let rr1 = TestFixtures.makeRuntimeRequest(requestId: "rr-1")
        let rr2 = TestFixtures.makeRuntimeRequest(requestId: "rr-2")

        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-1",
            event: "session.runtime_request.created",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:03:00Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionRuntimeRequestCreatedPayload(sessionId: "sess-1", turnId: "turn-1", request: rr1)
            )
        ))
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-1",
            event: "session.runtime_request.created",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:03:01Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionRuntimeRequestCreatedPayload(sessionId: "sess-1", turnId: "turn-1", request: rr2)
            )
        ))

        #expect(store.pendingRuntimeRequests.count == 2)

        // 1. rr-1 resolved by server event
        let rr1Resolved = TestFixtures.makeRuntimeRequest(requestId: "rr-1", status: .resolved, decision: .accept)
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-1",
            event: "session.runtime_request.resolved",
            seq: 3,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:03:05Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionRuntimeRequestResolvedPayload(sessionId: "sess-1", turnId: "turn-1", request: rr1Resolved)
            )
        ))

        #expect(store.pendingRuntimeRequestsById["rr-1"] == nil)
        #expect(store.sessionDetailsById["sess-1"]?.pendingRuntimeRequests.map(\.requestId) == ["rr-2"])

        // 2. rr-2 responds and receives `already_resolved` -> silently converges without throwing, zero ghost cards!
        try await store.respondToRuntimeRequest(sessionId: "sess-1", requestId: "rr-2", decision: .accept)
        #expect(store.pendingRuntimeRequests.isEmpty)
        #expect(store.sessionDetailsById["sess-1"]?.pendingRuntimeRequests.isEmpty == true)
        #expect(store.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "rr-2"))

        await store.stop()
    }

    @Test func disconnectedModeIsReadOnlyWhilePreservingComposerDrafts() async throws {
        let store = KotoStore()
        #expect(store.isReadOnly == true)

        // Composer drafts still work offline
        store.setComposerDraft("Draft while offline", for: "sess-1")
        #expect(store.composerDraft(for: "sess-1") == "Draft while offline")

        // Write operations are blocked when disconnected
        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            _ = try await store.registerProject(rootPath: "/tmp")
        }
        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            _ = try await store.sendPrompt(sessionId: "sess-1", prompt: "hello")
        }
        await #expect(throws: KotoCoreError.readOnlyDisconnected) {
            try await store.respondToRuntimeRequest(sessionId: "sess-1", requestId: "rr-1", decision: .accept)
        }
        // Draft was not cleared by failed sendPrompt
        #expect(store.composerDraft(for: "sess-1") == "Draft while offline")
    }

    @Test func liveSessionEventWithNewEpochTriggersResyncAndRecoversCleanly() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50400, loopbackToken: "tok-sess-epoch", epochId: "epoch-1")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        final class ServerState: @unchecked Sendable {
            private let lock = NSLock()
            var currentEpoch = "epoch-1"
            var connection: MockLoopbackConnection?

            func setEpoch(_ epoch: String) { lock.withLock { currentEpoch = epoch } }
            func getEpoch() -> String { lock.withLock { currentEpoch } }
            func setConnection(_ conn: MockLoopbackConnection) { lock.withLock { connection = conn } }
            func getConnection() -> MockLoopbackConnection? { lock.withLock { connection } }
        }
        let state = ServerState()

        let dialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, conn in
                let epoch = state.getEpoch()
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(
                        KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .machine,
                            capabilities: ["stream-mux", "sessions"],
                            epochId: epoch
                        )
                    ))
                case .sub(let sub) where sub.channel == "events":
                    let ack = KotoMachineSubscribeAckResult(mode: .upToDate, epochId: epoch, machineSeq: 1)
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req) where req.method == "machine.directory.snapshot":
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: epoch,
                        machineSeq: 1,
                        machine: TestFixtures.makeMachineState(epochId: epoch, machineSeq: 1),
                        projects: [TestFixtures.makeProject()],
                        sessions: [TestFixtures.makeSession(sessionId: "sess-1", sessionSeq: epoch == "epoch-1" ? 2 : 1)],
                        generatedAt: "2026-12-10T10:00:00Z"
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                case .sub(let sub) where sub.channel == "session:sess-1":
                    let ack = KotoSessionSubscribeAckResult(
                        mode: .upToDate,
                        epochId: epoch,
                        sessionId: "sess-1",
                        sessionSeq: epoch == "epoch-1" ? 2 : 1,
                        hasActiveTurn: false
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req) where req.method == "session.snapshot":
                    let seq = epoch == "epoch-1" ? 2 : 1
                    let ev = KotoEventFrame(
                        channel: "session:sess-1",
                        event: "session.assistant_message",
                        seq: seq,
                        epochId: epoch,
                        timestamp: "2026-12-10T10:01:00Z",
                        payload: try! KotoJSONCodec.encodeToObject(
                            KotoSessionAssistantMessagePayload(
                                sessionId: "sess-1",
                                turnId: "turn-\(epoch)",
                                text: "Snapshot from \(epoch)"
                            )
                        )
                    )
                    let snap = KotoSessionSnapshot(
                        epochId: epoch,
                        sessionSeq: seq,
                        session: TestFixtures.makeSession(sessionId: "sess-1", sessionSeq: seq),
                        activeTurn: nil,
                        queuedTurns: [],
                        pendingRuntimeRequests: [],
                        recentEvents: [ev],
                        draftSnapshot: nil,
                        generatedAt: "2026-12-10T10:01:00Z"
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                default:
                    break
                }
            }
            state.setConnection(conn)
            return conn
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        let store = KotoStore(router: router)
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain { !store.isReadOnly && store.epochId == "epoch-1" })
        try await store.openSession("sess-1")
        #expect(store.sessionDetailsById["sess-1"]?.epochId == "epoch-1")
        #expect(store.sessionDetailsById["sess-1"]?.lastSessionSeq == 2)
        #expect(store.sessionDetailsById["sess-1"]?.isStale == false)

        // Machine transitions to epoch-2 and pushes a live session event with the new epochId
        state.setEpoch("epoch-2")
        let newEpochEvent = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.assistant_message",
            seq: 1,
            epochId: "epoch-2",
            timestamp: "2026-12-10T10:05:00Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionAssistantMessagePayload(sessionId: "sess-1", turnId: "turn-epoch-2", text: "Snapshot from epoch-2")
            )
        )
        state.getConnection()?.pushServerFrame(.event(newEpochEvent))

        // Store must automatically resync directory + session and clear stale flag
        let recovered = await waitUntilMain {
            store.epochId == "epoch-2"
                && store.sessionDetailsById["sess-1"]?.epochId == "epoch-2"
                && store.sessionDetailsById["sess-1"]?.isStale == false
                && store.sessionDetailsById["sess-1"]?.isSubscribed == true
                && store.sessionDetailsById["sess-1"]?.lastSessionSeq == 1
        }
        #expect(recovered)

        // Subsequent live session event in epoch-2 (seq 2) must be applied, not dropped
        let followUpEvent = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.assistant_message",
            seq: 2,
            epochId: "epoch-2",
            timestamp: "2026-12-10T10:05:05Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionAssistantMessagePayload(sessionId: "sess-1", turnId: "turn-epoch-2", text: "Follow-up after resync")
            )
        )
        state.getConnection()?.pushServerFrame(.event(followUpEvent))

        let receivedFollowUp = await waitUntilMain {
            store.sessionDetailsById["sess-1"]?.lastSessionSeq == 2
                && store.sessionDetailsById["sess-1"]?.transcript.count == 2
        }
        #expect(receivedFollowUp)

        await store.stop()
    }

    @Test func warmCacheEpochChangeViaSubscribedAckResetsSnapshotAndCursor() async throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let oldSession = TestFixtures.makeSession(sessionId: "sess-1", projectId: "proj-old", title: "Old Session", sessionSeq: 4)
        try cache.saveDirectoryState(
            epochId: "epoch-1",
            lastMachineSeq: 50,
            machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 50),
            projects: [TestFixtures.makeProject(projectId: "proj-old", name: "Old Project")],
            sessions: [oldSession],
            replaceAll: true
        )
        try cache.saveSessionDetail(
            SessionDetailState(
                sessionId: "sess-1",
                epochId: "epoch-1",
                lastSessionSeq: 4,
                isStale: false
            )
        )

        let discovery = TestFixtures.makeDiscovery(port: 50410, loopbackToken: "tok-warm-epoch", epochId: "epoch-2")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        final class ConnectionBox: @unchecked Sendable {
            private let lock = NSLock()
            var conn: MockLoopbackConnection?
            func set(_ c: MockLoopbackConnection) { lock.withLock { conn = c } }
            func get() -> MockLoopbackConnection? { lock.withLock { conn } }
        }
        let connBox = ConnectionBox()

        let dialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(
                        KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .machine,
                            capabilities: ["stream-mux", "projects", "sessions"],
                            epochId: "epoch-2"
                        )
                    ))
                case .sub(let sub) where sub.channel == "events":
                    // Returns .subscribed(ack) with new epoch-2 and lower machineSeq = 2
                    let ack = KotoMachineSubscribeAckResult(mode: .upToDate, epochId: "epoch-2", machineSeq: 2)
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req) where req.method == "machine.directory.snapshot":
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: "epoch-2",
                        machineSeq: 2,
                        machine: TestFixtures.makeMachineState(epochId: "epoch-2", machineSeq: 2),
                        projects: [TestFixtures.makeProject(projectId: "proj-new", name: "New Epoch Project")],
                        sessions: [TestFixtures.makeSession(sessionId: "sess-1", projectId: "proj-new", title: "Fresh Session")],
                        generatedAt: "2026-12-10T10:10:00Z"
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                default:
                    break
                }
            }
            connBox.set(conn)
            return conn
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        let store = KotoStore(router: router, cache: cache)

        // Confirm warm cache hydrated before connect
        #expect(store.machine != nil)
        #expect(store.epochId == "epoch-1")
        #expect(store.lastMachineSeq == 50)
        #expect(store.projectsById["proj-old"] != nil)

        store.start()
        defer { Task { await store.stop() } }

        let synced = await waitUntilMain {
            !store.isReadOnly
                && store.epochId == "epoch-2"
                && store.lastMachineSeq == 2
                && store.projectsById["proj-old"] == nil
                && store.projectsById["proj-new"]?.name == "New Epoch Project"
                && store.sessionDetailsById["sess-1"]?.isStale == true
        }
        #expect(synced)

        // Subsequent event at seq = 3 in epoch-2 must NOT be dropped (cursor was reset to 2, not stuck at 50)
        let proj3 = TestFixtures.makeProject(projectId: "proj-seq3", name: "Post-Reset Project")
        let ev3 = KotoEventFrame(
            channel: "events",
            event: "project.registered",
            seq: 3,
            epochId: "epoch-2",
            timestamp: "2026-12-10T10:11:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoProjectRegisteredPayload(project: proj3))
        )
        connBox.get()?.pushServerFrame(.event(ev3))

        let appliedSeq3 = await waitUntilMain {
            store.lastMachineSeq == 3 && store.projectsById["proj-seq3"]?.name == "Post-Reset Project"
        }
        #expect(appliedSeq3)

        await store.stop()
    }

    @Test func resyncRequiredPrunesOldEpochAndDeletedSessionPendingRuntimeRequests() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(cache: cache)

        let keptSession = TestFixtures.makeSession(sessionId: "sess-kept", sessionSeq: 3)
        let deletedSession = TestFixtures.makeSession(sessionId: "sess-deleted", sessionSeq: 2)

        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-1",
                machineSeq: 10,
                machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 10),
                projects: [TestFixtures.makeProject()],
                sessions: [keptSession, deletedSession],
                generatedAt: "2026-12-10T10:00:00Z"
            ),
            markSessionDetailsStale: false
        )

        let rrKept = TestFixtures.makeRuntimeRequest(requestId: "rr-kept", sessionId: "sess-kept")
        let rrDeleted = TestFixtures.makeRuntimeRequest(requestId: "rr-deleted", sessionId: "sess-deleted")

        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "epoch-1",
                sessionSeq: 3,
                session: keptSession,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [rrKept],
                recentEvents: [],
                draftSnapshot: nil,
                generatedAt: "2026-12-10T10:01:00Z"
            )
        )
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "epoch-1",
                sessionSeq: 2,
                session: deletedSession,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [rrDeleted],
                recentEvents: [],
                draftSnapshot: nil,
                generatedAt: "2026-12-10T10:01:00Z"
            )
        )

        #expect(store.pendingRuntimeRequestsById.count == 2)
        #expect(store.pendingRuntimeRequestsById["rr-kept"] != nil)
        #expect(store.pendingRuntimeRequestsById["rr-deleted"] != nil)

        // Receive sync.resync_required with epoch-2 where sess-deleted no longer exists
        let newSnapshot = KotoMachineDirectorySnapshot(
            epochId: "epoch-2",
            machineSeq: 1,
            machine: TestFixtures.makeMachineState(epochId: "epoch-2", machineSeq: 1),
            projects: [TestFixtures.makeProject()],
            sessions: [keptSession],
            generatedAt: "2026-12-10T10:10:00Z"
        )
        let resyncEvent = KotoEventFrame(
            channel: "events",
            event: "sync.resync_required",
            seq: 1,
            epochId: "epoch-2",
            timestamp: "2026-12-10T10:10:00Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoResyncRequiredPayload(
                    reason: .epochMismatch,
                    expectedEpochId: "epoch-2",
                    requestedEpochId: "epoch-1",
                    latestMachineSeq: 1,
                    snapshot: newSnapshot
                )
            )
        )

        store.applyMachineEvent(resyncEvent)

        // Deleted session detail must be pruned; kept session detail must be stale with cleared pending requests
        #expect(store.sessionDetailsById["sess-deleted"] == nil)
        #expect(store.sessionDetailsById["sess-kept"]?.isStale == true)
        #expect(store.sessionDetailsById["sess-kept"]?.pendingRuntimeRequests.isEmpty == true)
        #expect(store.pendingRuntimeRequestsById.isEmpty)
        #expect(store.pendingRuntimeRequests.isEmpty)

        // Verify cache also pruned deleted session detail and cleared pending requests
        let hydrated = try cache.loadHydrationState()
        #expect(hydrated.sessionDetails["sess-deleted"] == nil)
        #expect(hydrated.sessionDetails["sess-kept"]?.isStale == true)
        #expect(hydrated.sessionDetails["sess-kept"]?.pendingRuntimeRequests.isEmpty == true)
    }

    @Test func connectPopulatesMachineConfigFromMachine() async throws {
        let discovery = TestFixtures.makeDiscovery(port: 50420, loopbackToken: "tok-cfg", epochId: "epoch-1")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        let expectedConfig = KotoMachineConfigView(
            name: "MacBook Pro",
            localCeiling: .readOnly,
            maxRuntimeMode: .autoAcceptEdits,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false
        )

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(
                        KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .machine,
                            capabilities: ["stream-mux"],
                            epochId: "epoch-1"
                        )
                    ))
                case .sub(let sub) where sub.channel == "events":
                    let ack = KotoMachineSubscribeAckResult(mode: .upToDate, epochId: "epoch-1", machineSeq: 1)
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req) where req.method == "machine.directory.snapshot":
                    let snap = KotoMachineDirectorySnapshot(
                        epochId: "epoch-1",
                        machineSeq: 1,
                        machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                        projects: [],
                        sessions: [],
                        generatedAt: "2026-12-10T10:00:00Z"
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                case .req(let req) where req.method == "machine.config.get":
                    let res = KotoMachineConfigGetResult(config: expectedConfig)
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                default:
                    break
                }
            }
        }

        let router = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        let store = KotoStore(router: router)
        store.start()
        defer { Task { await store.stop() } }

        let loaded = await waitUntilMain {
            store.machineConfig == expectedConfig
        }
        #expect(loaded)
        #expect(store.machineConfig?.maxRuntimeMode == .autoAcceptEdits)

        await store.stop()
    }

    @Test func crossClientRuntimeRequestResolvedEventEmitsNoticeAndClearsPendingCard() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession(sessionId: "sess-1", status: .awaitingApproval)
        let pendingReq = KotoRuntimeRequest(
            requestId: "req-remote-1",
            sessionId: "sess-1",
            turnId: "turn-1",
            kind: .permission,
            status: .pending,
            title: "Run shell command",
            options: [],
            createdAt: "2026-12-10T10:00:00Z"
        )
        let resolvedReq = KotoRuntimeRequest(
            requestId: "req-remote-1",
            sessionId: "sess-1",
            turnId: "turn-1",
            kind: .permission,
            status: .resolved,
            title: "Run shell command",
            options: [],
            decision: .accept,
            resolvedByClientActionId: "other-device-action-1",
            createdAt: "2026-12-10T10:00:00Z",
            resolvedAt: "2026-12-10T10:00:05Z"
        )

        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "epoch-1",
                sessionSeq: 1,
                session: session,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [pendingReq],
                recentEvents: [],
                draftSnapshot: nil,
                generatedAt: "2026-12-10T10:00:00Z"
            )
        )
        #expect(store.pendingRuntimeRequests.count == 1)
        #expect(store.lastNotice == nil)

        // Another client resolves the Runtime Request -> live event arrives
        let resolvedEvent = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.runtime_request.resolved",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:00:05Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionRuntimeRequestResolvedPayload(
                    sessionId: "sess-1",
                    turnId: "turn-1",
                    request: resolvedReq
                )
            )
        )
        store.applySessionEvent(resolvedEvent)

        #expect(store.pendingRuntimeRequests.isEmpty)
        #expect(store.sessionDetailsById["sess-1"]?.pendingRuntimeRequests.isEmpty == true)
        #expect(store.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "req-remote-1"))

        store.clearNotice()
        #expect(store.lastNotice == nil)

        // Historical snapshot replay of created + resolved must NOT fire a spurious notice
        let histCreated = KotoEventFrame(
            channel: "session:sess-2",
            event: "session.runtime_request.created",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-10T09:00:00Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionRuntimeRequestCreatedPayload(
                    sessionId: "sess-2",
                    turnId: "turn-h",
                    request: KotoRuntimeRequest(
                        requestId: "req-hist",
                        sessionId: "sess-2",
                        turnId: "turn-h",
                        kind: .permission,
                        status: .pending,
                        title: "Historical",
                        options: [],
                        createdAt: "2026-12-10T09:00:00Z"
                    )
                )
            )
        )
        let histResolved = KotoEventFrame(
            channel: "session:sess-2",
            event: "session.runtime_request.resolved",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-10T09:00:05Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionRuntimeRequestResolvedPayload(
                    sessionId: "sess-2",
                    turnId: "turn-h",
                    request: KotoRuntimeRequest(
                        requestId: "req-hist",
                        sessionId: "sess-2",
                        turnId: "turn-h",
                        kind: .permission,
                        status: .resolved,
                        title: "Historical",
                        options: [],
                        decision: .accept,
                        resolvedByClientActionId: "other-hist-action",
                        createdAt: "2026-12-10T09:00:00Z",
                        resolvedAt: "2026-12-10T09:00:05Z"
                    )
                )
            )
        )
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "epoch-1",
                sessionSeq: 2,
                session: TestFixtures.makeSession(sessionId: "sess-2"),
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [],
                recentEvents: [histCreated, histResolved],
                draftSnapshot: nil,
                generatedAt: "2026-12-10T09:01:00Z"
            )
        )
        #expect(store.lastNotice == nil)
    }

    @Test func reconnectMidTurnAndQueueTransitionHasZeroDuplicateBubblesAndZeroGhostCards() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession(sessionId: "sess-1", status: .running)
        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-1",
                machineSeq: 1,
                machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                projects: [TestFixtures.makeProject()],
                sessions: [session],
                generatedAt: "2026-12-10T10:00:00Z"
            ),
            markSessionDetailsStale: false
        )

        // 1. User message + non-queued turn start + queued turn 2
        let userMsg1 = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.user_message",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:00:01Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionUserMessagePayload(sessionId: "sess-1", turnId: "turn-1", text: "First prompt", clientActionId: "act-1")
            ),
            clientActionId: "act-1"
        )
        let turn1Started = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.turn.started",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:00:01Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionTurnStartedPayload(sessionId: "sess-1", turnId: "turn-1", startedAt: "2026-12-10T10:00:01Z")
            )
        )
        let queuedTurn2 = KotoSessionTurn(
            turnId: "turn-2",
            sessionId: "sess-1",
            status: .queued,
            prompt: "Second queued prompt",
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            clientActionId: "act-2",
            createdAt: "2026-12-10T10:00:02Z"
        )
        let turn2Queued = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.turn.queued",
            seq: 3,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:00:02Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionTurnQueuedPayload(sessionId: "sess-1", turn: queuedTurn2)
            )
        )

        store.applySessionEvent(userMsg1)
        store.applySessionEvent(turn1Started)
        store.applySessionEvent(turn2Queued)

        #expect(store.sessionDetailsById["sess-1"]?.activeTurn?.turnId == "turn-1")
        #expect(store.sessionDetailsById["sess-1"]?.queuedTurns.count == 1)

        // 2. Simulate reconnect draft snapshot + duplicate old seq replay
        let draftSnap = KotoEphemeralFrame(
            channel: "session:sess-1",
            event: "turn_draft_snapshot",
            payload: try KotoJSONCodec.encodeToObject(
                KotoTurnDraftSnapshotPayload(
                    sessionId: "sess-1",
                    turnId: "turn-1",
                    text: "Recovered partial reply",
                    thinking: "Thinking...",
                    toolCalls: [],
                    chunkIndex: 4,
                    updatedAt: "2026-12-10T10:00:03Z"
                )
            ),
            timestamp: "2026-12-10T10:00:03Z"
        )
        store.applyEphemeralBatch([draftSnap])
        // Replaying old seq 1 must be deduplicated -> still only 1 user message bubble
        store.applySessionEvent(userMsg1)

        let userMessages = store.sessionDetailsById["sess-1"]?.transcript.filter {
            if case .userMessage = $0.kind { return true }
            return false
        } ?? []
        #expect(userMessages.count == 1)
        #expect(store.sessionDetailsById["sess-1"]?.activeDraft?.text == "Recovered partial reply")

        // 3. Turn 1 completes -> Turn 2 starts from queue
        let turn1Done = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.turn.completed",
            seq: 4,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:00:05Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionTurnEndedPayload(
                    sessionId: "sess-1",
                    turnId: "turn-1",
                    status: .completed,
                    stopReason: "end_turn",
                    completedAt: "2026-12-10T10:00:05Z"
                )
            )
        )
        let turn2Started = KotoEventFrame(
            channel: "session:sess-1",
            event: "session.turn.started",
            seq: 5,
            epochId: "epoch-1",
            timestamp: "2026-12-10T10:00:06Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionTurnStartedPayload(sessionId: "sess-1", turnId: "turn-2", startedAt: "2026-12-10T10:00:06Z")
            )
        )
        store.applySessionEvent(turn1Done)
        store.applySessionEvent(turn2Started)

        #expect(store.sessionDetailsById["sess-1"]?.activeTurn?.turnId == "turn-2")
        #expect(store.sessionDetailsById["sess-1"]?.queuedTurns.isEmpty == true)
        #expect(store.sessionDetailsById["sess-1"]?.activeDraft == nil)
    }

    @Test func codexRichEventsAndTelemetryMergeReduceIntoSessionDetail() async throws {
        let store = KotoStore()

        let planPayload = KotoSessionPlanUpdatedPayload(
            sessionId: "sess-codex",
            turnId: "turn-1",
            explanation: "Codex execution plan",
            steps: [
                KotoSessionPlanStep(step: "Analyze repo", status: .completed),
                KotoSessionPlanStep(step: "Write adapter", status: .inProgress),
            ],
            updatedAt: "2026-12-10T11:00:00Z"
        )
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-codex",
            event: "session.plan.updated",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-10T11:00:00Z",
            payload: try KotoJSONCodec.encodeToObject(planPayload)
        ))

        let diffPayload = KotoSessionDiffUpdatedPayload(
            sessionId: "sess-codex",
            turnId: "turn-1",
            diffHash: "abc123",
            files: [
                KotoSessionDiffFileSummary(path: "src/codex.ts", status: .added, additions: 40, deletions: 0),
            ],
            totalAdditions: 40,
            totalDeletions: 0,
            updatedAt: "2026-12-10T11:00:02Z"
        )
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-codex",
            event: "session.diff.updated",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-10T11:00:02Z",
            payload: try KotoJSONCodec.encodeToObject(diffPayload)
        ))

        // First telemetry event carries tokenUsage only; second carries quota only -> merged!
        let tokenTelemetry = KotoSessionTelemetryUpdatedPayload(
            sessionId: "sess-codex",
            turnId: "turn-1",
            tokenUsage: KotoSessionTokenUsage(
                totalTokens: 3200,
                inputTokens: 2500,
                outputTokens: 700,
                modelContextWindow: 200_000
            ),
            updatedAt: "2026-12-10T11:00:03Z"
        )
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-codex",
            event: "session.telemetry.updated",
            seq: 3,
            epochId: "epoch-1",
            timestamp: "2026-12-10T11:00:03Z",
            payload: try KotoJSONCodec.encodeToObject(tokenTelemetry)
        ))

        let quotaTelemetry = KotoSessionTelemetryUpdatedPayload(
            sessionId: "sess-codex",
            turnId: "turn-1",
            quota: KotoSessionQuotaTelemetry(
                limitId: "codex-pro",
                primary: KotoSessionRateLimitWindow(usedPercent: 12.5, windowDurationMins: 300)
            ),
            updatedAt: "2026-12-10T11:00:04Z"
        )
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-codex",
            event: "session.telemetry.updated",
            seq: 4,
            epochId: "epoch-1",
            timestamp: "2026-12-10T11:00:04Z",
            payload: try KotoJSONCodec.encodeToObject(quotaTelemetry)
        ))

        let detail = try #require(store.sessionDetailsById["sess-codex"])
        #expect(detail.latestPlan?.steps.count == 2)
        #expect(detail.latestPlan?.steps[1].status == .inProgress)
        #expect(detail.latestDiff?.diffHash == "abc123")
        #expect(detail.latestDiff?.totalAdditions == 40)
        #expect(detail.latestTelemetry?.tokenUsage?.totalTokens == 3200)
        #expect(detail.latestTelemetry?.quota?.primary?.usedPercent == 12.5)
    }

    @Test func claudeSessionReducesTokenOnlyTelemetryAndHidesAbsentPlanDiffQuota() async throws {
        let store = KotoStore()

        let tokenOnly = KotoSessionTelemetryUpdatedPayload(
            sessionId: "sess-claude",
            turnId: "turn-1",
            tokenUsage: KotoSessionTokenUsage(
                totalTokens: 165,
                inputTokens: 120,
                outputTokens: 45
            ),
            updatedAt: "2026-12-10T11:10:00Z"
        )
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-claude",
            event: "session.telemetry.updated",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-10T11:10:00Z",
            payload: try KotoJSONCodec.encodeToObject(tokenOnly)
        ))

        let detail = try #require(store.sessionDetailsById["sess-claude"])
        #expect(detail.latestPlan == nil)
        #expect(detail.latestDiff == nil)
        #expect(detail.latestTelemetry?.tokenUsage?.totalTokens == 165)
        #expect(detail.latestTelemetry?.quota == nil)
    }

    @Test func sessionStrategyUpdatedPreservesBranchWorktreeAndHandoffMetadata() throws {
        let store = KotoStore()
        let handoffSource = KotoHandoffSourceSummary(
            sessionId: "sess-parent",
            harnessId: .antigravity,
            title: "Parent session",
            projectId: "proj-1",
            branch: "feat/parent",
            worktreeId: "wt-parent"
        )
        let session = KotoCodingSession(
            sessionId: "sess-meta",
            projectId: "proj-1",
            machineId: "machine-local",
            harnessId: .codex,
            harnessSessionId: "codex-1",
            title: "Child Handoff",
            cwd: "/tmp/wt/child",
            worktreeId: "wt-child",
            worktreePath: "/tmp/wt/child",
            branch: "feat/child-worktree",
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            origin: .handoff,
            handoffFromSessionId: "sess-parent",
            handoffSource: handoffSource,
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 1,
            activeTurnId: nil,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-11T10:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z",
            lastActivityAt: "2026-12-11T10:00:00Z"
        )

        store.applyMachineEvent(KotoEventFrame(
            channel: "events",
            event: "session.created",
            seq: 1,
            epochId: "epoch-1",
            timestamp: "2026-12-11T10:00:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoSessionCreatedPayload(session: session))
        ))

        let strategyPayload = KotoSessionStrategyUpdatedPayload(
            sessionId: "sess-meta",
            runtimeMode: .autoAcceptEdits,
            interactionMode: .plan
        )
        store.applySessionEvent(KotoEventFrame(
            channel: "session:sess-meta",
            event: "session.strategy.updated",
            seq: 2,
            epochId: "epoch-1",
            timestamp: "2026-12-11T10:01:00Z",
            payload: try KotoJSONCodec.encodeToObject(strategyPayload)
        ))

        let updated = try #require(store.sessionsById["sess-meta"])
        #expect(updated.runtimeMode == .autoAcceptEdits)
        #expect(updated.interactionMode == .plan)
        #expect(updated.branch == "feat/child-worktree")
        #expect(updated.worktreeId == "wt-child")
        #expect(updated.worktreePath == "/tmp/wt/child")
        #expect(updated.handoffFromSessionId == "sess-parent")
        #expect(updated.handoffSource == handoffSource)
    }

    @Test func sessionDeletedEventPurgesStoreCacheDraftsAndPendingRuntimeRequests() throws {
        let cache = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(cache: cache)
        let session = TestFixtures.makeSession(sessionId: "sess-del", status: .awaitingApproval)
        let req = TestFixtures.makeRuntimeRequest(requestId: "rr-del", sessionId: "sess-del")

        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-1",
                machineSeq: 2,
                machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 2),
                projects: [TestFixtures.makeProject()],
                sessions: [session],
                generatedAt: "2026-12-11T10:00:00Z"
            ),
            markSessionDetailsStale: false
        )
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "epoch-1",
                sessionSeq: 1,
                session: session,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [req],
                recentEvents: [],
                draftSnapshot: nil,
                generatedAt: "2026-12-11T10:00:00Z"
            )
        )
        store.setComposerDraft("unsent draft", for: "sess-del")
        #expect(store.pendingRuntimeRequestsById["rr-del"] != nil)

        store.applyMachineEvent(KotoEventFrame(
            channel: "events",
            event: "session.deleted",
            seq: 3,
            epochId: "epoch-1",
            timestamp: "2026-12-11T10:05:00Z",
            payload: try KotoJSONCodec.encodeToObject(
                KotoSessionDeletedPayload(
                    sessionId: "sess-del",
                    projectId: "proj-1",
                    machineId: "machine-local",
                    removedWorktree: false
                )
            )
        ))

        #expect(store.sessionsById["sess-del"] == nil)
        #expect(store.sessionDetailsById["sess-del"] == nil)
        #expect(store.pendingRuntimeRequestsById["rr-del"] == nil)
        #expect(store.composerDraft(for: "sess-del").isEmpty)

        // Verify persisted GRDB cache also purged session, detail, and draft
        let rehydrated = KotoStore(cache: cache)
        #expect(rehydrated.sessionsById["sess-del"] == nil)
        #expect(rehydrated.sessionDetailsById["sess-del"] == nil)
        #expect(rehydrated.composerDraft(for: "sess-del").isEmpty)
    }

    @Test func exclusiveWorktreeOwnershipHelperDistinguishesExclusiveAndSharedSessions() {
        let store = KotoStore()
        let wtExclusive = KotoManagedWorktree(
            worktreeId: "wt-only",
            projectId: "proj-1",
            machineId: "machine-local",
            slug: "feat-only",
            path: "/tmp/wt/only",
            branch: "feat/only",
            status: .active,
            createdAt: "2026-12-11T10:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z"
        )
        let wtShared = KotoManagedWorktree(
            worktreeId: "wt-shared",
            projectId: "proj-1",
            machineId: "machine-local",
            slug: "feat-shared",
            path: "/tmp/wt/shared",
            branch: "feat/shared",
            status: .active,
            createdAt: "2026-12-11T10:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z"
        )
        let s1 = KotoCodingSession(
            sessionId: "s-only",
            projectId: "proj-1",
            machineId: "machine-local",
            harnessId: .antigravity,
            title: "Only",
            cwd: wtExclusive.path,
            worktreeId: wtExclusive.worktreeId,
            worktreePath: wtExclusive.path,
            branch: wtExclusive.branch,
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            origin: .user,
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 0,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: false,
            createdAt: "2026-12-11T10:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z",
            lastActivityAt: "2026-12-11T10:00:00Z"
        )
        let s2 = KotoCodingSession(
            sessionId: "s-sh-1",
            projectId: "proj-1",
            machineId: "machine-local",
            harnessId: .antigravity,
            title: "Shared 1",
            cwd: wtShared.path,
            worktreeId: wtShared.worktreeId,
            worktreePath: wtShared.path,
            branch: wtShared.branch,
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            origin: .user,
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 0,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: false,
            createdAt: "2026-12-11T10:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z",
            lastActivityAt: "2026-12-11T10:00:00Z"
        )
        let s3 = KotoCodingSession(
            sessionId: "s-sh-2",
            projectId: "proj-1",
            machineId: "machine-local",
            harnessId: .codex,
            title: "Shared 2",
            cwd: wtShared.path,
            worktreeId: wtShared.worktreeId,
            worktreePath: wtShared.path,
            branch: wtShared.branch,
            status: .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            origin: .user,
            capabilities: TestFixtures.makeCapabilities(),
            sessionSeq: 0,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: false,
            createdAt: "2026-12-11T10:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z",
            lastActivityAt: "2026-12-11T10:00:00Z"
        )

        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-1",
                machineSeq: 1,
                machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 1),
                projects: [TestFixtures.makeProject()],
                sessions: [s1, s2, s3],
                worktrees: [wtExclusive, wtShared],
                generatedAt: "2026-12-11T10:00:00Z"
            ),
            markSessionDetailsStale: false
        )

        #expect(store.exclusiveWorktree(forSessionId: "s-only")?.worktreeId == "wt-only")
        #expect(store.exclusiveWorktree(forSessionId: "s-sh-1") == nil)
        #expect(store.exclusiveWorktree(forSessionId: "s-sh-2") == nil)
    }
}
