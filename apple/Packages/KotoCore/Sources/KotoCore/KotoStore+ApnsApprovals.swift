import Foundation
import KotoProtocol

/// Tracks the highest observed `(epochId, hubSeq, status)` for an approval so that Phase-2
/// WebSocket catch-up replays or older directory snapshots NEVER regress a terminally resolved
/// approval discovered during Phase-1 1-RTT snapshot fetch or lock-screen quick-decline.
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
    /// - Records a per-approval watermark so older Phase-2 events cannot regress terminal state
    ///   back to `.pending`.
    /// - Immediately updates target Machine online/offline availability in `machinesById` when known.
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

        // Update cached target Machine online/offline status immediately when known
        if let existingMachine = machinesById[snapshot.machineId],
           existingMachine.status != snapshot.machineStatus {
            let updatedMachine = KotoMachineState(
                machineId: existingMachine.machineId,
                name: snapshot.machineName ?? existingMachine.name,
                platform: existingMachine.platform,
                arch: existingMachine.arch,
                status: snapshot.machineStatus,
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
                       incomingEpochId: snapshot.epochId,
                       incomingHubSeq: snapshot.hubSeq
                   ) {
                    return
                }
                dispatchProposalsById[proposal.proposalId] = proposal
                try? cache?.upsertDispatchProposal(proposal)
                if proposal.status != .pending {
                    onApprovalTerminallyResolved?(.dispatchProposal, proposal.proposalId)
                }
            } else if snapshot.status != .pending,
                      let existing = dispatchProposalsById[snapshot.approvalId],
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
                onApprovalTerminallyResolved?(.dispatchProposal, snapshot.approvalId)
            }

        case .runtimeRequest:
            if let request = snapshot.runtimeRequest {
                if snapshot.status == .pending && request.status == .pending {
                    if isApprovalTerminallyResolvedByWatermark(
                        kind: .runtimeRequest,
                        approvalId: request.requestId,
                        incomingEpochId: snapshot.epochId,
                        incomingHubSeq: snapshot.hubSeq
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
                onApprovalTerminallyResolved?(.runtimeRequest, snapshot.approvalId)
            }

        case .unknown:
            break
        }
    }

    // MARK: - Lock-Screen 1-RTT Quick-Decline Ingestion

    /// Reconciles `KotoStore` after a 1-RTT `POST /api/v1/approvals/quick-decline` completes
    /// (covering both `outcome == .declined` and `outcome == .alreadyResolved`).
    ///
    /// Silently converges local state without throwing or emitting spurious error banners.
    public func ingestApprovalQuickDeclineResponse(_ response: KotoApprovalQuickDeclineResponse) {
        recordApprovalWatermark(
            kind: response.kind,
            approvalId: response.approvalId,
            epochId: response.epochId,
            hubSeq: response.hubSeq,
            status: response.status
        )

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
            onApprovalTerminallyResolved?(.dispatchProposal, response.approvalId)

        case .runtimeRequest:
            if let request = response.runtimeRequest {
                resolveRuntimeRequestLocally(request)
            } else if let existing = pendingRuntimeRequestsById[response.approvalId] {
                removePendingRuntimeRequest(sessionId: existing.sessionId, requestId: existing.requestId)
                onApprovalTerminallyResolved?(.runtimeRequest, response.approvalId)
            } else {
                pendingRuntimeRequestsById.removeValue(forKey: response.approvalId)
                onApprovalTerminallyResolved?(.runtimeRequest, response.approvalId)
            }

        case .unknown:
            break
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

    internal func recordApprovalWatermark(
        kind: KotoApprovalKind,
        approvalId: String,
        epochId: String?,
        hubSeq: Int,
        status: KotoApprovalSnapshotStatus
    ) {
        let key = Self.approvalWatermarkKey(kind: kind, approvalId: approvalId)
        let incoming = ApprovalResolutionWatermark(
            epochId: epochId,
            hubSeq: hubSeq,
            status: status
        )
        if let existing = approvalWatermarksByKey[key] {
            let sameEpoch = (existing.epochId == nil || epochId == nil || existing.epochId == epochId)
            if sameEpoch {
                // Never overwrite a terminal watermark with a pending status in the same epoch
                if existing.isTerminal && !incoming.isTerminal {
                    return
                }
                // Keep the higher hubSeq within the same epoch
                if existing.isTerminal == incoming.isTerminal && hubSeq < existing.hubSeq {
                    return
                }
            }
        }
        approvalWatermarksByKey[key] = incoming
    }

    internal func isApprovalTerminallyResolvedByWatermark(
        kind: KotoApprovalKind,
        approvalId: String,
        incomingEpochId: String?,
        incomingHubSeq: Int?
    ) -> Bool {
        let key = Self.approvalWatermarkKey(kind: kind, approvalId: approvalId)
        guard let watermark = approvalWatermarksByKey[key], watermark.isTerminal else {
            return false
        }
        if let incomingEpochId, let watermarkEpochId = watermark.epochId, incomingEpochId != watermarkEpochId {
            return false
        }
        if let incomingHubSeq, watermark.hubSeq > 0, incomingHubSeq > watermark.hubSeq {
            // Strictly newer authoritative seq in same epoch supersedes older watermark
            return false
        }
        return true
    }

    nonisolated internal static func approvalWatermarkKey(kind: KotoApprovalKind, approvalId: String) -> String {
        switch kind {
        case .dispatchProposal:
            return "dispatch_proposal:\(approvalId)"
        case .runtimeRequest:
            return "runtime_request:\(approvalId)"
        case .unknown(let raw):
            return "\(raw):\(approvalId)"
        }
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
