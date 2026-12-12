import Foundation
import KotoCore
import KotoDesign
import KotoProtocol

extension KotoMacWorkbenchModel {
    // MARK: - Dispatch Proposal Derived Projections

    var pendingDispatchProposals: [KotoDispatchProposal] {
        store.pendingDispatchProposals
    }

    var activeMindSessionDispatchProposals: [KotoDispatchProposal] {
        guard let sessionId = activeMindSessionId else { return [] }
        return store.dispatchProposals(forMindSessionId: sessionId)
    }

    func resolvedWorktreePath(for proposal: KotoDispatchProposal) -> String? {
        if let worktreeId = proposal.workspace.worktreeId,
           let wt = store.worktreesById[worktreeId] {
            return wt.path
        }
        if let targetSessionId = proposal.targetSessionId,
           let session = store.sessionsById[targetSessionId],
           let wtPath = session.worktreePath, !wtPath.isEmpty {
            return wtPath
        }
        if proposal.workspace.target == .newWorktree {
            let slug = proposal.workspace.createWorktree?.branch?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let slug, !slug.isEmpty {
                return "~/.koto/worktrees/\(proposal.targetProjectId)/\(slug)"
            }
            return "~/.koto/worktrees/\(proposal.targetProjectId)/<auto-slug>"
        }
        if proposal.workspace.target == .main,
           let project = store.projectsById[proposal.targetProjectId] {
            return project.rootPath
        }
        return nil
    }

    func isTargetMachineOnline(for proposal: KotoDispatchProposal) -> Bool {
        store.isTargetMachineOnlineForDispatch(proposal.targetMachineId)
    }

    func isTargetMachinePanicLocked(for proposal: KotoDispatchProposal) -> Bool {
        store.isMachinePanicLocked(proposal.targetMachineId)
    }

    // MARK: - Dispatch Proposal CAS Respond Actions

    func approveDispatchProposal(
        _ proposal: KotoDispatchProposal,
        editedPrompt: String?,
        runtimeMode: KotoRuntimeMode,
        interactionMode: KotoInteractionMode
    ) {
        let proposalId = proposal.proposalId
        guard !inFlightDispatchProposalIds.contains(proposalId) else { return }

        let clampedRuntime = KotoStrategyPolicy.clamped(runtimeMode, ceiling: proposal.mindMaxRuntimeMode)
        let normalizedEditedPrompt: String?
        if proposal.action == .interruptCodingSession {
            normalizedEditedPrompt = nil
        } else if let editedPrompt {
            let trimmed = editedPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && trimmed != proposal.prompt.trimmingCharacters(in: .whitespacesAndNewlines) {
                normalizedEditedPrompt = editedPrompt
            } else {
                normalizedEditedPrompt = nil
            }
        } else {
            normalizedEditedPrompt = nil
        }

        inFlightDispatchProposalIds.insert(proposalId)
        dispatchProposalErrorById.removeValue(forKey: proposalId)

        Task {
            defer { inFlightDispatchProposalIds.remove(proposalId) }
            do {
                let result = try await store.respondToDispatchProposal(
                    proposalId: proposalId,
                    decision: .approve,
                    prompt: normalizedEditedPrompt,
                    runtimeMode: proposal.action == .interruptCodingSession ? nil : clampedRuntime,
                    interactionMode: proposal.action == .interruptCodingSession ? nil : interactionMode
                )
                if let result {
                    if result.dispatched {
                        showMindFeedback("已批准并派发至「\(proposal.targetMachineName)」")
                    } else {
                        showMindFeedback("审批单已处理")
                    }
                }
            } catch {
                dispatchProposalErrorById[proposalId] = error.localizedDescription
            }
        }
    }

    func rejectDispatchProposal(
        _ proposal: KotoDispatchProposal,
        reason: String? = nil
    ) {
        let proposalId = proposal.proposalId
        guard !inFlightDispatchProposalIds.contains(proposalId) else { return }
        inFlightDispatchProposalIds.insert(proposalId)
        dispatchProposalErrorById.removeValue(forKey: proposalId)

        Task {
            defer { inFlightDispatchProposalIds.remove(proposalId) }
            do {
                let result = try await store.respondToDispatchProposal(
                    proposalId: proposalId,
                    decision: .reject,
                    reason: reason
                )
                if result != nil {
                    showMindFeedback("已拒绝跨机派发审批单")
                }
            } catch {
                dispatchProposalErrorById[proposalId] = error.localizedDescription
            }
        }
    }

    // MARK: - Bidirectional Provenance Navigation (Mind ↔ Coding Session)

    func jumpToMindSession(fromCodingSession session: KotoCodingSession) {
        if let sourceMindId = session.sourceMindSessionId, !sourceMindId.isEmpty {
            isMindViewActive = true
            isKanbanFullscreen = false
            selectMindSession(sourceMindId)
            return
        }
        selectMindView()
    }

    func jumpToCodingSession(fromProposal proposal: KotoDispatchProposal) {
        guard let targetSessionId = proposal.dispatchedSessionId ?? proposal.targetSessionId,
              !targetSessionId.isEmpty else {
            return
        }
        if store.sessionsById[targetSessionId] != nil {
            selectSession(targetSessionId)
            return
        }

        mindInlineErrorMessage = nil
        showMindFeedback("正在同步目标会话…")
        Task {
            await store.refreshDirectoryNow(includingSessionId: targetSessionId)
            if store.sessionsById[targetSessionId] != nil {
                mindTransientFeedback = nil
                mindInlineErrorMessage = nil
                selectSession(targetSessionId)
            } else {
                mindTransientFeedback = nil
                mindInlineErrorMessage = "未找到目标 Coding Session（\(targetSessionId)），可能已被删除或所属 Machine 离线"
            }
        }
    }

    func jumpToDispatchProposalInMind(_ proposal: KotoDispatchProposal) {
        isMindViewActive = true
        isKanbanFullscreen = false
        if !proposal.sourceMindSessionId.isEmpty {
            selectMindSession(proposal.sourceMindSessionId)
        }
    }

    // MARK: - Global & Per-Machine Panic Stop Controls

    func triggerGlobalPanicStop() {
        guard store.isHubConnected, !isMutatingGlobalPanic else { return }
        let trimmedReason = globalPanicReasonDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let reason = trimmedReason.isEmpty ? "client_manual_global_panic" : trimmedReason

        isMutatingGlobalPanic = true
        panicActionErrorMessage = nil
        Task {
            defer {
                isMutatingGlobalPanic = false
                isConfirmingGlobalPanicTrigger = false
            }
            do {
                let result = try await store.triggerPanicStop(scope: .global, reason: reason)
                globalPanicReasonDraft = ""
                let cancelledCount = result.cancelledProposalIds.count
                let interruptedCount = result.interruptedSessionIds.count
                showMindFeedback("全局 Panic Stop 已激活（作废 \(cancelledCount) 项提案，中断 \(interruptedCount) 条 Mind 会话）")
            } catch {
                panicActionErrorMessage = "触发全局 Panic Stop 失败：\(error.localizedDescription)"
            }
        }
    }

    func clearGlobalPanicStop() {
        guard store.isHubConnected, !isMutatingGlobalPanic else { return }
        isMutatingGlobalPanic = true
        panicActionErrorMessage = nil
        Task {
            defer {
                isMutatingGlobalPanic = false
                isConfirmingGlobalPanicClear = false
            }
            do {
                _ = try await store.clearPanicStop(scope: .global, reason: "client_manual_clear")
                showMindFeedback("已解除全局 Panic Stop 锁定")
            } catch {
                panicActionErrorMessage = "解除全局 Panic Stop 失败：\(error.localizedDescription)"
            }
        }
    }

    func triggerMachinePanicStop(machineId: String) {
        let machineName = store.machinesById[machineId]?.name ?? machineId
        performMachinePanicStopMutation(
            machineId: machineId,
            successMessage: "已对「\(machineName)」触发单机 Panic Stop",
            errorPrefix: "单机 Panic Stop 失败"
        ) {
            _ = try await self.store.triggerPanicStop(
                scope: .machine,
                machineId: machineId,
                reason: "client_manual_machine_panic"
            )
        }
    }

    func clearMachinePanicStop(machineId: String) {
        let machineName = store.machinesById[machineId]?.name ?? machineId
        performMachinePanicStopMutation(
            machineId: machineId,
            successMessage: "已解除「\(machineName)」的单机 Panic Stop",
            errorPrefix: "解除单机 Panic Stop 失败"
        ) {
            _ = try await self.store.clearPanicStop(
                scope: .machine,
                machineId: machineId,
                reason: "client_manual_machine_clear"
            )
        }
    }

    private func performMachinePanicStopMutation(
        machineId: String,
        successMessage: String,
        errorPrefix: String,
        operation: @escaping @MainActor () async throws -> Void
    ) {
        guard store.canTriggerOrClearPanic(scope: .machine, machineId: machineId),
              !inFlightPanicMachineIds.contains(machineId) else { return }
        inFlightPanicMachineIds.insert(machineId)
        panicActionErrorMessage = nil

        Task {
            defer {
                inFlightPanicMachineIds.remove(machineId)
                if confirmingPanicMachineId == machineId {
                    confirmingPanicMachineId = nil
                }
            }
            do {
                try await operation()
                showMindFeedback(successMessage)
            } catch {
                panicActionErrorMessage = "\(errorPrefix)：\(error.localizedDescription)"
            }
        }
    }

    // MARK: - Settings Policy Tightening (Strictly Within Read-Only localCeiling)

    func updateMachineAuthorizationPolicy(
        machineId: String,
        authorizationLevel: KotoAuthorizationLevel? = nil,
        mindMaxRuntimeMode: KotoRuntimeMode? = nil
    ) {
        guard store.canMutatePolicy(forMachineId: machineId),
              !inFlightPolicyMachineIds.contains(machineId) else { return }

        if let machine = store.machinesById[machineId] {
            if let authorizationLevel,
               !KotoDispatchPolicyPresentation.isAllowed(authorizationLevel, ceiling: machine.localCeiling) {
                settingsErrorMessage = "策略档位不可超过本机只读上限（\(KotoDispatchPolicyPresentation.rawLabel(for: machine.localCeiling))）"
                return
            }
            if let mindMaxRuntimeMode,
               !KotoStrategyPolicy.isAllowed(mindMaxRuntimeMode, ceiling: machine.mindMaxRuntimeMode) {
                settingsErrorMessage = "Mind 运行权限上限不可超过本机只读上限（\(KotoStrategyPolicy.displayName(for: machine.mindMaxRuntimeMode))）"
                return
            }
        }

        inFlightPolicyMachineIds.insert(machineId)
        settingsErrorMessage = nil
        Task {
            defer { inFlightPolicyMachineIds.remove(machineId) }
            do {
                _ = try await store.updateMachinePolicy(
                    machineId: machineId,
                    authorizationLevel: authorizationLevel,
                    mindMaxRuntimeMode: mindMaxRuntimeMode
                )
                showSettingsFeedback("已更新 Machine 授权策略")
            } catch {
                settingsErrorMessage = "更新 Machine 授权策略失败：\(error.localizedDescription)"
            }
        }
    }

    func updateProjectAuthorizationPolicy(
        projectId: String,
        authorizationLevel: KotoAuthorizationLevel? = nil,
        mindMaxRuntimeMode: KotoRuntimeMode? = nil,
        allowMainWorkspaceDispatch: Bool? = nil
    ) {
        guard let project = store.projectsById[projectId],
              store.canMutatePolicy(forMachineId: project.machineId),
              !inFlightPolicyProjectIds.contains(projectId) else { return }

        inFlightPolicyProjectIds.insert(projectId)
        settingsErrorMessage = nil
        Task {
            defer { inFlightPolicyProjectIds.remove(projectId) }
            do {
                _ = try await store.updateProjectPolicy(
                    projectId: projectId,
                    authorizationLevel: authorizationLevel,
                    mindMaxRuntimeMode: mindMaxRuntimeMode,
                    allowMainWorkspaceDispatch: allowMainWorkspaceDispatch
                )
                showSettingsFeedback("已更新项目「\(project.name)」授权策略")
            } catch {
                settingsErrorMessage = "更新项目授权策略失败：\(error.localizedDescription)"
            }
        }
    }
}
