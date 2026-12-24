import Foundation
import KotoProtocol

extension KotoStore {
    // MARK: - Dispatch Proposal & Policy Read-Only / Offline Gating

    private nonisolated static let dispatchISO8601FractionalStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private nonisolated static let dispatchISO8601StandardStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: false)

    nonisolated public static func parseDispatchISO8601(_ iso: String) -> Date? {
        guard !iso.isEmpty else { return nil }
        return (try? dispatchISO8601FractionalStyle.parse(iso))
            ?? (try? dispatchISO8601StandardStyle.parse(iso))
    }

    public func isDispatchProposalExpired(
        _ proposal: KotoDispatchProposal,
        now: Date = Date()
    ) -> Bool {
        if proposal.status == .expired {
            return true
        }
        guard let expiresDate = Self.parseDispatchISO8601(proposal.expiresAt) else {
            return false
        }
        return now.timeIntervalSince(expiresDate) >= 0
    }

    public func isTargetMachineOnlineForDispatch(_ machineId: String) -> Bool {
        if isLocalMachine(machineId) {
            guard connectionState.isConnected else { return false }
            if let state = machinesById[machineId], state.status == .offline {
                return false
            }
            return true
        }
        // Phase-1 1-RTT snapshot carries authoritative target Machine online/offline availability
        // before WSS connects or before `machinesById` is populated by `hub.directory.snapshot`.
        if let phase1Online = phase1MachineOnlineByMachineId[machineId] {
            return phase1Online
        }
        guard hubConnectionState.isConnected else { return false }
        if let state = machinesById[machineId] {
            return state.status != .offline
        }
        return true
    }

    /// Strict offline & safety gating for approving a Dispatch Proposal:
    /// requires status == .pending, Hub connected, target Machine online, not Panic-locked, and within 15m TTL.
    public func isDispatchProposalApprovable(
        _ proposal: KotoDispatchProposal,
        now: Date = Date()
    ) -> Bool {
        guard proposal.status == .pending else { return false }
        guard hubConnectionState.isConnected else { return false }
        guard !isDispatchProposalExpired(proposal, now: now) else { return false }
        guard !isMachinePanicLocked(proposal.targetMachineId) else { return false }
        guard isTargetMachineOnlineForDispatch(proposal.targetMachineId) else { return false }
        return true
    }

    /// Rejecting a pending Dispatch Proposal requires Hub connectivity and non-expired status
    /// (allowed even when the target Machine is offline).
    public func canRejectDispatchProposal(
        _ proposal: KotoDispatchProposal,
        now: Date = Date()
    ) -> Bool {
        guard proposal.status == .pending else { return false }
        guard hubConnectionState.isConnected else { return false }
        guard !isDispatchProposalExpired(proposal, now: now) else { return false }
        return true
    }

    public func canMutatePolicy(forMachineId machineId: String) -> Bool {
        isMachineWritable(machineId)
    }

    public func canTriggerOrClearPanic(scope: KotoPanicScope, machineId: String?) -> Bool {
        if scope == .machine, let machineId, isLocalMachine(machineId) {
            return connectionState.isConnected
        }
        return hubConnectionState.isConnected
    }

    // MARK: - Dispatch Proposal Hub RPCs (Atomic CAS + `already_resolved` Convergence)

    @discardableResult
    public func refreshDispatchProposals(
        status: KotoDispatchProposalStatus? = nil,
        machineId: String? = nil,
        projectId: String? = nil,
        sourceMindSessionId: String? = nil,
        limit: Int? = 100,
        offset: Int? = nil
    ) async throws -> KotoDispatchProposalListResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.listDispatchProposals(
            KotoDispatchProposalListParams(
                status: status,
                machineId: machineId,
                projectId: projectId,
                sourceMindSessionId: sourceMindSessionId,
                limit: limit,
                offset: offset
            )
        )
        let isUnfiltered = status == nil && machineId == nil && projectId == nil && sourceMindSessionId == nil && (offset ?? 0) == 0
        applyDispatchProposalsList(result.proposals, replaceAll: isUnfiltered)
        return result
    }

    @discardableResult
    public func getDispatchProposal(
        proposalId: String
    ) async throws -> KotoDispatchProposalGetResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.getDispatchProposal(
            KotoDispatchProposalGetParams(proposalId: proposalId)
        )
        if result.proposal.status == .pending,
           isApprovalTerminallyResolvedByWatermark(
               kind: .dispatchProposal,
               approvalId: result.proposal.proposalId,
               incomingEpochId: result.epochId
           ) {
            return result
        }
        dispatchProposalsById[result.proposal.proposalId] = result.proposal
        try? cache?.upsertDispatchProposal(result.proposal)
        return result
    }

    /// Responds to a pending Dispatch Proposal via Hub atomic CAS (First-Response-Wins).
    ///
    /// - Enforces offline read-only gating before sending (`readOnlyDisconnected` / `machineDisconnected`).
    /// - Never optimistically removes or speculatively mutates the pending card before Hub confirmation (ADR-0008).
    /// - On `already_resolved`, reconciles the authoritative proposal from Hub, collapses the pending state,
    ///   emits a status-accurate `TransientNotice` (`.alreadyResolvedOnAnotherDevice`, `.dispatchProposalExpired`,
    ///   or `.dispatchProposalCancelled`), and returns `nil` without throwing.
    @discardableResult
    public func respondToDispatchProposal(
        proposalId: String,
        decision: KotoDispatchProposalDecision,
        prompt: String? = nil,
        runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil,
        reason: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoDispatchProposalRespondResult? {
        let hub = try requireConnectedHubRouter()

        if decision == .approve, let knownProposal = dispatchProposalsById[proposalId] {
            if isMachinePanicLocked(knownProposal.targetMachineId) {
                throw KotoCoreError.wire(
                    KotoError(
                        code: .forbidden,
                        message: "目标设备已处于紧急停止锁定状态，已禁止跨设备派发",
                        retryable: false,
                        details: ["machineId": .string(knownProposal.targetMachineId)]
                    )
                )
            }
            if !isTargetMachineOnlineForDispatch(knownProposal.targetMachineId) {
                throw KotoCoreError.wire(
                    KotoError(
                        code: .machineDisconnected,
                        message: "目标设备「\(knownProposal.targetMachineName)」当前离线，无法批准派发",
                        retryable: true,
                        details: ["machineId": .string(knownProposal.targetMachineId)]
                    )
                )
            }
        }

        localDispatchProposalActionIds.insert(clientActionId)
        do {
            let result = try await hub.respondToDispatchProposal(
                KotoDispatchProposalRespondParams(
                    proposalId: proposalId,
                    decision: decision,
                    prompt: prompt,
                    runtimeMode: runtimeMode,
                    interactionMode: interactionMode,
                    model: model,
                    thinkingLevel: thinkingLevel,
                    reason: reason
                ),
                clientActionId: clientActionId
            )
            dispatchProposalsById[result.proposal.proposalId] = result.proposal
            try? cache?.upsertDispatchProposal(result.proposal)
            if result.proposal.status != .pending {
                markApprovalTerminallyResolved(
                    kind: .dispatchProposal,
                    approvalId: result.proposal.proposalId,
                    epochId: result.epochId,
                    hubSeq: result.hubSeq,
                    status: Self.snapshotStatus(for: result.proposal.status)
                )
            }

            if let createdOrTargetSession = result.session {
                let isLocal = isLocalMachine(createdOrTargetSession.machineId)
                // Always upsert remote sessions; for local sessions, only seed if absent so loopback stays authoritative
                if !isLocal || sessionsById[createdOrTargetSession.sessionId] == nil {
                    sessionsById[createdOrTargetSession.sessionId] = createdOrTargetSession
                    try? cache?.upsertSession(createdOrTargetSession)
                }
            }
            return result
        } catch let error as KotoCoreError {
            localDispatchProposalActionIds.remove(clientActionId)
            if case .wire(let kotoErr) = error, kotoErr.code == .alreadyResolved {
                let reconciledStatus = await convergeAlreadyResolvedDispatchProposal(
                    proposalId: proposalId,
                    error: kotoErr,
                    via: hub
                )
                let resolvedSnapStatus = reconciledStatus.map { Self.snapshotStatus(for: $0) } ?? .cancelled
                markApprovalTerminallyResolved(
                    kind: .dispatchProposal,
                    approvalId: proposalId,
                    epochId: hubEpochId,
                    hubSeq: lastHubSeq,
                    status: resolvedSnapStatus
                )
                switch reconciledStatus {
                case .expired:
                    lastNotice = .dispatchProposalExpired(proposalId: proposalId)
                case .cancelled:
                    lastNotice = .dispatchProposalCancelled(proposalId: proposalId)
                case .approved, .rejected, .pending, .unknown, nil:
                    lastNotice = .alreadyResolvedOnAnotherDevice(requestId: proposalId)
                }
                return nil
            }
            throw error
        } catch {
            localDispatchProposalActionIds.remove(clientActionId)
            throw error
        }
    }

    @discardableResult
    private func convergeAlreadyResolvedDispatchProposal(
        proposalId: String,
        error: KotoError,
        via hub: HubConnectionRouter
    ) async -> KotoDispatchProposalStatus? {
        if let fetched = try? await hub.getDispatchProposal(
            KotoDispatchProposalGetParams(proposalId: proposalId)
        ) {
            dispatchProposalsById[fetched.proposal.proposalId] = fetched.proposal
            try? cache?.upsertDispatchProposal(fetched.proposal)
            return fetched.proposal.status
        }

        // Fallback when get fails: converge local status from error.details so no ghost pending card remains
        let explicitStatusFromDetails: KotoDispatchProposalStatus?
        if let rawStatus = error.details?["currentStatus"], case .string(let statusStr) = rawStatus {
            explicitStatusFromDetails = decodeEnum(KotoDispatchProposalStatus.self, rawValue: statusStr)
        } else {
            explicitStatusFromDetails = nil
        }

        guard let existing = dispatchProposalsById[proposalId] else {
            return explicitStatusFromDetails
        }
        let resolvedStatus = explicitStatusFromDetails.flatMap { $0 == .pending ? nil : $0 } ?? .cancelled
        let resolvedAt: String? = {
            if case .string(let v) = error.details?["resolvedAt"] { return v }
            return ISO8601DateFormatter().string(from: Date())
        }()
        let resolvedByDeviceId: String? = {
            if case .string(let v) = error.details?["resolvedByDeviceId"] { return v }
            return nil
        }()
        let resolvedByActionId: String? = {
            if case .string(let v) = error.details?["resolvedByClientActionId"] { return v }
            return nil
        }()

        let converged = Self.copyDispatchProposal(
            existing,
            status: resolvedStatus,
            resolvedAt: resolvedAt,
            resolvedByDeviceId: resolvedByDeviceId,
            resolvedByClientActionId: resolvedByActionId,
            updatedAt: resolvedAt
        )
        dispatchProposalsById[proposalId] = converged
        try? cache?.upsertDispatchProposal(converged)
        return explicitStatusFromDetails
    }

    // MARK: - Dual-Routed Policy Tightening RPCs (ADR-0001 / ADR-0005)

    /// Tightens a Machine's effective authorization policy strictly within its read-only `localCeiling`
    /// and `mindMaxRuntimeMode`.
    ///
    /// ADR-0001 invariant: Local Machine policy updates route EXCLUSIVELY over local loopback (`ConnectionRouter`),
    /// NEVER via Hub; remote Machine policy updates route via Hub and fail closed when Hub or target is offline.
    @discardableResult
    public func updateMachinePolicy(
        machineId: String,
        authorizationLevel: KotoAuthorizationLevel? = nil,
        mindMaxRuntimeMode: KotoRuntimeMode? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoMachinePolicyUpdateResult {
        await syncLocalMachineIdFromDualRouter()
        let params = KotoMachinePolicyUpdateParams(
            machineId: machineId,
            authorizationLevel: authorizationLevel,
            mindMaxRuntimeMode: mindMaxRuntimeMode
        )

        if isLocalMachine(machineId) {
            let localRouter = try requireWritableRouter()
            let result = try await localRouter.updateMachinePolicy(params, clientActionId: clientActionId)
            applyMachinePolicyUpdateResult(result, isLocal: true)
            return result
        }

        let hub = try requireConnectedHubRouter()
        if let remoteState = machinesById[machineId], remoteState.status == .offline {
            throw KotoCoreError.wire(
                KotoError(
                    code: .machineDisconnected,
                    message: "目标设备「\(remoteState.name)」离线，无法修改授权策略",
                    retryable: true,
                    details: ["machineId": .string(machineId)]
                )
            )
        }
        let result = try await hub.updateMachinePolicy(params, clientActionId: clientActionId)
        applyMachinePolicyUpdateResult(result, isLocal: false)
        return result
    }

    /// Tightens a Project's effective authorization policy and/or `allowMainWorkspaceDispatch` flag
    /// strictly within its owning Machine's read-only `localCeiling` & `mindMaxRuntimeMode`.
    ///
    /// ADR-0001 invariant: Local Project policy updates route EXCLUSIVELY over local loopback, NEVER via Hub.
    @discardableResult
    public func updateProjectPolicy(
        projectId: String,
        authorizationLevel: KotoAuthorizationLevel? = nil,
        mindMaxRuntimeMode: KotoRuntimeMode? = nil,
        maxRuntimeMode: KotoRuntimeMode? = nil,
        allowMainWorkspaceDispatch: Bool? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoProjectPolicyUpdateResult {
        await syncLocalMachineIdFromDualRouter()
        let ownerMachineId = projectsById[projectId]?.machineId
        let params = KotoProjectPolicyUpdateParams(
            machineId: ownerMachineId,
            projectId: projectId,
            authorizationLevel: authorizationLevel,
            mindMaxRuntimeMode: mindMaxRuntimeMode,
            maxRuntimeMode: maxRuntimeMode,
            allowMainWorkspaceDispatch: allowMainWorkspaceDispatch
        )

        if ownerMachineId == nil || isLocalMachine(ownerMachineId!) {
            let localRouter = try requireWritableRouter()
            let result = try await localRouter.updateProjectPolicy(params, clientActionId: clientActionId)
            projectsById[result.project.projectId] = result.project
            try? cache?.upsertProject(result.project)
            return result
        }

        let remoteMachineId = ownerMachineId!
        let hub = try requireConnectedHubRouter()
        if let remoteState = machinesById[remoteMachineId], remoteState.status == .offline {
            throw KotoCoreError.wire(
                KotoError(
                    code: .machineDisconnected,
                    message: "目标设备「\(remoteState.name)」离线，无法修改项目授权策略",
                    retryable: true,
                    details: ["machineId": .string(remoteMachineId)]
                )
            )
        }
        let result = try await hub.updateProjectPolicy(params, clientActionId: clientActionId)
        projectsById[result.project.projectId] = result.project
        try? cache?.upsertProject(result.project)
        return result
    }

    private func applyMachinePolicyUpdateResult(
        _ result: KotoMachinePolicyUpdateResult,
        isLocal: Bool
    ) {
        let updatedMachine: KotoMachineState?
        if let explicit = result.machine {
            updatedMachine = explicit
        } else if let existing = machinesById[result.machineId] {
            updatedMachine = KotoMachineState(
                machineId: existing.machineId,
                name: existing.name,
                platform: existing.platform,
                arch: existing.arch,
                formFactor: existing.formFactor,
                status: existing.status,
                epochId: existing.epochId,
                machineSeq: existing.machineSeq,
                localCeiling: result.localCeiling,
                effectiveAuthorizationLevel: result.effectiveAuthorizationLevel,
                maxRuntimeMode: existing.maxRuntimeMode,
                mindMaxRuntimeMode: result.mindMaxRuntimeMode,
                effectiveMindMaxRuntimeMode: result.effectiveMindMaxRuntimeMode,
                allowRemoteTerminal: existing.allowRemoteTerminal,
                panicLocked: existing.panicLocked,
                panicReason: existing.panicReason,
                panicTriggeredAt: existing.panicTriggeredAt,
                startedAt: existing.startedAt,
                version: existing.version
            )
        } else {
            updatedMachine = nil
        }

        if let updatedMachine {
            machinesById[updatedMachine.machineId] = updatedMachine
            if isLocal {
                machine = updatedMachine
                observeLocalMachineId(updatedMachine.machineId)
                try? cache?.updateSyncMetadata(epochId: epochId, lastMachineSeq: lastMachineSeq, machine: updatedMachine)
            } else {
                try? cache?.upsertMachine(updatedMachine, isLocal: false)
            }
        }
    }

    // MARK: - Dispatch Proposal Reducers

    public func applyDispatchProposalsList(
        _ proposals: [KotoDispatchProposal],
        replaceAll: Bool
    ) {
        let previousProposalsById = dispatchProposalsById
        if replaceAll {
            dispatchProposalsById.removeAll()
        }
        var effectiveProposals: [KotoDispatchProposal] = []
        effectiveProposals.reserveCapacity(proposals.count)

        for proposal in proposals {
            let resolvedProposal: KotoDispatchProposal
            if proposal.status == .pending,
               let terminalWatermark = terminalApprovalWatermark(
                   kind: .dispatchProposal,
                   approvalId: proposal.proposalId,
                   incomingEpochId: hubEpochId
               ) {
                if let existing = previousProposalsById[proposal.proposalId], existing.status != .pending {
                    resolvedProposal = existing
                } else {
                    resolvedProposal = Self.copyDispatchProposal(
                        proposal,
                        status: Self.dispatchProposalStatus(for: terminalWatermark.status)
                    )
                }
            } else {
                resolvedProposal = proposal
            }
            dispatchProposalsById[resolvedProposal.proposalId] = resolvedProposal
            effectiveProposals.append(resolvedProposal)
        }
        try? cache?.saveDispatchProposals(effectiveProposals, replaceAll: replaceAll)
    }

    internal func reconcileSnapshotPendingDispatchProposals(
        _ snapshotPending: [KotoDispatchProposal]?,
        pruneNonPending: Bool,
        snapshotEpochId: String? = nil
    ) {
        // Hub omits `pendingDispatchProposals` (decoding as `nil`) when there are 0 pending proposals;
        // always treat `nil` on a fresh snapshot as `[]` so stale locally-cached `.pending` proposals prune cleanly.
        let incoming = (snapshotPending ?? []).filter { proposal in
            !isApprovalTerminallyResolvedByWatermark(
                kind: .dispatchProposal,
                approvalId: proposal.proposalId,
                incomingEpochId: snapshotEpochId
            )
        }
        if pruneNonPending {
            dispatchProposalsById.removeAll()
        } else {
            for (proposalId, existing) in dispatchProposalsById where existing.status == .pending {
                dispatchProposalsById.removeValue(forKey: proposalId)
            }
        }
        for proposal in incoming {
            if let existing = dispatchProposalsById[proposal.proposalId], existing.status != .pending {
                continue
            }
            dispatchProposalsById[proposal.proposalId] = proposal
        }
        try? cache?.replacePendingDispatchProposals(incoming, pruneNonPending: pruneNonPending)
    }

    internal func reduceDispatchProposalHubEvent(
        _ eventType: KotoHubEventType,
        frame: KotoEventFrame
    ) {
        switch eventType {
        case .dispatchProposalCreated:
            if let payload = try? KotoJSONCodec.decode(KotoDispatchProposalCreatedPayload.self, from: frame.payload) {
                let proposalId = payload.proposal.proposalId
                if isApprovalTerminallyResolvedByWatermark(
                    kind: .dispatchProposal,
                    approvalId: proposalId,
                    incomingEpochId: frame.epochId
                ) {
                    return
                }
                if let existing = dispatchProposalsById[proposalId], existing.status != .pending {
                    return
                }
                dispatchProposalsById[proposalId] = payload.proposal
                try? cache?.upsertDispatchProposal(payload.proposal)
            }

        case .dispatchProposalResolved:
            if let payload = try? KotoJSONCodec.decode(KotoDispatchProposalResolvedPayload.self, from: frame.payload) {
                let proposal = payload.proposal
                let wasPending = dispatchProposalsById[proposal.proposalId]?.status == .pending
                dispatchProposalsById[proposal.proposalId] = proposal
                try? cache?.upsertDispatchProposal(proposal)
                markApprovalTerminallyResolved(
                    kind: .dispatchProposal,
                    approvalId: proposal.proposalId,
                    epochId: frame.epochId,
                    hubSeq: frame.seq,
                    status: Self.snapshotStatus(for: proposal.status)
                )

                let resolvedActionId = proposal.resolvedByClientActionId ?? frame.clientActionId
                if let resolvedActionId, localDispatchProposalActionIds.contains(resolvedActionId) {
                    localDispatchProposalActionIds.remove(resolvedActionId)
                } else if wasPending && (proposal.status == .approved || proposal.status == .rejected) {
                    lastNotice = .alreadyResolvedOnAnotherDevice(requestId: proposal.proposalId)
                }
            }

        case .dispatchProposalExpired:
            if let payload = try? KotoJSONCodec.decode(KotoDispatchProposalExpiredPayload.self, from: frame.payload) {
                dispatchProposalsById[payload.proposal.proposalId] = payload.proposal
                try? cache?.upsertDispatchProposal(payload.proposal)
                markApprovalTerminallyResolved(
                    kind: .dispatchProposal,
                    approvalId: payload.proposal.proposalId,
                    epochId: frame.epochId,
                    hubSeq: frame.seq,
                    status: .expired
                )
            }

        default:
            break
        }
    }

    internal func markProposalsCancelledLocally(
        _ proposalIds: [String],
        reason: String?,
        timestamp: String
    ) {
        guard !proposalIds.isEmpty else { return }
        for proposalId in proposalIds {
            guard let existing = dispatchProposalsById[proposalId], existing.status == .pending else {
                continue
            }
            let cancelled = Self.copyDispatchProposal(
                existing,
                status: .cancelled,
                resolvedAt: timestamp,
                resolutionReason: reason ?? "panic_stop",
                updatedAt: timestamp
            )
            dispatchProposalsById[proposalId] = cancelled
            try? cache?.upsertDispatchProposal(cancelled)
            markApprovalTerminallyResolved(
                kind: .dispatchProposal,
                approvalId: proposalId,
                epochId: hubEpochId,
                hubSeq: lastHubSeq,
                status: .cancelled
            )
        }
    }

    internal static func copyDispatchProposal(
        _ proposal: KotoDispatchProposal,
        status: KotoDispatchProposalStatus,
        resolvedAt: String? = nil,
        resolvedByDeviceId: String? = nil,
        resolvedByClientActionId: String? = nil,
        resolutionReason: String? = nil,
        updatedAt: String? = nil
    ) -> KotoDispatchProposal {
        KotoDispatchProposal(
            proposalId: proposal.proposalId,
            status: status,
            action: proposal.action,
            sourceMindSessionId: proposal.sourceMindSessionId,
            sourceMindTurnId: proposal.sourceMindTurnId,
            targetMachineId: proposal.targetMachineId,
            targetMachineName: proposal.targetMachineName,
            targetProjectId: proposal.targetProjectId,
            targetProjectName: proposal.targetProjectName,
            targetSessionId: proposal.targetSessionId,
            turnId: proposal.turnId,
            sourceSessionId: proposal.sourceSessionId,
            sourceMachineId: proposal.sourceMachineId,
            targetHarnessId: proposal.targetHarnessId,
            autoStartTurn: proposal.autoStartTurn,
            title: proposal.title,
            prompt: proposal.prompt,
            editedPrompt: proposal.editedPrompt,
            workspace: proposal.workspace,
            requestedRuntimeMode: proposal.requestedRuntimeMode,
            requestedInteractionMode: proposal.requestedInteractionMode,
            mindMaxRuntimeMode: proposal.mindMaxRuntimeMode,
            approvedRuntimeMode: proposal.approvedRuntimeMode,
            approvedInteractionMode: proposal.approvedInteractionMode,
            model: proposal.model,
            thinkingLevel: proposal.thinkingLevel,
            reason: proposal.reason,
            ttlSeconds: proposal.ttlSeconds,
            createdAt: proposal.createdAt,
            expiresAt: proposal.expiresAt,
            resolvedAt: resolvedAt ?? proposal.resolvedAt,
            resolvedByDeviceId: resolvedByDeviceId ?? proposal.resolvedByDeviceId,
            resolvedByClientActionId: resolvedByClientActionId ?? proposal.resolvedByClientActionId,
            resolutionReason: resolutionReason ?? proposal.resolutionReason,
            dispatchedSessionId: proposal.dispatchedSessionId,
            dispatchedTurnId: proposal.dispatchedTurnId,
            updatedAt: updatedAt ?? proposal.updatedAt
        )
    }
}
