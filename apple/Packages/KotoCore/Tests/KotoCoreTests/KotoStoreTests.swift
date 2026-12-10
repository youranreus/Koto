import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("KotoStore Layered Seq & Reducers")
@MainActor
struct KotoStoreTests {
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
                        let turn = KotoSessionTurn(
                            turnId: "turn-42",
                            sessionId: "sess-1",
                            status: .running,
                            prompt: "Ship it",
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
                            sessionSeq: 7
                        )
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                        // Push authoritative session.user_message with matching clientActionId
                        let userEvent = KotoEventFrame(
                            channel: "session:sess-1",
                            event: "session.user_message",
                            seq: 7,
                            epochId: "epoch-1",
                            timestamp: "2026-12-10T10:05:00Z",
                            payload: try! KotoJSONCodec.encodeToObject(
                                KotoSessionUserMessagePayload(
                                    sessionId: "sess-1",
                                    turnId: "turn-42",
                                    text: "Ship it",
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
                  case .userMessage(_, _, .confirmed(let seq)) = entry.kind else {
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
        if case .userMessage(let text, let cid, .failed(let err)) = failedEntry?.kind {
            #expect(text == "Will fail")
            #expect(cid == actionId2)
            #expect(err.code == .conflict)
        } else {
            Issue.record("Expected failed user message bubble, got \(String(describing: failedEntry))")
        }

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
}
