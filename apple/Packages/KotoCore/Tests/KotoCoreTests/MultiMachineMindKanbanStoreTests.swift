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
                        capabilities: ["stream-mux", "hub-events", "mind-sessions", "mind-settings", "kanban-board", "hub-enroll"],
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

                    case "mind.settings.get":
                        let settings = KotoMindSettings(
                            model: "claude-sonnet-4-5",
                            provider: "anthropic",
                            reasoningEffort: "medium",
                            apiKeyConfigured: true,
                            apiKeyMasked: "sk-ant-***9999",
                            apiKeySource: .user,
                            providerKeys: [
                                KotoMindProviderApiKeyStatus(provider: "anthropic", configured: true, maskedKey: "sk-ant-***9999", source: .user),
                            ],
                            soulMarkdown: "# Mind",
                            managedProfile: "koto-primary",
                            managedLockedKeys: ["gateway.bind"],
                            updatedAt: "2026-12-11T08:00:00Z"
                        )
                        let sidecar = KotoMindSidecarHealth(status: .ready, pid: 1234, restartCount: 0)
                        let res = KotoMindSettingsGetResult(settings: settings, sidecar: sidecar)
                        c.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try! KotoJSONCodec.encodeToValue(res))))

                    case "mind.settings.update":
                        let params = try! KotoJSONCodec.decode(KotoMindSettingsUpdateParams.self, from: req.params ?? [:])
                        let updated = KotoMindSettings(
                            model: params.model ?? "claude-sonnet-4-5",
                            provider: params.provider ?? "anthropic",
                            reasoningEffort: params.reasoningEffort,
                            apiKeyConfigured: true,
                            apiKeyMasked: "sk-ant-***9999",
                            apiKeySource: .user,
                            providerKeys: [],
                            soulMarkdown: params.soulMarkdown ?? "# Mind",
                            managedProfile: "koto-primary",
                            managedLockedKeys: ["gateway.bind"],
                            updatedAt: "2026-12-11T10:10:00Z"
                        )
                        let res = KotoMindSettingsUpdateResult(settings: updated)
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
                                error: KotoError(code: .rateLimited, message: "Sidecar busy", retryable: true)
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

        #expect(await waitUntilMain { store.isHubConnected && store.mindSettings != nil })
        #expect(store.mindSettings?.apiKeyMasked == "sk-ant-***9999")
        #expect(store.mindSidecar?.status == .ready)

        // Update Mind settings
        let updatedSettings = try await store.updateMindSettings(
            KotoMindSettingsUpdateParams(model: "claude-opus-4-6", reasoningEffort: "high")
        )
        #expect(updatedSettings.model == "claude-opus-4-6")
        #expect(store.mindSettings?.model == "claude-opus-4-6")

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
            reason: "sidecar_restarted"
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
}
