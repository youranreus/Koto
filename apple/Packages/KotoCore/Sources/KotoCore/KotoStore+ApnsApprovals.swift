import Foundation
import KotoProtocol

/// Hashable composite key uniquely identifying an approval across Dispatch Proposals and Runtime Requests.
internal struct ApprovalKey: Sendable, Hashable {
    let kindKey: String
    let approvalId: String

    init(kind: KotoApprovalKind, approvalId: String) {
        switch kind {
        case .dispatchProposal:
            self.kindKey = "dispatch_proposal"
        case .runtimeRequest:
            self.kindKey = "runtime_request"
        case .mindApproval: self.kindKey = "mind_approval"
        case .mindQuestion: self.kindKey = "mind_question"
        case .unknown(let raw):
            self.kindKey = raw
        }
        self.approvalId = approvalId
    }

    var identifier: String {
        "\(kindKey):\(approvalId)"
    }
}

/// Tracks the highest observed `(epochId, hubSeq, status)` for an approval so that Phase-2
/// WebSocket catch-up replays or older directory/list snapshots NEVER regress a terminally resolved
/// approval discovered during Phase-1 1-RTT snapshot fetch, silent withdrawal, or lock-screen quick-decline.
internal struct ApprovalResolutionWatermark: Sendable, Equatable {
    let epochId: String?
    let hubSeq: Int
    let status: KotoApprovalSnapshotStatus

    var isTerminal: Bool {
        status != .pending
    }
}

extension KotoStore {
    // MARK: - 1-RTT Approval Snapshot Ingestion (Two-Phase Wake Phase 1)

    /// Ingests an authoritative 1-RTT `GET /api/v1/approvals/:kind/:id` snapshot into `KotoStore`
    /// BEFORE WebSocket reconnect / `lastHubSeq` replay completes (ADR-0008 / Issue #58).
    ///
    /// Guarantees:
    /// - Never advances `lastHubSeq` prematurely (so Phase-2 WSS catch-up still replays all missed
    ///   directory/session events in full!).
    /// - Records a per-approval monotonic terminal watermark so Phase-2 replays or list snapshots
    ///   can NEVER resurrect a terminal approval back to `.pending`.
    /// - Immediately records `snapshot.machineOnline` availability (and updates `machinesById` when known)
    ///   until superseded by live WSS directory / machine-status updates.
    /// - Immediately surfaces pending or terminal Dispatch Proposal / Runtime Request state to the
    ///   Approval Sheet without waiting for WebSocket handshake.
    public func ingestApprovalSnapshot(_ snapshot: KotoApprovalSnapshotResponse) {
        recordApprovalWatermark(
            kind: snapshot.kind,
            approvalId: snapshot.approvalId,
            epochId: snapshot.epochId,
            hubSeq: snapshot.hubSeq,
            status: snapshot.status
        )

        if snapshot.kind == .mindApproval || snapshot.kind == .mindQuestion {
            if let row = snapshot.mindMessage, row.messageId == snapshot.approvalId,
               snapshot.machineId == mindBinding?.bindingId, row.sessionId == mindBinding?.sessionId {
                mergeMindRequest(row)
            }
            return
        }
        // Propagate Phase-1 target Machine availability immediately — even before WSS connects
        // or before `machinesById` is populated by `hub.directory.snapshot`.
        phase1MachineOnlineByMachineId[snapshot.machineId] = snapshot.machineOnline

        let effectiveMachineStatus: KotoMachineStatus = snapshot.machineOnline
            ? (snapshot.machineStatus == .offline ? .online : snapshot.machineStatus)
            : .offline

        // Update cached target Machine online/offline status immediately when known
        if let existingMachine = machinesById[snapshot.machineId],
           existingMachine.status != effectiveMachineStatus {
            let updatedMachine = KotoMachineState(
                machineId: existingMachine.machineId,
                name: snapshot.machineName ?? existingMachine.name,
                platform: existingMachine.platform,
                arch: existingMachine.arch,
                formFactor: existingMachine.formFactor,
                status: effectiveMachineStatus,
                epochId: existingMachine.epochId,
                machineSeq: existingMachine.machineSeq,
                localCeiling: existingMachine.localCeiling,
                effectiveAuthorizationLevel: existingMachine.effectiveAuthorizationLevel,
                maxRuntimeMode: existingMachine.maxRuntimeMode,
                mindMaxRuntimeMode: existingMachine.mindMaxRuntimeMode,
                effectiveMindMaxRuntimeMode: existingMachine.effectiveMindMaxRuntimeMode,
                allowRemoteTerminal: existingMachine.allowRemoteTerminal,
                panicLocked: existingMachine.panicLocked,
                panicReason: existingMachine.panicReason,
                panicTriggeredAt: existingMachine.panicTriggeredAt,
                startedAt: existingMachine.startedAt,
                version: existingMachine.version
            )
            machinesById[updatedMachine.machineId] = updatedMachine
            if !isLocalMachine(updatedMachine.machineId) {
                try? cache?.upsertMachine(updatedMachine, isLocal: false)
            }
        }

        switch snapshot.kind {
        case .dispatchProposal:
            if let proposal = snapshot.dispatchProposal {
                // Never regress an already-terminal proposal back to .pending within the same epoch
                if proposal.status == .pending,
                   isApprovalTerminallyResolvedByWatermark(
                       kind: .dispatchProposal,
                       approvalId: proposal.proposalId,
                       incomingEpochId: snapshot.epochId
                   ) {
                    return
                }
                dispatchProposalsById[proposal.proposalId] = proposal
                try? cache?.upsertDispatchProposal(proposal)
                if proposal.status != .pending {
                    markApprovalTerminallyResolved(
                        kind: .dispatchProposal,
                        approvalId: proposal.proposalId,
                        epochId: snapshot.epochId,
                        hubSeq: snapshot.hubSeq,
                        status: Self.snapshotStatus(for: proposal.status)
                    )
                }
            } else if snapshot.status != .pending {
                if let existing = dispatchProposalsById[snapshot.approvalId],
                   existing.status == .pending {
                    let mapped = Self.dispatchProposalStatus(for: snapshot.status)
                    let updated = Self.copyDispatchProposal(
                        existing,
                        status: mapped,
                        resolvedAt: snapshot.fetchedAt,
                        updatedAt: snapshot.fetchedAt
                    )
                    dispatchProposalsById[snapshot.approvalId] = updated
                    try? cache?.upsertDispatchProposal(updated)
                }
                markApprovalTerminallyResolved(
                    kind: .dispatchProposal,
                    approvalId: snapshot.approvalId,
                    epochId: snapshot.epochId,
                    hubSeq: snapshot.hubSeq,
                    status: snapshot.status
                )
            }

        case .runtimeRequest:
            if let request = snapshot.runtimeRequest {
                if snapshot.status == .pending && request.status == .pending {
                    if isApprovalTerminallyResolvedByWatermark(
                        kind: .runtimeRequest,
                        approvalId: request.requestId,
                        incomingEpochId: snapshot.epochId
                    ) {
                        return
                    }
                    upsertPendingRuntimeRequestFromPhase1Snapshot(request)
                } else {
                    resolveRuntimeRequestLocally(request)
                }
            } else if snapshot.status != .pending {
                let sessionId = snapshot.sessionId ?? pendingRuntimeRequestsById[snapshot.approvalId]?.sessionId
                if let sessionId {
                    removePendingRuntimeRequest(sessionId: sessionId, requestId: snapshot.approvalId)
                } else {
                    pendingRuntimeRequestsById.removeValue(forKey: snapshot.approvalId)
                }
                markApprovalTerminallyResolved(
                    kind: .runtimeRequest,
                    approvalId: snapshot.approvalId,
                    epochId: snapshot.epochId,
                    hubSeq: snapshot.hubSeq,
                    status: snapshot.status
                )
            }

        case .mindApproval, .mindQuestion, .unknown:
            break
        }
    }

    // MARK: - Lock-Screen 1-RTT Quick-Decline Ingestion

    /// Reconciles `KotoStore` after a 1-RTT `POST /api/v1/approvals/quick-decline` completes
    /// (covering both `outcome == .declined` and `outcome == .alreadyResolved`).
    ///
    /// Silently converges local state without throwing or emitting spurious error banners.
    public func ingestApprovalQuickDeclineResponse(_ response: KotoApprovalQuickDeclineResponse) {
        switch response.kind {
        case .dispatchProposal:
            if let proposal = response.dispatchProposal {
                dispatchProposalsById[proposal.proposalId] = proposal
                try? cache?.upsertDispatchProposal(proposal)
            } else if let existing = dispatchProposalsById[response.approvalId] {
                let mapped = Self.dispatchProposalStatus(for: response.status)
                let converged = Self.copyDispatchProposal(
                    existing,
                    status: mapped,
                    resolvedAt: response.resolvedAt,
                    resolvedByClientActionId: response.resolvedByClientActionId,
                    updatedAt: response.resolvedAt
                )
                dispatchProposalsById[response.approvalId] = converged
                try? cache?.upsertDispatchProposal(converged)
            }
            markApprovalTerminallyResolved(
                kind: .dispatchProposal,
                approvalId: response.approvalId,
                epochId: response.epochId,
                hubSeq: response.hubSeq,
                status: response.status
            )

        case .runtimeRequest:
            if let request = response.runtimeRequest {
                resolveRuntimeRequestLocally(request)
            } else if let existing = pendingRuntimeRequestsById[response.approvalId] {
                removePendingRuntimeRequest(sessionId: existing.sessionId, requestId: existing.requestId)
                markApprovalTerminallyResolved(
                    kind: .runtimeRequest,
                    approvalId: response.approvalId,
                    epochId: response.epochId,
                    hubSeq: response.hubSeq,
                    status: response.status
                )
            } else {
                pendingRuntimeRequestsById.removeValue(forKey: response.approvalId)
                markApprovalTerminallyResolved(
                    kind: .runtimeRequest,
                    approvalId: response.approvalId,
                    epochId: response.epochId,
                    hubSeq: response.hubSeq,
                    status: response.status
                )
            }

        case .mindApproval, .mindQuestion, .unknown:
            recordApprovalWatermark(
                kind: response.kind,
                approvalId: response.approvalId,
                epochId: response.epochId,
                hubSeq: response.hubSeq,
                status: response.status
            )
        }
    }

    // MARK: - Silent APNs Withdrawal Reconciliation

    /// Reconciles local cached approval state when a silent `action == "withdraw"` APNs push arrives
    /// so Approval Orb counts and open Sheets converge immediately without waiting for WSS events.
    public func ingestApnsWithdrawalPayload(_ payload: KotoApnsApprovalNotificationPayload) {
        guard payload.action == .withdraw, payload.status != .pending else { return }

        recordApprovalWatermark(
            kind: payload.kind,
            approvalId: payload.approvalId,
            epochId: hubEpochId,
            hubSeq: lastHubSeq,
            status: payload.status
        )

        switch payload.kind {
        case .dispatchProposal:
            if let existing = dispatchProposalsById[payload.approvalId], existing.status == .pending {
                let mapped = Self.dispatchProposalStatus(for: payload.status)
                let converged = Self.copyDispatchProposal(
                    existing,
                    status: mapped,
                    resolvedAt: payload.timestamp,
                    updatedAt: payload.timestamp
                )
                dispatchProposalsById[payload.approvalId] = converged
                try? cache?.upsertDispatchProposal(converged)
            }

        case .runtimeRequest:
            let sessionId = payload.sessionId ?? pendingRuntimeRequestsById[payload.approvalId]?.sessionId
            if let sessionId {
                removePendingRuntimeRequest(sessionId: sessionId, requestId: payload.approvalId)
            } else {
                pendingRuntimeRequestsById.removeValue(forKey: payload.approvalId)
            }

        case .mindApproval, .mindQuestion:
            guard payload.machineId == mindBinding?.bindingId else { return }
            verifiedMindApprovals.remove(payload.approvalId)
            if let row = mindRequests.first(where: { $0.messageId == payload.approvalId }),
               var object = try? KotoJSONCodec.encodeToObject(row) {
                let key = payload.kind == .mindApproval ? "approval" : "questionRequest"
                guard case .object(var data) = object[key], data["status"] == .string("pending") else { return }
                let state: String = switch payload.status {
                case .approved: "approved"
                case .rejected: "denied"
                case .expired: "expired"
                default: "cancelled"
                }
                data["status"] = .string(payload.kind == .mindApproval ? state : payload.status == .resolved ? "resolved" : "cancelled")
                data["resolvedAt"] = .string(payload.timestamp)
                if payload.kind == .mindApproval { data["actionable"] = .bool(false) }
                object[key] = .object(data)
                if let updated = try? KotoJSONCodec.decode(KotoMindMessage.self, from: object) {
                    mergeMindRequest(updated)
                }
            }
            Task { try? await self.refreshMindApprovals() }

        case .unknown:
            break
        }
    }

    // MARK: - Internal Phase-1 Helper & Watermark Guards

    private func upsertPendingRuntimeRequestFromPhase1Snapshot(_ request: KotoRuntimeRequest) {
        pendingRuntimeRequestsById[request.requestId] = request

        if var detail = sessionDetailsById[request.sessionId] {
            if let idx = detail.pendingRuntimeRequests.firstIndex(where: { $0.requestId == request.requestId }) {
                detail.pendingRuntimeRequests[idx] = request
            } else {
                detail.pendingRuntimeRequests.append(request)
            }
            sessionDetailsById[request.sessionId] = detail
        } else {
            // Seed a stale detail shell so Approval Sheet renders the full Runtime Request card
            // immediately on Phase 1 while Phase 2 still fetches the full session transcript.
            sessionDetailsById[request.sessionId] = SessionDetailState(
                sessionId: request.sessionId,
                lastSessionSeq: 0,
                isStale: true,
                isSubscribed: false,
                pendingRuntimeRequests: [request]
            )
        }
    }

    /// Records a monotonic terminal watermark and notifies observers (e.g. APNs banner cleanup).
    internal func markApprovalTerminallyResolved(
        kind: KotoApprovalKind,
        approvalId: String,
        epochId: String?,
        hubSeq: Int,
        status: KotoApprovalSnapshotStatus
    ) {
        recordApprovalWatermark(
            kind: kind,
            approvalId: approvalId,
            epochId: epochId,
            hubSeq: hubSeq,
            status: status
        )
        onApprovalTerminallyResolved?(kind, approvalId)
    }

    internal func recordApprovalWatermark(
        kind: KotoApprovalKind,
        approvalId: String,
        epochId: String?,
        hubSeq: Int,
        status: KotoApprovalSnapshotStatus
    ) {
        let key = ApprovalKey(kind: kind, approvalId: approvalId)
        let incoming = ApprovalResolutionWatermark(
            epochId: epochId,
            hubSeq: hubSeq,
            status: status
        )
        if let existing = approvalWatermarksByKey[key] {
            let sameEpoch = (existing.epochId == nil || epochId == nil || existing.epochId == epochId)
            if sameEpoch {
                // Terminal states are strictly irreversible/monotonic — NEVER downgrade to pending
                if existing.isTerminal && !incoming.isTerminal {
                    return
                }
                // Keep the higher hubSeq when both are terminal (or both pending) in the same epoch
                if existing.isTerminal == incoming.isTerminal && hubSeq < existing.hubSeq {
                    return
                }
            }
        }
        approvalWatermarksByKey[key] = incoming
    }

    internal func terminalApprovalWatermark(
        kind: KotoApprovalKind,
        approvalId: String,
        incomingEpochId: String? = nil
    ) -> ApprovalResolutionWatermark? {
        let key = ApprovalKey(kind: kind, approvalId: approvalId)
        guard let watermark = approvalWatermarksByKey[key], watermark.isTerminal else {
            return nil
        }
        if let incomingEpochId, let watermarkEpochId = watermark.epochId, incomingEpochId != watermarkEpochId {
            return nil
        }
        return watermark
    }

    /// Because `DispatchProposal` and `RuntimeRequest` IDs are unique and terminal states
    /// (`approved`, `rejected`, `expired`, `cancelled`, `resolved`) are strictly irreversible/monotonic,
    /// any recorded terminal watermark ALWAYS blocks resurrection back to `.pending` within the same epoch
    /// regardless of `incomingHubSeq`.
    internal func isApprovalTerminallyResolvedByWatermark(
        kind: KotoApprovalKind,
        approvalId: String,
        incomingEpochId: String? = nil
    ) -> Bool {
        terminalApprovalWatermark(
            kind: kind,
            approvalId: approvalId,
            incomingEpochId: incomingEpochId
        ) != nil
    }

    nonisolated internal static func snapshotStatus(for status: KotoDispatchProposalStatus) -> KotoApprovalSnapshotStatus {
        switch status {
        case .pending: return .pending
        case .approved: return .approved
        case .rejected: return .rejected
        case .expired: return .expired
        case .cancelled: return .cancelled
        case .unknown(let raw): return .unknown(raw)
        }
    }

    nonisolated internal static func dispatchProposalStatus(for status: KotoApprovalSnapshotStatus) -> KotoDispatchProposalStatus {
        switch status {
        case .pending: return .pending
        case .approved: return .approved
        case .rejected: return .rejected
        case .resolved: return .approved
        case .expired: return .expired
        case .cancelled: return .cancelled
        case .unknown(let raw): return .unknown(raw)
        }
    }
}
