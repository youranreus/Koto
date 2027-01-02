import Foundation
import KotoProtocol

extension KotoStore {
    // MARK: - Hub Pairing, Unpair & Machine Enroll Issuance

    /// Pairs this Client device with a self-hosted Hub via `koto://enroll?hub=...&code=...&role=client`,
    /// persists the per-device credential in local non-iCloud Keychain, updates attachment routing,
    /// and connects the Hub WSS channel.
    @discardableResult
    public func enrollHub(
        uriString: String,
        deviceName: String,
        deviceId: String? = nil
    ) async throws -> HubCredential {
        guard let client = enrollmentClient else {
            throw KotoCoreError.hubNotConfigured("HubEnrollmentClient is not configured on KotoStore")
        }
        let credential = try await client.enroll(
            uriString: uriString,
            deviceName: deviceName,
            deviceId: deviceId
        )
        return await completeHubEnrollment(credential)
    }

    /// Pairs this Client device with a self-hosted Hub using manually entered Hub URL + one-time `client` enroll code.
    @discardableResult
    public func enrollHub(
        hubURL: URL,
        code: String,
        deviceName: String,
        deviceId: String? = nil
    ) async throws -> HubCredential {
        guard let client = enrollmentClient else {
            throw KotoCoreError.hubNotConfigured("HubEnrollmentClient is not configured on KotoStore")
        }
        let trimmedCode = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedCode.isEmpty else {
            throw KotoCoreError.invalidEnrollURI("Enrollment code must not be empty")
        }
        try HubEnrollmentClient.validateHubHTTPURL(hubURL)
        let uri = KotoEnrollURI(hubURL: hubURL, code: trimmedCode, role: .client)
        let credential = try await client.enroll(
            uri,
            deviceName: deviceName,
            deviceId: deviceId
        )
        return await completeHubEnrollment(credential)
    }

    private func completeHubEnrollment(_ credential: HubCredential) async -> HubCredential {
        invalidateRemoteSkills(clear: true)
        if router == nil {
            if hubCredential != nil && hubCredential != credential { clearHubOnlyStatePreservingLocal() }
            try? cache?.selectPairing(credential)
        }
        hubCredential = credential
        hubIncompatibleError = nil
        if router == nil { await attachmentClient.selectMobilePairing(credential) }
        await attachmentClient.setHubEndpoint(credential.attachmentEndpoint)
        if let hubRouter {
            startHubEventConsumerIfNeeded()
            await hubRouter.restart(initialEpochId: hubEpochId)
        } else {
            hubConnectionState = .disconnected
        }
        return credential
    }

    /// Unpairs this Client from Hub: disconnects Hub WSS, deletes Keychain credential,
    /// clears ALL Hub-only state (remote Machines, Mind Sessions, Mind Settings, Task Kanban)
    /// from both memory and GRDB cache, while leaving the local Machine 100% untouched.
    public func unpairHub() async {
        hubEventsTask?.cancel()
        hubEventsTask = nil
        if let hubRouter {
            await hubRouter.stop(preserveTerminalError: false)
        }
        try? enrollmentClient?.unpair()
        try? credentialStore?.clearCredential()

        invalidateRemoteSkills(clear: true)
        hubCredential = nil
        hubConnectionState = .unconfigured
        hubIncompatibleError = nil
        hubEpochId = nil
        lastHubSeq = 0
        hubState = nil
        approvalWatermarksByKey.removeAll()
        phase1MachineOnlineByMachineId.removeAll()
        globalPanic = nil
        let localId = effectiveLocalMachineId
        for machineId in Array(machinePanicsById.keys) where machineId != localId {
            machinePanicsById.removeValue(forKey: machineId)
        }
        if router == nil { await attachmentClient.clearMobileFiles() }
        await attachmentClient.setHubEndpoint(nil)

        clearHubOnlyStatePreservingLocal()
    }

    /// Issues a one-time `machine` enroll code over authenticated Hub RPC (paired Client only).
    @discardableResult
    public func issueMachineEnrollCode(
        label: String? = nil,
        ttlSeconds: Int? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoHubEnrollIssueMachineResult {
        let hub = try requireConnectedHubRouter()
        return try await hub.issueMachineEnrollCode(
            KotoHubEnrollIssueMachineParams(
                role: .machine,
                label: label,
                ttlSeconds: ttlSeconds
            ),
            clientActionId: clientActionId
        )
    }

    /// One-click local Machine enrollment with the currently paired Hub over local loopback RPC (no terminal needed).
    @discardableResult
    public func enrollLocalMachineWithActiveHub(
        deviceName: String? = nil,
        force: Bool = true
    ) async throws -> KotoMachineEnrollResult {
        let issued = try await issueMachineEnrollCode(label: deviceName)
        let localRouter = try requireWritableRouter()
        return try await localRouter.enrollLocalMachine(
            KotoMachineEnrollParams(
                enrollUri: issued.enrollUri,
                deviceName: deviceName,
                force: force
            )
        )
    }

    /// Requests the local `koto-machine` daemon to perform a graceful drain (up to 60s) and exit.
    @discardableResult
    public func requestLocalMachineShutdown(
        reason: String = "client_managed_stop",
        drainTimeoutMs: Int? = nil
    ) async throws -> KotoMachineShutdownResult {
        let localRouter = try requireWritableRouter()
        return try await localRouter.requestLocalMachineShutdown(
            KotoMachineShutdownParams(
                reason: reason,
                drainTimeoutMs: drainTimeoutMs
            )
        )
    }

    // MARK: - Hub Cross-Machine Read-Only & Deep-Read RPCs

    public func searchHubContext(
        query: String,
        machineId: String? = nil,
        projectId: String? = nil,
        repoIdentity: String? = nil,
        sessionId: String? = nil,
        status: KotoCodingSessionStatus? = nil,
        scope: KotoHubSearchScope? = nil,
        limit: Int? = nil,
        offset: Int? = nil
    ) async throws -> KotoHubSearchResult {
        let hub = try requireConnectedHubRouter()
        return try await hub.searchContext(
            KotoHubSearchParams(
                query: query,
                machineId: machineId,
                projectId: projectId,
                repoIdentity: repoIdentity,
                sessionId: sessionId,
                status: status,
                scope: scope,
                limit: limit,
                offset: offset
            )
        )
    }

    public func fetchRemoteSessionTranscript(
        sessionId: String,
        machineId: String? = nil,
        afterSeq: Int? = nil,
        beforeSeq: Int? = nil,
        limit: Int? = nil,
        offset: Int? = nil
    ) async throws -> KotoHubSessionTranscriptResult {
        let hub = try requireConnectedHubRouter()
        return try await hub.fetchSessionTranscript(
            KotoHubSessionTranscriptParams(
                sessionId: sessionId,
                machineId: machineId ?? sessionsById[sessionId]?.machineId,
                afterSeq: afterSeq,
                beforeSeq: beforeSeq,
                limit: limit,
                offset: offset
            )
        )
    }

    public func fetchRemoteSessionDiffSummary(
        sessionId: String,
        machineId: String? = nil
    ) async throws -> KotoHubSessionDiffSummaryResult {
        let hub = try requireConnectedHubRouter()
        let request = UUID()
        indexedDiffRequests[sessionId] = request
        let result = try await hub.fetchSessionDiffSummary(
            KotoHubSessionDiffSummaryParams(
                sessionId: sessionId,
                machineId: machineId ?? sessionsById[sessionId]?.machineId
            )
        )
        guard indexedDiffRequests[sessionId] == request else { throw CancellationError() }
        if let summary = result.summary {
            remoteIndexedDiffSummariesBySessionId[sessionId] = summary
        }
        return result
    }

    /// Lightweight bounded background hydration of indexed diff summaries and recent session details
    /// for unopened active remote Coding Sessions so list views (such as the iOS `会话` tab) show
    /// real Diff `+add / -del` stats and latest summary text without hammering offline Machines.
    ///
    /// - Hub-indexed `hub.session.diff_summary` is queried directly from Hub SQLite (never proxied
    ///   to target Machines), so both online and offline sessions receive indexed diff stats safely.
    /// - Recent details use `session.snapshot` ONLY when the target Machine is explicitly `.online`;
    ///   offline or unknown Machines are NEVER proxied and instead read Hub's indexed transcript.
    public func hydrateActiveSessionOverviews(
        sessionIds explicitSessionIds: [String]? = nil,
        maxSessions: Int = 12,
        force: Bool = false
    ) async {
        guard hubConnectionState.isConnected, let hubRouter, maxSessions > 0 else { return }
        await syncLocalMachineIdFromDualRouter()
        let localId = effectiveLocalMachineId

        let candidates: [KotoCodingSession]
        if let explicitSessionIds {
            var seen = Set<String>()
            var resolved: [KotoCodingSession] = []
            for sessionId in explicitSessionIds {
                guard seen.insert(sessionId).inserted,
                      let session = sessionsById[sessionId],
                      session.machineId != localId else {
                    continue
                }
                resolved.append(session)
                if resolved.count >= maxSessions {
                    break
                }
            }
            candidates = resolved
        } else {
            let activeRemote = sessionsById.values.filter { session in
                guard session.machineId != localId else { return false }
                return session.status != .settled && session.status != .archived
            }
            candidates = Array(
                activeRemote
                    .sorted { lhs, rhs in
                        let lhsPriority = Self.overviewHydrationPriority(for: lhs)
                        let rhsPriority = Self.overviewHydrationPriority(for: rhs)
                        if lhsPriority != rhsPriority {
                            return lhsPriority < rhsPriority
                        }
                        if lhs.lastActivityAt != rhs.lastActivityAt {
                            return lhs.lastActivityAt > rhs.lastActivityAt
                        }
                        return lhs.sessionId < rhs.sessionId
                    }
                    .prefix(maxSessions)
            )
        }

        for session in candidates {
            guard !Task.isCancelled, hubConnectionState.isConnected else { break }
            let sessionId = session.sessionId
            guard !overviewHydrationInFlightSessionIds.contains(sessionId) else { continue }

            let existingDetail = sessionDetailsById[sessionId]
            let alreadyHydratedAtSeq = !force
                && hydratedOverviewSeqBySessionId[sessionId] == session.sessionSeq
                && (existingDetail == nil || existingDetail?.isStale == false)
            if alreadyHydratedAtSeq {
                continue
            }

            overviewHydrationInFlightSessionIds.insert(sessionId)
            defer { overviewHydrationInFlightSessionIds.remove(sessionId) }

            let needsDetail = force
                || existingDetail == nil
                || existingDetail?.isStale == true
                || session.sessionSeq > (existingDetail?.lastSessionSeq ?? 0)
            let isTargetOnline = machinesById[session.machineId]?.status == .online

            if needsDetail {
                if isTargetOnline {
                    if let snapshot: KotoSessionSnapshot = try? await hubRouter.proxyMachineRequest(
                        machineId: session.machineId,
                        method: "session.snapshot",
                        params: KotoSessionSnapshotParams(sessionId: sessionId)
                    ) {
                        guard !Task.isCancelled, snapshot.session.sessionId == sessionId,
                              snapshot.session.machineId == session.machineId,
                              sessionsById[sessionId]?.machineId == session.machineId else { continue }
                        applySessionSnapshot(snapshot, history: [])
                    } else if let transcriptResult = try? await hubRouter.fetchSessionTranscript(
                        KotoHubSessionTranscriptParams(sessionId: sessionId, machineId: session.machineId, limit: 20)
                    ) {
                        applyRemoteIndexedTranscript(transcriptResult)
                    }
                } else {
                    if let transcriptResult = try? await hubRouter.fetchSessionTranscript(
                        KotoHubSessionTranscriptParams(sessionId: sessionId, machineId: session.machineId, limit: 20)
                    ) {
                        applyRemoteIndexedTranscript(transcriptResult)
                    }
                }
            }

            guard !Task.isCancelled, hubConnectionState.isConnected else { break }

            // Query Hub's local SQLite diff summary index (zero Machine proxy load)
            if let diffResult = try? await hubRouter.fetchSessionDiffSummary(
                KotoHubSessionDiffSummaryParams(sessionId: sessionId, machineId: session.machineId)
            ), let summary = diffResult.summary {
                remoteIndexedDiffSummariesBySessionId[sessionId] = summary
            }

            hydratedOverviewSeqBySessionId[sessionId] = sessionsById[sessionId]?.sessionSeq ?? session.sessionSeq
        }
    }

    private static func overviewHydrationPriority(for session: KotoCodingSession) -> Int {
        if session.pendingRuntimeRequestCount > 0 || session.status == .awaitingApproval {
            return 0
        }
        if session.status == .running {
            return 1
        }
        if session.status == .failed || session.status == .interrupted {
            return 2
        }
        return 3
    }

    // MARK: - Cross-Machine Handoff Preview & Execute

    public func previewCrossMachineHandoff(
        sourceSessionId: String,
        sourceMachineId: String? = nil
    ) async throws -> KotoHubSessionHandoffPreviewResult {
        let hub = try requireConnectedHubRouter()
        return try await hub.previewCrossMachineHandoff(
            KotoHubSessionHandoffPreviewParams(
                sourceSessionId: sourceSessionId,
                sourceMachineId: sourceMachineId ?? sessionsById[sourceSessionId]?.machineId
            )
        )
    }

    @discardableResult
    public func executeCrossMachineHandoff(
        sourceSessionId: String,
        sourceMachineId: String? = nil,
        targetMachineId: String,
        targetProjectId: String,
        targetHarnessId: KotoHarnessId,
        title: String? = nil,
        runtimeMode: KotoRuntimeMode? = nil,
        interactionMode: KotoInteractionMode? = nil,
        model: String? = nil,
        thinkingLevel: String? = nil,
        origin: KotoSessionOrigin? = nil,
        worktreeId: String? = nil,
        createWorktree: KotoSessionCreateWorktreeSpec? = nil,
        useMainWorkspace: Bool? = nil,
        note: String? = nil,
        autoStartTurn: Bool? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoHubSessionHandoffResult {
        let hub = try requireConnectedHubRouter()
        let result = try await hub.executeCrossMachineHandoff(
            KotoHubSessionHandoffParams(
                sourceSessionId: sourceSessionId,
                sourceMachineId: sourceMachineId ?? sessionsById[sourceSessionId]?.machineId,
                targetMachineId: targetMachineId,
                targetProjectId: targetProjectId,
                targetHarnessId: targetHarnessId,
                title: title,
                runtimeMode: runtimeMode,
                interactionMode: interactionMode,
                model: model,
                thinkingLevel: thinkingLevel,
                origin: origin,
                worktreeId: worktreeId,
                createWorktree: createWorktree,
                useMainWorkspace: useMainWorkspace,
                note: note,
                autoStartTurn: autoStartTurn
            ),
            clientActionId: clientActionId
        )
        sessionsById[result.session.sessionId] = result.session
        try? cache?.upsertSession(result.session)
        return result
    }

    public func readProjectFile(
        projectId: String,
        path: String,
        sessionId: String? = nil,
        startLine: Int? = nil,
        endLine: Int? = nil,
        maxBytes: Int? = nil
    ) async throws -> KotoProjectFileReadResult {
        try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "project.file.read",
            params: KotoProjectFileReadParams(
                projectId: projectId,
                path: path,
                sessionId: sessionId,
                startLine: startLine,
                endLine: endLine,
                maxBytes: maxBytes
            )
        )
    }

    public func fetchProjectGitStatus(
        projectId: String,
        sessionId: String? = nil
    ) async throws -> KotoProjectGitStatusResult {
        try await sendRoutedMachineRequest(
            targetMachineId: projectsById[projectId]?.machineId,
            method: "project.git.status",
            params: KotoProjectGitStatusParams(
                projectId: projectId,
                sessionId: sessionId
            )
        )
    }

    // MARK: - Emergency Kill Switch (Global & Machine Panic Stop)

    @discardableResult
    public func triggerPanicStop(
        scope: KotoPanicScope? = nil,
        machineId: String? = nil,
        reason: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoPanicTriggerResult {
        await syncLocalMachineIdFromDualRouter()
        let localId = effectiveLocalMachineId
        let resolvedScope = scope ?? (machineId != nil ? .machine : .global)

        // ADR-0001 Invariant #1: local Machine mutations MUST route over local loopback, never Hub!
        if resolvedScope == .machine,
           let targetId = machineId,
           localId != nil && targetId == localId {
            let localRouter = try requireWritableRouter()
            let result = try await localRouter.triggerPanicStop(
                KotoPanicTriggerParams(
                    scope: .machine,
                    machineId: targetId,
                    reason: reason,
                    source: .machineRpc
                ),
                clientActionId: clientActionId
            )
            machinePanicsById[targetId] = result.panic
            if let updatedMachine = result.machine {
                machine = updatedMachine
                machinesById[updatedMachine.machineId] = updatedMachine
                observeLocalMachineId(updatedMachine.machineId)
            }
            return result
        }

        let hub = try requireConnectedHubRouter()
        let result = try await hub.triggerPanicStop(
            KotoPanicTriggerParams(scope: scope, machineId: machineId, reason: reason),
            clientActionId: clientActionId
        )
        if result.panic.scope == .global {
            applyGlobalPanicState(result.panic)
        } else if let targetId = result.panic.machineId, targetId != localId {
            machinePanicsById[targetId] = result.panic
        }
        if let updatedMachine = result.machine, updatedMachine.machineId != localId {
            machinesById[updatedMachine.machineId] = updatedMachine
            try? cache?.upsertMachine(updatedMachine, isLocal: false)
        }
        markProposalsCancelledLocally(
            result.cancelledProposalIds,
            reason: result.panic.reason,
            timestamp: result.panic.triggeredAt ?? ISO8601DateFormatter().string(from: Date())
        )
        return result
    }

    public func fetchPanicStatus(
        machineId: String? = nil
    ) async throws -> KotoPanicStatusResult {
        await syncLocalMachineIdFromDualRouter()
        let localId = effectiveLocalMachineId

        // ADR-0001 Invariant #1: local Machine status queries MUST route over local loopback, never Hub!
        if let targetId = machineId, localId != nil && targetId == localId {
            let localRouter = try requireWritableRouter()
            let result = try await localRouter.fetchPanicStatus(
                KotoPanicStatusParams(machineId: targetId)
            )
            if let lock = result.machines.first(where: { ($0.machineId ?? targetId) == targetId }) ?? result.machines.first {
                if lock.active {
                    machinePanicsById[targetId] = lock
                } else {
                    machinePanicsById.removeValue(forKey: targetId)
                    clearMachinePanicLockedFlagIfPresent(targetId)
                }
            }
            return result
        }

        let hub = try requireConnectedHubRouter()
        let result = try await hub.fetchPanicStatus(KotoPanicStatusParams(machineId: machineId))
        applyGlobalPanicState(result.global)
        if machineId == nil {
            let activeRemoteIds = Set(
                result.machines.compactMap { lock -> String? in
                    guard lock.active, let id = lock.machineId, id != localId else { return nil }
                    return id
                }
            )
            for existingId in Array(machinePanicsById.keys) where existingId != localId && !activeRemoteIds.contains(existingId) {
                machinePanicsById.removeValue(forKey: existingId)
                clearMachinePanicLockedFlagIfPresent(existingId)
            }
        }
        for lock in result.machines {
            guard let targetId = lock.machineId, targetId != localId else { continue }
            if lock.active {
                machinePanicsById[targetId] = lock
            } else {
                machinePanicsById.removeValue(forKey: targetId)
                clearMachinePanicLockedFlagIfPresent(targetId)
            }
        }
        return result
    }

    @discardableResult
    public func clearPanicStop(
        scope: KotoPanicScope? = nil,
        machineId: String? = nil,
        reason: String? = nil,
        clientActionId: String = UUID().uuidString
    ) async throws -> KotoPanicClearResult {
        await syncLocalMachineIdFromDualRouter()
        let localId = effectiveLocalMachineId
        let resolvedScope = scope ?? (machineId != nil ? .machine : .global)

        // ADR-0001 Invariant #1: local Machine mutations MUST route over local loopback, never Hub!
        if resolvedScope == .machine,
           let targetId = machineId,
           localId != nil && targetId == localId {
            let localRouter = try requireWritableRouter()
            let result = try await localRouter.clearPanicStop(
                KotoPanicClearParams(
                    scope: .machine,
                    machineId: targetId,
                    reason: reason,
                    source: .machineRpc
                ),
                clientActionId: clientActionId
            )
            machinePanicsById.removeValue(forKey: targetId)
            if let updatedMachine = result.machine {
                machine = updatedMachine
                machinesById[updatedMachine.machineId] = updatedMachine
                observeLocalMachineId(updatedMachine.machineId)
            } else {
                clearMachinePanicLockedFlagIfPresent(targetId)
            }
            return result
        }

        let hub = try requireConnectedHubRouter()
        let result = try await hub.clearPanicStop(
            KotoPanicClearParams(scope: scope, machineId: machineId, reason: reason),
            clientActionId: clientActionId
        )
        applyHubPanicCleared(
            panic: result.panic,
            machineResults: result.machineResults,
            updatedMachine: result.machine,
            localId: localId
        )
        return result
    }

    private func applyHubPanicCleared(
        panic: KotoPanicLockState,
        machineResults: [KotoPanicMachineInterruptionSummary]?,
        updatedMachine: KotoMachineState?,
        localId: String?
    ) {
        if panic.scope == .global {
            applyGlobalPanicState(panic)
            for summary in machineResults ?? [] where summary.machineId != localId && !summary.locked {
                machinePanicsById.removeValue(forKey: summary.machineId)
                clearMachinePanicLockedFlagIfPresent(summary.machineId)
            }
        } else if let targetId = panic.machineId, targetId != localId {
            if !panic.active {
                machinePanicsById.removeValue(forKey: targetId)
            }
            let targetSummary = machineResults?.first { $0.machineId == targetId }
            let remainsLocked = (targetSummary?.locked == true)
                || isGlobalPanicActive
                || (updatedMachine?.panicLocked == true)
            if !remainsLocked {
                clearMachinePanicLockedFlagIfPresent(targetId)
            }
        }
        if let updatedMachine, updatedMachine.machineId != localId {
            machinesById[updatedMachine.machineId] = updatedMachine
            try? cache?.upsertMachine(updatedMachine, isLocal: false)
        }
    }

    // MARK: - Hub Deterministic Reducers (Strictly Isolated from Local Loopback!)

    /// Applies a Hub directory snapshot (`hub.directory.snapshot` or `resync_required`).
    ///
    /// Architectural invariants (ADR-0001 / ADR-0008):
    /// - NEVER modifies `epochId`, `lastMachineSeq`, `machine`, or any entity owned by `localMachineId`.
    /// - When `markRemoteSessionDetailsStale == true`, marks ONLY remote Coding Session details
    ///   and Mind Session details stale; local Coding Session streams remain completely undisturbed.
    public func applyHubDirectorySnapshot(
        _ snapshot: KotoHubDirectorySnapshot,
        markRemoteSessionDetailsStale: Bool
    ) {
        let localId = effectiveLocalMachineId

        // A refresh may finish after newer directory events on the live socket.
        guard hubEpochId != snapshot.epochId || snapshot.hubSeq >= lastHubSeq else { return }
        let previousMachines = hubEpochId == snapshot.epochId ? machinesById : [:]
        if let currentEpoch = hubEpochId, currentEpoch != snapshot.epochId {
            approvalWatermarksByKey.removeAll()
        }
        hubEpochId = snapshot.epochId
        lastHubSeq = snapshot.hubSeq
        hubState = snapshot.hub
        if let snapshotGlobalPanic = snapshot.globalPanic {
            applyGlobalPanicState(snapshotGlobalPanic)
        } else if snapshot.hub.panicActive == true {
            globalPanic = KotoPanicLockState(
                active: true,
                scope: .global,
                reason: snapshot.hub.panicReason,
                triggeredAt: snapshot.hub.panicTriggeredAt
            )
        } else {
            globalPanic = nil
        }
        for machineId in Array(machinePanicsById.keys) where machineId != localId {
            machinePanicsById.removeValue(forKey: machineId)
        }
        for panicLock in snapshot.machinePanics ?? [] {
            if let machineId = panicLock.machineId, machineId != localId, panicLock.active {
                machinePanicsById[machineId] = panicLock
            }
        }
        reconcileSnapshotPendingDispatchProposals(
            snapshot.pendingDispatchProposals,
            pruneNonPending: markRemoteSessionDetailsStale,
            snapshotEpochId: snapshot.epochId
        )

        // Authoritative Hub directory snapshot supersedes Phase-1 1-RTT machine availability overrides
        phase1MachineOnlineByMachineId.removeAll()

        // Offline machines remain in an authoritative snapshot. Only absence removes access.
        if router == nil, localId == nil {
            let allowed = Set(snapshot.machines.map(\.machineId))
            let removed = Set(machinesById.keys).subtracting(allowed)
            if !removed.isEmpty {
                for session in sessionsById.values where removed.contains(session.machineId) {
                    remoteIndexedDiffSummariesBySessionId[session.sessionId] = nil
                    removeSessionLocally(sessionId: session.sessionId)
                }
                for id in removed {
                    harnessCatalogsByMachineId[id] = nil
                    try? cache?.pruneSessionDetails(keeping: [], forMachineId: id)
                }
                if let draft = newCodingDraft, let machine = draft.target?.machine, removed.contains(machine) {
                    draft.reset()
                }
                outbox.removeAll { !$0.mind && removed.contains($0.target) }
                try? cache?.saveOutbox(outbox)
                diffPatchCache = DiffPatchCache()
                Task { await attachmentClient.clearMobileFiles() }
            }
        }

        // Replace ONLY remote (non-local) machines
        for machineId in Array(machinesById.keys) where machineId != localId {
            machinesById.removeValue(forKey: machineId)
        }
        let remoteMachines = snapshot.machines.filter { $0.machineId != localId }
        for remoteMachine in remoteMachines {
            machinesById[remoteMachine.machineId] = remoteMachine
        }

        // Replace ONLY remote (non-local) projects
        for (projectId, project) in projectsById where project.machineId != localId {
            projectsById.removeValue(forKey: projectId)
        }
        let remoteProjects = snapshot.projects.filter { $0.machineId != localId }
        for project in remoteProjects {
            projectsById[project.projectId] = project
        }

        // Replace ONLY remote (non-local) sessions
        // The directory and an open session travel independently. Even a newer
        // Hub sequence can describe an older turn than the visible Machine detail.
        let incomingRemoteSessions = (snapshot.sessions ?? []).compactMap { session -> KotoCodingSession? in
            guard session.machineId != localId else { return nil }
            if let oldMachine = previousMachines[session.machineId],
               oldMachine.epochId == machinesById[session.machineId]?.epochId,
               let current = sessionsById[session.sessionId], current.machineId == session.machineId,
               current.sessionSeq > session.sessionSeq {
                return current
            }
            return session
        }
        var nextSessions = sessionsById.filter { $0.value.machineId == localId }
        for session in incomingRemoteSessions {
            nextSessions[session.sessionId] = session
        }
        if sessionsById != nextSessions { sessionsById = nextSessions }

        if markRemoteSessionDetailsStale {
            let validRemoteSessionIds = Set(incomingRemoteSessions.map(\.sessionId))
            let localSessionIds = Set(
                sessionsById.values
                    .filter { localId != nil && $0.machineId == localId }
                    .map(\.sessionId)
            )
            for sessionId in Array(sessionDetailsById.keys) {
                if localSessionIds.contains(sessionId) {
                    // NEVER touch local Coding Session detail on Hub resync!
                    continue
                }
                if !validRemoteSessionIds.contains(sessionId) {
                    sessionDetailsById.removeValue(forKey: sessionId)
                }
            }
            try? cache?.pruneRemoteSessionDetails(
                keeping: validRemoteSessionIds,
                excludingLocalMachineId: localId
            )
            self.markRemoteSessionDetailsStale(excludingLocalMachineId: localId)
            for sessionId in Array(hydratedOverviewSeqBySessionId.keys) where !localSessionIds.contains(sessionId) {
                hydratedOverviewSeqBySessionId.removeValue(forKey: sessionId)
            }
            markAllMindSessionDetailsStaleLocally()
        }

        try? cache?.saveHubDirectoryState(
            hubEpochId: snapshot.epochId,
            lastHubSeq: snapshot.hubSeq,
            hubState: snapshot.hub,
            machines: remoteMachines,
            projects: remoteProjects,
            sessions: incomingRemoteSessions,
            excludingLocalMachineId: localId,
            replaceRemote: true
        )
    }

    /// Reduces a single Hub global `events` channel frame (`hubSeq`).
    ///
    /// Strictly maintains independent `hubEpochId` and `lastHubSeq` without affecting local `epochId`/`lastMachineSeq`.
    public func applyHubEvent(_ frame: KotoEventFrame) {
        ephemeralBatcher?.flushNow()

        let eventType = decodeEnum(KotoHubEventType.self, rawValue: frame.event)

        if eventType == .syncResyncRequired {
            if let payload = try? KotoJSONCodec.decode(KotoHubResyncRequiredPayload.self, from: frame.payload) {
                applyHubDirectorySnapshot(payload.snapshot, markRemoteSessionDetailsStale: true)
                lastNotice = .resyncedHubDirectory(reason: payload.reason)
                refreshHubMindAndKanbanSnapshotsIfConnected()
            }
            return
        }

        // Hub epoch rotation -> refresh ONLY remote Machines, Mind, and Task Kanban (NEVER local!)
        if let currentHubEpoch = hubEpochId, currentHubEpoch != frame.epochId {
            markRemoteSessionDetailsStale(excludingLocalMachineId: effectiveLocalMachineId)
            markAllMindSessionDetailsStaleLocally()
            triggerHubResyncIfConnected()
            return
        }

        // Deduplicate within same Hub epoch
        if hubEpochId == frame.epochId && frame.seq <= lastHubSeq {
            return
        }

        hubEpochId = frame.epochId
        lastHubSeq = frame.seq

        let localId = effectiveLocalMachineId

        switch eventType {
        case .hubStatusChanged:
            if let payload = try? KotoJSONCodec.decode(KotoHubStatusChangedPayload.self, from: frame.payload) {
                hubState = payload.hub
                if payload.hub.panicActive == true {
                    if globalPanic?.active != true {
                        globalPanic = KotoPanicLockState(
                            active: true,
                            scope: .global,
                            reason: payload.hub.panicReason,
                            triggeredAt: payload.hub.panicTriggeredAt
                        )
                    }
                } else if globalPanic?.active == true {
                    globalPanic = KotoPanicLockState(active: false, scope: .global)
                }
            }

        case .machineConnected, .machineDisconnected, .machineStatusChanged:
            if let payload = try? KotoJSONCodec.decode(KotoMachineStatusChangedPayload.self, from: frame.payload) {
                if payload.machine.machineId != localId {
                    phase1MachineOnlineByMachineId.removeValue(forKey: payload.machine.machineId)
                    let previousStatus = machinesById[payload.machine.machineId]?.status
                    machinesById[payload.machine.machineId] = payload.machine
                    try? cache?.upsertMachine(payload.machine, isLocal: false)
                    if payload.machine.status == .online && previousStatus != .online {
                        invalidateRemoteSkills(machineID: payload.machine.machineId, clear: false)
                        for sessionId in activeSubscribedSessionIds {
                            if sessionsById[sessionId]?.machineId == payload.machine.machineId {
                                scheduleRemoteSessionRefresh(
                                    sessionId: sessionId,
                                    machineId: payload.machine.machineId,
                                    immediate: false
                                )
                            }
                        }
                    }
                }
            }

        case .projectRegistered:
            if let payload = try? KotoJSONCodec.decode(KotoProjectRegisteredPayload.self, from: frame.payload),
               payload.project.machineId != localId {
                projectsById[payload.project.projectId] = payload.project
                try? cache?.upsertProject(payload.project)
            }

        case .projectUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoProjectUpdatedPayload.self, from: frame.payload),
               payload.project.machineId != localId {
                projectsById[payload.project.projectId] = payload.project
                try? cache?.upsertProject(payload.project)
            }

        case .projectRemoved:
            if let payload = try? KotoJSONCodec.decode(KotoProjectRemovedPayload.self, from: frame.payload) {
                if let existing = projectsById[payload.projectId], existing.machineId == localId {
                    break
                }
                projectsById.removeValue(forKey: payload.projectId)
                try? cache?.deleteProject(projectId: payload.projectId)
            }

        case .readUpdated:
            if let progress = try? KotoJSONCodec.decode(SessionReadProgress.self, from: frame.payload) {
                mergeReadProgress(progress, fromEvent: true)
            }
        case .sessionCreated:
            if let payload = try? KotoJSONCodec.decode(KotoSessionCreatedPayload.self, from: frame.payload),
               payload.session.machineId != localId {
                sessionsById[payload.session.sessionId] = payload.session
                try? cache?.upsertSession(payload.session)
                if activeSubscribedSessionIds.contains(payload.session.sessionId)
                    || payload.session.pendingRuntimeRequestCount > 0 {
                    scheduleRemoteSessionRefresh(
                        sessionId: payload.session.sessionId,
                        machineId: payload.session.machineId,
                        immediate: false
                    )
                }
            }

        case .sessionUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoSessionUpdatedPayload.self, from: frame.payload),
               payload.session.machineId != localId {
                let previousSession = sessionsById[payload.session.sessionId]
                let previousPendingCount = previousSession?.pendingRuntimeRequestCount ?? 0
                if previousSession?.sessionSeq != payload.session.sessionSeq {
                    hydratedOverviewSeqBySessionId.removeValue(forKey: payload.session.sessionId)
                }
                sessionsById[payload.session.sessionId] = payload.session
                try? cache?.upsertSession(payload.session)
                if let detail = sessionDetailsById[payload.session.sessionId],
                   detail.isSubscribed, !detail.isStale, detail.lastSessionSeq >= payload.session.sessionSeq,
                   detail.activeDraft?.hasChunkGap != true,
                   previousSession?.status == payload.session.status,
                   previousPendingCount == payload.session.pendingRuntimeRequestCount {
                    break
                }
                if activeSubscribedSessionIds.contains(payload.session.sessionId)
                    || payload.session.pendingRuntimeRequestCount > 0
                    || (previousPendingCount > 0 && payload.session.pendingRuntimeRequestCount == 0) {
                    scheduleRemoteSessionRefresh(
                        sessionId: payload.session.sessionId,
                        machineId: payload.session.machineId,
                        immediate: previousSession?.status == .running && payload.session.status != .running
                    )
                }
            }

        case .sessionDeleted:
            if let payload = try? KotoJSONCodec.decode(KotoSessionDeletedPayload.self, from: frame.payload) {
                if let existing = sessionsById[payload.sessionId], existing.machineId == localId {
                    break
                }
                removeSessionLocally(sessionId: payload.sessionId)
            }

        case .mindSessionCreated,
             .mindApprovalUpdated, .mindMessageAssistant, .mindMessageUser,
             .mindSessionUpdated,
             .mindSessionDeleted,
             .mindSessionPinsUpdated,
             .mindTurnStarted,
             .mindTurnCompleted,
             .mindTurnUnknown,
             .mindTurnResolvedUnknown,
             .mindSettingsUpdated:
            reduceMindHubEvent(eventType, frame: frame)

        case .kanbanTaskCreated,
             .kanbanTaskUpdated,
             .kanbanTaskDeleted,
             .kanbanTaskCommented,
             .kanbanTaskUnblocked,
             .kanbanBoardSynced:
            reduceKanbanHubEvent(eventType, frame: frame)

        case .machinePolicyUpdated, .dispatchPolicyUpdated:
            if let payload = try? KotoJSONCodec.decode(KotoDispatchPolicyUpdatedPayload.self, from: frame.payload) {
                if let updatedMachine = payload.machine, updatedMachine.machineId != localId {
                    machinesById[updatedMachine.machineId] = updatedMachine
                    try? cache?.upsertMachine(updatedMachine, isLocal: false)
                }
                if let updatedProject = payload.project, updatedProject.machineId != localId {
                    projectsById[updatedProject.projectId] = updatedProject
                    try? cache?.upsertProject(updatedProject)
                }
            } else if let payload = try? KotoJSONCodec.decode(KotoMachineStatusChangedPayload.self, from: frame.payload),
                      payload.machine.machineId != localId {
                machinesById[payload.machine.machineId] = payload.machine
                try? cache?.upsertMachine(payload.machine, isLocal: false)
            }

        case .dispatchProposalCreated,
             .dispatchProposalResolved,
             .dispatchProposalExpired:
            reduceDispatchProposalHubEvent(eventType, frame: frame)

        case .panicTriggered:
            if let payload = try? KotoJSONCodec.decode(KotoPanicTriggeredPayload.self, from: frame.payload) {
                if payload.panic.scope == .global {
                    applyGlobalPanicState(payload.panic)
                } else if let machineId = payload.panic.machineId, machineId != localId {
                    machinePanicsById[machineId] = payload.panic
                }
                if let updatedMachine = payload.machine, updatedMachine.machineId != localId {
                    machinesById[updatedMachine.machineId] = updatedMachine
                    try? cache?.upsertMachine(updatedMachine, isLocal: false)
                }
                markProposalsCancelledLocally(
                    payload.cancelledProposalIds,
                    reason: payload.panic.reason,
                    timestamp: payload.timestamp
                )
            }

        case .panicCleared:
            if let payload = try? KotoJSONCodec.decode(KotoPanicClearedPayload.self, from: frame.payload) {
                applyHubPanicCleared(
                    panic: payload.panic,
                    machineResults: payload.machineResults,
                    updatedMachine: payload.machine,
                    localId: localId
                )
            }

        case .deviceEnrolled, .deviceRevoked, .syncResyncRequired:
            break

        case .unknown:
            if case .string(let sessionId) = frame.payload["sessionId"],
               activeSubscribedSessionIds.contains(sessionId),
               let session = sessionsById[sessionId],
               session.machineId != localId {
                scheduleRemoteSessionRefresh(
                    sessionId: sessionId,
                    machineId: session.machineId,
                    immediate: false
                )
            }
        }

        try? cache?.updateHubSyncMetadata(
            hubEpochId: hubEpochId,
            lastHubSeq: lastHubSeq,
            hubState: hubState
        )
    }

    // MARK: - Mobile Connection Helpers

    /// Returns the number of currently in-flight Hub RPC / subscribe requests.
    public func hubInFlightRequestCount() async -> Int {
        guard let hubRouter else { return 0 }
        return await hubRouter.inFlightRequestCount
    }

    /// Immediately (re-)connects the Hub WebSocket, bypassing any sleeping reconnect backoff timer
    /// (e.g. upon foreground return or `NWPathMonitor` network interface switch).
    /// Does NOT override terminal `.incompatible` or `.unauthorized` states.
    public func reconnectHubImmediately() async {
        guard isHubConfigured, let hubRouter else { return }
        let currentState = await hubRouter.state
        if case .incompatible = currentState { return }
        if case .unauthorized = currentState { return }
        startHubEventConsumerIfNeeded()
        await hubRouter.restart(initialEpochId: hubEpochId)
    }

    // MARK: - Internal Hub Lifecycle & Remote Session Hydration

    internal func startHubIfConfigured() {
        guard let hubRouter else { return }
        startHubEventConsumerIfNeeded()
        let initialHubEpoch = hubEpochId
        Task { @MainActor [weak self] in
            guard self != nil else { return }
            await hubRouter.start(initialEpochId: initialHubEpoch)
        }
    }

    internal func startHubEventConsumerIfNeeded() {
        guard let hubRouter, hubEventsTask == nil else { return }
        hubEventsTask = Task { @MainActor [weak self] in
            let stream = await hubRouter.events()
            for await incoming in stream {
                guard let self, !Task.isCancelled else { break }
                await self.handleHubRouterIncoming(incoming)
            }
        }
    }

    private func acceptsRemoteFrame(_ subscriptionId: String?, sessionId: String) -> Bool {
        guard hubConnectionState.connectedInfo?.negotiatedCapabilities.contains("sessionResumeV2") == true else {
            return subscriptionId == nil
        }
        return subscriptionId != nil && remoteSubscriptionIds[sessionId] == subscriptionId
    }

    internal func handleHubRouterIncoming(_ incoming: HubRouterIncomingEvent) async {
        switch incoming {
        case .stateChanged(let newState):
            directoryReplay = nil
            switch newState {
            case .connected, .connecting, .reconnecting, .disconnected:
                isSyncingDirectory = isHubConfigured
            case .incompatible, .unauthorized, .unconfigured:
                isSyncingDirectory = false
            }
            hubConnectionState = newState
            switch newState {
            case .connected(let info):
                invalidateRemoteSkills(clear: false)
                hubIncompatibleError = nil
                await handleHubConnected(info)
            case .incompatible(let err):
                cancelAllRemoteSessionRefreshTasks()
                hubIncompatibleError = err
                lastNotice = .hubProtocolIncompatible(err)
                markAllMindSubscriptionsInactive()
            case .unauthorized(let err):
                clearHubOnlyStatePreservingLocal()
                if router == nil { await attachmentClient.clearMobileFiles() }
                hubEpochId = nil
                lastHubSeq = 0
                hubState = nil
                cancelAllRemoteSessionRefreshTasks()
                lastNotice = .hubUnauthorized(err)
                markAllMindSubscriptionsInactive()
            case .unconfigured, .disconnected, .reconnecting:
                cancelAllRemoteSessionRefreshTasks()
                markAllMindSubscriptionsInactive()
            case .connecting:
                break
            }

        case .event(let eventFrame):
            if eventFrame.channel == "events" {
                applyHubEvent(eventFrame)
                if var replay = directoryReplay {
                    replay.remaining = replay.remaining.map { $0 - 1 }
                    if replay.remaining == 0 || eventFrame.seq >= replay.through || eventFrame.epochId != hubEpochId {
                        directoryReplay = nil
                        finishDirectorySync()
                    } else {
                        directoryReplay = replay
                    }
                }
            } else if let id = Self.sessionId(fromChannel: eventFrame.channel),
                      activeSubscribedSessionIds.contains(id),
                      acceptsRemoteFrame(eventFrame.subscriptionId, sessionId: id),
                      let machine = sessionsById[id]?.machineId, !isLocalMachine(machine) {
                applySessionEvent(eventFrame)
                switch eventFrame.event {
                case "session.turn.completed", "session.turn.cancelled", "session.turn.failed", "session.turn.interrupted":
                    if sessionsById[id]?.status == .running {
                        scheduleRemoteSessionRefresh(sessionId: id, machineId: machine, immediate: true)
                    }
                default: break
                }
            }

        case .ephemeral(let ephemeralFrame):
            if !ephemeralFrame.event.hasPrefix("mind."),
               let id = Self.sessionId(fromChannel: ephemeralFrame.channel) {
                guard activeSubscribedSessionIds.contains(id),
                      acceptsRemoteFrame(ephemeralFrame.subscriptionId, sessionId: id),
                      let machine = sessionsById[id]?.machineId, !isLocalMachine(machine) else { return }
                if ephemeralFrame.event == "session.resync_required" {
                    remoteResumeTasks.removeValue(forKey: id)?.task.cancel()
                    resumingDetails[id] = nil
                    remoteSubscriptionIds[id] = nil
                    remoteStreamEpochs[id] = nil
                    sessionDetailsById[id]?.isSubscribed = false
                    scheduleRemoteSessionRefresh(sessionId: id, machineId: machine)
                    return
                }
                if ephemeralFrame.event == "session.caught_up" {
                    guard let pending = remoteResumeTasks[id],
                          ephemeralFrame.payload["subscriptionId"] == .string(pending.id) else { return }
                    ephemeralBatcher?.flushNow()
                    remoteResumeTasks[id] = nil
                    resumingDetails[id] = nil
                    guard let detail = sessionDetailsById[id], !detail.isStale,
                          detail.epochId == remoteStreamEpochs[id],
                          case .int(let throughSeq) = ephemeralFrame.payload["throughSeq"],
                          detail.lastSessionSeq >= throughSeq else {
                        remoteSubscriptionIds[id] = nil
                        remoteStreamEpochs[id] = nil
                        scheduleRemoteSessionRefresh(sessionId: id, machineId: machine)
                        return
                    }
                    sessionDetailsById[id]?.isSubscribed = true
                    return
                }
            }
            enqueueEphemeral(ephemeralFrame)
        }
    }

    private func finishDirectorySync() {
        guard onDirectorySyncChange != nil, let reads = readListTask else {
            isSyncingDirectory = false
            return
        }
        Task { @MainActor [weak self] in
            await reads.value
            guard let self, self.readListTask == reads, self.isHubConnected, self.directoryReplay == nil else { return }
            self.isSyncingDirectory = false
        }
    }

    internal func handleHubConnected(_ info: HubConnectedInfo) async {
        guard let hubRouter else { return }

        await syncLocalMachineIdFromDualRouter()

        if let existingEpoch = hubEpochId, existingEpoch != info.epochId {
            markRemoteSessionDetailsStale(excludingLocalMachineId: effectiveLocalMachineId)
            markAllMindSessionDetailsStaleLocally()
        }

        let excludes = await resolvedHubExcludeMachineIds()

        do {
            let outcome = try await hubRouter.subscribeEvents(
                afterSeq: lastHubSeq,
                epochId: hubEpochId,
                excludeMachineIds: excludes.isEmpty ? nil : excludes
            )

            switch outcome {
            case .subscribed(let ack):
                let epochChanged = hubEpochId != nil && hubEpochId != ack.epochId
                hubEpochId = ack.epochId
                if epochChanged {
                    lastHubSeq = ack.hubSeq
                    markRemoteSessionDetailsStale(excludingLocalMachineId: effectiveLocalMachineId)
                    markAllMindSessionDetailsStaleLocally()
                }
                if hubState == nil || epochChanged {
                    let snapshot = try await hubRouter.fetchHubDirectorySnapshot(
                        excludeMachineIds: excludes.isEmpty ? nil : excludes
                    )
                    applyHubDirectorySnapshot(snapshot, markRemoteSessionDetailsStale: epochChanged)
                } else {
                    if ack.mode == .upToDate {
                        lastHubSeq = max(lastHubSeq, ack.hubSeq)
                    }
                    try? cache?.updateHubSyncMetadata(
                        hubEpochId: hubEpochId,
                        lastHubSeq: lastHubSeq,
                        hubState: hubState
                    )
                }

            case .resyncRequired(let payload):
                applyHubDirectorySnapshot(payload.snapshot, markRemoteSessionDetailsStale: true)
                lastNotice = .resyncedHubDirectory(reason: payload.reason)
            }

            loadReadProgress(hubRouter)
            // Only the serial event consumer advances this count. Filtered
            // subscriptions can have zero events or end before the Hub cursor.
            if case .subscribed(let ack) = outcome, ack.mode == .incremental,
               ack.replayCount != 0, lastHubSeq < ack.hubSeq {
                directoryReplay = (ack.hubSeq, ack.replayCount)
            } else {
                finishDirectorySync()
            }
            for id in activeSubscribedSessionIds {
                if let machine = sessionsById[id]?.machineId, !isLocalMachine(machine) {
                    scheduleRemoteSessionRefresh(sessionId: id, machineId: machine, immediate: true)
                }
            }

            // Re-subscribe all open Mind sessions for live ephemeral streaming
            for mindSessionId in activeSubscribedMindSessionIds {
                try? await hubRouter.subscribeMindSession(sessionId: mindSessionId)
                try? await refreshMindQuestions(mindSessionId)
                if var detail = mindSessionDetailsById[mindSessionId] {
                    detail.isSubscribed = true
                    mindSessionDetailsById[mindSessionId] = detail
                }
            }

            // Refresh Mind Sessions & Task Kanban snapshots asynchronously on connect/resync
            refreshHubMindAndKanbanSnapshotsIfConnected()
        } catch {
            isSyncingDirectory = false
            // Connection dropped mid-sync; HubConnectionRouter reconnect loop will retry
        }
    }

    internal func triggerHubResyncIfConnected() {
        guard !hubResyncInFlight, hubConnectionState.isConnected, let hubRouter else { return }
        hubResyncInFlight = true
        Task { @MainActor [weak self] in
            defer { self?.hubResyncInFlight = false }
            guard let self else { return }
            let excludes = await self.resolvedHubExcludeMachineIds()
            if let snapshot = try? await hubRouter.fetchHubDirectorySnapshot(
                excludeMachineIds: excludes.isEmpty ? nil : excludes
            ) {
                self.applyHubDirectorySnapshot(snapshot, markRemoteSessionDetailsStale: true)
            }
            self.refreshHubMindAndKanbanSnapshotsIfConnected()
        }
    }

    internal func triggerHubResubscribeWithUpdatedExclusions() {
        guard hubConnectionState.isConnected, let hubRouter else { return }
        Task { @MainActor [weak self] in
            guard let self, self.hubConnectionState.isConnected else { return }
            let excludes = await self.resolvedHubExcludeMachineIds()
            guard let outcome = try? await hubRouter.subscribeEvents(
                afterSeq: self.lastHubSeq,
                epochId: self.hubEpochId,
                excludeMachineIds: excludes.isEmpty ? nil : excludes
            ) else {
                return
            }

            switch outcome {
            case .subscribed(let ack):
                let epochChanged = self.hubEpochId != nil && self.hubEpochId != ack.epochId
                self.hubEpochId = ack.epochId
                if epochChanged {
                    self.lastHubSeq = ack.hubSeq
                    self.markRemoteSessionDetailsStale(excludingLocalMachineId: self.effectiveLocalMachineId)
                    self.markAllMindSessionDetailsStaleLocally()
                    if let snapshot = try? await hubRouter.fetchHubDirectorySnapshot(
                        excludeMachineIds: excludes.isEmpty ? nil : excludes
                    ) {
                        self.applyHubDirectorySnapshot(snapshot, markRemoteSessionDetailsStale: true)
                    }
                    self.refreshHubMindAndKanbanSnapshotsIfConnected()
                } else {
                    if ack.mode == .upToDate {
                        self.lastHubSeq = max(self.lastHubSeq, ack.hubSeq)
                    }
                    try? self.cache?.updateHubSyncMetadata(
                        hubEpochId: self.hubEpochId,
                        lastHubSeq: self.lastHubSeq,
                        hubState: self.hubState
                    )
                }

            case .resyncRequired(let payload):
                self.applyHubDirectorySnapshot(payload.snapshot, markRemoteSessionDetailsStale: true)
                self.lastNotice = .resyncedHubDirectory(reason: payload.reason)
                self.refreshHubMindAndKanbanSnapshotsIfConnected()
            }
        }
    }

    internal func resolvedHubExcludeMachineIds() async -> [String] {
        await syncLocalMachineIdFromDualRouter()
        var result: [String] = []
        if let localId = effectiveLocalMachineId {
            result.append(localId)
        }
        if let dualRouter {
            let dualExcludes = await dualRouter.effectiveHubExcludeMachineIds(extra: result)
            return dualExcludes
        }
        return result
    }

    internal func refreshHubMindAndKanbanSnapshotsIfConnected() {
        guard hubConnectionState.isConnected, let hubRouter else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            if let mindList = try? await hubRouter.listMindSessions() {
                self.applyMindSessionsList(mindList.sessions)
            }
            if let boardResult = try? await hubRouter.fetchKanbanBoard() {
                self.applyKanbanBoardSnapshot(boardResult.board)
            }
            try? await self.refreshMindBinding()
            if let proposalsResult = try? await hubRouter.listDispatchProposals(
                KotoDispatchProposalListParams(limit: 100)
            ) {
                self.applyDispatchProposalsList(proposalsResult.proposals, replaceAll: true)
            }
        }
    }

    /// The Hub returns oldest first. Collect the prefix before publishing, so page
    /// boundaries never become intermediate scroll positions or approval states.
    private func indexedHistory(
        sessionId: String, machineId: String, beforeSeq: Int? = nil
    ) async throws -> KotoHubSessionTranscriptResult {
        var entries: [KotoHubTranscriptEntry] = []
        var cursor: Int?
        repeat {
            try Task.checkCancellation()
            let page = try await fetchRemoteSessionTranscript(
                sessionId: sessionId, machineId: machineId, afterSeq: cursor, beforeSeq: beforeSeq, limit: 200
            )
            guard page.sessionId == sessionId, page.machineId == machineId,
                  page.entries.allSatisfy({ $0.sessionId == sessionId && $0.machineId == machineId }) else {
                throw KotoCoreError.decodingFailed("会话来源不一致")
            }
            for entry in page.entries {
                if case .object = entry.payload["contentRef"] {
                    let router = try requireConnectedHubRouter()
                    entries.append(try await router.readTranscriptContent(entry))
                } else {
                    entries.append(entry)
                }
            }
            guard page.hasMore else { break }
            guard let next = page.entries.last?.sessionSeq, next > (cursor ?? -1) else {
                throw KotoCoreError.decodingFailed("无法继续加载历史消息")
            }
            cursor = next
        } while true
        try Task.checkCancellation()
        return .init(sessionId: sessionId, machineId: machineId, entries: entries,
                     totalCount: entries.count, hasMore: false)
    }

    private func applyRemoteSnapshot(_ snapshot: KotoSessionSnapshot) async throws {
        let session = snapshot.session
        let cached = sessionDetailsById[session.sessionId]
        // A quiet running turn can return the same snapshot repeatedly. Avoid
        // replaying the transcript and rewriting the cache in that case.
        if let cached, !cached.isStale, cached.isSubscribed,
           remoteStreamEpochs[session.sessionId] == snapshot.epochId,
           session.status == .running, sessionsById[session.sessionId] == session,
           cached.epochId == snapshot.epochId, cached.lastSessionSeq == snapshot.sessionSeq,
           cached.events.first?.seq == 1, cached.events.count == snapshot.sessionSeq,
           cached.activeTurn == snapshot.activeTurn, cached.queuedTurns == snapshot.queuedTurns,
           cached.pendingRuntimeRequests == snapshot.pendingRuntimeRequests,
           cached.generationSpeed == snapshot.draftSnapshot?.generationSpeed,
           cached.activeDraft == snapshot.draftSnapshot.map({ ActiveTurnDraft(from: $0) }) {
            return
        }
        try Task.checkCancellation()
        guard sessionsById[session.sessionId]?.machineId == session.machineId else { return }
        // Publish the tail and attach the live listener before loading the prefix.
        if activeSubscribedSessionIds.contains(session.sessionId),
           remoteStreamEpochs[session.sessionId] != snapshot.epochId,
           hubConnectionState.connectedInfo?.negotiatedCapabilities.contains("sessionResumeV2") == true,
           let cached, !cached.events.isEmpty || !cached.transcript.isEmpty {
            resumingDetails[session.sessionId] = cached
        }
        applySessionSnapshot(snapshot, history: [])
        await resumeRemoteStream(snapshot)
        if snapshot.recentEvents.count >= 200, let first = snapshot.recentEvents.map(\.seq).min(), first > 1,
           cached?.epochId != snapshot.epochId || cached?.events.first?.seq != 1 || (cached?.events.count ?? 0) < first - 1 {
            let history = try await indexedHistory(
                sessionId: session.sessionId, machineId: session.machineId, beforeSeq: first
            )
            try Task.checkCancellation()
            guard sessionsById[session.sessionId]?.machineId == session.machineId,
                  sessionDetailsById[session.sessionId]?.epochId == snapshot.epochId else { return }
            let prefix = history.entries.filter { $0.epochId == snapshot.epochId }.map(\.eventFrame)
            if !prefix.isEmpty { applySessionSnapshot(snapshot, history: prefix) }
        }
    }

    private func resumeRemoteStream(_ snapshot: KotoSessionSnapshot) async {
        let session = snapshot.session
        let id = session.sessionId
        guard activeSubscribedSessionIds.contains(id), let hubRouter else { return }
        if remoteResumeTasks[id] != nil { sessionDetailsById[id]?.isSubscribed = false }
        guard remoteStreamEpochs[id] != snapshot.epochId else { return }
        remoteResumeTasks.removeValue(forKey: id)?.task.cancel()
        remoteStreamEpochs[id] = snapshot.epochId
        guard hubConnectionState.connectedInfo?.negotiatedCapabilities.contains("sessionResumeV2") == true else {
            do {
                try await hubRouter.resumeCodingSession(sessionId: id, afterSeq: snapshot.sessionSeq, epochId: snapshot.epochId)
            } catch {
                remoteSubscriptionIds[id] = nil
                remoteStreamEpochs[id] = nil
                sessionDetailsById[id]?.isSubscribed = false
            }
            return
        }
        // Keep the event consumer free to reduce replay events. Only its ordered
        // marker, after the local cursor reaches the boundary, marks this live.
        sessionDetailsById[id]?.isSubscribed = false
        let generation = UUID().uuidString
        remoteSubscriptionIds[id] = generation
        let task = Task { @MainActor [weak self] in
            do {
                try Task.checkCancellation()
                try await hubRouter.resumeCodingSession(sessionId: id, afterSeq: snapshot.sessionSeq,
                                                        epochId: snapshot.epochId, subscriptionId: generation)
            } catch {
                guard let self, self.remoteResumeTasks[id]?.id == generation else { return }
                self.resumingDetails[id] = nil
                self.remoteSubscriptionIds[id] = nil
                self.remoteStreamEpochs[id] = nil
                if !Task.isCancelled, (error as? KotoCoreError)?.kotoError?.retryable != false {
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                    guard self.remoteResumeTasks[id]?.id == generation else { return }
                    self.scheduleRemoteSessionRefresh(sessionId: id, machineId: session.machineId)
                }
                self.remoteResumeTasks[id] = nil
            }
        }
        remoteResumeTasks[id] = (generation, task)
    }

    internal func openRemoteSession(_ sessionId: String, machineId: String) async throws {
        guard hubConnectionState.isConnected, let hubRouter else {
            // Hub offline: keep cached read-only SessionDetailState
            return
        }

        let isOnline = machinesById[machineId]?.status != .offline
        if isOnline {
            do {
                let snapshot: KotoSessionSnapshot = try await hubRouter.proxyMachineRequest(
                    machineId: machineId,
                    method: "session.snapshot",
                    params: KotoSessionSnapshotParams(sessionId: sessionId)
                )
                try await applyRemoteSnapshot(snapshot)
                scheduleDraftCheck(sessionId: sessionId, machineId: machineId)
                return
            } catch let error as KotoCoreError {
                // If target Machine went offline mid-flight, gracefully fall back to Hub indexed read-only history
                if error.kotoError?.code != .machineDisconnected {
                    throw error
                }
            }
        }

        // Remote Machine is offline -> read-only historical transcript & diff summary from Hub index
        let transcriptResult = try await indexedHistory(sessionId: sessionId, machineId: machineId)
        applyRemoteIndexedTranscript(transcriptResult)
        if let diffResult = try? await hubRouter.fetchSessionDiffSummary(
            KotoHubSessionDiffSummaryParams(sessionId: sessionId, machineId: machineId)
        ), let summary = diffResult.summary {
            remoteIndexedDiffSummariesBySessionId[sessionId] = summary
        }
    }

    internal func cancelRemoteSessionRefreshTask(for sessionId: String) {
        resumingDetails[sessionId] = nil
        remoteResumeTasks.removeValue(forKey: sessionId)?.task.cancel()
        remoteSubscriptionIds[sessionId] = nil
        remoteStreamEpochs[sessionId] = nil
        remoteDraftChecks.removeValue(forKey: sessionId)?.cancel()
        remoteSessionRefreshTasks.removeValue(forKey: sessionId)?.cancel()
        remoteSessionRefreshNeedsRerun.removeValue(forKey: sessionId)
    }

    internal func cancelAllRemoteSessionRefreshTasks() {
        for pending in remoteResumeTasks.values { pending.task.cancel() }
        remoteResumeTasks.removeAll()
        resumingDetails.removeAll()
        for id in remoteStreamEpochs.keys { sessionDetailsById[id]?.isSubscribed = false }
        remoteSubscriptionIds.removeAll()
        remoteStreamEpochs.removeAll()
        for task in remoteDraftChecks.values { task.cancel() }
        remoteDraftChecks.removeAll()
        for task in remoteSessionRefreshTasks.values {
            task.cancel()
        }
        remoteSessionRefreshTasks.removeAll()
        remoteSessionRefreshNeedsRerun.removeAll()
    }

    // Machine draft deltas need not produce Hub directory events. Only check an
    // open, running session after a quiet interval, never alongside a live refresh.
    internal func scheduleDraftCheck(sessionId: String, machineId: String) {
        remoteDraftChecks.removeValue(forKey: sessionId)?.cancel()
        guard activeSubscribedSessionIds.contains(sessionId), hubConnectionState.isConnected,
              sessionsById[sessionId]?.machineId == machineId,
              machinesById[machineId]?.status == .online,
              sessionsById[sessionId]?.status == .running,
              remoteSessionRefreshTasks[sessionId] == nil else { return }
        remoteDraftChecks[sessionId] = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.remoteDraftChecks[sessionId] = nil
            guard self.activeSubscribedSessionIds.contains(sessionId),
                  self.sessionsById[sessionId]?.machineId == machineId,
                  self.machinesById[machineId]?.status == .online,
                  self.sessionsById[sessionId]?.status == .running else { return }
            self.scheduleRemoteSessionRefresh(sessionId: sessionId, machineId: machineId, immediate: true)
        }
    }

    /// Schedules a coalesced/debounced live snapshot refresh for an open remote Coding Session.
    ///
    /// - Coalesces bursts of Hub events (`session.updated`, etc.) into a single Hub-proxied `session.snapshot`
    ///   (or `hub.session.transcript` fallback when the remote Machine is offline).
    /// - If a refresh is already in-flight for `sessionId`, marks one trailing rerun so updates arriving
    ///   mid-flight are never dropped.
    internal func scheduleRemoteSessionRefresh(
        sessionId: String,
        machineId: String,
        immediate: Bool = false
    ) {
        guard hubConnectionState.isConnected,
              hubRouter != nil,
              !isLocalMachine(machineId) else {
            return
        }

        if remoteSessionRefreshInFlight.contains(sessionId) {
            remoteSessionRefreshNeedsRerun[sessionId] = machineId
            return
        }

        remoteDraftChecks.removeValue(forKey: sessionId)?.cancel()
        // Keep the first deadline under a continuous stream of updates.
        if !immediate, remoteSessionRefreshTasks[sessionId] != nil { return }
        remoteSessionRefreshTasks[sessionId]?.cancel()
        let debounce = immediate ? .zero : remoteSessionRefreshDebounce
        remoteSessionRefreshTasks[sessionId] = Task { @MainActor [weak self] in
            if debounce > .zero {
                try? await Task.sleep(for: debounce)
            }
            guard let self, !Task.isCancelled else { return }
            self.remoteSessionRefreshTasks.removeValue(forKey: sessionId)
            await self.refreshRemoteSessionSnapshotIfConnected(sessionId: sessionId, machineId: machineId)
        }
    }

    internal func refreshRemoteSessionSnapshotIfConnected(sessionId: String, machineId: String) async {
        guard hubConnectionState.isConnected,
              let hubRouter,
              !isLocalMachine(machineId) else {
            return
        }

        remoteSessionRefreshInFlight.insert(sessionId)
        defer {
            remoteSessionRefreshInFlight.remove(sessionId)
            if let nextMachineId = remoteSessionRefreshNeedsRerun.removeValue(forKey: sessionId) {
                scheduleRemoteSessionRefresh(sessionId: sessionId, machineId: nextMachineId, immediate: false)
            } else {
                scheduleDraftCheck(sessionId: sessionId, machineId: machineId)
            }
        }

        let isOnline = machinesById[machineId]?.status != .offline
        if isOnline {
            do {
                let snapshot: KotoSessionSnapshot = try await hubRouter.proxyMachineRequest(
                    machineId: machineId,
                    method: "session.snapshot",
                    params: KotoSessionSnapshotParams(sessionId: sessionId)
                )
                try await applyRemoteSnapshot(snapshot)
                return
            } catch {
                // Fall back to Hub persisted transcript below if the remote Machine went offline mid-flight
            }
        }

        if let transcriptResult = try? await indexedHistory(sessionId: sessionId, machineId: machineId) {
            applyRemoteIndexedTranscript(transcriptResult)
        }
    }

    internal func applyRemoteIndexedTranscript(_ result: KotoHubSessionTranscriptResult) {
        let sessionId = result.sessionId
        let cached = sessionDetailsById[sessionId]
        // An equally recent persisted transcript cannot replace an in-flight,
        // unsaved draft during a Machine outage.
        if let cached, cached.activeDraft != nil, cached.lastSessionSeq >= (result.entries.last?.sessionSeq ?? 0),
           result.entries.last?.epochId == nil || result.entries.last?.epochId == cached.epochId {
            sessionDetailsById[sessionId]?.isSubscribed = false
            return
        }
        if let cached, cached.lastSessionSeq > (result.entries.last?.sessionSeq ?? 0),
           !cached.events.isEmpty { return }
        let sorted = result.entries.sorted { $0.sessionSeq < $1.sessionSeq }
        let maxIndexedSeq = sorted.last?.sessionSeq ?? 0

        let existingTranscript = sessionDetailsById[sessionId]?.transcript ?? []
        let existingPendingOrFailed: [TranscriptEntry] = existingTranscript.filter { entry in
            if case .userMessage(_, _, _, let state, _) = entry.kind {
                if case .confirmed = state { return false }
                return true
            }
            return false
        }
        let existingConfirmedNewer: [TranscriptEntry] = existingTranscript.filter { entry in
            if case .userMessage(_, _, _, .confirmed(let seq), _) = entry.kind {
                return seq > maxIndexedSeq
            }
            return false
        }

        var detail = SessionDetailState(
            sessionId: sessionId,
            epochId: sessionDetailsById[sessionId]?.epochId,
            lastSessionSeq: 0,
            isStale: false,
            isSubscribed: false
        )

        for entry in sorted {
            reduceSessionEvent(entry.eventFrame, into: &detail, emitNotices: false)
        }
        if let last = sorted.last {
            detail.epochId = last.epochId
            detail.lastSessionSeq = max(detail.lastSessionSeq, last.sessionSeq)
        }

        for newer in existingConfirmedNewer {
            if !detail.transcript.contains(where: { $0.id == newer.id || ($0.seq != nil && $0.seq == newer.seq) }) {
                detail.transcript.append(newer)
                if let seq = newer.seq {
                    detail.lastSessionSeq = max(detail.lastSessionSeq, seq)
                }
            }
        }
        for pending in existingPendingOrFailed {
            if !detail.transcript.contains(where: { $0.id == pending.id }) {
                detail.transcript.append(pending)
            }
        }

        sessionDetailsById[sessionId] = detail
        rebuildPendingRuntimeRequestsIndex()
        try? cache?.saveSessionDetail(detail, machineId: result.machineId)
    }

    private func clearHubOnlyStatePreservingLocal() {
        directoryReplay = nil
        isSyncingDirectory = false
        resetReadProgress()
        let localId = effectiveLocalMachineId

        for machineId in Array(machinesById.keys) where machineId != localId {
            machinesById.removeValue(forKey: machineId)
            harnessCatalogsByMachineId.removeValue(forKey: machineId)
        }
        for (projectId, project) in projectsById where project.machineId != localId {
            projectsById.removeValue(forKey: projectId)
        }
        let remoteSessionIds = Set(
            sessionsById.values
                .filter { $0.machineId != localId }
                .map(\.sessionId)
        )
        for sessionId in remoteSessionIds {
            forgetRecentSession(sessionId)
            activeSubscribedSessionIds.remove(sessionId)
            cancelRemoteSessionRefreshTask(for: sessionId)
            overviewHydrationInFlightSessionIds.remove(sessionId)
            hydratedOverviewSeqBySessionId.removeValue(forKey: sessionId)
            sessionsById.removeValue(forKey: sessionId)
            sessionDetailsById.removeValue(forKey: sessionId)
            diffSummariesBySessionId.removeValue(forKey: sessionId)
            remoteIndexedDiffSummariesBySessionId.removeValue(forKey: sessionId)
        }
        for (worktreeId, worktree) in worktreesById where worktree.machineId != localId {
            worktreesById.removeValue(forKey: worktreeId)
        }

        activeSubscribedMindSessionIds.removeAll()
        mindSessionsById.removeAll()
        mindSessionDetailsById.removeAll()
        mindBinding = nil
        newCodingDraft?.reset()
        outbox.removeAll()
        diffPatchCache = DiffPatchCache()
        if localId == nil { composerDrafts.removeAll() }

        kanbanBoard = nil
        kanbanTasksById.removeAll()
        kanbanUnreadCount = 0

        dispatchProposalsById.removeAll()
        localDispatchProposalActionIds.removeAll()

        rebuildPendingRuntimeRequestsIndex()
        try? cache?.clearHubCachedState(preservingLocalMachineId: localId)
    }
}

private extension KotoHubTranscriptEntry {
    var eventFrame: KotoEventFrame {
        KotoEventFrame(channel: "session:\(sessionId)", event: event, seq: sessionSeq,
                       epochId: epochId, timestamp: timestamp, payload: payload)
    }
}
