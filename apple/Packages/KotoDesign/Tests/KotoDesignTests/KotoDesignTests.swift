import Foundation
import KotoCore
import KotoProtocol
import Testing
@testable import KotoDesign

private func makeTestProject(
    id: String = "proj-1",
    name: String = "Koto",
    rootPath: String = "/Users/dev/Koto"
) -> KotoProject {
    KotoProject(
        projectId: id,
        machineId: "mach-local",
        rootPath: rootPath,
        name: name,
        createdAt: "2026-04-10T10:00:00Z",
        updatedAt: "2026-04-10T10:00:00Z"
    )
}

private func makeTestSession(
    id: String,
    projectId: String = "proj-1",
    harnessId: KotoHarnessId = .antigravity,
    title: String = "Implement workbench",
    branch: String? = nil,
    status: KotoCodingSessionStatus = .idle,
    pendingRuntimeRequestCount: Int = 0,
    lastActivityAt: String = "2026-04-10T10:00:00Z"
) -> KotoCodingSession {
    KotoCodingSession(
        sessionId: id,
        projectId: projectId,
        machineId: "mach-local",
        harnessId: harnessId,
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
            steerTurn: false,
            requestPermission: true,
            thinkingStream: true,
            planStream: false,
            diffStream: false,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false
        ),
        sessionSeq: 1,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: pendingRuntimeRequestCount,
        harnessLoaded: true,
        createdAt: "2026-04-10T09:00:00Z",
        updatedAt: lastActivityAt,
        lastActivityAt: lastActivityAt
    )
}

@Test func designTokensMatchBaseline() {
    #expect(KotoDesignTokens.accentHex == "#1680F3")
    #expect(KotoDesignTokens.cornerRadii == [2, 4, 6, 8, 12, 14, 16, 20])
    #expect(KotoDesignTokens.Radius.xs == 2)
    #expect(KotoDesignTokens.Radius.sm == 4)
    #expect(KotoDesignTokens.Radius.md == 6)
    #expect(KotoDesignTokens.Radius.base == 8)
    #expect(KotoDesignTokens.Radius.menuRow == 10)
    #expect(KotoDesignTokens.Radius.lg == 12)
    #expect(KotoDesignTokens.Radius.xl == 14)
    #expect(KotoDesignTokens.Radius.xxl == 16)
    #expect(KotoDesignTokens.Radius.bubble == 18)
    #expect(KotoDesignTokens.Radius.bubbleGrouped == 6)
    #expect(KotoDesignTokens.Radius.pill == 20)
    #expect(KotoDesignTokens.Radius.modal == 20)
    #expect(KotoDesignTokens.Radius.composer == 22)
    #expect(KotoDesignTokens.Radius.settingsCard == 24)
    // Concentric radius rule: menu outer (16) - inner padding (6) == menuRow (10)
    #expect(KotoDesignTokens.Radius.xxl - KotoDesignTokens.Spacing.xs == KotoDesignTokens.Radius.menuRow)
    #expect(KotoDesignTokens.Radius.composer - KotoDesignTokens.Spacing.md == KotoDesignTokens.Radius.menuRow)
    // Monotonic zero-tint dark surface hierarchy: sidebar < canvas < pane < elevated
    #expect(KotoGeneratedTokens.Surfaces.sidebar.dark.rgb == 0x0E0E0E)
    #expect(KotoGeneratedTokens.Surfaces.canvas.dark.rgb == 0x121212)
    #expect(KotoGeneratedTokens.Surfaces.pane.dark.rgb == 0x161616)
    #expect(KotoGeneratedTokens.Surfaces.elevated.dark.rgb == 0x1F1F1F)
    // Grouped bubble radii tighten shared inner corners to 6pt
    let middleAgent = KotoBubbleCornerRadii.radii(
        isUser: false,
        continuedFromPrevious: true,
        continuedToNext: true
    )
    #expect(middleAgent.topLeading == 6)
    #expect(middleAgent.bottomLeading == 6)
    #expect(middleAgent.topTrailing == 18)
    #expect(middleAgent.bottomTrailing == 18)
}

@Test func harnessDescriptorsCoverAllHarnesses() {
    #expect(KotoHarnessDescriptor.descriptor(for: .antigravity).displayName == "Antigravity")
    #expect(KotoHarnessDescriptor.descriptor(for: .codex).displayName == "Codex")
    #expect(KotoHarnessDescriptor.descriptor(for: .claude).displayName == "Claude")
    #expect(KotoHarnessDescriptor.descriptor(for: .cursor).displayName == "Grok Build")
    #expect(KotoHarnessDescriptor.descriptor(for: .cursor).icon == .cube)
    #expect(KotoHarnessDescriptor.descriptor(for: .acp).displayName == "ACP")
    #expect(KotoHarnessDescriptor.descriptor(for: .unknown("custom-acp")).displayName == "custom-acp")
    #expect(KotoHarnessDescriptor.formatStartingLabel(for: .cursor) == "正在启动 Grok Build")
}

@Test func bundledHarnessBrandIconsExistAndLoad() throws {
    let cases: [(KotoHarnessId, String, Bool)] = [
        (.antigravity, "harness-antigravity", false),
        (.claude, "harness-claude", false),
        (.codex, "harness-codex", true),
        (.cursor, "harness-cursor", true),
    ]

    for (harnessId, expectedAsset, expectedTemplate) in cases {
        let descriptor = KotoHarnessDescriptor.descriptor(for: harnessId)
        #expect(descriptor.brandAssetName == expectedAsset)
        #expect(descriptor.usesTemplateRendering == expectedTemplate)

        let url = try #require(KotoHarnessDescriptor.brandImageURL(for: harnessId))
        let data = try Data(contentsOf: url)
        #expect(data.count > 100)
        // Verify PNG magic header (\x89PNG)
        #expect(Array(data.prefix(4)) == [0x89, 0x50, 0x4E, 0x47])
    }

    #expect(KotoHarnessDescriptor.brandImageURL(for: .unknown("custom")) == nil)
}

@MainActor
@Test func sidebarGrouperPartitionsAndSortsSessions() {
    let project = makeTestProject(id: "proj-1", name: "Koto")
    let s1 = makeTestSession(
        id: "s-approval",
        title: "Need approval",
        status: .awaitingApproval,
        pendingRuntimeRequestCount: 1,
        lastActivityAt: "2026-04-10T10:05:00Z"
    )
    let s2 = makeTestSession(
        id: "s-failed",
        title: "Failed build",
        status: .failed,
        lastActivityAt: "2026-04-10T10:02:00Z"
    )
    let s3 = makeTestSession(
        id: "s-running",
        title: "Streaming turn",
        status: .running,
        lastActivityAt: "2026-04-10T10:08:00Z"
    )
    let s4 = makeTestSession(
        id: "s-idle",
        title: "Idle ready",
        status: .idle,
        lastActivityAt: "2026-04-10T10:01:00Z"
    )
    let s5 = makeTestSession(
        id: "s-settled",
        title: "Settled task",
        status: .settled,
        lastActivityAt: "2026-04-10T09:45:00Z"
    )
    let s6 = makeTestSession(
        id: "s-archived",
        title: "Done task",
        status: .archived,
        lastActivityAt: "2026-04-10T09:30:00Z"
    )

    let sections = KotoSessionSidebarGrouper.sections(
        sessions: [s4, s6, s5, s2, s3, s1],
        projectsById: [project.projectId: project],
        searchQuery: ""
    )

    #expect(sections.map(\.group) == [.needsAttention, .inProgress, .completed])
    #expect(sections[0].sessions.map(\.sessionId) == ["s-approval", "s-failed"])
    #expect(sections[1].sessions.map(\.sessionId) == ["s-running", "s-idle"])
    #expect(sections[2].sessions.map(\.sessionId) == ["s-settled", "s-archived"])
    #expect(KotoSessionSidebarGroup.completed.isCollapsibleByDefault == true)
    #expect(KotoSessionSidebarGroup.needsAttention.isCollapsibleByDefault == false)
    #expect(KotoSessionStatusBadge.presentation(for: .settled, pendingRuntimeRequestCount: 0).label == "已完成")
}

@Test func sidebarGrouperFiltersByTitleProjectHarnessAndBranch() {
    let projectA = makeTestProject(id: "p-a", name: "AlphaRepo", rootPath: "/code/alpha")
    let projectB = makeTestProject(id: "p-b", name: "BetaRepo", rootPath: "/code/beta")
    let sA = makeTestSession(id: "s-a", projectId: "p-a", harnessId: .antigravity, title: "Fix parser", branch: "feat/auth-retry")
    let sB = makeTestSession(id: "s-b", projectId: "p-b", harnessId: .codex, title: "Refactor UI", branch: "fix/sidebar-scroll")

    let byProject = KotoSessionSidebarGrouper.sections(
        sessions: [sA, sB],
        projectsById: ["p-a": projectA, "p-b": projectB],
        searchQuery: "alpha"
    )
    #expect(byProject.flatMap(\.sessions).map(\.sessionId) == ["s-a"])

    let byHarness = KotoSessionSidebarGrouper.sections(
        sessions: [sA, sB],
        projectsById: ["p-a": projectA, "p-b": projectB],
        searchQuery: "codex"
    )
    #expect(byHarness.flatMap(\.sessions).map(\.sessionId) == ["s-b"])

    let byBranch = KotoSessionSidebarGrouper.sections(
        sessions: [sA, sB],
        projectsById: ["p-a": projectA, "p-b": projectB],
        searchQuery: "auth-retry"
    )
    #expect(byBranch.flatMap(\.sessions).map(\.sessionId) == ["s-a"])
}

@Test func sessionSearchResultAssignsSequentialIndicesAndCmd1Through9Shortcuts() {
    let project = makeTestProject(id: "p-1", name: "Koto")
    var sessions: [KotoCodingSession] = []

    // 1 needsAttention, 9 inProgress, 1 completed => 11 total sessions
    sessions.append(
        makeTestSession(
            id: "s-attn",
            title: "Approval needed",
            status: .awaitingApproval,
            lastActivityAt: "2026-04-10T10:15:00Z"
        )
    )
    for i in 1...9 {
        let minute = String(format: "%02d", 10 + i)
        sessions.append(
            makeTestSession(
                id: "s-run-\(i)",
                title: "Session \(i)",
                status: .idle,
                lastActivityAt: "2026-04-10T10:\(minute):00Z"
            )
        )
    }
    sessions.append(
        makeTestSession(
            id: "s-done",
            title: "Completed session",
            status: .settled,
            lastActivityAt: "2026-04-10T09:00:00Z"
        )
    )

    let result = KotoSessionSidebarGrouper.searchResult(
        sessions: sessions,
        projectsById: [project.projectId: project],
        searchQuery: ""
    )

    #expect(result.sections.map(\.group) == [.needsAttention, .inProgress, .completed])
    #expect(result.flatItems.count == 11)
    #expect(result.flatItems.map(\.globalIndex) == Array(0..<11))
    #expect(result.flatItems.prefix(9).map(\.shortcutNumber) == [1, 2, 3, 4, 5, 6, 7, 8, 9])
    #expect(result.flatItems[9].shortcutNumber == nil)
    #expect(result.flatItems[10].shortcutNumber == nil)
    #expect(result.sections[0].items.first?.shortcutNumber == 1)
    #expect(result.sections[1].items.first?.shortcutNumber == 2)
}

@Test func sidebarSessionPresentationFormatsMetadataAndSearchSubtitles() {
    #expect(
        KotoSidebarSessionPresentation.rowMetadataText(
            projectName: "Koto",
            machineName: "MacBook Pro",
            isRemoteOffline: false
        ) == "Koto · MacBook Pro"
    )
    #expect(
        KotoSidebarSessionPresentation.rowMetadataText(
            projectName: "Koto",
            machineName: "Linux Box",
            isRemoteOffline: true
        ) == "Koto · Linux Box · 离线"
    )
    #expect(
        KotoSidebarSessionPresentation.searchSubtitleText(
            projectName: "Koto",
            machineName: "MacBook Pro",
            branch: "feat/sidebar",
            isRemoteOffline: false
        ) == "Koto · MacBook Pro · feat/sidebar"
    )
    #expect(
        KotoSidebarSessionPresentation.searchSubtitleText(
            projectName: "Koto",
            machineName: "Linux Box",
            branch: "   ",
            isRemoteOffline: true
        ) == "Koto · Linux Box · 离线"
    )
}

@Test func composerGateDisablesWriteWhenOfflineAndRequiresProjectForNewSession() {
    let connectedInfo = ConnectedMachineInfo(
        machineId: "mach-local",
        ownerId: "owner-1",
        epochId: "epoch-1",
        protocolVersion: 1,
        peerRole: .machine,
        negotiatedCapabilities: ["sessions"]
    )

    let offline = KotoComposerGateState.evaluate(
        connectionState: .reconnecting(attempt: 2, nextRetryIn: .seconds(2), lastError: "refused"),
        draftText: "Hello",
        target: .existingSession(sessionId: "s-1")
    )
    #expect(offline.canSend == false)
    #expect(offline.isReadOnly == true)
    #expect(offline.offlineNotice != nil)

    let noProject = KotoComposerGateState.evaluate(
        connectionState: .connected(connectedInfo),
        draftText: "Start session",
        target: .newSession(projectId: nil)
    )
    #expect(noProject.canSend == false)
    #expect(noProject.isReadOnly == false)

    let readyNew = KotoComposerGateState.evaluate(
        connectionState: .connected(connectedInfo),
        draftText: "Start session",
        target: .newSession(projectId: "proj-1")
    )
    #expect(readyNew.canSend == true)
    #expect(readyNew.offlineNotice == nil)

    let emptyPrompt = KotoComposerGateState.evaluate(
        connectionState: .connected(connectedInfo),
        draftText: "   \n  ",
        target: .existingSession(sessionId: "s-1")
    )
    #expect(emptyPrompt.canSend == false)
}

@Test func timelinePresentationDeduplicatesCommittedToolCallsFromActiveDraft() {
    let committedTool = KotoToolCallSummary(
        toolCallId: "tc-1",
        title: "Read file",
        kind: "read",
        status: .completed
    )
    let liveTool = KotoToolCallSummary(
        toolCallId: "tc-2",
        title: "Run tests",
        kind: "command",
        status: .inProgress
    )

    let detail = SessionDetailState(
        sessionId: "s-1",
        transcript: [
            TranscriptEntry(
                id: "action:act-1",
                seq: nil,
                turnId: nil,
                timestamp: "2026-04-10T10:00:00Z",
                kind: .userMessage(text: "Run suite", attachments: [], clientActionId: "act-1", deliveryState: .pending)
            ),
            TranscriptEntry(
                id: "seq:2",
                seq: 2,
                turnId: "turn-1",
                timestamp: "2026-04-10T10:00:01Z",
                kind: .toolCall(committedTool)
            ),
        ],
        activeDraft: ActiveTurnDraft(
            sessionId: "s-1",
            turnId: "turn-1",
            text: "Working on it...",
            thinking: "Checking tests",
            toolCalls: [committedTool, liveTool],
            lastChunkIndex: 3
        )
    )

    let session = makeTestSession(id: "s-1", status: .running)
    let timeline = KotoTimelinePresentation.build(from: detail, session: session)

    #expect(timeline.entries.count == 2)
    #expect(timeline.activeStream?.markdown == "Working on it...")
    #expect(timeline.activeStream?.thinking == "Checking tests")
    #expect(timeline.activeStream?.toolCalls.map(\.toolCallId) == ["tc-2"])
    #expect(timeline.activeStream?.isRunning == true)
}

@Test func jsonFormatterAndRelativeTimeFormatter() {
    #expect(KotoJSONDisplayFormatter.format(.null) == nil)
    #expect(KotoJSONDisplayFormatter.format(.string("  hello  ")) == "hello")
    let formattedObj = KotoJSONDisplayFormatter.format(.object(["path": .string("README.md")]))
    #expect(formattedObj?.contains("README.md") == true)

    let longString = String(repeating: "a", count: 50)
    let truncated = KotoJSONDisplayFormatter.format(.string(longString), maxLength: 10)
    #expect(truncated?.contains("已截断") == true)

    let formatter = ISO8601DateFormatter()
    let now = formatter.date(from: "2026-04-10T12:00:00Z")!
    #expect(KotoRelativeTimeFormatter.format(isoTimestamp: "2026-04-10T11:59:45Z", now: now) == "刚刚")
    #expect(KotoRelativeTimeFormatter.format(isoTimestamp: "2026-04-10T11:55:00Z", now: now) == "5分钟前")
    #expect(KotoRelativeTimeFormatter.format(isoTimestamp: "2026-04-10T09:00:00Z", now: now) == "3小时前")
    #expect(KotoRelativeTimeFormatter.format(isoTimestamp: "2026-04-09T12:00:00Z", now: now) == "昨天")
}

@Test func timelinePresentationGroupsConsecutiveToolCalls() {
    let tc1 = KotoToolCallSummary(toolCallId: "tc-1", title: "Read file", kind: "read", status: .completed)
    let tc2 = KotoToolCallSummary(toolCallId: "tc-2", title: "Edit file", kind: "edit", status: .completed)
    let tc3 = KotoToolCallSummary(toolCallId: "tc-3", title: "Run tests", kind: "command", status: .inProgress)

    let detail = SessionDetailState(
        sessionId: "s-1",
        transcript: [
            TranscriptEntry(
                id: "seq:1",
                seq: 1,
                turnId: "turn-1",
                timestamp: "2026-04-10T10:00:00Z",
                kind: .userMessage(text: "Refactor", attachments: [], clientActionId: nil, deliveryState: .confirmed(seq: 1))
            ),
            TranscriptEntry(
                id: "seq:2",
                seq: 2,
                turnId: "turn-1",
                timestamp: "2026-04-10T10:00:01Z",
                kind: .toolCall(tc1)
            ),
            TranscriptEntry(
                id: "seq:3",
                seq: 3,
                turnId: "turn-1",
                timestamp: "2026-04-10T10:00:02Z",
                kind: .toolCall(tc2)
            ),
            TranscriptEntry(
                id: "seq:4",
                seq: 4,
                turnId: "turn-1",
                timestamp: "2026-04-10T10:00:03Z",
                kind: .assistantMessage(text: "Done editing.")
            ),
            TranscriptEntry(
                id: "seq:5",
                seq: 5,
                turnId: "turn-1",
                timestamp: "2026-04-10T10:00:04Z",
                kind: .toolCall(tc3)
            ),
        ]
    )

    let timeline = KotoTimelinePresentation.build(from: detail, session: makeTestSession(id: "s-1"))

    // Expect: userMessage, toolCallGroup([tc1, tc2]), assistantMessage, single toolCall(tc3)
    #expect(timeline.items.count == 4)
    if case .entry(let first) = timeline.items[0] {
        #expect(first.id == "seq:1")
    } else {
        Issue.record("Expected user message entry at index 0")
    }

    if case .toolCallGroup(let groupId, let grouped) = timeline.items[1] {
        #expect(groupId == "tool-group-seq:2")
        #expect(grouped.map(\.toolCallId) == ["tc-1", "tc-2"])
    } else {
        Issue.record("Expected grouped tool calls at index 1")
    }

    if case .entry(let third) = timeline.items[2] {
        #expect(third.id == "seq:4")
    } else {
        Issue.record("Expected assistant message at index 2")
    }

    if case .entry(let fourth) = timeline.items[3] {
        #expect(fourth.id == "seq:5")
    } else {
        Issue.record("Expected single tool call entry at index 3")
    }

    #expect(KotoToolCallGroupDisclosure.summaryTitle(for: [tc1, tc2]) == "已调用 2 个工具 · 已完成")
    #expect(KotoToolCallGroupDisclosure.summaryTitle(for: [tc1, tc3]) == "已调用 2 个工具 · 运行中")
    #expect(KotoToolCallStatusPresentation.descriptor(for: .inProgress).isSpinning == true)
    #expect(KotoToolCallStatusPresentation.descriptor(for: .completed).label == "已完成")
}

@Test func strategyPolicyEnforcesEffectiveCeilingAndClampsModes() {
    // Fails closed when machineMax is not yet loaded
    #expect(
        KotoStrategyPolicy.effectiveMaxRuntimeMode(machineMax: nil, projectMax: .fullAccess) == .approvalRequired
    )

    // Takes min(machineMax, projectMax)
    #expect(
        KotoStrategyPolicy.effectiveMaxRuntimeMode(machineMax: .auto, projectMax: .autoAcceptEdits) == .autoAcceptEdits
    )
    #expect(
        KotoStrategyPolicy.effectiveMaxRuntimeMode(machineMax: .autoAcceptEdits, projectMax: .fullAccess) == .autoAcceptEdits
    )
    #expect(
        KotoStrategyPolicy.effectiveMaxRuntimeMode(machineMax: .auto, projectMax: nil) == .auto
    )

    // Mind origin also respects mindMaxRuntimeMode
    #expect(
        KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: .fullAccess,
            projectMax: .auto,
            origin: .mind,
            mindMax: .approvalRequired
        ) == .approvalRequired
    )

    // Disallows and clamps modes above ceiling
    #expect(KotoStrategyPolicy.isAllowed(.approvalRequired, ceiling: .autoAcceptEdits) == true)
    #expect(KotoStrategyPolicy.isAllowed(.autoAcceptEdits, ceiling: .autoAcceptEdits) == true)
    #expect(KotoStrategyPolicy.isAllowed(.auto, ceiling: .autoAcceptEdits) == false)
    #expect(KotoStrategyPolicy.isAllowed(.fullAccess, ceiling: .autoAcceptEdits) == false)
    #expect(KotoStrategyPolicy.isAllowed(.unknown("custom"), ceiling: .fullAccess) == false)

    #expect(KotoStrategyPolicy.clamped(.fullAccess, ceiling: .autoAcceptEdits) == .autoAcceptEdits)
    #expect(KotoStrategyPolicy.clamped(.approvalRequired, ceiling: .autoAcceptEdits) == .approvalRequired)
}

@Test func composerGateAllowsQueueingWhileTurnRunningAndBlocksOffline() {
    let connected = ConnectionRouterState.connected(
        ConnectedMachineInfo(
            machineId: "mach-local",
            ownerId: "owner-1",
            epochId: "epoch-1",
            protocolVersion: 1,
            peerRole: .machine,
            negotiatedCapabilities: ["sessions"]
        )
    )

    let runningQueueGate = KotoComposerGateState.evaluate(
        connectionState: connected,
        draftText: "Follow up after this turn",
        target: .existingSession(sessionId: "sess-1"),
        isSubmitting: false,
        isRunningTurn: true,
        supportsSteerTurn: false,
        queuedTurnCount: 1
    )
    #expect(runningQueueGate.canSend == true)
    #expect(runningQueueGate.isReadOnly == false)
    #expect(runningQueueGate.willQueueNextTurn == true)
    #expect(runningQueueGate.willSteerActiveTurn == false)
    #expect(runningQueueGate.placeholder.contains("排队"))

    let runningSteerGate = KotoComposerGateState.evaluate(
        connectionState: connected,
        draftText: "Steer this active Codex turn",
        target: .existingSession(sessionId: "sess-codex"),
        isSubmitting: false,
        isRunningTurn: true,
        supportsSteerTurn: true,
        queuedTurnCount: 0
    )
    #expect(runningSteerGate.canSend == true)
    #expect(runningSteerGate.isReadOnly == false)
    #expect(runningSteerGate.willSteerActiveTurn == true)
    #expect(runningSteerGate.willQueueNextTurn == false)
    #expect(runningSteerGate.placeholder.contains("纠偏"))

    let offlineRunningGate = KotoComposerGateState.evaluate(
        connectionState: .reconnecting(attempt: 1, nextRetryIn: .seconds(1), lastError: nil),
        draftText: "Draft while offline",
        target: .existingSession(sessionId: "sess-1"),
        isSubmitting: false,
        isRunningTurn: true,
        supportsSteerTurn: false,
        queuedTurnCount: 0
    )
    #expect(offlineRunningGate.canSend == false)
    #expect(offlineRunningGate.isReadOnly == true)
    #expect(offlineRunningGate.offlineNotice != nil)
}

@Test func claudeHarnessDescriptorAndSidebarSearchSupportThreeTrackMatrix() {
    let claudeInfo = KotoHarnessDescriptor.descriptor(for: .claude)
    #expect(claudeInfo.displayName == "Claude")
    #expect(claudeInfo.icon == .asterisk)

    let project = makeTestProject(id: "p-claude", name: "Koto", rootPath: "/Users/me/Koto")
    let claudeSession = makeTestSession(
        id: "s-claude",
        projectId: "p-claude",
        harnessId: .claude,
        title: "Implement Claude adapter",
        status: .idle
    )
    let codexSession = makeTestSession(
        id: "s-codex",
        projectId: "p-claude",
        harnessId: .codex,
        title: "Implement Codex adapter",
        status: .idle
    )

    let filtered = KotoSessionSidebarGrouper.sections(
        sessions: [claudeSession, codexSession],
        projectsById: ["p-claude": project],
        searchQuery: "claude"
    )
    #expect(filtered.flatMap(\.sessions).map(\.sessionId) == ["s-claude"])
}

@Test func attachmentComposerPolicyValidatesPasteThresholdCountAndSizeLimits() {
    let atThreshold = String(repeating: "a", count: KotoAttachmentLimits.pasteTextThresholdBytes)
    let overThreshold = atThreshold + "x"
    #expect(KotoAttachmentComposerPolicy.shouldConvertPastedTextToAttachment(atThreshold) == false)
    #expect(KotoAttachmentComposerPolicy.shouldConvertPastedTextToAttachment(overThreshold) == true)

    // Large-text > 32 KiB auto-attachment split policy
    #expect(KotoAttachmentComposerPolicy.extractLargeTextForAttachment(previous: "", new: atThreshold) == nil)
    #expect(
        KotoAttachmentComposerPolicy.extractLargeTextForAttachment(previous: "", new: overThreshold)
            == KotoLargeTextAttachmentSplit(attachmentText: overThreshold, retainedDraftText: "")
    )
    let prefix = "请帮我分析这段日志：\n"
    #expect(
        KotoAttachmentComposerPolicy.extractLargeTextForAttachment(previous: prefix, new: prefix + overThreshold)
            == KotoLargeTextAttachmentSplit(attachmentText: overThreshold, retainedDraftText: prefix)
    )
    // Gradual entry crossing 32 KiB converts the whole draft cleanly
    let halfPlus = String(repeating: "b", count: (KotoAttachmentLimits.pasteTextThresholdBytes / 2) + 100)
    #expect(
        KotoAttachmentComposerPolicy.extractLargeTextForAttachment(previous: halfPlus, new: halfPlus + halfPlus)
            == KotoLargeTextAttachmentSplit(attachmentText: halfPlus + halfPlus, retainedDraftText: "")
    )

    #expect(KotoAttachmentComposerPolicy.validateAddition(currentCount: 0, byteSize: 1024) == nil)
    #expect(KotoAttachmentComposerPolicy.validateAddition(currentCount: 5, byteSize: 1024) == nil)
    #expect(KotoAttachmentComposerPolicy.validateAddition(currentCount: 0, byteSize: 0) != nil)
    #expect(
        KotoAttachmentComposerPolicy.validateAddition(
            currentCount: 0,
            byteSize: 10 * 1024 * 1024 + 1
        ) == nil
    )

    let connected = ConnectionRouterState.connected(
        ConnectedMachineInfo(
            machineId: "m-1",
            ownerId: "o-1",
            epochId: "e-1",
            protocolVersion: 1,
            peerRole: .machine,
            negotiatedCapabilities: ["attachments"]
        )
    )
    let attachmentOnlyGate = KotoComposerGateState.evaluate(
        connectionState: connected,
        draftText: "",
        target: .existingSession(sessionId: "s-1"),
        pendingAttachmentCount: 1
    )
    #expect(attachmentOnlyGate.canSend == true)

    let uploadingGate = KotoComposerGateState.evaluate(
        connectionState: connected,
        draftText: "",
        target: .existingSession(sessionId: "s-1"),
        pendingAttachmentCount: 1,
        isUploadingAttachments: true
    )
    #expect(uploadingGate.canSend == false)
}

@Test func sessionTelemetryPresentationGatesTodoAndQuotaByHarnessCapabilities() {
    let capsWithoutPlan = KotoHarnessCapabilities(
        resumeSession: true,
        loadSession: false,
        listSessions: false,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: false,
        planStream: false,
        diffStream: false,
        imageInput: false,
        embeddedContext: false,
        rewindCheckpoint: false
    )
    let capsWithPlan = KotoHarnessCapabilities(
        resumeSession: true,
        loadSession: false,
        listSessions: false,
        cancelTurn: true,
        steerTurn: true,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false
    )

    var detail = SessionDetailState(sessionId: "s-1")
    detail.latestPlan = KotoSessionPlanUpdatedPayload(
        sessionId: "s-1",
        turnId: "t-1",
        explanation: "Implementing popover",
        steps: [
            KotoSessionPlanStep(step: "Add protocol", status: .completed),
            KotoSessionPlanStep(step: "Build UI", status: .inProgress),
        ],
        updatedAt: "2026-12-10T10:00:00.000Z"
    )

    // Harness without planStream hides Todo gracefully even if stale plan exists
    let hidden = KotoSessionTelemetryPresentation.build(capabilities: capsWithoutPlan, detail: detail)
    #expect(hidden.showsTodoSection == false)
    #expect(hidden.showsContextOrQuotaSection == false)

    // Harness with planStream and telemetry shows both sections cleanly
    detail.latestTelemetry = KotoSessionTelemetryUpdatedPayload(
        sessionId: "s-1",
        turnId: "t-1",
        tokenUsage: KotoSessionTokenUsage(
            contextTokens: 50_000, totalTokens: 100_000,
            inputTokens: 42_000,
            cachedInputTokens: 10_000,
            outputTokens: 8_000,
            reasoningOutputTokens: nil,
            modelContextWindow: 200_000
        ),
        quota: KotoSessionQuotaTelemetry(
            limitId: "primary",
            limitName: "5h Window",
            planType: "Pro",
            primary: KotoSessionRateLimitWindow(usedPercent: 35, windowDurationMins: 300, resetsAt: nil),
            secondary: nil
        ),
        updatedAt: "2026-12-10T10:01:00.000Z"
    )

    let visible = KotoSessionTelemetryPresentation.build(capabilities: capsWithPlan, detail: detail)
    #expect(visible.showsTodoSection == true)
    #expect(visible.completedTodoCount == 1)
    #expect(visible.todoSteps.count == 2)
    #expect(visible.showsContextOrQuotaSection == true)
    #expect(visible.contextUsage?.usedFraction == 0.25)
    #expect(visible.contextUsage?.summaryText == "50.0K / 200.0K (25%)")
    #expect(KotoMetricsByteFormatter.format(bytes: 8_589_934_592) == "8.0 GB")
    #expect(KotoMetricsByteFormatter.format(bytes: 536_870_912) == "512 MB")
}

@Test func kubaiLineIconsLoadAllCasesAndTokensLockStrokeWidth() {
    #expect(KotoDesignTokens.Icon.strokeWidth == 2.0)
    #expect(KotoDesignTokens.Icon.Size.xs == 12)
    #expect(KotoDesignTokens.Icon.Size.sm == 14)
    #expect(KotoDesignTokens.Icon.Size.base == 16)
    #expect(KotoDesignTokens.Icon.Size.lg == 20)
    #expect(KotoDesignTokens.Icon.Size.xl == 24)
    #expect(KotoDesignTokens.Icon.Size.hero == 32)

    #expect(!KotoIconName.allCases.isEmpty)
    for iconName in KotoIconName.allCases {
        #expect(KotoIconName.isLoaded(iconName), "Missing Kubai Line icon data for \(iconName.rawValue)")
    }
    #expect(KotoIconName.isLoaded(.sparklesOff))
    #expect(KotoIconName.isLoaded(.gitForkPlus))
}

@MainActor
@Test func kotoIconImageRendersTemplateImageOffscreen() {
    #if canImport(AppKit)
    let image = KotoIconImage.nsImage(.gitForkPlus, size: KotoDesignTokens.Icon.Size.base)
    #expect(image.isTemplate)
    #expect(image.size.width == 16)
    #expect(image.size.height == 16)
    #expect(!image.representations.isEmpty)
    #endif
}

@Test func permissionPickerReflectsDeclaredModesAndDistinctIcons() {
    let modes = ["default", "accept-edits"]
    #expect(KotoStrategyPolicy.allRuntimeModes.map { KotoStrategyPolicy.icon(for: $0) } == [.shield, .pencil, .terminal, .laugh])
    #expect(KotoStrategyPolicy.supports(.autoAcceptEdits, availableModes: modes))
    #expect(!KotoStrategyPolicy.supports(.auto, availableModes: modes))
    #expect(KotoStrategyPolicy.supports(.fullAccess, availableModes: modes))
    #expect(!KotoStrategyPolicy.supportsInteraction(.plan, availableModes: modes))
    #expect(KotoStrategyPolicy.supportsInteraction(.plan, availableModes: nil))
}
