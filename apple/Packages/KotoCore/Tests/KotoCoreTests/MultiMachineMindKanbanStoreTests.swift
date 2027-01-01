import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Multi-Machine, Mind & Task Kanban KotoStore")
struct MultiMachineMindKanbanStoreTests {
    private func makeHubState(
        epochId: String = "hub-epoch-1",
        hubSeq: Int = 10
    ) -> KotoHubState {
        KotoHubState(
            hubId: "hub-1",
            status: .ok,
            epochId: epochId,
            hubSeq: hubSeq,
            protocolVersion: KotoProtocolMetadata.protocolVersion,
            connectedMachineCount: 2,
            connectedClientCount: 1,
            startedAt: "2026-12-11T08:00:00Z"
        )
    }

    private func makeHubCredential() -> HubCredential {
        HubCredential(
            hubId: "hub-1",
            deviceId: "client-mac-1",
            role: .client,
            credential: "hub-bearer-1",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-11T08:00:00Z"
        )
    }

    private func makeTask(
        taskId: String = "task-1",
        title: String = "Audit cross-machine sync",
        status: KotoKanbanTaskStatus = .todo,
        scheduledUntil: String? = nil,
        linkedMindSessionIds: [String] = []
    ) -> KotoKanbanTask {
        KotoKanbanTask(
            taskId: taskId,
            uri: "koto://kanban/\(taskId)",
            title: title,
            description: "Check dual-route invariants",
            status: status,
            priority: .high,
            labels: ["m3"],
            parentIds: [],
            scheduledUntil: scheduledUntil,
            scheduleReason: scheduledUntil != nil ? "Waiting for review" : nil,
            comments: [],
            linkedMindSessionIds: linkedMindSessionIds,
            createdAt: "2026-12-11T09:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z"
        )
    }

    private func makeMindSession(
        sessionId: String = "mind-1",
        title: String = "Daily Brief",
        status: KotoMindSessionStatus = .idle,
        unknownTurn: KotoMindUnknownTurn? = nil,
        linkedTaskIds: [String] = [],
        pinnedFocus: [KotoMindPinnedFocusItem]? = nil
    ) -> KotoMindSession {
        KotoMindSession(
            sessionId: sessionId,
            title: title,
            status: status,
            messageCount: 1,
            model: "claude-opus-4-6",
            provider: "anthropic",
            reasoningEffort: "high",
            unknownTurn: unknownTurn,
            linkedTaskIds: linkedTaskIds,
            pinnedFocus: pinnedFocus,
            createdAt: "2026-12-11T09:00:00Z",
            updatedAt: "2026-12-11T10:00:00Z"
        )
    }

    @Test @MainActor func earlierPageArrivingAfterLiveReplyPreservesBothAndDoesNotRollBack() throws {
        let store = KotoStore(cache: nil)
        let session = TestFixtures.makeSession(sessionId: "s", projectId: "p", machineId: "m", title: "History")
        func frame(_ seq: Int) throws -> KotoEventFrame {
            KotoEventFrame(channel: "session:s", event: "session.assistant_message", seq: seq,
                           epochId: "epoch", timestamp: "2026-12-11T10:00:00Z",
                           payload: try KotoJSONCodec.encodeToObject(KotoSessionAssistantMessagePayload(
                            sessionId: "s", turnId: "t-\(seq)", text: "消息 \(seq)"
                           )))
        }
        func snapshot(_ seq: Int) throws -> KotoSessionSnapshot {
            .init(epochId: "epoch", sessionSeq: seq, session: session, queuedTurns: [],
                  pendingRuntimeRequests: [], recentEvents: [try frame(seq)], generatedAt: session.createdAt)
        }
        store.applySessionSnapshot(try snapshot(3))
        store.applySessionSnapshot(try snapshot(2), history: [try frame(1)])
        let detail = try #require(store.sessionDetailsById["s"])
        #expect(detail.lastSessionSeq == 3)
        #expect(detail.transcript.compactMap(\.seq) == [1, 2, 3])
    }

    @Test @MainActor func isolatesLocalVsHubEpochRotationAndResyncRequiredSnapshots() async throws {
        let db = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(cache: db, ephemeralFlushInterval: .zero)

        let localMachine = TestFixtures.makeMachineState(machineId: "m-local", name: "MacBook", epochId: "local-ep-1", machineSeq: 5)
        let localProject = TestFixtures.makeProject(projectId: "p-local", machineId: "m-local", name: "Koto Mac")
        let localSession = TestFixtures.makeSession(sessionId: "s-local", projectId: "p-local", machineId: "m-local", title: "Local Work")

        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "local-ep-1",
                machineSeq: 5,
                machine: localMachine,
                projects: [localProject],
                sessions: [localSession],
                worktrees: [],
                generatedAt: "2026-12-11T10:00:00Z"
            ),
            markSessionDetailsStale: false
        )
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "local-ep-1",
                sessionSeq: 3,
                session: localSession,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [],
                recentEvents: [],
                draftSnapshot: KotoTurnDraftSnapshotPayload(
                    sessionId: "s-local",
                    turnId: "turn-local-1",
                    text: "Streaming local reply...",
                    thinking: "",
                    toolCalls: [],
                    chunkIndex: 1,
                    updatedAt: "2026-12-11T10:01:00Z"
                ),
                generatedAt: "2026-12-11T10:01:00Z"
            )
        )

        let remoteMachine = TestFixtures.makeMachineState(machineId: "m-remote", name: "Cloud Linux", epochId: "rem-ep-1", machineSeq: 8)
        let remoteProject = TestFixtures.makeProject(projectId: "p-remote", machineId: "m-remote", name: "Koto Linux")
        let remoteSession = TestFixtures.makeSession(sessionId: "s-remote", projectId: "p-remote", machineId: "m-remote", title: "Remote Build")

        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-ep-1",
                hubSeq: 20,
                hub: makeHubState(epochId: "hub-ep-1", hubSeq: 20),
                machines: [localMachine, remoteMachine],
                projects: [localProject, remoteProject],
                sessions: [localSession, remoteSession],
                generatedAt: "2026-12-11T10:02:00Z"
            ),
            markRemoteSessionDetailsStale: false
        )
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "rem-ep-1",
                sessionSeq: 2,
                session: remoteSession,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [],
                recentEvents: [],
                generatedAt: "2026-12-11T10:02:00Z"
            )
        )

        // Verify soft repoIdentity grouping across both machines!
        #expect(store.machines.map(\.machineId) == ["m-local", "m-remote"])
        #expect(store.repoProjectGroups.count == 1)
        #expect(store.repoProjectGroups.first?.repoIdentity == "github.com/youranreus/koto")
        #expect(store.repoProjectGroups.first?.machineIds.sorted() == ["m-local", "m-remote"])

        // 1. Hub emits sync.resync_required with NEW hubEpochId -> MUST NOT disturb local Machine or local Coding Session!
        let remoteMachineV2 = TestFixtures.makeMachineState(machineId: "m-remote", name: "Cloud Linux v2", epochId: "rem-ep-2", machineSeq: 1)
        let hubResyncPayload = KotoHubResyncRequiredPayload(
            reason: .epochMismatch,
            expectedEpochId: "hub-ep-2",
            requestedEpochId: "hub-ep-1",
            latestHubSeq: 1,
            snapshot: KotoHubDirectorySnapshot(
                epochId: "hub-ep-2",
                hubSeq: 1,
                hub: makeHubState(epochId: "hub-ep-2", hubSeq: 1),
                machines: [remoteMachineV2],
                projects: [remoteProject],
                sessions: [remoteSession],
                generatedAt: "2026-12-11T10:05:00Z"
            )
        )
        let hubResyncFrame = KotoEventFrame(
            channel: "events",
            event: "sync.resync_required",
            seq: 1,
            epochId: "hub-ep-2",
            timestamp: "2026-12-11T10:05:00Z",
            payload: try KotoJSONCodec.encodeToObject(hubResyncPayload)
        )
        store.applyHubEvent(hubResyncFrame)

        #expect(store.hubEpochId == "hub-ep-2")
        #expect(store.lastHubSeq == 1)
        #expect(store.machinesById["m-remote"]?.name == "Cloud Linux v2")
        #expect(store.sessionDetailsById["s-remote"]?.isStale == true)
        #expect(store.lastNotice == .resyncedHubDirectory(reason: .epochMismatch))

        // Local Machine state & active local Coding Session stream MUST be 100% intact!
        #expect(store.epochId == "local-ep-1")
        #expect(store.lastMachineSeq == 5)
        #expect(store.machine?.name == "MacBook")
        #expect(store.sessionDetailsById["s-local"]?.isStale == false)
        #expect(store.sessionDetailsById["s-local"]?.activeDraft?.text == "Streaming local reply...")

        // 2. Local Machine emits sync.resync_required with NEW local epochId -> MUST NOT disturb Hub/remote/Mind/Kanban!
        store.applyMindSessionsList([makeMindSession(sessionId: "mind-keep")])
        store.applyKanbanBoardSnapshot(
            KotoKanbanBoardSnapshot(
                boardId: "primary",
                columns: [KotoKanbanBoardColumn(status: .todo, title: "Todo", taskCount: 1)],
                tasks: [makeTask(taskId: "task-keep")],
                latestKanbanEventId: 1,
                unreadCount: 1,
                epochId: "hub-ep-2",
                hubSeq: 1,
                updatedAt: "2026-12-11T10:05:00Z"
            )
        )
        // Reset remote session detail stale flag so we can prove local resync doesn't mark it stale
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "rem-ep-2",
                sessionSeq: 1,
                session: remoteSession,
                activeTurn: nil,
                queuedTurns: [],
                pendingRuntimeRequests: [],
                recentEvents: [],
                generatedAt: "2026-12-11T10:05:30Z"
            )
        )
        #expect(store.sessionDetailsById["s-remote"]?.isStale == false)

        let localResyncPayload = KotoResyncRequiredPayload(
            reason: .epochMismatch,
            expectedEpochId: "local-ep-2",
            requestedEpochId: "local-ep-1",
            latestMachineSeq: 1,
            snapshot: KotoMachineDirectorySnapshot(
                epochId: "local-ep-2",
                machineSeq: 1,
                machine: TestFixtures.makeMachineState(machineId: "m-local", name: "MacBook Reloaded", epochId: "local-ep-2", machineSeq: 1),
                projects: [localProject],
                sessions: [localSession],
                worktrees: [],
                generatedAt: "2026-12-11T10:06:00Z"
            )
        )
        store.applyMachineEvent(
            KotoEventFrame(
                channel: "events",
                event: "sync.resync_required",
                seq: 1,
                epochId: "local-ep-2",
                timestamp: "2026-12-11T10:06:00Z",
                payload: try KotoJSONCodec.encodeToObject(localResyncPayload)
            )
        )

        #expect(store.epochId == "local-ep-2")
        #expect(store.sessionDetailsById["s-local"]?.isStale == true)
        // Hub, remote Machine, remote session detail, Mind & Kanban MUST be untouched!
        #expect(store.hubEpochId == "hub-ep-2")
        #expect(store.machinesById["m-remote"]?.name == "Cloud Linux v2")
        #expect(store.sessionDetailsById["s-remote"]?.isStale == false)
        #expect(store.mindSessionsById["mind-keep"] != nil)
        #expect(store.kanbanTasksById["task-keep"] != nil)
    }

    @Test @MainActor func mindSessionFullLifecycleStreamingPinsUnknownTurnSettingsAndMachineEnrollCode() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let db = try KotoCacheDatabase(inMemory: true)

        final class HubMockBox: @unchecked Sendable {
            private let lock = NSLock()
            var conn: MockLoopbackConnection?
            var receivedMethods: [String] = []
            var failNextSend: Bool = false

            func recordMethod(_ m: String) {
                lock.withLock { receivedMethods.append(m) }
            }

            func setConn(_ c: MockLoopbackConnection) {
                lock.withLock { conn = c }
            }

            func push(_ frame: KotoWireFrame) {
                lock.withLock { conn }?.pushServerFrame(frame)
            }

            func shouldFailSend() -> Bool {
                lock.withLock {
                    if failNextSend {
                        failNextSend = false
                        return true
                    }
                    return false
                }
            }

            func setFailNextSend() {
                lock.withLock { failNextSend = true }
            }
        }
        let box = HubMockBox()

        let hubDialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "mind-sessions", "mind-binding", "kanban-board", "hub-enroll"],
                        epochId: "hub-ep-1"
                    )))

                case .sub(let sub):
                    if sub.channel == "events" {
                        let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "hub-ep-1", hubSeq: 1)
                        c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                    } else if sub.channel.hasPrefix("session:") {
                        c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(["status": .string("subscribed")]))))
                    }

                case .req(let req):
                    box.recordMethod(req.method)
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-ep-1",
                            hubSeq: 1,
                            hub: KotoHubState(
                                hubId: "hub-1", status: .ok, epochId: "hub-ep-1", hubSeq: 1,
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                connectedMachineCount: 0, connectedClientCount: 1,
                                startedAt: "2026-12-11T08:00:00Z"
                            ),
                            machines: [], projects: [], sessions: [],
                            generatedAt: "2026-12-11T08:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))

                    case "mind.session.list":
                        let res = KotoMindSessionListResult(sessions: [], epochId: "hub-ep-1", hubSeq: 1)
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "kanban.board.get":
                        let board = KotoKanbanBoardSnapshot(
                            boardId: "primary",
                            columns: [KotoKanbanBoardColumn(status: .todo, title: "Todo", taskCount: 0)],
                            tasks: [],
                            latestKanbanEventId: 0,
                            unreadCount: 0,
                            epochId: "hub-ep-1",
                            hubSeq: 1,
                            updatedAt: "2026-12-11T08:00:00Z"
                        )
                        let res = KotoKanbanBoardGetResult(board: board)
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.binding.get", "mind.binding.update":
                        let name = (try? KotoJSONCodec.decode(KotoMindBindingUpdateParams.self, from: req.params ?? [:]))?.displayName ?? "小雨"
                        let res = KotoMindBindingStatus(status: "offline", displayName: name, bindingId: "b", sessionId: "s", adapter: "basic")
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.binding.pair":
                        let res = KotoMindBindingPairResult(code: "123456", expiresAt: "2026-12-29T00:00:00.000Z")
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "hub.enroll.issue_machine":
                        let res = KotoHubEnrollIssueMachineResult(
                            code: "otc-machine-42",
                            role: .machine,
                            enrollUri: "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=otc-machine-42&role=machine",
                            hubUrl: "https://hub.example.com",
                            expiresAt: "2026-12-11T10:20:00Z",
                            ttlSeconds: 600,
                            label: "Work Mac"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.session.create":
                        let s = KotoMindSession(
                            sessionId: "mind-s1",
                            title: "Planning",
                            status: .idle,
                            messageCount: 0,
                            linkedTaskIds: [],
                            pinnedFocus: [],
                            createdAt: "2026-12-11T10:00:00Z",
                            updatedAt: "2026-12-11T10:00:00Z"
                        )
                        let res = KotoMindSessionCreateResult(session: s, messages: [])
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.session.get":
                        let s = KotoMindSession(
                            sessionId: "mind-s1",
                            title: "Planning",
                            status: .idle,
                            messageCount: 0,
                            linkedTaskIds: [],
                            pinnedFocus: [],
                            createdAt: "2026-12-11T10:00:00Z",
                            updatedAt: "2026-12-11T10:00:00Z"
                        )
                        let res = KotoMindSessionGetResult(session: s, messages: [], pinnedFocus: [])
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.session.send":
                        if box.shouldFailSend() {
                            c.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: false,
                                error: KotoError(code: .rateLimited, message: "Assistant busy", retryable: true)
                            )))
                        } else {
                            let res = KotoMindSessionSendResult(
                                sessionId: "mind-s1",
                                turnId: "mturn-1",
                                admissionId: "adm-1",
                                status: .streaming,
                                resolvedReferences: [
                                    KotoMindResolvedReference(
                                        uri: "koto://machine/m-remote/project/p-remote",
                                        canonicalUri: "koto://machine/m-remote/project/p-remote",
                                        kind: .project,
                                        resolved: true,
                                        source: .messageInline,
                                        title: "Koto Linux"
                                    ),
                                ]
                            )
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                        }

                    case "mind.session.pin.add":
                        let pin = KotoMindPinnedFocusItem(
                            uri: "koto://machine/m-remote/project/p-remote",
                            kind: .project,
                            label: "Koto Linux",
                            machineId: "m-remote",
                            projectId: "p-remote",
                            pinnedAt: "2026-12-11T10:05:00Z"
                        )
                        let res = KotoMindSessionPinAddResult(
                            sessionId: "mind-s1",
                            pinned: pin,
                            pinnedFocus: [pin],
                            epochId: "hub-ep-1",
                            hubSeq: 5
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.session.pin.remove":
                        let res = KotoMindSessionPinRemoveResult(
                            sessionId: "mind-s1",
                            uri: "koto://machine/m-remote/project/p-remote",
                            removed: true,
                            pinnedFocus: [],
                            epochId: "hub-ep-1",
                            hubSeq: 6
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.prompt.resolve_unknown":
                        let params = try! KotoJSONCodec.decode(KotoMindPromptResolveUnknownParams.self, from: req.params ?? [:])
                        let res = KotoMindPromptResolveUnknownResult(
                            sessionId: params.sessionId,
                            admissionId: params.admissionId,
                            executionGeneration: params.executionGeneration,
                            status: .terminal,
                            outcome: "aborted_by_user"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.session.rename":
                        let params = try! KotoJSONCodec.decode(KotoMindSessionRenameParams.self, from: req.params ?? [:])
                        let s = KotoMindSession(
                            sessionId: params.sessionId,
                            title: params.title,
                            status: .idle,
                            messageCount: 2,
                            linkedTaskIds: [],
                            createdAt: "2026-12-11T10:00:00Z",
                            updatedAt: "2026-12-11T10:09:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionRenameResult(session: s)))))

                    case "mind.session.delete":
                        let params = try! KotoJSONCodec.decode(KotoMindSessionDeleteParams.self, from: req.params ?? [:])
                        let res = KotoMindSessionDeleteResult(sessionId: params.sessionId, deleted: true)
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    default:
                        break
                    }
                default:
                    break
                }
            }
            box.setConn(conn)
            return conn
        }

        let hubRouter = HubConnectionRouter(credentialStore: credStore, dialer: hubDialer)
        let store = KotoStore(
            hubRouter: hubRouter,
            credentialStore: credStore,
            cache: db,
            ephemeralFlushInterval: .zero
        )
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain { store.isHubConnected && store.mindBinding != nil })
        #expect(!store.isMindOnline)
        #expect(store.assistantDisplayName == "小雨")
        let command = try await store.mindPairingCommand()
        #expect(command == "koto-pa connect --hub https://hub.example.com --code 123456")
        try await store.renameMind("小满")
        #expect(store.assistantDisplayName == "小满")

        // Issue machine enroll code from paired Client
        let issued = try await store.issueMachineEnrollCode(label: "Work Mac", ttlSeconds: 600)
        #expect(issued.role == .machine)
        #expect(issued.code == "otc-machine-42")
        #expect(issued.enrollUri.contains("role=machine"))

        // Create & open Mind session
        let created = try await store.createMindSession(title: "Planning")
        #expect(created.session.sessionId == "mind-s1")
        _ = try await store.openMindSession("mind-s1")
        #expect(store.mindSessionDetailsById["mind-s1"]?.isSubscribed == true)

        // Send Mind message with @koto:// inline reference -> promotes pending bubble in-place
        let sendRes = try await store.sendMindMessage(
            sessionId: "mind-s1",
            text: "Review @koto://machine/m-remote/project/p-remote",
            clientActionId: "act-mind-1"
        )
        #expect(sendRes.turnId == "mturn-1")
        #expect(store.mindSessionsById["mind-s1"]?.status == .running)
        let userEntry = try #require(store.mindSessionDetailsById["mind-s1"]?.transcript.first { $0.id == "action:act-mind-1" })
        if case .userMessage(let text, let refs, let resolved, let aid, let state) = userEntry.kind {
            #expect(text == "Review @koto://machine/m-remote/project/p-remote")
            #expect(refs.map(\.uri) == ["koto://machine/m-remote/project/p-remote"])
            #expect(resolved.count == 1)
            #expect(aid == "act-mind-1")
            if case .confirmed = state {} else { Issue.record("Expected confirmed deliveryState") }
        } else {
            Issue.record("Expected userMessage entry")
        }

        // Stream ephemeral deltas (text + reasoning + tool progress)
        box.push(.ephemeral(KotoEphemeralFrame(
            channel: "session:mind-s1",
            event: "mind.reasoning.delta",
            payload: try KotoJSONCodec.encodeToObject(KotoMindReasoningDeltaPayload(sessionId: "mind-s1", turnId: "mturn-1", delta: "Checking git...")),
            timestamp: "2026-12-11T10:02:00Z"
        )))
        box.push(.ephemeral(KotoEphemeralFrame(
            channel: "session:mind-s1",
            event: "mind.message.delta",
            payload: try KotoJSONCodec.encodeToObject(KotoMindMessageDeltaPayload(sessionId: "mind-s1", turnId: "mturn-1", delta: "Hello ")),
            timestamp: "2026-12-11T10:02:01Z"
        )))
        box.push(.ephemeral(KotoEphemeralFrame(
            channel: "session:mind-s1",
            event: "mind.message.delta",
            payload: try KotoJSONCodec.encodeToObject(KotoMindMessageDeltaPayload(sessionId: "mind-s1", turnId: "mturn-1", delta: "world!")),
            timestamp: "2026-12-11T10:02:02Z"
        )))
        #expect(await waitUntilMain { store.mindSessionDetailsById["mind-s1"]?.activeDraft?.text == "Hello world!" })
        #expect(store.mindSessionDetailsById["mind-s1"]?.activeDraft?.reasoning == "Checking git...")

        // Turn completed event settles activeDraft into persisted transcript
        let assistantMsg = KotoMindMessage(
            messageId: "mmsg-1",
            sessionId: "mind-s1",
            role: .assistant,
            text: "Hello world!",
            reasoning: "Checking git...",
            status: .complete,
            turnId: "mturn-1",
            createdAt: "2026-12-11T10:02:05Z"
        )
        let completedPayload = KotoMindTurnCompletedPayload(
            sessionId: "mind-s1",
            turnId: "mturn-1",
            status: .complete,
            text: "Hello world!",
            reasoning: "Checking git...",
            message: assistantMsg
        )
        box.push(.event(KotoEventFrame(
            channel: "events",
            event: "mind.turn.completed",
            seq: 2,
            epochId: "hub-ep-1",
            timestamp: "2026-12-11T10:02:05Z",
            payload: try KotoJSONCodec.encodeToObject(completedPayload)
        )))
        #expect(await waitUntilMain {
            store.mindSessionDetailsById["mind-s1"]?.activeDraft == nil
                && store.mindSessionDetailsById["mind-s1"]?.messages.count == 1
        })
        #expect(store.mindSessionsById["mind-s1"]?.status == .idle)

        // Failed send marks pending bubble .failed without dropping it
        box.setFailNextSend()
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.sendMindMessage(sessionId: "mind-s1", text: "Retry me", clientActionId: "act-fail-1")
        }
        let failedEntry = try #require(store.mindSessionDetailsById["mind-s1"]?.transcript.first { $0.id == "action:act-fail-1" })
        if case .userMessage(_, _, _, _, .failed(let err)) = failedEntry.kind {
            #expect(err.code == .rateLimited)
        } else {
            Issue.record("Expected failed delivery state on failed Mind send")
        }

        // Session-level Pin add & remove
        _ = try await store.addMindSessionPin(sessionId: "mind-s1", uri: "koto://machine/m-remote/project/p-remote", label: "Koto Linux")
        #expect(store.mindSessionDetailsById["mind-s1"]?.pinnedFocus.count == 1)
        _ = try await store.removeMindSessionPin(sessionId: "mind-s1", uri: "koto://machine/m-remote/project/p-remote")
        #expect(store.mindSessionDetailsById["mind-s1"]?.pinnedFocus.isEmpty == true)

        // Unknown turn event -> explicit prompt.resolve_unknown recovery
        let unknownTurn = KotoMindUnknownTurn(
            sessionId: "mind-s1",
            admissionId: "adm-crash-9",
            executionGeneration: 3,
            reason: "connection_lost"
        )
        box.push(.event(KotoEventFrame(
            channel: "events",
            event: "mind.turn.unknown",
            seq: 3,
            epochId: "hub-ep-1",
            timestamp: "2026-12-11T10:08:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoMindTurnUnknownPayload(unknownTurn: unknownTurn))
        )))
        #expect(await waitUntilMain { store.mindSessionsById["mind-s1"]?.status == .unknownTurn })
        #expect(store.mindSessionDetailsById["mind-s1"]?.unknownTurn?.admissionId == "adm-crash-9")

        let resolved = try await store.resolveUnknownMindPrompt(
            sessionId: "mind-s1",
            admissionId: "adm-crash-9",
            executionGeneration: 3
        )
        #expect(resolved.status == .terminal)
        #expect(store.mindSessionsById["mind-s1"]?.status == .idle)
        #expect(store.mindSessionDetailsById["mind-s1"]?.unknownTurn == nil)

        // Rename & delete Mind session
        let renamed = try await store.renameMindSession(sessionId: "mind-s1", title: "Renamed Mind")
        #expect(renamed.title == "Renamed Mind")
        _ = try await store.deleteMindSession(sessionId: "mind-s1")
        #expect(store.mindSessionsById["mind-s1"] == nil)

        await store.stop()
    }

    @Test @MainActor func kanbanBoardCRUDTransitionSnoozeEventReductionAndOpenMindSessionForTask() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let db = try KotoCacheDatabase(inMemory: true)

        final class KanbanMockBox: @unchecked Sendable {
            private let lock = NSLock()
            var conn: MockLoopbackConnection?
            func setConn(_ c: MockLoopbackConnection) { lock.withLock { conn = c } }
            func push(_ frame: KotoWireFrame) { lock.withLock { conn }?.pushServerFrame(frame) }
        }
        let box = KanbanMockBox()

        let hubDialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "kanban-board", "mind-sessions"],
                        epochId: "hub-ep-1"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "hub-ep-1", hubSeq: 1)
                    c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-ep-1", hubSeq: 1,
                            hub: KotoHubState(
                                hubId: "hub-1", status: .ok, epochId: "hub-ep-1", hubSeq: 1,
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                connectedMachineCount: 0, connectedClientCount: 1,
                                startedAt: "2026-12-11T08:00:00Z"
                            ),
                            machines: [], projects: [], sessions: [],
                            generatedAt: "2026-12-11T08:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                    case "mind.session.list":
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionListResult(sessions: [], epochId: "hub-ep-1", hubSeq: 1)))))
                    case "kanban.board.get":
                        let board = KotoKanbanBoardSnapshot(
                            boardId: "primary",
                            columns: [
                                KotoKanbanBoardColumn(status: .todo, title: "Todo", taskCount: 0),
                                KotoKanbanBoardColumn(status: .scheduled, title: "Scheduled", taskCount: 0),
                                KotoKanbanBoardColumn(status: .review, title: "Review", taskCount: 0),
                            ],
                            tasks: [], latestKanbanEventId: 0, unreadCount: 0,
                            epochId: "hub-ep-1", hubSeq: 1, updatedAt: "2026-12-11T08:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanBoardGetResult(board: board)))))
                    case "kanban.task.create":
                        let params = try! KotoJSONCodec.decode(KotoKanbanTaskCreateParams.self, from: req.params ?? [:])
                        let task = KotoKanbanTask(
                            taskId: "t-100", uri: "koto://kanban/t-100",
                            title: params.title, description: params.description ?? "",
                            status: params.status ?? .todo, priority: params.priority ?? .normal,
                            labels: params.labels ?? [], parentIds: [], comments: [],
                            linkedMindSessionIds: [],
                            createdAt: "2026-12-11T10:00:00Z", updatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanTaskCreateResult(task: task)))))
                    case "kanban.task.schedule":
                        let params = try! KotoJSONCodec.decode(KotoKanbanTaskScheduleParams.self, from: req.params ?? [:])
                        let task = KotoKanbanTask(
                            taskId: params.taskId, uri: "koto://kanban/\(params.taskId)",
                            title: "Investigate OOM", description: "",
                            status: .scheduled, priority: .high,
                            labels: [], parentIds: [],
                            scheduledUntil: params.until, scheduleReason: params.reason,
                            comments: [], linkedMindSessionIds: [],
                            createdAt: "2026-12-11T10:00:00Z", updatedAt: "2026-12-11T10:05:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanTaskScheduleResult(task: task)))))
                    case "kanban.task.transition":
                        let params = try! KotoJSONCodec.decode(KotoKanbanTaskTransitionParams.self, from: req.params ?? [:])
                        let task = KotoKanbanTask(
                            taskId: params.taskId, uri: "koto://kanban/\(params.taskId)",
                            title: "Investigate OOM", description: "",
                            status: params.status, priority: .high,
                            labels: [], parentIds: [],
                            comments: [], linkedMindSessionIds: [],
                            createdAt: "2026-12-11T10:00:00Z", updatedAt: "2026-12-11T10:06:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanTaskTransitionResult(task: task)))))
                    case "kanban.task.open_mind_session":
                        let params = try! KotoJSONCodec.decode(KotoKanbanTaskOpenMindSessionParams.self, from: req.params ?? [:])
                        let task = KotoKanbanTask(
                            taskId: params.taskId, uri: "koto://kanban/\(params.taskId)",
                            title: "Investigate OOM", description: "",
                            status: .review, priority: .high,
                            labels: [], parentIds: [],
                            comments: [], linkedMindSessionIds: ["mind-from-task"],
                            createdAt: "2026-12-11T10:00:00Z", updatedAt: "2026-12-11T10:07:00Z"
                        )
                        let session = KotoMindSession(
                            sessionId: "mind-from-task",
                            title: "Task: Investigate OOM",
                            status: .idle,
                            messageCount: 1,
                            linkedTaskIds: [params.taskId],
                            createdAt: "2026-12-11T10:07:00Z",
                            updatedAt: "2026-12-11T10:07:00Z"
                        )
                        let link = KotoMindTaskLink(
                            taskId: params.taskId,
                            taskUri: "koto://kanban/\(params.taskId)",
                            mindSessionId: "mind-from-task",
                            linkedAt: "2026-12-11T10:07:00Z",
                            taskTitle: task.title
                        )
                        let res = KotoKanbanTaskOpenMindSessionResult(
                            task: task,
                            session: session,
                            injectedReference: "koto://kanban/\(params.taskId)",
                            created: true,
                            link: link
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                    case "kanban.task.delete":
                        let params = try! KotoJSONCodec.decode(KotoKanbanTaskDeleteParams.self, from: req.params ?? [:])
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanTaskDeleteResult(taskId: params.taskId, deleted: true)))))
                    default:
                        break
                    }
                default:
                    break
                }
            }
            box.setConn(conn)
            return conn
        }

        let hubRouter = HubConnectionRouter(credentialStore: credStore, dialer: hubDialer)
        let store = KotoStore(hubRouter: hubRouter, credentialStore: credStore, cache: db, ephemeralFlushInterval: .zero)
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain { store.isHubConnected && store.kanbanBoard != nil })

        // Create, snooze (`until`), transition, openMindSessionForTask
        let created = try await store.createKanbanTask(title: "Investigate OOM", priority: .high)
        #expect(store.kanbanTasksById[created.taskId]?.status == .todo)

        let snoozed = try await store.scheduleKanbanTask(
            taskId: created.taskId,
            until: "2026-12-12T09:00:00Z",
            reason: "Revisit tomorrow"
        )
        #expect(snoozed.status == .scheduled)
        #expect(snoozed.scheduledUntil == "2026-12-12T09:00:00Z")

        let moved = try await store.transitionKanbanTask(taskId: created.taskId, status: .review)
        #expect(moved.status == .review)

        // Real-time hubSeq kanban.task.unblocked event updates unreadCount & status
        let unblockedPayload = KotoKanbanTaskEventPayload(
            task: makeTask(taskId: "t-200", title: "Scheduled task woke up", status: .review),
            kanbanEventId: 9,
            reason: "schedule_due",
            unreadCount: 2
        )
        box.push(.event(KotoEventFrame(
            channel: "events",
            event: "kanban.task.unblocked",
            seq: 2,
            epochId: "hub-ep-1",
            timestamp: "2026-12-11T10:06:30Z",
            payload: try KotoJSONCodec.encodeToObject(unblockedPayload)
        )))
        #expect(await waitUntilMain { store.kanbanTasksById["t-200"] != nil && store.kanbanUnreadCount == 2 })

        // One-click Task -> Mind Session transition (`koto://kanban/<taskId>`)
        let opened = try await store.openMindSessionForTask(taskId: created.taskId, createNew: true)
        #expect(opened.injectedReference == "koto://kanban/t-100")
        #expect(store.mindSessionsById["mind-from-task"]?.linkedTaskIds == ["t-100"])
        #expect(store.kanbanTasksById["t-100"]?.linkedMindSessionIds == ["mind-from-task"])

        // Cold-start GRDB hydration from the same DB restores Kanban + Mind sessions offline!
        let coldStore = KotoStore(cache: db)
        #expect(coldStore.kanbanTasksById["t-100"] != nil)
        #expect(coldStore.kanbanTasksById["t-200"] != nil)
        #expect(coldStore.kanbanUnreadCount == 2)
        #expect(coldStore.mindSessionsById["mind-from-task"] != nil)

        // Delete task
        _ = try await store.deleteKanbanTask(taskId: "t-100")
        #expect(store.kanbanTasksById["t-100"] == nil)

        await store.stop()
    }

    @Test @MainActor func unpairHubClearsKeychainAndHubStateWhilePreservingLocalMachineUntouched() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let db = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(credentialStore: credStore, cache: db)

        let localMachine = TestFixtures.makeMachineState(machineId: "m-local", name: "My Mac")
        let localProject = TestFixtures.makeProject(projectId: "p-local", machineId: "m-local", name: "Local Repo")
        let localSession = TestFixtures.makeSession(sessionId: "s-local", projectId: "p-local", machineId: "m-local")
        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "local-ep-1", machineSeq: 3, machine: localMachine,
                projects: [localProject], sessions: [localSession], worktrees: [],
                generatedAt: "2026-12-11T09:00:00Z"
            ),
            markSessionDetailsStale: false
        )

        let remoteMachine = TestFixtures.makeMachineState(machineId: "m-remote", name: "Remote VPS")
        let remoteProject = TestFixtures.makeProject(projectId: "p-remote", machineId: "m-remote", name: "Remote Repo")
        let remoteSession = TestFixtures.makeSession(sessionId: "s-remote", projectId: "p-remote", machineId: "m-remote")
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-ep-1", hubSeq: 9,
                hub: makeHubState(epochId: "hub-ep-1", hubSeq: 9),
                machines: [remoteMachine], projects: [remoteProject], sessions: [remoteSession],
                generatedAt: "2026-12-11T09:01:00Z"
            ),
            markRemoteSessionDetailsStale: false
        )
        store.applyMindSessionsList([makeMindSession(sessionId: "mind-1")])
        store.applyKanbanBoardSnapshot(
            KotoKanbanBoardSnapshot(
                boardId: "primary",
                columns: [KotoKanbanBoardColumn(status: .todo, title: "Todo", taskCount: 1)],
                tasks: [makeTask(taskId: "t-1")],
                latestKanbanEventId: 1, unreadCount: 1,
                epochId: "hub-ep-1", hubSeq: 9, updatedAt: "2026-12-11T09:01:00Z"
            )
        )

        await store.unpairHub()

        #expect(store.hubCredential == nil)
        #expect(store.hubConnectionState == .unconfigured)
        #expect(try credStore.loadCredential() == nil)
        #expect(store.machinesById.keys.sorted() == ["m-local"])
        #expect(store.projectsById.keys.sorted() == ["p-local"])
        #expect(store.sessionsById.keys.sorted() == ["s-local"])
        #expect(store.mindSessionsById.isEmpty)
        #expect(store.kanbanTasksById.isEmpty)
        #expect(store.hubEpochId == nil)
        #expect(store.lastHubSeq == 0)

        // Fresh cold-start from GRDB confirms Hub data was wiped while local data survived!
        let rehydrated = KotoStore(cache: db)
        #expect(rehydrated.machine?.machineId == "m-local")
        #expect(rehydrated.projectsById.keys.sorted() == ["p-local"])
        #expect(rehydrated.sessionsById.keys.sorted() == ["s-local"])
        #expect(rehydrated.mindSessionsById.isEmpty)
        #expect(rehydrated.kanbanTasksById.isEmpty)
    }

    @Test @MainActor func remoteSendPromptPromotesPendingBubblePersistsToGRDBAndMergesTranscript() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let db = try KotoCacheDatabase(inMemory: true)

        let remoteMachine = TestFixtures.makeMachineState(machineId: "m-remote", name: "Linux Box", status: .online, epochId: "rem-ep-1", machineSeq: 3)
        let remoteProject = TestFixtures.makeProject(projectId: "p-remote", machineId: "m-remote", name: "Koto-Linux")
        let remoteSession = TestFixtures.makeSession(sessionId: "s-remote", projectId: "p-remote", machineId: "m-remote", title: "Remote Feature", sessionSeq: 6)

        final class RemotePromptMockBox: @unchecked Sendable {
            private let lock = NSLock()
            var promptCount = 0
            var snapshotCount = 0
            var lastPromptActionId: String?

            func recordPrompt(actionId: String?) {
                lock.withLock {
                    promptCount += 1
                    lastPromptActionId = actionId
                }
            }

            func recordSnapshot() -> String? {
                lock.withLock {
                    snapshotCount += 1
                    return lastPromptActionId
                }
            }
        }
        let box = RemotePromptMockBox()

        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "cross-machine-proxy"],
                        epochId: "hub-ep-1"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "hub-ep-1", hubSeq: 1)
                    c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-ep-1",
                            hubSeq: 1,
                            hub: makeHubState(epochId: "hub-ep-1", hubSeq: 1),
                            machines: [remoteMachine],
                            projects: [remoteProject],
                            sessions: [remoteSession],
                            generatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                    case "mind.session.list":
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionListResult(sessions: [], epochId: "hub-ep-1", hubSeq: 1)))))
                    case "kanban.board.get":
                        let board = KotoKanbanBoardSnapshot(
                            boardId: "primary", columns: [], tasks: [],
                            latestKanbanEventId: 0, unreadCount: 0,
                            epochId: "hub-ep-1", hubSeq: 1, updatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanBoardGetResult(board: board)))))
                    case "hub.machine.proxy":
                        guard let proxy = try? KotoJSONCodec.decode(KotoHubMachineProxyParams.self, from: req.params ?? [:]) else {
                            return
                        }
                        if proxy.method == "session.prompt" {
                            box.recordPrompt(actionId: req.clientActionId)
                            let turn = KotoSessionTurn(
                                turnId: "turn-rem-7",
                                sessionId: "s-remote",
                                status: .running,
                                prompt: "Run remote tests",
                                runtimeMode: .approvalRequired,
                                interactionMode: .default,
                                clientActionId: req.clientActionId,
                                createdAt: "2026-12-11T10:05:00Z",
                                startedAt: "2026-12-11T10:05:00Z"
                            )
                            let res = KotoSessionPromptResult(
                                sessionId: "s-remote",
                                turn: turn,
                                queued: false,
                                epochId: "rem-ep-1",
                                sessionSeq: 7
                            )
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                        } else if proxy.method == "session.snapshot" {
                            let actionId = box.recordSnapshot()
                            let userEv = KotoEventFrame(
                                channel: "session:s-remote",
                                event: "session.user_message",
                                seq: 7,
                                epochId: "rem-ep-1",
                                timestamp: "2026-12-11T10:05:00Z",
                                payload: try! KotoJSONCodec.encodeToObject(
                                    KotoSessionUserMessagePayload(
                                        sessionId: "s-remote",
                                        turnId: "turn-rem-7",
                                        text: "Run remote tests",
                                        clientActionId: actionId
                                    )
                                ),
                                clientActionId: actionId
                            )
                            let assistantEv = KotoEventFrame(
                                channel: "session:s-remote",
                                event: "session.assistant_message",
                                seq: 8,
                                epochId: "rem-ep-1",
                                timestamp: "2026-12-11T10:05:02Z",
                                payload: try! KotoJSONCodec.encodeToObject(
                                    KotoSessionAssistantMessagePayload(
                                        sessionId: "s-remote",
                                        turnId: "turn-rem-7",
                                        text: "All remote tests passed."
                                    )
                                )
                            )
                            let snap = KotoSessionSnapshot(
                                epochId: "rem-ep-1",
                                sessionSeq: 8,
                                session: remoteSession,
                                activeTurn: nil,
                                queuedTurns: [],
                                pendingRuntimeRequests: [],
                                recentEvents: [userEv, assistantEv],
                                generatedAt: "2026-12-11T10:05:02Z"
                            )
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                        }
                    default:
                        break
                    }
                default:
                    break
                }
            }
        }

        // Hub-only Client (simulating iOS Client with no local loopback router)
        let hubRouter = HubConnectionRouter(credentialStore: credStore, dialer: hubDialer)
        let store = KotoStore(
            hubRouter: hubRouter,
            credentialStore: credStore,
            cache: db,
            ephemeralFlushInterval: .zero
        )
        #expect(store.isReadOnly == true)

        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain { store.isHubConnected && store.sessionsById["s-remote"] != nil })
        #expect(store.isReadOnly == false)
        #expect(store.isLocalMachineReadOnly == true)
        #expect(store.isMachineReadOnly("m-remote") == false)

        let promptResult = try await store.sendPrompt(
            sessionId: "s-remote",
            prompt: "Run remote tests",
            clientActionId: "act-rem-1"
        )
        #expect(promptResult.sessionSeq == 7)

        // Immediately promoted to .confirmed(seq: 7) (NEVER stuck in .pending!)
        let promoted = try #require(store.sessionDetailsById["s-remote"]?.transcript.first { $0.id == "action:act-rem-1" })
        if case .userMessage(let text, _, let aid, let deliveryState, _) = promoted.kind {
            #expect(text == "Run remote tests")
            #expect(aid == "act-rem-1")
            #expect(deliveryState == .confirmed(seq: 7))
        } else {
            Issue.record("Expected promoted userMessage entry")
        }

        // Persisted in GRDB immediately so cold-start reload retains the confirmed message
        let cachedBeforeSnapshot = try db.loadHydrationState()
        #expect(cachedBeforeSnapshot.sessionDetails["s-remote"]?.transcript.contains { $0.id == "action:act-rem-1" } == true)

        // Background remote transcript refresh merges assistant reply cleanly with zero duplicate user bubbles
        #expect(await waitUntilMain(timeout: .seconds(3)) {
            store.sessionDetailsById["s-remote"]?.transcript.count == 2
                && store.sessionDetailsById["s-remote"]?.lastSessionSeq == 8
        })
        let userBubbles = (store.sessionDetailsById["s-remote"]?.transcript ?? []).filter {
            if case .userMessage = $0.kind { return true }
            return false
        }
        #expect(userBubbles.count == 1)

        await store.stop()
    }

    @Test @MainActor func offlineIndexedRemoteTranscriptReducesFullSessionEventTypes() throws {
        let db = try KotoCacheDatabase(inMemory: true)
        let store = KotoStore(cache: db, ephemeralFlushInterval: .zero)

        let remoteSession = TestFixtures.makeSession(
            sessionId: "s-offline-full",
            projectId: "p-remote",
            machineId: "m-remote",
            title: "Offline Full History",
            sessionSeq: 10
        )
        store.sessionsById[remoteSession.sessionId] = remoteSession

        let brief = KotoHandoffBrief(
            sourceSessionId: "s-local",
            sourceHarnessId: .claude,
            sourceTitle: "Origin",
            sourceProjectId: "p-local",
            sourceCwd: "/Users/dev/Koto",
            sourceBranch: "master",
            workspace: KotoHandoffWorkspaceSummary(
                cwd: "/Users/dev/Koto",
                branch: "master",
                isGitRepository: true,
                isDirty: false,
                changedFilesCount: 0
            ),
            recentTranscript: [],
            note: "Continue migrating cache layer",
            renderedPrompt: "Continue migrating cache layer",
            generatedAt: "2026-12-11T09:00:00Z"
        )
        let pendingReq = TestFixtures.makeRuntimeRequest(
            requestId: "rr-rem-1",
            sessionId: "s-offline-full",
            turnId: "t-1",
            status: .pending
        )
        let resolvedReq = TestFixtures.makeRuntimeRequest(
            requestId: "rr-rem-1",
            sessionId: "s-offline-full",
            turnId: "t-1",
            status: .resolved,
            decision: .accept
        )

        let indexedEntries: [KotoHubTranscriptEntry] = [
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 1, epochId: "rem-ep-1",
                event: "session.handoff.received",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionHandoffReceivedPayload(sessionId: "s-offline-full", brief: brief)
                ),
                timestamp: "2026-12-11T09:00:01Z"
            ),
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 2, epochId: "rem-ep-1",
                event: "session.strategy.updated",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionStrategyUpdatedPayload(
                        sessionId: "s-offline-full",
                        runtimeMode: .autoAcceptEdits,
                        interactionMode: .plan,
                        model: "claude-opus-4-6",
                        thinkingLevel: "high"
                    )
                ),
                timestamp: "2026-12-11T09:00:02Z"
            ),
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 3, epochId: "rem-ep-1",
                event: "session.user_message", turnId: "t-1", role: "user", text: "Run migration",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionUserMessagePayload(sessionId: "s-offline-full", turnId: "t-1", text: "Run migration")
                ),
                timestamp: "2026-12-11T09:00:03Z"
            ),
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 4, epochId: "rem-ep-1",
                event: "session.turn.started", turnId: "t-1",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionTurnStartedPayload(sessionId: "s-offline-full", turnId: "t-1", startedAt: "2026-12-11T09:00:04Z")
                ),
                timestamp: "2026-12-11T09:00:04Z"
            ),
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 5, epochId: "rem-ep-1",
                event: "session.runtime_request.created", turnId: "t-1",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionRuntimeRequestCreatedPayload(sessionId: "s-offline-full", turnId: "t-1", request: pendingReq)
                ),
                timestamp: "2026-12-11T09:00:05Z"
            ),
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 6, epochId: "rem-ep-1",
                event: "session.runtime_request.resolved", turnId: "t-1",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionRuntimeRequestResolvedPayload(sessionId: "s-offline-full", turnId: "t-1", request: resolvedReq)
                ),
                timestamp: "2026-12-11T09:00:06Z"
            ),
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 7, epochId: "rem-ep-1",
                event: "session.turn.failed", turnId: "t-1",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionTurnEndedPayload(
                        sessionId: "s-offline-full",
                        turnId: "t-1",
                        status: .failed,
                        stopReason: "error",
                        errorMessage: "Disk full",
                        completedAt: "2026-12-11T09:00:07Z"
                    )
                ),
                timestamp: "2026-12-11T09:00:07Z"
            ),
            KotoHubTranscriptEntry(
                sessionId: "s-offline-full", machineId: "m-remote", sessionSeq: 8, epochId: "rem-ep-1",
                event: "session.harness.unloaded",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionHarnessLifecyclePayload(
                        sessionId: "s-offline-full",
                        harnessId: .antigravity,
                        reason: "settled"
                    )
                ),
                timestamp: "2026-12-11T09:00:08Z"
            ),
        ]

        store.applyRemoteIndexedTranscript(
            KotoHubSessionTranscriptResult(
                sessionId: "s-offline-full",
                machineId: "m-remote",
                entries: indexedEntries,
                totalCount: indexedEntries.count,
                hasMore: false,
                nextAfterSeq: 8
            )
        )

        // A later overview can contain only the first page. It must not erase the tail.
        store.applyRemoteIndexedTranscript(.init(
            sessionId: "s-offline-full", machineId: "m-remote",
            entries: Array(indexedEntries.prefix(2)), totalCount: indexedEntries.count, hasMore: true
        ))

        let detail = try #require(store.sessionDetailsById["s-offline-full"])
        #expect(detail.lastSessionSeq == 8)
        #expect(detail.handoffBrief?.sourceSessionId == "s-local")
        #expect(detail.activeTurn == nil)
        #expect(detail.pendingRuntimeRequests.isEmpty)

        // Verify ALL reduced transcript entry kinds are present
        let hasHandoff = detail.transcript.contains { if case .handoffReceived = $0.kind { return true }; return false }
        let hasStrategy = detail.transcript.contains { if case .strategyUpdated = $0.kind { return true }; return false }
        let hasUser = detail.transcript.contains { if case .userMessage = $0.kind { return true }; return false }
        let hasResolvedReq = detail.transcript.contains {
            if case .runtimeRequest(let r) = $0.kind { return r.status == .resolved && r.decision == .accept }
            return false
        }
        let hasTurnFailed = detail.transcript.contains {
            if case .turnStatus(let st, _, let msg) = $0.kind { return st == .failed && msg == "Disk full" }
            return false
        }
        let hasHarnessLifecycle = detail.transcript.contains {
            if case .harnessLifecycle(let ev, _, _) = $0.kind { return ev == .sessionHarnessUnloaded }
            return false
        }

        #expect(hasHandoff)
        #expect(hasStrategy)
        #expect(hasUser)
        #expect(hasResolvedReq)
        #expect(hasTurnFailed)
        #expect(hasHarnessLifecycle)
    }

    @Test @MainActor func hubResubscribeWithUpdatedExclusionsHandlesResyncRequired() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let db = try KotoCacheDatabase(inMemory: true)

        final class SubCountBox: @unchecked Sendable {
            private let lock = NSLock()
            var count = 0
            func next() -> Int {
                lock.withLock {
                    count += 1
                    return count
                }
            }
        }
        let subBox = SubCountBox()

        let remoteV1 = TestFixtures.makeMachineState(machineId: "m-remote", name: "Remote v1", epochId: "rem-ep-1")
        let remoteV2 = TestFixtures.makeMachineState(machineId: "m-remote", name: "Remote v2 Resynced", epochId: "rem-ep-2")

        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "exclude-machine-ids"],
                        epochId: "hub-ep-1"
                    )))
                case .sub(let sub) where sub.channel == "events":
                    let n = subBox.next()
                    if n == 1 {
                        let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "hub-ep-1", hubSeq: 1)
                        c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                    } else {
                        let resyncPayload = KotoHubResyncRequiredPayload(
                            reason: .epochMismatch,
                            expectedEpochId: "hub-ep-2",
                            requestedEpochId: "hub-ep-1",
                            latestHubSeq: 1,
                            snapshot: KotoHubDirectorySnapshot(
                                epochId: "hub-ep-2",
                                hubSeq: 1,
                                hub: makeHubState(epochId: "hub-ep-2", hubSeq: 1),
                                machines: [remoteV2],
                                projects: [],
                                sessions: [],
                                excludedMachineIds: sub.excludeMachineIds,
                                generatedAt: "2026-12-11T10:10:00Z"
                            )
                        )
                        let err = KotoError(
                            code: .resyncRequired,
                            message: "Hub epoch rotated",
                            retryable: true,
                            details: try! KotoJSONCodec.encodeToObject(resyncPayload)
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: false, error: err)))
                    }
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-ep-1", hubSeq: 1,
                            hub: makeHubState(epochId: "hub-ep-1", hubSeq: 1),
                            machines: [remoteV1], projects: [], sessions: [],
                            generatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                    case "mind.session.list":
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionListResult(sessions: [], epochId: "hub-ep-1", hubSeq: 1)))))
                    case "kanban.board.get":
                        let board = KotoKanbanBoardSnapshot(
                            boardId: "primary", columns: [], tasks: [],
                            latestKanbanEventId: 0, unreadCount: 0,
                            epochId: "hub-ep-1", hubSeq: 1, updatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanBoardGetResult(board: board)))))
                    default:
                        break
                    }
                default:
                    break
                }
            }
        }

        let hubRouter = HubConnectionRouter(credentialStore: credStore, dialer: hubDialer)
        let store = KotoStore(hubRouter: hubRouter, credentialStore: credStore, cache: db)
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain {
            store.isHubConnected && store.machinesById["m-remote"]?.name == "Remote v1"
        })

        // Late localMachineId resolution triggers resubscribe; Hub responds with .resyncRequired -> MUST apply resync!
        store.observeLocalMachineId("m-local-late")

        #expect(await waitUntilMain(timeout: .seconds(3)) {
            store.hubEpochId == "hub-ep-2"
                && store.machinesById["m-remote"]?.name == "Remote v2 Resynced"
                && store.lastNotice == .resyncedHubDirectory(reason: .epochMismatch)
        })

        await store.stop()
    }

    @Test @MainActor func openRemoteCodingSessionRefreshesTranscriptAndRuntimeRequestsOnHubUpdateAndRespond() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let db = try KotoCacheDatabase(inMemory: true)

        final class SnapshotStateBox: @unchecked Sendable {
            private let lock = NSLock()
            var stage: Int = 0
            var snapshotCallCount: Int = 0
            var respondedRequestIds: [String] = []
            weak var connection: MockLoopbackConnection?

            func setStage(_ next: Int) {
                lock.withLock { stage = next }
            }

            func nextSnapshotStage() -> Int {
                lock.withLock {
                    snapshotCallCount += 1
                    return stage
                }
            }

            func recordRespond(_ requestId: String) {
                lock.withLock { respondedRequestIds.append(requestId) }
            }

            func getSnapshotCallCount() -> Int {
                lock.withLock { snapshotCallCount }
            }
        }
        let box = SnapshotStateBox()

        let remoteMachine = TestFixtures.makeMachineState(machineId: "m-remote", name: "Cloud VPS", epochId: "rem-ep-1")
        let remoteProject = TestFixtures.makeProject(projectId: "p-remote", machineId: "m-remote", name: "API")
        let remoteSessionV1 = TestFixtures.makeSession(
            sessionId: "s-remote-live",
            projectId: "p-remote",
            machineId: "m-remote",
            title: "Live Remote Session"
        )
        let remoteSessionV2 = KotoCodingSession(
            sessionId: remoteSessionV1.sessionId,
            projectId: remoteSessionV1.projectId,
            machineId: remoteSessionV1.machineId,
            harnessId: remoteSessionV1.harnessId,
            title: remoteSessionV1.title,
            cwd: remoteSessionV1.cwd,
            branch: remoteSessionV1.branch,
            status: .running,
            runtimeMode: remoteSessionV1.runtimeMode,
            interactionMode: remoteSessionV1.interactionMode,
            origin: remoteSessionV1.origin,
            capabilities: remoteSessionV1.capabilities,
            sessionSeq: 5,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 1,
            harnessLoaded: true,
            createdAt: remoteSessionV1.createdAt,
            updatedAt: "2026-12-11T10:05:00Z",
            lastActivityAt: "2026-12-11T10:05:00Z"
        )
        let pendingReq = TestFixtures.makeRuntimeRequest(
            requestId: "req-remote-1",
            sessionId: "s-remote-live",
            turnId: "turn-remote-1",
            status: .pending
        )
        let resolvedReq = TestFixtures.makeRuntimeRequest(
            requestId: "req-remote-1",
            sessionId: "s-remote-live",
            turnId: "turn-remote-1",
            status: .resolved,
            decision: .accept
        )

        let hubDialer = MockLoopbackDialer { _, _, _ in
            let conn = MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "exclude-machine-ids"],
                        epochId: "hub-ep-1"
                    )))
                case .sub(let sub) where sub.channel == "events":
                    let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "hub-ep-1", hubSeq: 1)
                    c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-ep-1",
                            hubSeq: 1,
                            hub: makeHubState(epochId: "hub-ep-1", hubSeq: 1),
                            machines: [remoteMachine],
                            projects: [remoteProject],
                            sessions: [remoteSessionV1],
                            generatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                    case "mind.session.list":
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionListResult(sessions: [], epochId: "hub-ep-1", hubSeq: 1)))))
                    case "kanban.board.get":
                        let board = KotoKanbanBoardSnapshot(
                            boardId: "primary", columns: [], tasks: [],
                            latestKanbanEventId: 0, unreadCount: 0,
                            epochId: "hub-ep-1", hubSeq: 1, updatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanBoardGetResult(board: board)))))
                    case "hub.machine.proxy":
                        let proxyParams = try! KotoJSONCodec.decode(KotoHubMachineProxyParams.self, from: req.params ?? [:])
                        switch proxyParams.method {
                        case "session.snapshot":
                            let stage = box.nextSnapshotStage()
                            let snapshot: KotoSessionSnapshot
                            if stage == 0 {
                                snapshot = KotoSessionSnapshot(
                                    epochId: "rem-ep-1",
                                    sessionSeq: 1,
                                    session: remoteSessionV1,
                                    activeTurn: nil,
                                    queuedTurns: [],
                                    pendingRuntimeRequests: [],
                                    recentEvents: [
                                        KotoEventFrame(
                                            channel: "session:s-remote-live",
                                            event: "session.user_message",
                                            seq: 1,
                                            epochId: "rem-ep-1",
                                            timestamp: "2026-12-11T10:01:00Z",
                                            payload: try! KotoJSONCodec.encodeToObject(
                                                KotoSessionUserMessagePayload(sessionId: "s-remote-live", turnId: "turn-remote-1", text: "Migrate DB")
                                            )
                                        ),
                                    ],
                                    generatedAt: "2026-12-11T10:01:00Z"
                                )
                            } else if stage == 1 {
                                snapshot = KotoSessionSnapshot(
                                    epochId: "rem-ep-1",
                                    sessionSeq: 3,
                                    session: remoteSessionV2,
                                    activeTurn: nil,
                                    queuedTurns: [],
                                    pendingRuntimeRequests: [pendingReq],
                                    recentEvents: [
                                        KotoEventFrame(
                                            channel: "session:s-remote-live",
                                            event: "session.user_message",
                                            seq: 1,
                                            epochId: "rem-ep-1",
                                            timestamp: "2026-12-11T10:01:00Z",
                                            payload: try! KotoJSONCodec.encodeToObject(
                                                KotoSessionUserMessagePayload(sessionId: "s-remote-live", turnId: "turn-remote-1", text: "Migrate DB")
                                            )
                                        ),
                                        KotoEventFrame(
                                            channel: "session:s-remote-live",
                                            event: "session.assistant_message",
                                            seq: 2,
                                            epochId: "rem-ep-1",
                                            timestamp: "2026-12-11T10:04:00Z",
                                            payload: try! KotoJSONCodec.encodeToObject(
                                                KotoSessionAssistantMessagePayload(sessionId: "s-remote-live", turnId: "turn-remote-1", text: "Need permission to migrate")
                                            )
                                        ),
                                        KotoEventFrame(
                                            channel: "session:s-remote-live",
                                            event: "session.runtime_request.created",
                                            seq: 3,
                                            epochId: "rem-ep-1",
                                            timestamp: "2026-12-11T10:05:00Z",
                                            payload: try! KotoJSONCodec.encodeToObject(
                                                KotoSessionRuntimeRequestCreatedPayload(sessionId: "s-remote-live", turnId: "turn-remote-1", request: pendingReq)
                                            )
                                        ),
                                    ],
                                    generatedAt: "2026-12-11T10:05:00Z"
                                )
                            } else {
                                snapshot = KotoSessionSnapshot(
                                    epochId: "rem-ep-1",
                                    sessionSeq: 5,
                                    session: remoteSessionV1,
                                    activeTurn: nil,
                                    queuedTurns: [],
                                    pendingRuntimeRequests: [],
                                    recentEvents: [
                                        KotoEventFrame(
                                            channel: "session:s-remote-live",
                                            event: "session.user_message",
                                            seq: 1,
                                            epochId: "rem-ep-1",
                                            timestamp: "2026-12-11T10:01:00Z",
                                            payload: try! KotoJSONCodec.encodeToObject(
                                                KotoSessionUserMessagePayload(sessionId: "s-remote-live", turnId: "turn-remote-1", text: "Migrate DB")
                                            )
                                        ),
                                        KotoEventFrame(
                                            channel: "session:s-remote-live",
                                            event: "session.runtime_request.resolved",
                                            seq: 4,
                                            epochId: "rem-ep-1",
                                            timestamp: "2026-12-11T10:06:00Z",
                                            payload: try! KotoJSONCodec.encodeToObject(
                                                KotoSessionRuntimeRequestResolvedPayload(sessionId: "s-remote-live", turnId: "turn-remote-1", request: resolvedReq)
                                            )
                                        ),
                                        KotoEventFrame(
                                            channel: "session:s-remote-live",
                                            event: "session.assistant_message",
                                            seq: 5,
                                            epochId: "rem-ep-1",
                                            timestamp: "2026-12-11T10:06:05Z",
                                            payload: try! KotoJSONCodec.encodeToObject(
                                                KotoSessionAssistantMessagePayload(sessionId: "s-remote-live", turnId: "turn-remote-1", text: "Migration completed cleanly!")
                                            )
                                        ),
                                    ],
                                    generatedAt: "2026-12-11T10:06:05Z"
                                )
                            }
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snapshot))))

                        case "session.runtime_request.respond":
                            box.recordRespond("req-remote-1")
                            box.setStage(2)
                            let res = KotoSessionRuntimeRequestRespondResult(
                                sessionId: "s-remote-live",
                                request: resolvedReq,
                                epochId: "rem-ep-1",
                                sessionSeq: 4
                            )
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                        default:
                            break
                        }
                    default:
                        break
                    }
                default:
                    break
                }
            }
            box.connection = conn
            return conn
        }

        let hubRouter = HubConnectionRouter(credentialStore: credStore, dialer: hubDialer)
        let store = KotoStore(hubRouter: hubRouter, credentialStore: credStore, cache: db)
        store.start()
        defer { Task { await store.stop() } }

        #expect(await waitUntilMain {
            store.isHubConnected && store.sessionsById["s-remote-live"] != nil
        })

        // Open the remote session -> initial snapshot loads stage 0
        try await store.openSession("s-remote-live")
        #expect(store.sessionDetailsById["s-remote-live"]?.pendingRuntimeRequests.isEmpty == true)

        // A Machine event and text delta arrive without a Hub directory update.
        let liveChannel = "session:s-remote-live"
        let started = "2026-12-11T10:01:01Z"
        box.connection?.pushServerFrame(.event(KotoEventFrame(
            channel: liveChannel, event: "session.turn.started", seq: 2, epochId: "rem-ep-1",
            timestamp: started, payload: try KotoJSONCodec.encodeToObject(KotoSessionTurnStartedPayload(
                sessionId: "s-remote-live", turnId: "turn-remote-1", startedAt: started
            ))
        )))
        box.connection?.pushServerFrame(.ephemeral(KotoEphemeralFrame(
            channel: liveChannel, event: "turn.text_delta",
            payload: try KotoJSONCodec.encodeToObject(KotoTurnStreamDeltaPayload(
                sessionId: "s-remote-live", turnId: "turn-remote-1", delta: "Need", chunkIndex: 1
            )), chunkIndex: 1
        )))
        #expect(await waitUntilMain {
            store.sessionDetailsById["s-remote-live"]?.activeDraft?.text == "Need"
        })
        #expect(box.getSnapshotCallCount() == 1)

        // Advance remote state to stage 1 (assistant reply + pending Runtime Request) and push Hub session.updated event
        box.setStage(1)
        let updateFrame = KotoEventFrame(
            channel: "events",
            event: "session.updated",
            seq: 2,
            epochId: "hub-ep-1",
            timestamp: "2026-12-11T10:05:00Z",
            payload: try KotoJSONCodec.encodeToObject(KotoSessionUpdatedPayload(session: remoteSessionV2))
        )
        box.connection?.pushServerFrame(.event(updateFrame))

        // Open remote Coding Session MUST live-refresh its transcript and pendingRuntimeRequests!
        #expect(await waitUntilMain(timeout: .seconds(3)) {
            let detail = store.sessionDetailsById["s-remote-live"]
            let hasReply = detail?.transcript.contains {
                if case .assistantMessage(let text) = $0.kind { return text == "Need permission to migrate" }
                return false
            } ?? false
            return hasReply
                && detail?.pendingRuntimeRequests.map(\.requestId) == ["req-remote-1"]
                && store.pendingRuntimeRequestsById["req-remote-1"] != nil
        })

        // Draft-only changes need not advance the Hub directory sequence.
        let callsBeforeSilence = box.getSnapshotCallCount()
        #expect(await waitUntilMain(timeout: .seconds(3)) {
            box.getSnapshotCallCount() > callsBeforeSilence
        })

        // Respond to the remote Runtime Request -> MUST immediately clear pending card AND refresh remote snapshot to stage 2!
        try await store.respondToRuntimeRequest(
            sessionId: "s-remote-live",
            requestId: "req-remote-1",
            decision: .accept,
            selectedOptionId: "allow_once"
        )

        #expect(await waitUntilMain(timeout: .seconds(3)) {
            let detail = store.sessionDetailsById["s-remote-live"]
            let hasCompletionReply = detail?.transcript.contains {
                if case .assistantMessage(let text) = $0.kind { return text == "Migration completed cleanly!" }
                return false
            } ?? false
            return hasCompletionReply
                && detail?.pendingRuntimeRequests.isEmpty == true
                && store.pendingRuntimeRequestsById["req-remote-1"] == nil
        })

        #expect(box.getSnapshotCallCount() >= 4)
        #expect(store.remoteDraftChecks["s-remote-live"] == nil)
        await store.stop()
    }

    @Test @MainActor func remoteHarnessCatalogLookupNeverLeaksLocalMachineHarnesses() throws {
        let store = KotoStore(cache: try KotoCacheDatabase(inMemory: true), ephemeralFlushInterval: .zero)

        let localMachine = TestFixtures.makeMachineState(machineId: "m-local", name: "Local Mac")
        let remoteMachine = TestFixtures.makeMachineState(machineId: "m-remote", name: "Linux VPS")
        store.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "local-ep-1",
                machineSeq: 1,
                machine: localMachine,
                projects: [],
                sessions: [],
                worktrees: [],
                generatedAt: "2026-12-11T10:00:00Z"
            ),
            markSessionDetailsStale: false
        )
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-ep-1",
                hubSeq: 1,
                hub: makeHubState(epochId: "hub-ep-1", hubSeq: 1),
                machines: [remoteMachine],
                projects: [],
                sessions: [],
                generatedAt: "2026-12-11T10:00:00Z"
            ),
            markRemoteSessionDetailsStale: false
        )

        let localEntry = KotoHarnessCatalogEntry(
            harnessId: .claude,
            displayName: "Local Claude",
            enabled: true,
            status: .ready,
            models: [KotoHarnessModelInfo(id: "claude-local-only", name: "Claude Local Only", supportedThinkingLevels: [])],
            capabilities: TestFixtures.makeCapabilities()
        )
        let localSnapshot = KotoHarnessCatalogSnapshot(
            harnesses: [localEntry],
            updatedAt: "2026-12-11T10:00:00Z"
        )
        store.harnessCatalog = localSnapshot
        store.harnessCatalogsByMachineId["m-local"] = localSnapshot

        // Local lookup returns local harnesses
        #expect(store.harnessCatalogEntries(forMachineId: "m-local").map(\.harnessId) == [.claude])
        #expect(store.harnessCatalogEntries(forMachineId: nil).map(\.harnessId) == [.claude])
        #expect(store.harnessEntry(for: .claude, machineId: "m-local")?.displayName == "Local Claude")

        // Remote lookup BEFORE remote catalog is fetched MUST return [] / nil — NEVER leak local harnesses!
        #expect(store.harnessCatalog(forMachineId: "m-remote") == nil)
        #expect(store.harnessCatalogEntries(forMachineId: "m-remote").isEmpty)
        #expect(store.harnessEntry(for: .claude, machineId: "m-remote") == nil)

        // Once remote catalog is populated, remote lookup returns ONLY remote harnesses
        let remoteEntry = KotoHarnessCatalogEntry(
            harnessId: .codex,
            displayName: "Remote Codex",
            enabled: true,
            status: .ready,
            models: [KotoHarnessModelInfo(id: "gpt-5-codex", name: "GPT-5 Codex", supportedThinkingLevels: [])],
            capabilities: TestFixtures.makeCapabilities()
        )
        store.harnessCatalogsByMachineId["m-remote"] = KotoHarnessCatalogSnapshot(
            harnesses: [remoteEntry],
            updatedAt: "2026-12-11T10:01:00Z"
        )

        #expect(store.harnessCatalogEntries(forMachineId: "m-remote").map(\.harnessId) == [.codex])
        #expect(store.harnessEntry(for: .codex, machineId: "m-remote")?.displayName == "Remote Codex")
        #expect(store.harnessEntry(for: .claude, machineId: "m-remote") == nil)
    }
}

extension MultiMachineMindKanbanStoreTests {
    @Test @MainActor func lateRunningSnapshotsCannotRestartFinishedRows() throws {
        let store = KotoStore()
        let running = TestFixtures.makeSession(sessionId: "s", machineId: "m", status: .running, sessionSeq: 38)
        let finished = TestFixtures.makeSession(sessionId: "s", machineId: "m", status: .idle, sessionSeq: 42)
        func directory(_ session: KotoCodingSession, _ seq: Int, epoch: String = "hub") {
            store.applyHubDirectorySnapshot(.init(
                epochId: epoch, hubSeq: seq, hub: makeHubState(epochId: epoch, hubSeq: seq),
                machines: [TestFixtures.makeMachineState(machineId: "m", name: "Mac", epochId: "mac", machineSeq: seq)],
                projects: [], sessions: [session], generatedAt: session.updatedAt
            ), markRemoteSessionDetailsStale: false)
        }
        directory(finished, 60)
        directory(running, 59)
        #expect(store.lastHubSeq == 60)
        #expect(store.sessionsById["s"]?.status == .idle)
        directory(finished, 61)
        let late = KotoSessionSnapshot(epochId: "mac", sessionSeq: 38, session: running, queuedTurns: [],
                                       pendingRuntimeRequests: [], recentEvents: [], generatedAt: running.updatedAt)
        store.applySessionSnapshot(late, history: [])
        #expect(store.sessionsById["s"]?.status == .idle)
        #expect(store.sessionDetailsById["s"]?.lastSessionSeq == 38)
        // A current Hub directory may lag a direct read from the Machine.
        directory(running, 62)
        #expect(store.sessionsById["s"]?.status == .idle)
        #expect(store.lastHubSeq == 62)
        directory(running, 1, epoch: "replacement")
        #expect(store.sessionsById["s"]?.status == .running)
        #expect(store.lastHubSeq == 1)
    }

    @Test @MainActor func mindSendTimeoutDisconnectReconcileRemoveAndOptimisticSeed() async throws {
        let credStore = InMemoryHubCredentialStore(initialCredential: makeHubCredential())
        let db = try KotoCacheDatabase(inMemory: true)

        enum SendMode {
            case succeed
            case timeout
            case wireError(KotoError)
        }
        enum ReceiptMode {
            case confirmed(turnId: String, status: KotoMindTurnStatus)
            case notConfirmed
            case legacyNotFound
            case rejected
        }
        final class Box: @unchecked Sendable {
            private let lock = NSLock()
            var sendMode: SendMode = .succeed
            var receiptMode: ReceiptMode = .notConfirmed
            var lastReceiptActionId: String?
            var sentActionIds: [String] = []
            var persistedMessages: [KotoMindMessage] = []

            func nextSendMode() -> SendMode { lock.withLock { sendMode } }
            func setSendMode(_ mode: SendMode) { lock.withLock { sendMode = mode } }
            func nextReceiptMode() -> ReceiptMode { lock.withLock { receiptMode } }
            func setReceiptMode(_ mode: ReceiptMode) { lock.withLock { receiptMode = mode } }
            func recordReceipt(_ id: String) { lock.withLock { lastReceiptActionId = id } }
            func readLastReceiptActionId() -> String? { lock.withLock { lastReceiptActionId } }
            func recordSentActionId(_ id: String) { lock.withLock { sentActionIds.append(id) } }
            func readSentActionIds() -> [String] { lock.withLock { sentActionIds } }
            func setPersistedMessages(_ messages: [KotoMindMessage]) { lock.withLock { persistedMessages = messages } }
            func readPersistedMessages() -> [KotoMindMessage] { lock.withLock { persistedMessages } }
        }
        let approval = KotoMindApproval(requestId: "read", title: "读取", target: "目录", impact: "列出文件",
            command: "ls", choices: [.deny, .once], bindingId: "b", sessionId: "mind-new", turnId: "running",
            messageId: "approval", createdAt: "2026-12-31T00:00:00Z", status: .pending, actionable: true)
        let box = Box()

        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, c in
                switch frame {
                case .hello:
                    c.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "mind-sessions"],
                        epochId: "hub-ep-1"
                    )))
                case .sub(let sub):
                    if sub.channel == "events" {
                        let ack = KotoHubSubscribeAckResult(status: "subscribed", mode: .upToDate, epochId: "hub-ep-1", hubSeq: 1)
                        c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                    } else {
                        c.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(["status": .string("subscribed")]))))
                    }
                case .req(let req):
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-ep-1", hubSeq: 1,
                            hub: KotoHubState(
                                hubId: "hub-1", status: .ok, epochId: "hub-ep-1", hubSeq: 1,
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                connectedMachineCount: 0, connectedClientCount: 1,
                                startedAt: "2026-12-11T08:00:00Z"
                            ),
                            machines: [], projects: [], sessions: [],
                            generatedAt: "2026-12-11T08:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(snap))))
                    case "mind.session.list":
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionListResult(sessions: [], epochId: "hub-ep-1", hubSeq: 1)))))
                    case "kanban.board.get":
                        let board = KotoKanbanBoardSnapshot(
                            boardId: "primary", columns: [], tasks: [], latestKanbanEventId: 0, unreadCount: 0,
                            epochId: "hub-ep-1", hubSeq: 1, updatedAt: "2026-12-11T08:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoKanbanBoardGetResult(board: board)))))
                    case "mind.binding.get":
                        let res = KotoMindBindingStatus(status: "unpaired", displayName: "助理")
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                    case "mind.session.create":
                        let s = KotoMindSession(
                            sessionId: "mind-new", title: "新会话", status: .idle, messageCount: 0,
                            linkedTaskIds: [], pinnedFocus: [],
                            createdAt: "2026-12-11T10:00:00Z", updatedAt: "2026-12-11T10:00:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionCreateResult(session: s, messages: [])))))
                    case "mind.session.get":
                        let msgs = box.readPersistedMessages()
                        let s = KotoMindSession(
                            sessionId: "mind-new", title: "新会话", status: msgs.isEmpty ? .idle : .running,
                            messageCount: msgs.count, linkedTaskIds: [], pinnedFocus: [],
                            createdAt: "2026-12-11T10:00:00Z", updatedAt: "2026-12-11T10:01:00Z"
                        )
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(KotoMindSessionGetResult(session: s, messages: msgs, pinnedFocus: [])))))
                    case "mind.approval.list":
                        let res = KotoMindApprovalListResult(approvals: [approval], questions: [])
                        c.pushServerFrame(.res(.init(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                    case "mind.approval.respond":
                        let params = try! KotoJSONCodec.decode(KotoMindApprovalRespondParams.self, from: req.params ?? [:])
                        #expect(params == .init(bindingId: "b", sessionId: "mind-new", turnId: "running", requestId: "read", decision: .once))
                        var fields = try! KotoJSONCodec.encodeToObject(approval)
                        fields["decision"] = .string("once")
                        fields["actionable"] = .bool(false)
                        c.pushServerFrame(.res(.init(id: req.id, ok: true, result: .object(["approval": .object(fields)]))))
                    case "mind.skill.list":
                        let result = KotoMindSkillListResult(skills: [.init(name: "audit")])
                        c.pushServerFrame(.res(.init(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(result))))
                    case "mind.session.send":
                        if req.clientActionId == "steer" {
                            let params = try! KotoJSONCodec.decode(KotoMindSessionSendParams.self, from: req.params ?? [:])
                            #expect(params.mode == .steer && params.targetTurnId == "running" && params.text == "补充")
                        }
                        if let actionId = req.clientActionId {
                            box.recordSentActionId(actionId)
                        }
                        switch box.nextSendMode() {
                        case .succeed:
                            let res = KotoMindSessionSendResult(messageId: req.clientActionId == "act-seed-1" ? "saved" : nil, sessionId: "mind-new", turnId: "t-1", admissionId: "a-1", status: .streaming)
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                        case .timeout:
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: false, error: KotoError(code: .timeout, message: "Request timed out", retryable: true))))
                        case .wireError(let err):
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: false, error: err)))
                        }
                    case "mind.session.receipt":
                        let params = try! KotoJSONCodec.decode(KotoMindSessionReceiptParams.self, from: req.params ?? [:])
                        box.recordReceipt(params.clientActionId)
                        switch box.nextReceiptMode() {
                        case .confirmed(let turnId, let status):
                            let res = KotoMindSessionReceiptResult(
                                sessionId: params.sessionId,
                                clientActionId: params.clientActionId,
                                confirmed: true,
                                status: status,
                                turnId: turnId
                            )
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                        case .notConfirmed:
                            let res = KotoMindSessionReceiptResult(
                                sessionId: params.sessionId,
                                clientActionId: params.clientActionId,
                                confirmed: false
                            )
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                        case .legacyNotFound:
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: false, error: KotoError(code: .notFound, message: "Unknown method", retryable: false))))
                        case .rejected:
                            let res = KotoMindSessionReceiptResult(
                                sessionId: params.sessionId,
                                clientActionId: params.clientActionId,
                                confirmed: false,
                                status: .error
                            )
                            c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))
                        }
                    default:
                        break
                    }
                default:
                    break
                }
            }
        }

        let hubRouter = HubConnectionRouter(credentialStore: credStore, dialer: hubDialer)
        let store = KotoStore(hubRouter: hubRouter, credentialStore: credStore, cache: db, ephemeralFlushInterval: .zero)
        store.start()
        defer { Task { await store.stop() } }
        #expect(await waitUntilMain { store.isHubConnected })

        // 1. Seed optimistic entry seamlessly into newly created session before sendMindMessage
        let created = try await store.createMindSession()
        let sid = created.session.sessionId
        let seedEntry = MindTranscriptEntry(
            id: "action:act-seed-1",
            timestamp: "2026-12-11T10:00:00Z",
            kind: .userMessage(text: "你好助理", references: [], resolvedReferences: [], clientActionId: "act-seed-1", deliveryState: .pending)
        )
        store.seedOptimisticMindUserMessage(sessionId: sid, entry: seedEntry)
        try await store.subscribeMindSession(sid)
        #expect(store.mindSessionDetailsById[sid]?.isSubscribed == true)
        #expect(store.mindSessionDetailsById[sid]?.transcript.map(\.id) == ["action:act-seed-1"])

        _ = try await store.sendMindMessage(sessionId: sid, text: "你好助理", clientActionId: "act-seed-1", clearDraft: false)
        // Must promote in-place without duplicating
        #expect(store.mindSessionDetailsById[sid]?.transcript.map(\.id) == ["action:act-seed-1"])
        if case .userMessage(_, _, _, _, .confirmed) = store.mindSessionDetailsById[sid]?.transcript.first?.kind {} else {
            Issue.record("Expected seeded entry promoted in-place to confirmed")
        }

        box.setPersistedMessages([
            KotoMindMessage(messageId: "saved", sessionId: sid, role: .user, text: "你好助理", status: .complete, turnId: "t-1", createdAt: "2026-12-11T10:01:00Z")
        ])
        _ = try await store.openMindSession(sid)
        #expect(store.mindSessionDetailsById[sid]?.transcript.map(\.id) == ["action:act-seed-1"])

        // 2. Timeout -> unknown outcome -> reconcile notConfirmed (and legacy notFound), then confirmed
        box.setSendMode(.timeout)
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.sendMindMessage(sessionId: sid, text: "超时消息", clientActionId: "act-timeout-1", clearDraft: false)
        }
        let timedOutEntry = try #require(store.mindSessionDetailsById[sid]?.transcript.first { $0.id == "action:act-timeout-1" })
        if case .userMessage(_, _, _, _, .failed(let err)) = timedOutEntry.kind {
            #expect(err.code == .timeout)
        } else {
            Issue.record("Expected .failed(.timeout) on timeout")
        }

        box.setReceiptMode(.notConfirmed)
        let firstCheck = try await store.reconcileUnknownMindUserMessage(sessionId: sid, entryId: "action:act-timeout-1")
        #expect(firstCheck == .notConfirmed)
        #expect(box.readLastReceiptActionId() == "act-timeout-1")
        #expect(store.mindSessionDetailsById[sid]?.transcript.contains(where: { $0.id == "action:act-timeout-1" }) == true)

        box.setReceiptMode(.legacyNotFound)
        let legacyCheck = try await store.reconcileUnknownMindUserMessage(sessionId: sid, entryId: "action:act-timeout-1")
        #expect(legacyCheck == .notConfirmed)

        box.setPersistedMessages([
            KotoMindMessage(messageId: "m-persisted-1", sessionId: sid, role: .user, text: "超时消息", status: .complete, turnId: "t-reconciled", createdAt: "2026-12-11T10:01:00Z")
        ])
        box.setReceiptMode(.confirmed(turnId: "t-reconciled", status: .streaming))
        let confirmedCheck = try await store.reconcileUnknownMindUserMessage(sessionId: sid, entryId: "action:act-timeout-1")
        #expect(confirmedCheck == .confirmed(turnId: "t-reconciled"))
        #expect(store.mindSessionsById[sid]?.status == .running)
        #expect(store.mindSessionDetailsById[sid]?.transcript.contains(where: { $0.id == "action:act-timeout-1" }) == false)
        #expect(store.mindSessionDetailsById[sid]?.transcript.contains(where: { $0.id == "msg:m-persisted-1" }) == true)

        // 3. Explicit failure -> removeFailedMindUserMessage pops it cleanly without modifying composer draft
        store.setComposerDraft("保留新输入", for: "mind:\(sid)")
        box.setSendMode(.wireError(KotoError(code: .rateLimited, message: "Assistant busy", retryable: true)))
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.sendMindMessage(sessionId: sid, text: "失败消息", clientActionId: "act-fail-pop", clearDraft: false)
        }
        let popped = store.removeFailedMindUserMessage(sessionId: sid, entryId: "action:act-fail-pop")
        #expect(popped?.id == "action:act-fail-pop")
        #expect(store.mindSessionDetailsById[sid]?.transcript.contains(where: { $0.id == "action:act-fail-pop" }) == false)
        #expect(store.composerDraft(for: "mind:\(sid)") == "保留新输入")

        // 4. Unknown outcome -> reconcile notConfirmed -> retry MUST preserve original clientActionId (ADR 0008),
        //    whereas explicit failure mints a fresh clientActionId.
        box.setSendMode(.timeout)
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.sendMindMessage(sessionId: sid, text: "超时后重发", clientActionId: "act-mind-idemp", clearDraft: false)
        }
        box.setReceiptMode(.notConfirmed)
        let unchecked = try await store.reconcileUnknownMindUserMessage(
            sessionId: sid,
            entryId: KotoStore.actionEntryId("act-mind-idemp")
        )
        #expect(unchecked == .notConfirmed)
        box.setSendMode(.succeed)
        _ = try await store.retryFailedMindUserMessage(
            sessionId: sid,
            entryId: KotoStore.actionEntryId("act-mind-idemp"),
            clientActionId: "act-should-not-replace"
        )
        #expect(box.readSentActionIds().suffix(2) == ["act-mind-idemp", "act-mind-idemp"])

        box.setSendMode(.wireError(KotoError(code: .rateLimited, message: "Assistant busy", retryable: true)))
        await #expect(throws: KotoCoreError.self) {
            _ = try await store.sendMindMessage(sessionId: sid, text: "显式失败后重试", clientActionId: "act-mind-explicit", clearDraft: false)
        }
        box.setSendMode(.succeed)
        _ = try await store.retryFailedMindUserMessage(
            sessionId: sid,
            entryId: KotoStore.actionEntryId("act-mind-explicit"),
            clientActionId: "act-mind-fresh"
        )
        #expect(box.readSentActionIds().suffix(2) == ["act-mind-explicit", "act-mind-fresh"])

        // 5. Error mapping helper maps timeout/transportClosed without leaking English
        let mappedTimeout = KotoStore.mindDeliveryError(from: KotoCoreError.timeout("RPC timeout 15s"))
        #expect(mappedTimeout.code == .timeout)
        #expect(!mappedTimeout.message.contains("RPC"))
        let mappedClosed = KotoStore.mindDeliveryError(from: KotoCoreError.transportClosed("Socket closed"))
        #expect(mappedClosed.code == .machineDisconnected)
        #expect(!mappedClosed.message.contains("Socket"))

        func question(_ status: KotoRuntimeRequestStatus) -> KotoMindMessage {
            let request = KotoRuntimeRequest(
                requestId: "q", sessionId: sid, turnId: "t", kind: .elicitation,
                status: status, title: "选择", options: [],
                requestedSchema: ["questions": .array([.object(["id": .string("a"), "question": .string("选哪个？")])])],
                responsePayload: status == .resolved ? ["a": .string("甲")] : nil, createdAt: "2026-12-23T12:00:00Z"
            )
            return .init(messageId: "m", sessionId: sid, role: .assistant,
                         questionRequest: request, text: "", createdAt: request.createdAt)
        }
        var running = MindSessionDetailState(sessionId: sid)
        var active = MindActiveTurnDraft(sessionId: sid, turnId: "t")
        active.restore([question(.pending)])
        running.activeDraft = active
        #expect(running.pendingQuestions.map(\.requestId) == ["q"])
        active.restore([question(.cancelled)])
        running.activeDraft = active
        #expect(running.pendingQuestions.isEmpty)
        box.setPersistedMessages([question(.pending)])
        let opened = try await store.openMindSession(sid)
        let request = try #require(opened.pendingQuestions.first)
        box.setPersistedMessages([question(.resolved)])
        store.setComposerDraft("新消息", for: "mind:\(sid)")
        try await store.answerMindQuestion(request, decision: .accept, payload: ["a": .string("甲")],
                                           clientActionId: "act-question")
        #expect(box.readSentActionIds().last == "act-question")
        #expect(store.mindSessionDetailsById[sid]?.pendingQuestions.isEmpty == true)
        #expect(store.composerDraft(for: "mind:\(sid)") == "新消息")

        // A second device answers while this session remains open.
        box.setPersistedMessages([question(.pending)])
        _ = try await store.openMindSession(sid)
        box.setPersistedMessages([question(.resolved)])
        let update = KotoMindSessionUpdatedPayload(session: makeMindSession(sessionId: sid))
        let epoch = try #require(store.hubEpochId)
        store.applyHubEvent(KotoEventFrame(
            channel: "events", event: "mind.session.updated", seq: store.lastHubSeq + 1,
            epochId: epoch, timestamp: "2026-12-23T12:00:00Z", payload: try KotoJSONCodec.encodeToObject(update)
        ))
        #expect(await waitUntilMain { store.mindSessionDetailsById[sid]?.pendingQuestions.isEmpty == true })
        #expect(store.mindSessionDetailsById[sid]?.transcript.first?.questionHistory?.responsePayload?["a"] == .string("甲"))

        store.mindBinding = .init(status: "online", displayName: "A", bindingId: "b", sessionId: sid)
        try await store.refreshMindApprovals()
        #expect(store.canRespond(approval))
        await #expect(throws: KotoCoreError.self) {
            try await store.respondToMindApproval(approval, decision: .always)
        }
        try await store.respondToMindApproval(approval, decision: .once)
        #expect(!store.canRespond(approval))
        #expect(store.mindRequests.first { $0.messageId == "approval" }?.approval?.status == .pending)
        #expect(try await store.mindSkills(sessionId: sid).map(\.name) == ["audit"])
        _ = try await store.sendMindMessage(sessionId: sid, text: "补充", clientActionId: "steer", targetTurnId: "running")
        active.restore([question(.pending)])
        running.activeDraft = active
        running.transcript = [MindTranscriptEntry(from: question(.resolved))]
        #expect(running.pendingQuestions.isEmpty)

        await store.stop()
    }
}

extension MultiMachineMindKanbanStoreTests {
    @Test @MainActor func liveSegmentsAndQueuedInputsKeepOrderAcrossReplay() throws {
        let store = KotoStore(cache: nil)
        store.applyMindSessionsList([makeMindSession(status: .running)])
        for (i, id) in ["intro", "queue", "intro", "progress"].enumerated() {
            let user = id == "queue"
            let row = KotoMindMessage(messageId: id, sessionId: "mind-1", role: user ? .user : .assistant,
                                      text: id, status: user ? .queued : .complete, turnId: user ? "next" : "now", createdAt: "2026-12-31T00:00:00Z")
            store.applyHubEvent(.init(channel: "events", event: user ? "mind.message.user" : "mind.message.assistant",
                                      seq: i + 1, epochId: "epoch", timestamp: row.createdAt,
                                      payload: try KotoJSONCodec.encodeToObject(KotoMindMessageAssistantPayload(message: row))))
        }
        #expect(store.mindSessionDetailsById["mind-1"]?.transcript.map(\.messageId) == ["intro", "queue", "progress"])
    }
}

extension MultiMachineMindKanbanStoreTests {
    @Test @MainActor func approvalCounterAndHistoryIgnoreStalePendingReplay() throws {
        let store = KotoStore(cache: nil)
        store.mindBinding = .init(status: "online", displayName: "A", bindingId: "b", sessionId: "s")
        for (i, status) in [KotoMindApprovalStatus.pending, .approved, .pending].enumerated() {
            let approval = KotoMindApproval(requestId: "r", title: "读取", target: "目录", impact: "列出文件",
                command: "ls", choices: [.once], bindingId: "b", sessionId: "s", turnId: "t",
                messageId: "id", createdAt: "2026-12-31T00:00:00Z", status: status, actionable: true)
            store.applyHubEvent(.init(channel: "events", event: "mind.approval.updated", seq: i + 1, epochId: "e",
                timestamp: approval.createdAt, payload: try KotoJSONCodec.encodeToObject(KotoMindApprovalUpdatedPayload(approval: approval))))
            #expect(store.totalPendingApprovalCount == (i == 0 ? 1 : 0))
        }
        #expect(store.mindSessionDetailsById["s"]?.transcript.first?.approval?.status == .approved)
    }
}
