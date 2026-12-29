import Foundation
import KotoCore
import KotoProtocol
import Testing
@testable import KotoDesign

private func makeConnectedHubState(epochId: String = "hub-epoch-1") -> HubConnectionState {
    .connected(
        HubConnectedInfo(
            hubId: "hub-1",
            deviceId: "dev-mac",
            epochId: epochId,
            protocolVersion: 1,
            peerRole: .hub,
            negotiatedCapabilities: ["mind", "kanban"],
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws"
        )
    )
}

private func makeMachine(
    id: String,
    name: String,
    status: KotoMachineStatus = .online,
    formFactor: KotoMachineFormFactor? = nil,
    localCeiling: KotoAuthorizationLevel = .readOnly,
    maxRuntimeMode: KotoRuntimeMode = .autoAcceptEdits,
    mindMaxRuntimeMode: KotoRuntimeMode = .approvalRequired,
    allowRemoteTerminal: Bool = false
) -> KotoMachineState {
    KotoMachineState(
        machineId: id,
        name: name,
        platform: "darwin",
        arch: "arm64",
        formFactor: formFactor,
        status: status,
        epochId: "epoch-1",
        machineSeq: 10,
        localCeiling: localCeiling,
        maxRuntimeMode: maxRuntimeMode,
        mindMaxRuntimeMode: mindMaxRuntimeMode,
        allowRemoteTerminal: allowRemoteTerminal,
        startedAt: "2026-04-10T08:00:00Z",
        version: "0.3.0"
    )
}

@Test func machineIconFollowsFormFactorAcrossPresenceChanges() {
    for status in [KotoMachineStatus.online, .offline] {
        let machine = makeMachine(id: "m", name: "Desk", status: status, formFactor: .mini)
        #expect(machine.deviceIcon == .miniPc)
    }
    #expect(makeMachine(id: "legacy", name: "Mac mini").deviceIcon == .monitor)
    let future = makeMachine(id: "new", name: "Desk", formFactor: .unknown("future"))
    #expect(future.deviceIcon == .monitor)
}

private func makeProject(
    id: String,
    machineId: String,
    name: String,
    rootPath: String = "/Users/dev/Koto"
) -> KotoProject {
    KotoProject(
        projectId: id,
        machineId: machineId,
        rootPath: rootPath,
        name: name,
        repoIdentity: "github.com/youranreus/koto",
        defaultBranch: "master",
        createdAt: "2026-04-10T08:00:00Z",
        updatedAt: "2026-04-10T08:00:00Z"
    )
}

private func makeCodingSession(
    id: String,
    machineId: String,
    projectId: String,
    title: String,
    status: KotoCodingSessionStatus = .running,
    branch: String? = "feat/mind",
    pendingRuntimeRequestCount: Int = 0,
    lastActivityAt: String = "2026-04-10T10:00:00Z"
) -> KotoCodingSession {
    KotoCodingSession(
        sessionId: id,
        projectId: projectId,
        machineId: machineId,
        harnessId: .codex,
        title: title,
        cwd: "/Users/dev/Koto",
        branch: branch,
        status: status,
        runtimeMode: .approvalRequired,
        interactionMode: .default,
        origin: .user,
        capabilities: KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: true,
            listSessions: true,
            cancelTurn: true,
            steerTurn: true,
            requestPermission: true,
            thinkingStream: true,
            planStream: false,
            diffStream: true,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false
        ),
        sessionSeq: 5,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: pendingRuntimeRequestCount,
        harnessLoaded: true,
        createdAt: "2026-04-10T09:00:00Z",
        updatedAt: lastActivityAt,
        lastActivityAt: lastActivityAt
    )
}

private func makeTask(
    id: String,
    title: String,
    description: String = "",
    status: KotoKanbanTaskStatus = .todo,
    priority: KotoKanbanTaskPriority = .normal,
    labels: [String] = [],
    scheduledUntil: String? = nil,
    updatedAt: String = "2026-04-10T10:00:00Z"
) -> KotoKanbanTask {
    KotoKanbanTask(
        taskId: id,
        uri: "koto://kanban/\(id)",
        title: title,
        description: description,
        status: status,
        priority: priority,
        labels: labels,
        parentIds: [],
        assignee: nil,
        scheduledUntil: scheduledUntil,
        scheduleReason: nil,
        comments: [],
        linkedMindSessionIds: [],
        createdAt: "2026-04-10T09:00:00Z",
        updatedAt: updatedAt
    )
}

private func makeMindSettings(
    model: String = "claude-sonnet-4-6",
    provider: String = "anthropic",
    reasoningEffort: String? = "medium",
    apiKeyConfigured: Bool = true,
    apiKeyMasked: String? = "sk-a****1111",
    apiKeySource: KotoMindSettingSource = .user,
    providerKeys: [KotoMindProviderApiKeyStatus] = [],
    soulMarkdown: String = "# Mind Soul"
) -> KotoMindSettings {
    KotoMindSettings(
        model: model,
        provider: provider,
        reasoningEffort: reasoningEffort,
        apiKeyConfigured: apiKeyConfigured,
        apiKeyMasked: apiKeyMasked,
        apiKeySource: apiKeySource,
        providerKeys: providerKeys,
        soulMarkdown: soulMarkdown,
        managedProfile: "koto-primary",
        managedLockedKeys: [
            "channels.telegram.enabled",
            "gateway.listen_host",
            "kanban.auto_decompose",
        ],
        updatedAt: "2026-04-10T10:00:00Z"
    )
}

// MARK: - Mind Anchor Badge Presentation

@Test func mindAnchorPresentationReflectsHubStateReviewCountAndReservedM4Slot() {
    let tasks = [
        makeTask(id: "t-1", title: "Review SQLite WAL", status: .review),
        makeTask(id: "t-2", title: "Review backup script", status: .review),
        makeTask(id: "t-3", title: "Active task", status: .inProgress),
        makeTask(id: "t-4", title: "Done task", status: .done),
    ]
    let machines = [
        makeMachine(id: "m-local", name: "Mac Studio", status: .online),
        makeMachine(id: "m-vps", name: "Linux VPS", status: .online),
        makeMachine(id: "m-work", name: "Work Mac", status: .offline),
    ]

    let connected = KotoMindAnchorPresentation.build(
        hubConnectionState: makeConnectedHubState(),
        isHubConfigured: true,
        sidecar: KotoMindSidecarHealth(status: .ready, restartCount: 0),
        machines: machines,
        onlineMachineCount: 2,
        tasks: tasks,
        pendingDispatchProposalCount: 0
    )

    #expect(connected.isHubConnected == true)
    #expect(connected.hubStatusLabel == "在线")
    #expect(connected.reviewPendingTaskCount == 2)
    #expect(connected.reviewHintText == "2 待复查")
    #expect(connected.pendingDispatchProposalCount == 0)
    #expect(connected.showsDispatchProposalBadge == false)
    #expect(connected.subtitleText.contains("2/3 台在线"))

    let withM4Proposals = KotoMindAnchorPresentation.build(
        hubConnectionState: makeConnectedHubState(),
        isHubConfigured: true,
        sidecar: KotoMindSidecarHealth(status: .ready, restartCount: 0),
        machines: machines,
        onlineMachineCount: 2,
        tasks: tasks,
        pendingDispatchProposalCount: 3
    )
    #expect(withM4Proposals.pendingDispatchProposalCount == 3)
    #expect(withM4Proposals.showsDispatchProposalBadge == true)

    let unpaired = KotoMindAnchorPresentation.build(
        hubConnectionState: .unconfigured,
        isHubConfigured: false,
        sidecar: nil,
        machines: [],
        onlineMachineCount: 0,
        tasks: [],
        pendingDispatchProposalCount: 0
    )
    #expect(unpaired.isHubConnected == false)
    #expect(unpaired.isHubConfigured == false)
    #expect(unpaired.hubStatusLabel == "未配对")
    #expect(unpaired.reviewHintText == nil)

    let unauthorized = KotoMindAnchorPresentation.build(
        hubConnectionState: .unauthorized(
            KotoError(code: .unauthorized, message: "revoked", retryable: false)
        ),
        isHubConfigured: true,
        sidecar: nil,
        machines: [],
        onlineMachineCount: 0,
        tasks: [],
        pendingDispatchProposalCount: 0
    )
    #expect(unauthorized.isHubConnected == false)
    #expect(unauthorized.hubStatusLabel == "凭证已失效")
}

// MARK: - @koto:// Mention Detection & Cross-Machine Autocomplete

@Test func mentionQueryDetectionRespectsWordBoundariesAndCursorPosition() {
    let bare = KotoMindMentionAutocompleteEngine.detectActiveMention(in: "@")
    #expect(bare?.query == "")

    let afterSpace = KotoMindMentionAutocompleteEngine.detectActiveMention(in: "检查一下 @wal")
    #expect(afterSpace?.query == "wal")

    let email = KotoMindMentionAutocompleteEngine.detectActiveMention(in: "联系 dev@example.com")
    #expect(email == nil)

    let completedWithSpace = KotoMindMentionAutocompleteEngine.detectActiveMention(in: "查看 @wal 进展")
    #expect(completedWithSpace == nil)

    // Mid-sentence cursor right after "@proj"
    let midText = "先看 @proj 然后总结"
    let cursorAfterProj = ("先看 @proj" as NSString).length
    let midMention = KotoMindMentionAutocompleteEngine.detectActiveMention(
        in: midText,
        cursorUTF16Offset: cursorAfterProj
    )
    #expect(midMention?.query == "proj")
    if let midMention {
        let stripped = KotoMindMentionAutocompleteEngine.stripMentionToken(from: midText, mention: midMention)
        #expect(stripped == "先看  然后总结" || stripped == "先看 然后总结")
        let inserted = KotoMindMentionAutocompleteEngine.insertInlineReference(
            "koto://machine/m1/project/p1",
            into: midText,
            replacing: midMention
        )
        #expect(inserted.contains("@koto://machine/m1/project/p1"))
    }
}

@Test func mentionAutocompleteSearchesAcrossMachinesProjectsSessionsAndTasks() {
    let mLocal = makeMachine(id: "mach-home", name: "Home Mac", status: .online)
    let mRemote = makeMachine(id: "mach-vps", name: "Cloud VPS", status: .online)
    let mOffline = makeMachine(id: "mach-work", name: "Work Mac", status: .offline)

    let pHome = makeProject(id: "proj-koto", machineId: "mach-home", name: "Koto")
    let pVps = makeProject(id: "proj-infra", machineId: "mach-vps", name: "Infra")

    let s1 = makeCodingSession(
        id: "sess-wal",
        machineId: "mach-vps",
        projectId: "proj-infra",
        title: "Fix SQLite WAL spike",
        status: .running,
        branch: "fix/wal"
    )
    let s2 = makeCodingSession(
        id: "sess-ui",
        machineId: "mach-home",
        projectId: "proj-koto",
        title: "Polish sidebar",
        status: .idle,
        branch: "feat/ui"
    )
    let t1 = makeTask(
        id: "task-wal",
        title: "Investigate WAL checkpoint latency",
        status: .review,
        priority: .high,
        labels: ["sqlite"]
    )

    let allCandidates = KotoMindMentionAutocompleteEngine.candidates(
        query: "",
        machines: [mLocal, mRemote, mOffline],
        projects: [pHome, pVps],
        sessions: [s1, s2],
        tasks: [t1]
    )
    // Expects 2 sessions + 1 task + 2 projects + 3 machines = 8 candidates
    #expect(allCandidates.count == 8)
    #expect(allCandidates.contains(where: { $0.uri == "koto://machine/mach-vps/project/proj-infra/session/sess-wal" }))
    #expect(allCandidates.contains(where: { $0.uri == "koto://kanban/task-wal" }))
    #expect(allCandidates.contains(where: { $0.uri == "koto://machine/mach-home/project/proj-koto" }))
    #expect(allCandidates.contains(where: { $0.uri == "koto://machine/mach-vps" }))

    let walMatches = KotoMindMentionAutocompleteEngine.candidates(
        query: "wal",
        machines: [mLocal, mRemote, mOffline],
        projects: [pHome, pVps],
        sessions: [s1, s2],
        tasks: [t1]
    )
    #expect(walMatches.count == 2)
    #expect(walMatches.contains(where: { $0.kind == .session }))
    #expect(walMatches.contains(where: { $0.kind == .kanban }))

    let vpsMatches = KotoMindMentionAutocompleteEngine.candidates(
        query: "Cloud VPS",
        machines: [mLocal, mRemote, mOffline],
        projects: [pHome, pVps],
        sessions: [s1, s2],
        tasks: [t1]
    )
    let hasVpsMachine = vpsMatches.contains { candidate in
        candidate.kind == .machine && candidate.uri == "koto://machine/mach-vps"
    }
    let hasVpsSession = vpsMatches.contains { candidate in
        candidate.kind == .session
            && candidate.uri == "koto://machine/mach-vps/project/proj-infra/session/sess-wal"
    }
    #expect(hasVpsMachine)
    #expect(hasVpsSession)
}

// MARK: - koto:// URI Parsing & Clickable Chip Resolution

@Test func referenceParserHandlesAllContextKindsAndRejectsEnroll() {
    let sessionTarget = KotoMindReferenceParser.parse(
        uri: "@koto://machine/m-1/project/p-1/session/s-1"
    )
    #expect(sessionTarget == .codingSession(machineId: "m-1", projectId: "p-1", sessionId: "s-1"))

    let shortSession = KotoMindReferenceParser.parse(uri: "koto://session/s-99")
    #expect(shortSession == .codingSession(machineId: nil, projectId: nil, sessionId: "s-99"))

    let kanbanTarget = KotoMindReferenceParser.parse(uri: "koto://kanban/task-42")
    #expect(kanbanTarget == .kanbanTask(taskId: "task-42"))

    let projectTarget = KotoMindReferenceParser.parse(uri: "koto://machine/m-1/project/p-1")
    #expect(projectTarget == .project(machineId: "m-1", projectId: "p-1"))

    let machineTarget = KotoMindReferenceParser.parse(uri: "koto://machine/m-1")
    #expect(machineTarget == .machine(machineId: "m-1"))

    let enrollRejected = KotoMindReferenceParser.parse(
        uri: "koto://enroll?hub=https://hub.example.com&code=abc&role=client"
    )
    #expect(enrollRejected == nil)

    let extracted = KotoMindReferenceParser.extractReferenceURIs(
        from: "请结合 @koto://kanban/task-42 和 koto://machine/m-1/project/p-1/session/s-1，忽略 koto://enroll?hub=https://a&code=1&role=client。"
    )
    #expect(extracted == [
        "koto://kanban/task-42",
        "koto://machine/m-1/project/p-1/session/s-1",
    ])
}

@Test func referenceChipResolutionFormatsKnownAndMissingEntities() {
    let machine = makeMachine(id: "m-1", name: "MacBook Pro")
    let project = makeProject(id: "p-1", machineId: "m-1", name: "Koto")
    let session = makeCodingSession(id: "s-1", machineId: "m-1", projectId: "p-1", title: "Fix Mind Drawer")
    let task = makeTask(id: "task-7", title: "Audit Hermes Sidecar", status: .review)

    let sessionChip = KotoMindReferenceParser.resolveChipPresentation(
        uri: "koto://machine/m-1/project/p-1/session/s-1",
        machinesById: ["m-1": machine],
        projectsById: ["p-1": project],
        sessionsById: ["s-1": session],
        tasksById: ["task-7": task]
    )
    #expect(sessionChip.kind == .session)
    #expect(sessionChip.title == "Fix Mind Drawer")
    #expect(sessionChip.subtitle == "Koto · MacBook Pro")
    #expect(sessionChip.isUnavailable == false)

    let taskChip = KotoMindReferenceParser.resolveChipPresentation(
        uri: "koto://kanban/task-7",
        machinesById: ["m-1": machine],
        projectsById: ["p-1": project],
        sessionsById: ["s-1": session],
        tasksById: ["task-7": task]
    )
    #expect(taskChip.kind == .kanban)
    #expect(taskChip.title == "Audit Hermes Sidecar")
    #expect(taskChip.isUnavailable == false)

    let missingChip = KotoMindReferenceParser.resolveChipPresentation(
        uri: "koto://kanban/task-missing",
        machinesById: [:],
        projectsById: [:],
        sessionsById: [:],
        tasksById: [:]
    )
    #expect(missingChip.kind == .kanban)
    #expect(missingChip.title == "task-missing")
    #expect(missingChip.isUnavailable == true)
}

// MARK: - prompt.resolve_unknown & Mind Composer Gate

@Test func unknownTurnPresentationAndComposerGateBlockUnconfirmedReplay() {
    let unknown = KotoMindUnknownTurn(
        sessionId: "mind-1",
        admissionId: "adm-77",
        executionGeneration: 4,
        sequence: 12,
        authorityEpoch: 2,
        reason: "sidecar restarted while turn was streaming",
        detectedAt: "2026-04-10T10:05:00Z"
    )

    let banner = KotoMindUnknownTurnPresentation.build(
        from: unknown,
        isResolving: false,
        errorMessage: nil
    )
    #expect(banner.admissionId == "adm-77")
    #expect(banner.executionGeneration == 4)
    #expect(banner.canConfirm == true)
    #expect(banner.detailText.contains("sidecar restarted"))

    let blockedGate = KotoMindComposerGateState.evaluate(
        hubConnectionState: makeConnectedHubState(epochId: "hub-1"),
        bindingStatus: "online",
        hasUnknownTurn: true,
        draftText: "继续分析",
        pendingAttachmentCount: 0,
        stagedReferenceCount: 0,
        isSubmitting: false,
        isUploadingAttachments: false
    )
    #expect(blockedGate.canSend == false)
    #expect(blockedGate.isBlockedByUnknownTurn == true)

    let readyGate = KotoMindComposerGateState.evaluate(
        hubConnectionState: makeConnectedHubState(epochId: "hub-1"),
        bindingStatus: "online",
        hasUnknownTurn: false,
        draftText: "总结今天跨机进展",
        pendingAttachmentCount: 0,
        stagedReferenceCount: 0,
        isSubmitting: false,
        isUploadingAttachments: false
    )
    #expect(readyGate.canSend == true)
    #expect(readyGate.isReadOnly == false)

    let attachmentOnlyGate = KotoMindComposerGateState.evaluate(
        hubConnectionState: makeConnectedHubState(epochId: "hub-1"),
        bindingStatus: "online",
        hasUnknownTurn: false,
        draftText: "   ",
        pendingAttachmentCount: 1,
        stagedReferenceCount: 0,
        isSubmitting: false,
        isUploadingAttachments: false
    )
    #expect(attachmentOnlyGate.canSend == true)

    let agentOffline = KotoMindComposerGateState.evaluate(
        hubConnectionState: makeConnectedHubState(epochId: "hub-1"),
        bindingStatus: "offline",
        hasUnknownTurn: false,
        draftText: "hello",
        pendingAttachmentCount: 0,
        stagedReferenceCount: 0,
        isSubmitting: false,
        isUploadingAttachments: false
    )
    #expect(!agentOffline.canSend)
    #expect(agentOffline.offlineNotice?.contains("离线") == true)

    let offlineGate = KotoMindComposerGateState.evaluate(
        hubConnectionState: .disconnected,
        bindingStatus: nil,
        hasUnknownTurn: false,
        draftText: "hello",
        pendingAttachmentCount: 0,
        stagedReferenceCount: 0,
        isSubmitting: false,
        isUploadingAttachments: false
    )
    #expect(offlineGate.canSend == false)
    #expect(offlineGate.isReadOnly == true)
    #expect(offlineGate.offlineNotice != nil)
}

// MARK: - Kanban 3-Column Projection & Status Transitions

@Test func kanbanBoardProjectsAllStatusesIntoThreeColumnsWithReviewPinnedFirst() {
    let tasks = [
        makeTask(id: "t-done", title: "Finished refactor", status: .done, priority: .normal, updatedAt: "2026-04-10T12:00:00Z"),
        makeTask(id: "t-review", title: "Review benchmark", status: .review, priority: .high, updatedAt: "2026-04-10T11:00:00Z"),
        makeTask(id: "t-prog", title: "Run fuzz tests", status: .inProgress, priority: .urgent),
        makeTask(id: "t-todo-low", title: "Low prio todo", status: .todo, priority: .low),
        makeTask(id: "t-todo-urgent", title: "Urgent todo", status: .todo, priority: .urgent),
        makeTask(id: "t-sched", title: "Deferred check", status: .scheduled, priority: .normal, scheduledUntil: "2026-04-12T09:00:00Z"),
        makeTask(id: "t-blocked", title: "Waiting on CI", status: .blocked, priority: .high),
    ]

    let board = KotoKanbanBoardPresentation.build(tasks: tasks, includeDone: true, searchQuery: "")
    #expect(board.columns.count == 3)
    #expect(board.columns[0].kind == .todo)
    #expect(board.columns[1].kind == .inProgress)
    #expect(board.columns[2].kind == .reviewAndDone)

    // Todo column holds todo, scheduled, blocked; sorted with urgent before low
    #expect(board.columns[0].tasks.map(\.taskId).contains("t-sched"))
    #expect(board.columns[0].tasks.map(\.taskId).contains("t-blocked"))
    #expect(board.columns[0].tasks.first?.taskId == "t-todo-urgent")

    // In Progress column holds inProgress
    #expect(board.columns[1].tasks.map(\.taskId) == ["t-prog"])

    // Review & Done column pins Review ahead of Done even if Done has newer updatedAt
    #expect(board.columns[2].tasks.map(\.taskId) == ["t-review", "t-done"])
    #expect(board.reviewCount == 1)
    #expect(board.doneCount == 1)

    // Hiding done keeps Review visible and excludes Done
    let withoutDone = KotoKanbanBoardPresentation.build(tasks: tasks, includeDone: false, searchQuery: "")
    #expect(withoutDone.columns[2].tasks.map(\.taskId) == ["t-review"])

    // Search filters across title/labels
    let filtered = KotoKanbanBoardPresentation.build(tasks: tasks, includeDone: true, searchQuery: "benchmark")
    #expect(filtered.totalVisibleCount == 1)
    #expect(filtered.columns[2].tasks.map(\.taskId) == ["t-review"])

    // Core transition statuses align with protocol
    #expect(KotoKanbanTaskStatusPresentation.coreTransitionStatuses == [.todo, .inProgress, .review, .done])
}

// MARK: - Machine Posture & Mind Settings Diff

@Test func machinePostureAggregatesSafetyCeilingAndActiveSessionCounts() {
    let local = makeMachine(
        id: "m-local",
        name: "Mac Studio",
        status: .online,
        localCeiling: .readOnly,
        maxRuntimeMode: .auto,
        mindMaxRuntimeMode: .approvalRequired
    )
    let remote = makeMachine(
        id: "m-vps",
        name: "VPS",
        status: .degraded,
        localCeiling: .approveRequired,
        maxRuntimeMode: .autoAcceptEdits,
        mindMaxRuntimeMode: .autoAcceptEdits
    )

    let sessions = [
        makeCodingSession(id: "s-1", machineId: "m-local", projectId: "p-1", title: "Active 1", status: .running),
        makeCodingSession(id: "s-2", machineId: "m-local", projectId: "p-1", title: "Settled", status: .settled),
        makeCodingSession(id: "s-3", machineId: "m-vps", projectId: "p-2", title: "Needs Approval", status: .awaitingApproval, pendingRuntimeRequestCount: 1),
    ]
    let projects = [
        makeProject(id: "p-1", machineId: "m-local", name: "Koto"),
        makeProject(id: "p-2", machineId: "m-vps", name: "Hub"),
    ]

    let items = KotoMindMachinePosturePresentation.build(
        machines: [remote, local],
        projects: projects,
        sessions: sessions,
        localMachineId: "m-local",
        isLocalConnected: true,
        isHubConnected: true
    )

    #expect(items.count == 2)
    #expect(items[0].machineId == "m-local")
    #expect(items[0].isLocal == true)
    #expect(items[0].activeCodingSessionCount == 1)
    #expect(items[0].runningSessionCount == 1)
    #expect(items[0].localCeilingLabel == "只读")

    #expect(items[1].machineId == "m-vps")
    #expect(items[1].status == .degraded)
    #expect(items[1].activeCodingSessionCount == 1)
    #expect(items[1].pendingApprovalCount == 1)
    #expect(items[1].machineURI == "koto://machine/m-vps")
}

@Test func mindSettingsUpdateDiffNeverResendsMaskedKeyAndSupportsExplicitClear() {
    let current = makeMindSettings(
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "medium",
        apiKeyConfigured: true,
        apiKeyMasked: "sk-a****1111",
        soulMarkdown: "# Mind Soul"
    )

    let noOp = KotoMindSettingsPresentation.buildUpdateParams(
        current: current,
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "medium",
        newApiKeyDraft: "",
        shouldClearApiKey: false,
        soulMarkdown: "# Mind Soul"
    )
    #expect(noOp == nil)

    let soulOnly = KotoMindSettingsPresentation.buildUpdateParams(
        current: current,
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "medium",
        newApiKeyDraft: "",
        shouldClearApiKey: false,
        soulMarkdown: "# Updated Soul"
    )
    #expect(soulOnly?.soulMarkdown == "# Updated Soul")
    #expect(soulOnly?.apiKey == nil)
    #expect(soulOnly?.model == nil)

    let clearKey = KotoMindSettingsPresentation.buildUpdateParams(
        current: current,
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "medium",
        newApiKeyDraft: "",
        shouldClearApiKey: true,
        soulMarkdown: "# Mind Soul"
    )
    #expect(clearKey?.apiKey == "")
    #expect(clearKey?.apiKeyProvider == "anthropic")
}

@Test func mindSettingsAllowsResettingReasoningEffortToDefaultEmptyString() {
    let currentHigh = makeMindSettings(
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "high",
        soulMarkdown: "# Mind Soul"
    )

    let resetParams = KotoMindSettingsPresentation.buildUpdateParams(
        current: currentHigh,
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "",
        newApiKeyDraft: "",
        shouldClearApiKey: false,
        soulMarkdown: "# Mind Soul"
    )
    #expect(resetParams != nil)
    #expect(resetParams?.reasoningEffort == "")
    #expect(resetParams?.model == nil)
    #expect(resetParams?.provider == nil)
    #expect(resetParams?.apiKey == nil)
    #expect(resetParams?.soulMarkdown == nil)

    // When reasoningEffort is already unset (nil), selecting "" is a no-op
    let currentDefault = makeMindSettings(
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: nil,
        soulMarkdown: "# Mind Soul"
    )
    let noOpDefault = KotoMindSettingsPresentation.buildUpdateParams(
        current: currentDefault,
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "",
        newApiKeyDraft: "",
        shouldClearApiKey: false,
        soulMarkdown: "# Mind Soul"
    )
    #expect(noOpDefault == nil)
}

@Test func mindSettingsApiKeyStatusMatchesEditedProviderDraft() {
    let settings = makeMindSettings(
        provider: "anthropic",
        apiKeyConfigured: true,
        apiKeyMasked: "sk-a****1111",
        apiKeySource: .user,
        providerKeys: [
            KotoMindProviderApiKeyStatus(
                provider: "anthropic",
                configured: true,
                maskedKey: "sk-a****1111",
                source: .user
            ),
            KotoMindProviderApiKeyStatus(
                provider: "openai",
                configured: true,
                maskedKey: "sk-o****2222",
                source: .envSeed
            ),
        ]
    )

    let anthropicStatus = KotoMindSettingsPresentation.apiKeyStatus(
        forProviderDraft: "anthropic",
        in: settings
    )
    #expect(anthropicStatus.configured == true)
    #expect(anthropicStatus.maskedKey == "sk-a****1111")
    #expect(anthropicStatus.source == .user)

    let openaiStatus = KotoMindSettingsPresentation.apiKeyStatus(
        forProviderDraft: "OpenAI",
        in: settings
    )
    #expect(openaiStatus.configured == true)
    #expect(openaiStatus.maskedKey == "sk-o****2222")
    #expect(openaiStatus.source == .envSeed)
    #expect(openaiStatus.summaryText.contains("sk-o****2222"))

    let unconfiguredStatus = KotoMindSettingsPresentation.apiKeyStatus(
        forProviderDraft: "deepseek",
        in: settings
    )
    #expect(unconfiguredStatus.configured == false)
    #expect(unconfiguredStatus.maskedKey == nil)
    #expect(unconfiguredStatus.source == .unset)
    #expect(unconfiguredStatus.summaryText == "未配置")
}

@Test func kanbanScheduleISO8601FormattingAndParsingRoundTrips() {
    let parsedStandard = KotoKanbanTaskStatusPresentation.parseISO8601("2026-04-12T09:30:00Z")
    #expect(parsedStandard != nil)
    if let parsedStandard {
        #expect(KotoKanbanTaskStatusPresentation.formatISO8601Until(parsedStandard) == "2026-04-12T09:30:00Z")
    }

    let parsedFractional = KotoKanbanTaskStatusPresentation.parseISO8601("2026-04-12T09:30:00.456Z")
    #expect(parsedFractional != nil)

    #expect(KotoKanbanTaskStatusPresentation.parseISO8601(nil) == nil)
    #expect(KotoKanbanTaskStatusPresentation.parseISO8601("not-a-date") == nil)

    let summary = KotoKanbanTaskStatusPresentation.formatScheduledSummary(isoTimestamp: "2026-04-12T09:30:00Z")
    #expect(summary != nil)
    #expect(summary?.count == 11) // "MM-dd HH:mm"
    #expect(KotoKanbanTaskStatusPresentation.formatScheduledSummary(isoTimestamp: "invalid") == "invalid")
    #expect(KotoKanbanTaskStatusPresentation.formatScheduledSummary(isoTimestamp: nil) == nil)
}

@Test func mindTurnGroupingCollapsesHistoricalMultiStepTurnAndPreservesToolNamesAndReply() {
    let entries: [MindTranscriptEntry] = [
        MindTranscriptEntry(
            id: "u1",
            turnId: "turn-1",
            timestamp: "2026-04-12T09:00:00Z",
            kind: .userMessage(
                text: "帮我检查项目状态",
                references: [],
                resolvedReferences: [],
                clientActionId: nil,
                deliveryState: .confirmed(seq: 1)
            )
        ),
        MindTranscriptEntry(
            id: "a1-think",
            turnId: "turn-1",
            timestamp: "2026-04-12T09:00:01Z",
            kind: .assistantMessage(text: "", reasoning: "先列出活跃会话和任务看板", status: nil)
        ),
        MindTranscriptEntry(
            id: "t1",
            turnId: "turn-1",
            timestamp: "2026-04-12T09:00:02Z",
            kind: .toolMessage(toolName: "list_sessions", toolCallId: "tc-1", text: "2 active sessions")
        ),
        MindTranscriptEntry(
            id: "t2",
            turnId: "turn-1",
            timestamp: "2026-04-12T09:00:03Z",
            kind: .toolMessage(toolName: "get_kanban_tasks", toolCallId: "tc-2", text: "3 open tasks")
        ),
        MindTranscriptEntry(
            id: "a1-final",
            turnId: "turn-1",
            timestamp: "2026-04-12T09:00:05Z",
            kind: .assistantMessage(
                text: "当前有 2 个活跃会话和 3 个待处理任务。",
                reasoning: "汇总结果回复用户",
                status: nil
            )
        ),
    ]

    let segments = KotoMindTurnGrouping.group(entries: entries)
    #expect(segments.count == 2)

    guard case .userMessage(let userEntry) = segments[0] else {
        Issue.record("Expected first segment to be userMessage")
        return
    }
    #expect(userEntry.id == "u1")

    guard case .assistantTurn(let group) = segments[1] else {
        Issue.record("Expected second segment to be assistantTurn")
        return
    }
    #expect(group.isCollapsedByDefault == true)
    #expect(group.hasWorkItems == true)
    #expect(group.thinkingStepCount == 2)
    #expect(group.toolCallCount == 2)
    #expect(group.workSummaryText == "已思考并调用 2 个工具")
    #expect(group.finalReplyText == "当前有 2 个活跃会话和 3 个待处理任务。")
    #expect(group.finalReplyEntryId == "a1-final")

    let toolTitles = group.workItems.compactMap { item -> String? in
        if case .toolCall(_, let summary) = item { return summary.title }
        return nil
    }
    #expect(toolTitles == ["list_sessions", "get_kanban_tasks"])
}

@Test func mindTurnGroupingKeepsFreshlyCompletedTurnExpandedAndHandlesPlainReply() {
    let entries: [MindTranscriptEntry] = [
        MindTranscriptEntry(
            id: "u1",
            turnId: "turn-old",
            timestamp: "2026-04-12T09:00:00Z",
            kind: .userMessage(
                text: "你好",
                references: [],
                resolvedReferences: [],
                clientActionId: nil,
                deliveryState: .confirmed(seq: 1)
            )
        ),
        MindTranscriptEntry(
            id: "a1",
            turnId: "turn-old",
            timestamp: "2026-04-12T09:00:01Z",
            kind: .assistantMessage(text: "你好，有什么可以帮你？", reasoning: nil, status: nil)
        ),
        MindTranscriptEntry(
            id: "u2",
            turnId: "turn-live",
            timestamp: "2026-04-12T09:01:00Z",
            kind: .userMessage(
                text: "查下设备",
                references: [],
                resolvedReferences: [],
                clientActionId: nil,
                deliveryState: .confirmed(seq: 2)
            )
        ),
        MindTranscriptEntry(
            id: "t2",
            turnId: "turn-live",
            timestamp: "2026-04-12T09:01:01Z",
            kind: .toolMessage(toolName: "list_machines", toolCallId: "tc-9", text: "MacBook Pro online")
        ),
        MindTranscriptEntry(
            id: "a2",
            turnId: "turn-live",
            timestamp: "2026-04-12T09:01:02Z",
            kind: .assistantMessage(text: "MacBook Pro 当前在线。", reasoning: nil, status: nil)
        ),
    ]

    let segments = KotoMindTurnGrouping.group(
        entries: entries,
        freshlyCompletedTurnIds: ["turn-live"]
    )
    #expect(segments.count == 4)

    if case .assistantTurn(let plainGroup) = segments[1] {
        #expect(plainGroup.hasWorkItems == false)
        #expect(plainGroup.finalReplyText == "你好，有什么可以帮你？")
    } else {
        Issue.record("Expected plain assistant turn")
    }

    if case .assistantTurn(let liveGroup) = segments[3] {
        #expect(liveGroup.isCollapsedByDefault == false)
        #expect(liveGroup.toolCallCount == 1)
        #expect(liveGroup.workSummaryText == "已调用 1 个工具")
        #expect(liveGroup.finalReplyText == "MacBook Pro 当前在线。")
    } else {
        Issue.record("Expected freshly completed assistant turn")
    }
}

@Test func stripInjectedContextPrefixMirrorsHubNormalization() {
    let plain = "帮我检查一下今天的构建状态"
    #expect(KotoMindPresentation.stripInjectedContextPrefix(plain) == plain)

    let inline = "Why does [Koto Focused Context References] appear in logs?"
    #expect(KotoMindPresentation.stripInjectedContextPrefix(inline) == inline)

    let notFollowedByNewline = "[Koto Focused Context References] is mentioned here\n\nSecond paragraph"
    #expect(KotoMindPresentation.stripInjectedContextPrefix(notFollowedByNewline) == notFollowedByNewline)

    let injected = [
        "[Koto Focused Context References]",
        "The user attached or pinned the following cross-machine Koto objects for this turn:",
        "- [project | pinned] Koto (koto://machine/m1/project/p1)",
        "  machine:MacBook (online) | root:/Users/dev/Koto",
        "- [session | referenced] \"Fix UI\" (koto://machine/m1/project/p1/session/s1)",
        "  Status: idle | Harness: claude",
        "",
        "帮我总结一下当前进度",
        "",
        "顺便列出下一步计划",
    ].joined(separator: "\n")

    #expect(
        KotoMindPresentation.stripInjectedContextPrefix(injected)
            == "帮我总结一下当前进度\n\n顺便列出下一步计划"
    )

    let crlfInjected = "[Koto Focused Context References]\r\nThe user attached or pinned:\r\n- [machine | pinned] Mac\r\n\r\n你好"
    #expect(KotoMindPresentation.stripInjectedContextPrefix(crlfInjected) == "你好")

    let emptyRemainder = "[Koto Focused Context References]\n- [machine | pinned] Mac\n\n   \n"
    #expect(KotoMindPresentation.stripInjectedContextPrefix(emptyRemainder) == emptyRemainder)

    let noDoubleNewline = "[Koto Focused Context References]\n- [machine | pinned] Mac"
    #expect(KotoMindPresentation.stripInjectedContextPrefix(noDoubleNewline) == noDoubleNewline)
}

@Test func mindInlineReferencesPreserveTextAndSkipCodeAndExternalLinks() {
    let parts = KotoMindReferenceParser.inlineContent(
        "[本机](koto://machine/m-1) 能看到吗？\n@koto://kanban/t-2，`koto://machine/example` [网站](https://example.com)"
    )
    let links = parts.compactMap { part -> String? in
        if case .reference(let uri, _) = part { return uri }
        return nil
    }
    #expect(links == ["koto://machine/m-1", "koto://kanban/t-2"])
    #expect(parts.first == .reference(uri: "koto://machine/m-1", label: "本机"))
    let body = parts.reduce(into: AttributedString()) { result, part in
        if case .text(let text) = part { result.append(text) }
    }
    #expect(String(body.characters) == " 能看到吗？\n，koto://machine/example 网站")
    #expect(body.runs.contains { $0.link?.host == "example.com" })
}

@Test func mindInlineAttachmentsCoexistWithRemoteMentionsAndRejectInvalidIDs() {
    let parts = KotoMindReferenceParser.inlineContent(
        "看[照片.png](koto-attachment://file/a_1) @koto://machine/m/project/p/session/s [无效](koto-attachment://file/a/b)"
    )
    #expect(parts.contains(.attachment(id: "a_1", label: "照片.png")))
    #expect(parts.contains(.reference(uri: "koto://machine/m/project/p/session/s", label: nil)))
    #expect(parts.last == .text(AttributedString("无效")))
}

@Test func mindLegacyReferencesJoinBodyOnceWithoutMovingExistingMentions() {
    let parts = KotoMindReferenceParser.inlineContent(
        "[本机](koto://machine/m)正文",
        additionalURIs: ["koto://machine/m", "koto://kanban/t", "koto://kanban/t", "https://example.com"]
    )
    #expect(parts == [
        .reference(uri: "koto://machine/m", label: "本机"),
        .text(AttributedString("正文")), .text(AttributedString(" ")),
        .reference(uri: "koto://kanban/t", label: nil)
    ])
}

@Test func mindDeliveryFailurePresentationUsesChineseCopyAndDistinguishesExplicitVsUnknownOutcome() {
    // Explicit failure: rate limited with raw English backend message -> localized Chinese + 重试 / 退回编辑
    let explicit = KotoMindDeliveryFailurePresentation.build(
        error: KotoError(code: .rateLimited, message: "Sidecar busy", retryable: true),
        isReconciling: false,
        hasReconciled: false,
        isHubConnected: true,
        assistantDisplayName: "小K"
    )
    #expect(!explicit.isUnknownOutcome)
    #expect(!explicit.message.contains("Sidecar"))
    #expect(!explicit.message.contains("busy"))
    #expect(!explicit.showsReconcileAction)
    #expect(explicit.showsRetryAction)
    #expect(explicit.retryButtonTitle == "重试")
    #expect(explicit.canRetry)
    #expect(explicit.showsEditBackAction)
    #expect(explicit.editBackButtonTitle == "退回编辑")
    #expect(explicit.canEditBack)

    // Explicit failure: sidecar internal error uses dynamic assistant display name without leaking English
    let sidecarErr = KotoMindDeliveryFailurePresentation.build(
        error: KotoError(code: .internalError, message: "Hermes sidecar crashed: ECONNREFUSED", retryable: true),
        isReconciling: false,
        hasReconciled: false,
        isHubConnected: true,
        assistantDisplayName: "小K"
    )
    #expect(!sidecarErr.isUnknownOutcome)
    #expect(sidecarErr.message.contains("小K"))
    #expect(!sidecarErr.message.contains("Hermes"))
    #expect(!sidecarErr.message.contains("ECONNREFUSED"))

    // Unknown outcome (timeout): before reconcile -> only 核对发送结果 / 退回编辑 (no direct retry)
    let timeoutUnchecked = KotoMindDeliveryFailurePresentation.build(
        error: KotoError(code: .timeout, message: "Request timed out after 15s", retryable: true),
        isReconciling: false,
        hasReconciled: false,
        isHubConnected: true
    )
    #expect(timeoutUnchecked.isUnknownOutcome)
    #expect(!timeoutUnchecked.message.contains("Request"))
    #expect(timeoutUnchecked.showsReconcileAction)
    #expect(timeoutUnchecked.reconcileButtonTitle == "核对发送结果")
    #expect(timeoutUnchecked.canReconcile)
    #expect(!timeoutUnchecked.showsRetryAction)
    #expect(timeoutUnchecked.showsEditBackAction)

    // Unknown outcome while reconciling
    let reconciling = KotoMindDeliveryFailurePresentation.build(
        error: KotoError(code: .machineDisconnected, message: "Socket closed", retryable: true),
        isReconciling: true,
        hasReconciled: false,
        isHubConnected: true
    )
    #expect(reconciling.isUnknownOutcome)
    #expect(reconciling.reconcileButtonTitle == "正在核对…")
    #expect(!reconciling.canReconcile)
    #expect(!reconciling.canEditBack)

    // Unknown outcome after reconcile found no receipt -> allows 重新发送 + 退回编辑
    let timeoutChecked = KotoMindDeliveryFailurePresentation.build(
        error: KotoError(code: .timeout, message: "timeout", retryable: true),
        isReconciling: false,
        hasReconciled: true,
        isHubConnected: true
    )
    #expect(timeoutChecked.isUnknownOutcome)
    #expect(timeoutChecked.showsReconcileAction)
    #expect(timeoutChecked.showsRetryAction)
    #expect(timeoutChecked.retryButtonTitle == "重新发送")
    #expect(timeoutChecked.canRetry)

    // Offline Hub disables network actions but keeps 退回编辑 enabled
    let offline = KotoMindDeliveryFailurePresentation.build(
        error: KotoError(code: .internalError, message: "Client is disconnected", retryable: true),
        isReconciling: false,
        hasReconciled: false,
        isHubConnected: false
    )
    #expect(!offline.canRetry)
    #expect(!offline.canReconcile)
    #expect(offline.canEditBack)
    #expect(!offline.message.contains("Client"))
}
