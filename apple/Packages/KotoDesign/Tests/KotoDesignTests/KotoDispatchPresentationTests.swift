import Foundation
import KotoCore
import KotoDesign
import KotoProtocol
import Testing

@Test func dispatchPolicyEnforcesTightenOnlyCeilingsAndPanicLockClamping() {
    #expect(
        KotoDispatchPolicyPresentation.allowedAuthorizationLevels(ceiling: .readOnly)
            == [.contextOnly, .readOnly]
    )
    #expect(
        KotoDispatchPolicyPresentation.allowedAuthorizationLevels(ceiling: .approveRequired)
            == [.contextOnly, .readOnly, .approveRequired]
    )
    #expect(
        KotoDispatchPolicyPresentation.allowedAuthorizationLevels(ceiling: .autoDispatch)
            == [.contextOnly, .readOnly, .approveRequired, .autoDispatch]
    )

    let machine = KotoMachineState(
        machineId: "mac-1",
        name: "Work Mac",
        platform: "darwin",
        arch: "arm64",
        status: .online,
        epochId: "e-1",
        machineSeq: 1,
        localCeiling: .approveRequired,
        effectiveAuthorizationLevel: .autoDispatch, // corrupted/above ceiling -> must clamp!
        maxRuntimeMode: .fullAccess,
        mindMaxRuntimeMode: .autoAcceptEdits,
        effectiveMindMaxRuntimeMode: .auto, // above ceiling -> must clamp!
        allowRemoteTerminal: false,
        startedAt: "2026-12-12T00:00:00.000Z"
    )

    #expect(
        KotoDispatchPolicyPresentation.effectiveMachineAuthorizationLevel(for: machine, isPanicLocked: false)
            == .approveRequired
    )
    #expect(
        KotoDispatchPolicyPresentation.effectiveMachineAuthorizationLevel(for: machine, isPanicLocked: true)
            == .readOnly
    )
    #expect(
        KotoDispatchPolicyPresentation.effectiveMachineMindMaxRuntimeMode(for: machine)
            == .autoAcceptEdits
    )
    #expect(
        KotoDispatchPolicyPresentation.allowedRuntimeModes(ceiling: .autoAcceptEdits)
            == [.approvalRequired, .autoAcceptEdits]
    )
    #expect(
        KotoDispatchPolicyPresentation.allowedRuntimeModes(for: .cursor, ceiling: .fullAccess)
            == [.auto, .fullAccess]
    )
    #expect(
        KotoDispatchPolicyPresentation.allowedRuntimeModes(for: .cursor, ceiling: .autoAcceptEdits).isEmpty
    )

    let project = KotoProject(
        projectId: "proj-1",
        machineId: "mac-1",
        rootPath: "/repo",
        name: "Repo",
        authorizationLevel: .autoDispatch, // above machine ceiling -> must clamp!
        mindMaxRuntimeMode: .fullAccess, // above machine mindMax -> must clamp!
        allowMainWorkspaceDispatch: false,
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z"
    )
    #expect(
        KotoDispatchPolicyPresentation.effectiveProjectAuthorizationLevel(
            project: project,
            machine: machine,
            isPanicLocked: false
        ) == .approveRequired
    )
    #expect(
        KotoDispatchPolicyPresentation.effectiveProjectMindMaxRuntimeMode(
            project: project,
            machine: machine
        ) == .autoAcceptEdits
    )
}

@Test func dispatchProposalPresentationFormatsTTLCountdownWorkspaceAndBlockReasons() {
    let baseDate = Date(timeIntervalSince1970: 1_700_000_000)
    let isoFormatter = ISO8601DateFormatter()
    isoFormatter.formatOptions = [.withInternetDateTime]

    let tenMinLater = isoFormatter.string(from: baseDate.addingTimeInterval(605))
    let countdownNormal = KotoDispatchProposalPresentation.ttlCountdown(expiresAt: tenMinLater, now: baseDate)
    #expect(countdownNormal.isExpired == false)
    #expect(countdownNormal.isUrgent == false)
    #expect(countdownNormal.text == "剩余 10 分 05 秒")

    let fortySecLater = isoFormatter.string(from: baseDate.addingTimeInterval(40))
    let countdownUrgent = KotoDispatchProposalPresentation.ttlCountdown(expiresAt: fortySecLater, now: baseDate)
    #expect(countdownUrgent.isExpired == false)
    #expect(countdownUrgent.isUrgent == true)
    #expect(countdownUrgent.text == "剩余 40 秒")

    let past = isoFormatter.string(from: baseDate.addingTimeInterval(-5))
    let countdownExpired = KotoDispatchProposalPresentation.ttlCountdown(expiresAt: past, now: baseDate)
    #expect(countdownExpired.isExpired == true)
    #expect(countdownExpired.text == "已过期")

    let ws = KotoDispatchProposalWorkspace(
        target: .newWorktree,
        branch: "feat/dispatch",
        dirty: true,
        changedFilesCount: 3,
        createWorktree: KotoSessionCreateWorktreeSpec(branch: "koto/auto-fix")
    )
    let summary = KotoDispatchProposalPresentation.workspaceSummary(for: ws, worktreePath: "~/.koto/worktrees/p1/auto-fix")
    #expect(summary.contains("Worktree"))
    #expect(summary.contains("feat/dispatch"))
    #expect(summary.contains("3"))
    #expect(summary.contains("~/.koto/worktrees/p1/auto-fix"))

    let offlineReason = KotoDispatchProposalPresentation.approvalBlockReason(
        isHubConnected: true,
        isTargetMachineOnline: false,
        isTargetMachinePanicLocked: false,
        isExpired: false
    )
    #expect(offlineReason?.contains("离线") == true)

    let panicReason = KotoDispatchProposalPresentation.approvalBlockReason(
        isHubConnected: true,
        isTargetMachineOnline: true,
        isTargetMachinePanicLocked: true,
        isExpired: false
    )
    #expect(panicReason?.contains("紧急停止") == true)
}

@Test func machinePostureProjectsPanicLockAndPendingDispatchCount() {
    let lockedMachine = KotoMachineState(
        machineId: "mac-remote",
        name: "Cloud Box",
        platform: "linux",
        arch: "x86_64",
        status: .online,
        epochId: "e-1",
        machineSeq: 5,
        localCeiling: .autoDispatch,
        effectiveAuthorizationLevel: .readOnly,
        maxRuntimeMode: .fullAccess,
        mindMaxRuntimeMode: .auto,
        allowRemoteTerminal: false,
        panicLocked: true,
        panicReason: "emergency_stop",
        startedAt: "2026-12-12T00:00:00.000Z"
    )
    let items = KotoMindMachinePosturePresentation.build(
        machines: [lockedMachine],
        projects: [],
        sessions: [],
        localMachineId: nil,
        isLocalConnected: false,
        isHubConnected: true,
        globalPanicActive: false,
        machinePanicsById: [:],
        pendingDispatchProposalsByMachineId: ["mac-remote": 2]
    )
    #expect(items.count == 1)
    #expect(items[0].isPanicLocked == true)
    #expect(items[0].panicReason == "emergency_stop")
    #expect(items[0].pendingDispatchProposalCount == 2)
    #expect(items[0].localCeilingLabel == KotoDispatchPolicyPresentation.displayLabel(for: .autoDispatch))
    #expect(items[0].effectiveAuthorizationLabel == KotoDispatchPolicyPresentation.displayLabel(for: .readOnly))
    #expect(KotoMindMachinePosturePresentation.authorizationLabel(for: .approveRequired) == "需审批")
}
