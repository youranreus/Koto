import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("KotoStore Dispatch Proposal, Policy & Global Approval Counts (#54)")
@MainActor
struct DispatchProposalAndPolicyStoreTests {
    nonisolated private static func makeMachine(
        id: String,
        name: String,
        status: KotoMachineStatus = .online,
        localCeiling: KotoAuthorizationLevel = .autoDispatch,
        effectiveAuth: KotoAuthorizationLevel? = .approveRequired,
        mindMaxRuntimeMode: KotoRuntimeMode = .autoAcceptEdits,
        effectiveMindMax: KotoRuntimeMode? = nil,
        panicLocked: Bool = false
    ) -> KotoMachineState {
        KotoMachineState(
            machineId: id,
            name: name,
            platform: "darwin",
            arch: "arm64",
            status: status,
            epochId: "epoch-\(id)",
            machineSeq: 1,
            localCeiling: localCeiling,
            effectiveAuthorizationLevel: effectiveAuth,
            maxRuntimeMode: .fullAccess,
            mindMaxRuntimeMode: mindMaxRuntimeMode,
            effectiveMindMaxRuntimeMode: effectiveMindMax ?? mindMaxRuntimeMode,
            allowRemoteTerminal: false,
            panicLocked: panicLocked,
            startedAt: "2026-12-12T05:00:00.000Z"
        )
    }

    nonisolated private static func makeHubState(
        hubSeq: Int = 1,
        panicActive: Bool = false
    ) -> KotoHubState {
        KotoHubState(
            hubId: "hub-dispatch-test",
            status: .ok,
            epochId: "hub-epoch-1",
            hubSeq: hubSeq,
            protocolVersion: KotoProtocolMetadata.protocolVersion,
            connectedMachineCount: 2,
            connectedClientCount: 1,
            panicActive: panicActive,
            startedAt: "2026-12-12T05:00:00.000Z"
        )
    }

    nonisolated private static func makeProposal(
        id: String,
        status: KotoDispatchProposalStatus = .pending,
        action: KotoDispatchProposalAction = .createCodingSession,
        sourceMindSessionId: String = "mind-sess-1",
        targetMachineId: String = "mac-remote",
        targetMachineName: String = "Remote Mac",
        targetProjectId: String = "proj-remote",
        targetProjectName: String = "Koto",
        prompt: String = "Fix unit test failure in DispatchEngine",
        editedPrompt: String? = nil,
        mindMaxRuntimeMode: KotoRuntimeMode = .autoAcceptEdits,
        requestedRuntimeMode: KotoRuntimeMode = .approvalRequired,
        requestedInteractionMode: KotoInteractionMode = .`default`,
        createdAt: String = "2026-12-12T06:00:00.000Z",
        expiresAt: String = "2099-12-12T06:15:00.000Z",
        resolvedByClientActionId: String? = nil,
        dispatchedSessionId: String? = nil
    ) -> KotoDispatchProposal {
        KotoDispatchProposal(
            proposalId: id,
            status: status,
            action: action,
            sourceMindSessionId: sourceMindSessionId,
            sourceMindTurnId: "mind-turn-1",
            targetMachineId: targetMachineId,
            targetMachineName: targetMachineName,
            targetProjectId: targetProjectId,
            targetProjectName: targetProjectName,
            targetHarnessId: .codex,
            title: "Fix DispatchEngine test",
            prompt: prompt,
            editedPrompt: editedPrompt,
            workspace: KotoDispatchProposalWorkspace(
                target: .newWorktree,
                branch: "main",
                dirty: true,
                changedFilesCount: 2,
                createWorktree: KotoSessionCreateWorktreeSpec(branch: "koto/fix-dispatch")
            ),
            requestedRuntimeMode: requestedRuntimeMode,
            requestedInteractionMode: requestedInteractionMode,
            mindMaxRuntimeMode: mindMaxRuntimeMode,
            ttlSeconds: 900,
            createdAt: createdAt,
            expiresAt: expiresAt,
            resolvedByClientActionId: resolvedByClientActionId,
            dispatchedSessionId: dispatchedSessionId,
            updatedAt: createdAt
        )
    }

    nonisolated private static func makeSession(
        id: String,
        machineId: String,
        projectId: String,
        pendingRuntimeRequestCount: Int = 0
    ) -> KotoCodingSession {
        KotoCodingSession(
            sessionId: id,
            projectId: projectId,
            machineId: machineId,
            harnessId: .codex,
            title: "Session \(id)",
            cwd: "/tmp/repo",
            branch: "main",
            status: pendingRuntimeRequestCount > 0 ? .awaitingApproval : .idle,
            runtimeMode: .approvalRequired,
            interactionMode: .`default`,
            origin: .mind,
            sourceMindSessionId: "mind-sess-1",
            sourceDispatchProposalId: "prop-1",
            capabilities: KotoHarnessCapabilities(
                resumeSession: true,
                loadSession: true,
                listSessions: true,
                cancelTurn: true,
                steerTurn: true,
                requestPermission: true,
                thinkingStream: true,
                planStream: true,
                diffStream: true,
                imageInput: false,
                embeddedContext: false,
                rewindCheckpoint: false
            ),
            sessionSeq: 1,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: pendingRuntimeRequestCount,
            harnessLoaded: true,
            createdAt: "2026-12-12T05:00:00.000Z",
            updatedAt: "2026-12-12T05:00:00.000Z",
            lastActivityAt: "2026-12-12T05:00:00.000Z"
        )
    }

    @Test func persistsAndHydratesDispatchProposalsInGRDBAndClearsOnHubUnpairPreservingLocal() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("koto-dispatch-cache-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let dbPath = tempDir.appendingPathComponent("cache.sqlite").path

        let cache = try KotoCacheDatabase(path: dbPath)
        let store1 = KotoStore(cache: cache)

        let localMachine = Self.makeMachine(id: "mac-local", name: "Local Mac")
        store1.applyDirectorySnapshot(
            KotoMachineDirectorySnapshot(
                epochId: "epoch-local",
                machineSeq: 1,
                machine: localMachine,
                projects: [],
                generatedAt: "2026-12-12T06:00:00.000Z"
            ),
            markSessionDetailsStale: false
        )

        let p1 = Self.makeProposal(id: "prop-1", status: .pending, createdAt: "2026-12-12T06:00:00.000Z", expiresAt: "2099-12-12T06:15:00.000Z")
        let p2 = Self.makeProposal(id: "prop-2", status: .approved, createdAt: "2026-12-12T05:50:00.000Z", dispatchedSessionId: "sess-created-2")

        store1.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 10,
                hub: Self.makeHubState(hubSeq: 10),
                machines: [Self.makeMachine(id: "mac-remote", name: "Remote Mac")],
                projects: [],
                pendingDispatchProposals: [p1],
                generatedAt: "2026-12-12T06:00:00.000Z"
            ),
            markRemoteSessionDetailsStale: false
        )
        store1.applyDispatchProposalsList([p1, p2], replaceAll: false)

        #expect(store1.dispatchProposalsById.count == 2)
        #expect(store1.pendingDispatchProposalCount == 1)
        #expect(store1.pendingDispatchProposals.map(\.proposalId) == ["prop-1"])

        // Cold-start hydrate in a brand-new KotoStore from the same SQLite database
        let reopenedCache = try KotoCacheDatabase(path: dbPath)
        let store2 = KotoStore(cache: reopenedCache)
        #expect(store2.dispatchProposalsById.count == 2)
        #expect(store2.dispatchProposalsById["prop-1"]?.status == .pending)
        #expect(store2.dispatchProposalsById["prop-2"]?.dispatchedSessionId == "sess-created-2")
        #expect(store2.pendingDispatchProposalCount == 1)

        // unpairHub clears dispatch proposals from memory and GRDB, preserving local machine
        await store2.unpairHub()
        #expect(store2.dispatchProposalsById.isEmpty)
        #expect(store2.pendingDispatchProposalCount == 0)
        #expect(store2.machine?.machineId == "mac-local")

        let store3 = KotoStore(cache: try KotoCacheDatabase(path: dbPath))
        #expect(store3.dispatchProposalsById.isEmpty)
        #expect(store3.machine?.machineId == "mac-local")
    }

    @Test func reducesDispatchProposalLifecycleEventsPanicCancellationSnapshotResetAndGlobalCounts() async throws {
        let store = KotoStore()
        let remoteMachine = Self.makeMachine(id: "mac-remote", name: "Remote Mac")
        let remoteSessionWithRuntimeReq = Self.makeSession(
            id: "sess-remote-1",
            machineId: "mac-remote",
            projectId: "proj-remote",
            pendingRuntimeRequestCount: 2
        )

        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 1,
                hub: Self.makeHubState(hubSeq: 1),
                machines: [remoteMachine],
                projects: [],
                sessions: [remoteSessionWithRuntimeReq],
                pendingDispatchProposals: [],
                generatedAt: "2026-12-12T06:00:00.000Z"
            ),
            markRemoteSessionDetailsStale: false
        )

        #expect(store.pendingDispatchProposalCount == 0)
        #expect(store.pendingRuntimeRequestCount == 2)
        #expect(store.totalPendingApprovalCount == 2)

        // 1. dispatch.proposal.created
        let p1 = Self.makeProposal(id: "prop-a", createdAt: "2026-12-12T06:01:00.000Z", expiresAt: "2099-12-12T06:16:00.000Z")
        let p2 = Self.makeProposal(id: "prop-b", createdAt: "2026-12-12T06:02:00.000Z", expiresAt: "2099-12-12T06:17:00.000Z")
        let p3 = Self.makeProposal(id: "prop-c", createdAt: "2026-12-12T06:03:00.000Z", expiresAt: "2099-12-12T06:18:00.000Z")

        for (offset, proposal) in [p1, p2, p3].enumerated() {
            store.applyHubEvent(
                KotoEventFrame(
                    channel: "events",
                    event: "dispatch.proposal.created",
                    seq: 2 + offset,
                    epochId: "hub-epoch-1",
                    timestamp: proposal.createdAt,
                    payload: try KotoJSONCodec.encodeToObject(KotoDispatchProposalCreatedPayload(proposal: proposal))
                )
            )
        }

        #expect(store.pendingDispatchProposalCount == 3)
        #expect(store.totalPendingApprovalCount == 5)
        #expect(store.dispatchProposals(forMindSessionId: "mind-sess-1").map(\.proposalId) == ["prop-a", "prop-b", "prop-c"])

        // 2. dispatch.proposal.resolved by ANOTHER device -> converges & emits alreadyResolvedOnAnotherDevice notice
        let p1Resolved = Self.makeProposal(
            id: "prop-a",
            status: .approved,
            resolvedByClientActionId: "other-device-action-1",
            dispatchedSessionId: "sess-from-prop-a"
        )
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "dispatch.proposal.resolved",
                seq: 5,
                epochId: "hub-epoch-1",
                timestamp: "2026-12-12T06:04:00.000Z",
                payload: try KotoJSONCodec.encodeToObject(KotoDispatchProposalResolvedPayload(proposal: p1Resolved))
            )
        )
        #expect(store.pendingDispatchProposalCount == 2)
        #expect(store.dispatchProposalsById["prop-a"]?.status == .approved)
        #expect(store.dispatchProposalsById["prop-a"]?.dispatchedSessionId == "sess-from-prop-a")
        #expect(store.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "prop-a"))
        #expect(store.lastNotice?.message == "已在另一台设备处理")
        store.clearNotice()

        // 3. dispatch.proposal.expired
        let p2Expired = Self.makeProposal(id: "prop-b", status: .expired)
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "dispatch.proposal.expired",
                seq: 6,
                epochId: "hub-epoch-1",
                timestamp: "2026-12-12T06:17:01.000Z",
                payload: try KotoJSONCodec.encodeToObject(KotoDispatchProposalExpiredPayload(proposal: p2Expired))
            )
        )
        #expect(store.pendingDispatchProposalCount == 1)
        #expect(store.dispatchProposalsById["prop-b"]?.status == .expired)
        #expect(store.lastNotice == nil)

        // 4. panic.triggered cancels remaining pending proposal prop-c immediately via cancelledProposalIds
        let panicPayload = KotoPanicTriggeredPayload(
            panic: KotoPanicLockState(
                active: true,
                scope: .global,
                reason: "emergency",
                source: .hubRpc,
                triggeredAt: "2026-12-12T06:18:00.000Z"
            ),
            cancelledProposalIds: ["prop-c"],
            interruptedSessionIds: [],
            timestamp: "2026-12-12T06:18:00.000Z"
        )
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "panic.triggered",
                seq: 7,
                epochId: "hub-epoch-1",
                timestamp: "2026-12-12T06:18:00.000Z",
                payload: try KotoJSONCodec.encodeToObject(panicPayload)
            )
        )
        #expect(store.pendingDispatchProposalCount == 0)
        #expect(store.dispatchProposalsById["prop-c"]?.status == .cancelled)
        #expect(store.totalPendingApprovalCount == 2)

        // 5. Reconnect snapshot reset (sync.resync_required) prunes ghost pending proposals
        let ghostPending = Self.makeProposal(id: "prop-ghost", status: .pending)
        store.applyDispatchProposalsList([ghostPending], replaceAll: false)
        #expect(store.pendingDispatchProposalCount == 1)

        let freshPending = Self.makeProposal(id: "prop-fresh", status: .pending)
        let resyncSnapshot = KotoHubDirectorySnapshot(
            epochId: "hub-epoch-2",
            hubSeq: 1,
            hub: Self.makeHubState(hubSeq: 1),
            machines: [remoteMachine],
            projects: [],
            sessions: [],
            pendingDispatchProposals: [freshPending],
            generatedAt: "2026-12-12T06:20:00.000Z"
        )
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "sync.resync_required",
                seq: 1,
                epochId: "hub-epoch-2",
                timestamp: "2026-12-12T06:20:00.000Z",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoHubResyncRequiredPayload(
                        reason: .epochMismatch,
                        expectedEpochId: "hub-epoch-2",
                        latestHubSeq: 1,
                        snapshot: resyncSnapshot
                    )
                )
            )
        )
        #expect(store.dispatchProposalsById["prop-ghost"] == nil)
        #expect(store.pendingDispatchProposals.map(\.proposalId) == ["prop-fresh"])
        #expect(store.pendingDispatchProposalCount == 1)
        #expect(store.pendingRuntimeRequestCount == 0)
        #expect(store.totalPendingApprovalCount == 1)
    }

    @Test func respondsToDispatchProposalWithCASHandlesAlreadyResolvedAndEnforcesOfflineGating() async throws {
        final class HubRecorder: @unchecked Sendable {
            private let lock = NSLock()
            var respondCalls: [(id: String, clientActionId: String?, params: [String: KotoJSONValue]?)] = []
            var getCalls: [String] = []
            var failNextRespondAlreadyResolved = false
            func recordRespond(id: String, clientActionId: String?, params: [String: KotoJSONValue]?) {
                lock.withLock { respondCalls.append((id, clientActionId, params)) }
            }
            func recordGet(_ proposalId: String) {
                lock.withLock { getCalls.append(proposalId) }
            }
            func consumeAlreadyResolvedFlag() -> Bool {
                lock.withLock {
                    let current = failNextRespondAlreadyResolved
                    failNextRespondAlreadyResolved = false
                    return current
                }
            }
            func setFailNextAlreadyResolved(_ value: Bool) {
                lock.withLock { failNextRespondAlreadyResolved = value }
            }
        }

        let recorder = HubRecorder()
        let remoteOnline = Self.makeMachine(id: "mac-remote", name: "Remote Mac", status: .online)
        let remoteOffline = Self.makeMachine(id: "mac-offline", name: "Offline Mac", status: .offline)

        let pApprove = Self.makeProposal(
            id: "prop-approve",
            targetMachineId: "mac-remote",
            prompt: "Original prompt"
        )
        let pAlready = Self.makeProposal(
            id: "prop-already",
            targetMachineId: "mac-remote",
            prompt: "Race proposal"
        )
        let pOffline = Self.makeProposal(
            id: "prop-offline",
            targetMachineId: "mac-offline",
            targetMachineName: "Offline Mac",
            prompt: "Offline target proposal"
        )
        let pExpired = Self.makeProposal(
            id: "prop-expired",
            targetMachineId: "mac-remote",
            expiresAt: "2020-01-01T00:00:00.000Z"
        )

        let createdSession = Self.makeSession(id: "sess-dispatched-1", machineId: "mac-remote", projectId: "proj-remote")

        let hubCredential = HubCredential(
            hubId: "hub-dispatch-test",
            deviceId: "client-mac-1",
            role: .client,
            credential: "hub-token",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T05:00:00.000Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: hubCredential)
        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "dispatch-proposals"],
                        epochId: "hub-epoch-1"
                    )))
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
                            hub: Self.makeHubState(hubSeq: 5),
                            machines: [remoteOnline, remoteOffline],
                            projects: [],
                            pendingDispatchProposals: [pApprove, pAlready, pOffline, pExpired],
                            generatedAt: "2026-12-12T06:00:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "dispatch.proposal.list":
                        let listRes = KotoDispatchProposalListResult(
                            proposals: [pApprove, pAlready, pOffline, pExpired],
                            pendingCount: 4,
                            totalCount: 4,
                            epochId: "hub-epoch-1",
                            hubSeq: 5
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(listRes) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "dispatch.proposal.get":
                        let pid: String
                        if case .string(let v) = req.params?["proposalId"] { pid = v } else { pid = "prop-already" }
                        recorder.recordGet(pid)
                        let resolved = Self.makeProposal(
                            id: pid,
                            status: .approved,
                            resolvedByClientActionId: "ios-other-action",
                            dispatchedSessionId: "sess-from-ios"
                        )
                        let getRes = KotoDispatchProposalGetResult(
                            proposal: resolved,
                            targetMachineStatus: .online,
                            epochId: "hub-epoch-1",
                            hubSeq: 7
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(getRes) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "dispatch.proposal.respond":
                        recorder.recordRespond(id: req.id, clientActionId: req.clientActionId, params: req.params)
                        let pid: String
                        if case .string(let v) = req.params?["proposalId"] { pid = v } else { pid = "" }
                        let decisionStr: String
                        if case .string(let v) = req.params?["decision"] { decisionStr = v } else { decisionStr = "approve" }

                        if recorder.consumeAlreadyResolvedFlag() {
                            conn.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: false,
                                error: KotoError(
                                    code: .alreadyResolved,
                                    message: "Dispatch Proposal \"\(pid)\" is already approved",
                                    retryable: false,
                                    details: [
                                        "proposalId": .string(pid),
                                        "currentStatus": .string("approved"),
                                        "resolvedByDeviceId": .string("ios-1"),
                                    ]
                                )
                            )))
                            return
                        }

                        if decisionStr == "reject" {
                            let rejected = Self.makeProposal(
                                id: pid,
                                status: .rejected,
                                targetMachineId: "mac-offline",
                                resolvedByClientActionId: req.clientActionId
                            )
                            let res = KotoDispatchProposalRespondResult(
                                proposal: rejected,
                                dispatched: false,
                                epochId: "hub-epoch-1",
                                hubSeq: 8
                            )
                            if let obj = try? KotoJSONCodec.encodeToObject(res) {
                                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                            }
                        } else {
                            let editedPrompt: String?
                            if case .string(let p) = req.params?["prompt"] { editedPrompt = p } else { editedPrompt = nil }
                            let approved = Self.makeProposal(
                                id: pid,
                                status: .approved,
                                editedPrompt: editedPrompt,
                                resolvedByClientActionId: req.clientActionId,
                                dispatchedSessionId: createdSession.sessionId
                            )
                            let res = KotoDispatchProposalRespondResult(
                                proposal: approved,
                                dispatched: true,
                                session: createdSession,
                                epochId: "hub-epoch-1",
                                hubSeq: 6
                            )
                            if let obj = try? KotoJSONCodec.encodeToObject(res) {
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
        let store = KotoStore(hubRouter: hubRouter)
        store.start()
        defer { Task { await store.stop() } }

        let ready = await waitUntilMain {
            store.isHubConnected && store.pendingDispatchProposalCount == 4
        }
        #expect(ready)

        // Gating checks
        #expect(store.isDispatchProposalApprovable(pApprove) == true)
        #expect(store.isDispatchProposalApprovable(pOffline) == false)
        #expect(store.canRejectDispatchProposal(pOffline) == true)
        #expect(store.isDispatchProposalApprovable(pExpired) == false)

        // 1. Offline target machine blocks approve locally without sending RPC
        do {
            _ = try await store.respondToDispatchProposal(
                proposalId: "prop-offline",
                decision: .approve
            )
            Issue.record("Expected offline target machine approval to throw")
        } catch let error as KotoCoreError {
            #expect(error.kotoError?.code == .machineDisconnected)
        }
        #expect(recorder.respondCalls.isEmpty)

        // 2. Rejecting an offline target machine's proposal succeeds via Hub
        let rejectResult = try await store.respondToDispatchProposal(
            proposalId: "prop-offline",
            decision: .reject,
            reason: "target offline"
        )
        #expect(rejectResult?.proposal.status == .rejected)
        #expect(store.dispatchProposalsById["prop-offline"]?.status == .rejected)

        // 3. Approve with edited prompt + RuntimeMode x InteractionMode + clientActionId
        let actionId = "act-approve-1"
        let approveResult = try await store.respondToDispatchProposal(
            proposalId: "prop-approve",
            decision: .approve,
            prompt: "Edited prompt before approval",
            runtimeMode: .autoAcceptEdits,
            interactionMode: .plan,
            clientActionId: actionId
        )
        #expect(approveResult?.dispatched == true)
        #expect(approveResult?.proposal.status == .approved)
        #expect(approveResult?.proposal.editedPrompt == "Edited prompt before approval")
        #expect(store.sessionsById[createdSession.sessionId] != nil)
        let lastCall = recorder.respondCalls.last
        #expect(lastCall?.clientActionId == actionId)
        #expect(lastCall?.params?["prompt"] == .string("Edited prompt before approval"))
        #expect(lastCall?.params?["runtimeMode"] == .string("auto-accept-edits"))
        #expect(lastCall?.params?["interactionMode"] == .string("plan"))

        // 4. Late device receives already_resolved -> converges quietly & emits toast notice without throwing!
        recorder.setFailNextAlreadyResolved(true)
        let raceResult = try await store.respondToDispatchProposal(
            proposalId: "prop-already",
            decision: .approve
        )
        #expect(raceResult == nil)
        #expect(recorder.getCalls.contains("prop-already"))
        #expect(store.dispatchProposalsById["prop-already"]?.status == .approved)
        #expect(store.dispatchProposalsById["prop-already"]?.dispatchedSessionId == "sess-from-ios")
        #expect(store.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "prop-already"))
        #expect(store.lastNotice?.message == "已在另一台设备处理")
    }

    @Test func routesPolicyTighteningStrictlyViaLoopbackForLocalMachineAndHubForRemoteMachine() async throws {
        final class RecordedRPCs: @unchecked Sendable {
            private let lock = NSLock()
            var local: [String] = []
            var hub: [String] = []
            func recordLocal(_ method: String) { lock.withLock { local.append(method) } }
            func recordHub(_ method: String) { lock.withLock { hub.append(method) } }
        }

        let recorded = RecordedRPCs()
        let localMachineId = "mac-local"
        let remoteMachineId = "mac-remote"
        let offlineRemoteId = "mac-offline"

        let localProject = KotoProject(
            projectId: "proj-local",
            machineId: localMachineId,
            rootPath: "/Users/dev/local-repo",
            name: "LocalRepo",
            authorizationLevel: .approveRequired,
            mindMaxRuntimeMode: .autoAcceptEdits,
            allowMainWorkspaceDispatch: false,
            createdAt: "2026-12-12T05:00:00.000Z",
            updatedAt: "2026-12-12T05:00:00.000Z"
        )
        let remoteProject = KotoProject(
            projectId: "proj-remote",
            machineId: remoteMachineId,
            rootPath: "/srv/remote-repo",
            name: "RemoteRepo",
            authorizationLevel: .approveRequired,
            mindMaxRuntimeMode: .autoAcceptEdits,
            allowMainWorkspaceDispatch: false,
            createdAt: "2026-12-12T05:00:00.000Z",
            updatedAt: "2026-12-12T05:00:00.000Z"
        )
        let offlineProject = KotoProject(
            projectId: "proj-offline",
            machineId: offlineRemoteId,
            rootPath: "/srv/offline-repo",
            name: "OfflineRepo",
            createdAt: "2026-12-12T05:00:00.000Z",
            updatedAt: "2026-12-12T05:00:00.000Z"
        )

        let discovery = TestFixtures.makeDiscovery(machineId: localMachineId, epochId: "epoch-local")
        let discoveryReader = try MutableDiscoveryReader(discovery: discovery)
        let localDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .machine,
                        capabilities: ["stream-mux"],
                        epochId: "epoch-local"
                    )))
                case .sub(let sub):
                    let ack = KotoMachineSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "epoch-local",
                        machineSeq: 1
                    )
                    if let obj = try? KotoJSONCodec.encodeToObject(ack) {
                        conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: .object(obj))))
                    }
                case .req(let req):
                    recorded.recordLocal(req.method)
                    switch req.method {
                    case "machine.directory.snapshot":
                        let snap = KotoMachineDirectorySnapshot(
                            epochId: "epoch-local",
                            machineSeq: 1,
                            machine: Self.makeMachine(id: localMachineId, name: "Local Mac"),
                            projects: [localProject],
                            generatedAt: "2026-12-12T05:00:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "machine.policy.update":
                        let updatedLocal = Self.makeMachine(
                            id: localMachineId,
                            name: "Local Mac",
                            effectiveAuth: .readOnly,
                            effectiveMindMax: .approvalRequired
                        )
                        let res = KotoMachinePolicyUpdateResult(
                            machineId: localMachineId,
                            localCeiling: .autoDispatch,
                            effectiveAuthorizationLevel: .readOnly,
                            mindMaxRuntimeMode: .autoAcceptEdits,
                            effectiveMindMaxRuntimeMode: .approvalRequired,
                            machine: updatedLocal,
                            epochId: "epoch-local",
                            seq: 2
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "project.policy.update":
                        let updatedProj = KotoProject(
                            projectId: localProject.projectId,
                            machineId: localMachineId,
                            rootPath: localProject.rootPath,
                            name: localProject.name,
                            authorizationLevel: .readOnly,
                            mindMaxRuntimeMode: .approvalRequired,
                            allowMainWorkspaceDispatch: true,
                            createdAt: localProject.createdAt,
                            updatedAt: "2026-12-12T06:05:00.000Z"
                        )
                        let res = KotoProjectPolicyUpdateResult(
                            machineId: localMachineId,
                            projectId: localProject.projectId,
                            localCeiling: .autoDispatch,
                            effectiveAuthorizationLevel: .readOnly,
                            effectiveMindMaxRuntimeMode: .approvalRequired,
                            project: updatedProj,
                            epochId: "epoch-local",
                            seq: 3
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    default:
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
                    }
                default:
                    break
                }
            }
        }

        let hubCredential = HubCredential(
            hubId: "hub-policy-test",
            deviceId: "client-mac-1",
            role: .client,
            credential: "hub-token",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T05:00:00.000Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: hubCredential)
        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "dispatch-policy"],
                        epochId: "hub-epoch-1"
                    )))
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
                    recorded.recordHub(req.method)
                    switch req.method {
                    case "hub.directory.snapshot":
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-epoch-1",
                            hubSeq: 5,
                            hub: Self.makeHubState(hubSeq: 5),
                            machines: [
                                Self.makeMachine(id: remoteMachineId, name: "Remote Mac", status: .online),
                                Self.makeMachine(id: offlineRemoteId, name: "Offline Mac", status: .offline),
                            ],
                            projects: [remoteProject, offlineProject],
                            generatedAt: "2026-12-12T05:00:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "machine.policy.update":
                        let updatedRemote = Self.makeMachine(
                            id: remoteMachineId,
                            name: "Remote Mac",
                            effectiveAuth: .contextOnly,
                            effectiveMindMax: .approvalRequired
                        )
                        let res = KotoMachinePolicyUpdateResult(
                            machineId: remoteMachineId,
                            localCeiling: .autoDispatch,
                            effectiveAuthorizationLevel: .contextOnly,
                            mindMaxRuntimeMode: .autoAcceptEdits,
                            effectiveMindMaxRuntimeMode: .approvalRequired,
                            machine: updatedRemote,
                            epochId: "hub-epoch-1",
                            seq: 6
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "project.policy.update":
                        let updatedProj = KotoProject(
                            projectId: remoteProject.projectId,
                            machineId: remoteMachineId,
                            rootPath: remoteProject.rootPath,
                            name: remoteProject.name,
                            authorizationLevel: .readOnly,
                            mindMaxRuntimeMode: .approvalRequired,
                            allowMainWorkspaceDispatch: true,
                            createdAt: remoteProject.createdAt,
                            updatedAt: "2026-12-12T06:06:00.000Z"
                        )
                        let res = KotoProjectPolicyUpdateResult(
                            machineId: remoteMachineId,
                            projectId: remoteProject.projectId,
                            localCeiling: .autoDispatch,
                            effectiveAuthorizationLevel: .readOnly,
                            effectiveMindMaxRuntimeMode: .approvalRequired,
                            project: updatedProj,
                            epochId: "hub-epoch-1",
                            seq: 7
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(res) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    default:
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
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
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )
        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: hubDialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .milliseconds(10), maxDelay: .milliseconds(20), jitterRatio: 0)
            )
        )
        let store = KotoStore(router: localRouter, hubRouter: hubRouter)
        store.start()
        defer { Task { await store.stop() } }

        let connected = await waitUntilMain {
            store.isLocalMachineConnected && store.isHubConnected && store.projectsById.count == 3
        }
        #expect(connected)

        // Local Machine policy update -> MUST route over loopback ONLY
        _ = try await store.updateMachinePolicy(
            machineId: localMachineId,
            authorizationLevel: .readOnly,
            mindMaxRuntimeMode: .approvalRequired
        )
        #expect(recorded.local.contains("machine.policy.update"))
        #expect(!recorded.hub.contains("machine.policy.update"))
        #expect(store.machine?.effectiveAuthorizationLevel == .readOnly)
        #expect(store.machinesById[localMachineId]?.effectiveMindMaxRuntimeMode == .approvalRequired)

        // Local Project policy update -> MUST route over loopback ONLY
        _ = try await store.updateProjectPolicy(
            projectId: localProject.projectId,
            authorizationLevel: .readOnly,
            mindMaxRuntimeMode: .approvalRequired,
            allowMainWorkspaceDispatch: true
        )
        #expect(recorded.local.contains("project.policy.update"))
        #expect(!recorded.hub.contains("project.policy.update"))
        #expect(store.projectsById[localProject.projectId]?.allowMainWorkspaceDispatch == true)

        // Remote Machine policy update -> MUST route over Hub ONLY
        let localPolicyCountBeforeRemote = recorded.local.filter { $0 == "machine.policy.update" }.count
        _ = try await store.updateMachinePolicy(
            machineId: remoteMachineId,
            authorizationLevel: .contextOnly,
            mindMaxRuntimeMode: .approvalRequired
        )
        #expect(recorded.hub.contains("machine.policy.update"))
        #expect(recorded.local.filter { $0 == "machine.policy.update" }.count == localPolicyCountBeforeRemote)
        #expect(store.machinesById[remoteMachineId]?.effectiveAuthorizationLevel == .contextOnly)

        // Remote Project policy update -> MUST route over Hub ONLY
        let localProjPolicyCountBeforeRemote = recorded.local.filter { $0 == "project.policy.update" }.count
        _ = try await store.updateProjectPolicy(
            projectId: remoteProject.projectId,
            authorizationLevel: .readOnly,
            allowMainWorkspaceDispatch: true
        )
        #expect(recorded.hub.contains("project.policy.update"))
        #expect(recorded.local.filter { $0 == "project.policy.update" }.count == localProjPolicyCountBeforeRemote)
        #expect(store.projectsById[remoteProject.projectId]?.allowMainWorkspaceDispatch == true)

        // Offline Remote Machine & Project policy updates -> blocked locally!
        #expect(store.canMutatePolicy(forMachineId: offlineRemoteId) == false)
        do {
            _ = try await store.updateMachinePolicy(machineId: offlineRemoteId, authorizationLevel: .readOnly)
            Issue.record("Expected offline remote machine policy update to fail")
        } catch let error as KotoCoreError {
            #expect(error.kotoError?.code == .machineDisconnected)
        }
        do {
            _ = try await store.updateProjectPolicy(projectId: offlineProject.projectId, allowMainWorkspaceDispatch: true)
            Issue.record("Expected offline remote project policy update to fail")
        } catch let error as KotoCoreError {
            #expect(error.kotoError?.code == .machineDisconnected)
        }
    }

    @Test func snapshotWithNilPendingDispatchProposalsPrunesStaleCachedPendingProposalsInMemoryAndGRDB() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("koto-dispatch-nil-prune-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let dbPath = tempDir.appendingPathComponent("cache.sqlite").path

        let cache = try KotoCacheDatabase(path: dbPath)
        let store = KotoStore(cache: cache)
        let remoteMachine = Self.makeMachine(id: "mac-remote", name: "Remote Mac")

        let stalePending = Self.makeProposal(id: "prop-stale-pending", status: .pending)
        let historicalApproved = Self.makeProposal(
            id: "prop-historical-approved",
            status: .approved,
            dispatchedSessionId: "sess-hist-1"
        )
        store.applyDispatchProposalsList([stalePending, historicalApproved], replaceAll: true)
        #expect(store.pendingDispatchProposalCount == 1)
        #expect(store.dispatchProposalsById["prop-stale-pending"]?.status == .pending)
        #expect(store.dispatchProposalsById["prop-historical-approved"]?.status == .approved)

        // Hub omits `pendingDispatchProposals` (decoding as `nil`) when there are 0 pending proposals.
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 20,
                hub: Self.makeHubState(hubSeq: 20),
                machines: [remoteMachine],
                projects: [],
                pendingDispatchProposals: nil,
                generatedAt: "2026-12-12T06:30:00.000Z"
            ),
            markRemoteSessionDetailsStale: false
        )

        #expect(store.pendingDispatchProposalCount == 0)
        #expect(store.dispatchProposalsById["prop-stale-pending"] == nil)
        #expect(store.dispatchProposalsById["prop-historical-approved"]?.status == .approved)

        // Verify GRDB cache also pruned the stale `.pending` proposal while preserving historical record
        let rehydrated = KotoStore(cache: try KotoCacheDatabase(path: dbPath))
        #expect(rehydrated.pendingDispatchProposalCount == 0)
        #expect(rehydrated.dispatchProposalsById["prop-stale-pending"] == nil)
        #expect(rehydrated.dispatchProposalsById["prop-historical-approved"]?.status == .approved)
    }

    @Test func delegatesLocalPastTTLToHubCASAndDistinguishesAlreadyResolvedNoticesByStatus() async throws {
        final class HubCaseDriver: @unchecked Sendable {
            private let lock = NSLock()
            var respondCalledForIds: [String] = []
            var nextStatusByProposalId: [String: KotoDispatchProposalStatus] = [:]
            var includeNewSessionInSnapshot = false

            func recordRespond(_ id: String) {
                lock.withLock { respondCalledForIds.append(id) }
            }
            func status(for id: String) -> KotoDispatchProposalStatus {
                lock.withLock { nextStatusByProposalId[id] ?? .approved }
            }
            func setStatus(_ status: KotoDispatchProposalStatus, for id: String) {
                lock.withLock { nextStatusByProposalId[id] = status }
            }
            func setIncludeNewSession(_ value: Bool) {
                lock.withLock { includeNewSessionInSnapshot = value }
            }
            func shouldIncludeNewSession() -> Bool {
                lock.withLock { includeNewSessionInSnapshot }
            }
        }

        let driver = HubCaseDriver()
        driver.setStatus(.expired, for: "prop-past-ttl")
        driver.setStatus(.cancelled, for: "prop-cancelled")
        driver.setStatus(.rejected, for: "prop-rejected-elsewhere")

        let remoteOnline = Self.makeMachine(id: "mac-remote", name: "Remote Mac", status: .online)
        let pPastTTL = Self.makeProposal(
            id: "prop-past-ttl",
            targetMachineId: "mac-remote",
            expiresAt: "2020-01-01T00:00:00.000Z"
        )
        let pCancelled = Self.makeProposal(
            id: "prop-cancelled",
            targetMachineId: "mac-remote"
        )
        let pRejectedElsewhere = Self.makeProposal(
            id: "prop-rejected-elsewhere",
            targetMachineId: "mac-remote"
        )
        let newlySyncedSession = Self.makeSession(
            id: "sess-newly-synced",
            machineId: "mac-remote",
            projectId: "proj-remote"
        )

        let hubCredential = HubCredential(
            hubId: "hub-notice-test",
            deviceId: "client-mac-1",
            role: .client,
            credential: "hub-token",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T05:00:00.000Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: hubCredential)
        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "dispatch-proposals"],
                        epochId: "hub-epoch-1"
                    )))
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
                            hubSeq: driver.shouldIncludeNewSession() ? 6 : 5,
                            hub: Self.makeHubState(hubSeq: driver.shouldIncludeNewSession() ? 6 : 5),
                            machines: [remoteOnline],
                            projects: [],
                            sessions: driver.shouldIncludeNewSession() ? [newlySyncedSession] : [],
                            pendingDispatchProposals: [pPastTTL, pCancelled, pRejectedElsewhere],
                            generatedAt: "2026-12-12T06:00:00.000Z"
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(snap) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "dispatch.proposal.list":
                        let listRes = KotoDispatchProposalListResult(
                            proposals: [pPastTTL, pCancelled, pRejectedElsewhere],
                            pendingCount: 3,
                            totalCount: 3,
                            epochId: "hub-epoch-1",
                            hubSeq: 5
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(listRes) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
                        }
                    case "dispatch.proposal.respond":
                        let pid: String
                        if case .string(let v) = req.params?["proposalId"] { pid = v } else { pid = "" }
                        driver.recordRespond(pid)
                        let authoritativeStatus = driver.status(for: pid)
                        let rawStatus: String
                        switch authoritativeStatus {
                        case .expired: rawStatus = "expired"
                        case .cancelled: rawStatus = "cancelled"
                        case .rejected: rawStatus = "rejected"
                        case .approved: rawStatus = "approved"
                        case .pending: rawStatus = "pending"
                        case .unknown(let r): rawStatus = r
                        }
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: false,
                            error: KotoError(
                                code: .alreadyResolved,
                                message: "Dispatch Proposal \"\(pid)\" is already \(rawStatus)",
                                retryable: false,
                                details: [
                                    "proposalId": .string(pid),
                                    "currentStatus": .string(rawStatus),
                                ]
                            )
                        )))
                    case "dispatch.proposal.get":
                        let pid: String
                        if case .string(let v) = req.params?["proposalId"] { pid = v } else { pid = "" }
                        let authoritativeStatus = driver.status(for: pid)
                        let resolved = Self.makeProposal(
                            id: pid,
                            status: authoritativeStatus,
                            resolvedByClientActionId: "hub-authoritative"
                        )
                        let getRes = KotoDispatchProposalGetResult(
                            proposal: resolved,
                            targetMachineStatus: .online,
                            epochId: "hub-epoch-1",
                            hubSeq: 6
                        )
                        if let obj = try? KotoJSONCodec.encodeToObject(getRes) {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(obj))))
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
        let store = KotoStore(hubRouter: hubRouter)
        store.start()
        defer { Task { await store.stop() } }

        let ready = await waitUntilMain {
            store.isHubConnected && store.pendingDispatchProposalCount == 3
        }
        #expect(ready)

        // 1. Local past-TTL proposal MUST NOT mutate store speculatively — it delegates to Hub CAS
        //    and reconciles `.expired` authoritatively from Hub with distinct expired notice!
        #expect(store.isDispatchProposalExpired(pPastTTL) == true)
        #expect(store.dispatchProposalsById["prop-past-ttl"]?.status == .pending)
        let expiredRes = try await store.respondToDispatchProposal(proposalId: "prop-past-ttl", decision: .approve)
        #expect(expiredRes == nil)
        #expect(driver.respondCalledForIds.contains("prop-past-ttl"))
        #expect(store.dispatchProposalsById["prop-past-ttl"]?.status == .expired)
        #expect(store.lastNotice == .dispatchProposalExpired(proposalId: "prop-past-ttl"))
        #expect(store.lastNotice?.message == "该派发提案已过期")

        // 2. Cancelled proposal on already_resolved -> distinct cancelled notice
        let cancelledRes = try await store.respondToDispatchProposal(proposalId: "prop-cancelled", decision: .approve)
        #expect(cancelledRes == nil)
        #expect(store.dispatchProposalsById["prop-cancelled"]?.status == .cancelled)
        #expect(store.lastNotice == .dispatchProposalCancelled(proposalId: "prop-cancelled"))
        #expect(store.lastNotice?.message == "该派发提案已作废")

        // 3. Rejected on another device -> alreadyResolvedOnAnotherDevice notice
        let rejectedRes = try await store.respondToDispatchProposal(proposalId: "prop-rejected-elsewhere", decision: .approve)
        #expect(rejectedRes == nil)
        #expect(store.dispatchProposalsById["prop-rejected-elsewhere"]?.status == .rejected)
        #expect(store.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "prop-rejected-elsewhere"))
        #expect(store.lastNotice?.message == "已在另一台设备处理")

        // 4. refreshDirectoryNow awaits fresh Hub directory snapshot so newly dispatched sessions appear
        #expect(store.sessionsById["sess-newly-synced"] == nil)
        driver.setIncludeNewSession(true)
        await store.refreshDirectoryNow(includingSessionId: "sess-newly-synced")
        #expect(store.sessionsById["sess-newly-synced"]?.sessionId == "sess-newly-synced")
    }
}
