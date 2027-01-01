import Foundation
import KotoCore
import KotoProtocol
import Testing
@testable import KotoDesign

@Suite("KotoIOS Presentation Helpers")
struct KotoIOSPresentationTests {
    @Test func tabDragStaysInsideTrackAndSnapsAtMidpoints() {
        let positions = [-25, 33, 79, 125, 171, 217, 300].map {
            KotoIOSTab.position(at: CGFloat($0), width: 66, gap: 26)
        }
        #expect(positions == [0, 0, 0.5, 1, 1.5, 2, 2])
        #expect(positions.map { KotoIOSTab.allCases[Int($0.rounded())] } ==
                [.sessions, .sessions, .mind, .mind, .status, .status, .status])
    }

    private func makeTask(
        id: String,
        title: String,
        status: KotoKanbanTaskStatus,
        priority: KotoKanbanTaskPriority = .normal,
        labels: [String] = [],
        updatedAt: String = "2026-12-12T10:00:00Z"
    ) -> KotoKanbanTask {
        KotoKanbanTask(
            taskId: id,
            uri: "koto://kanban/\(id)",
            title: title,
            description: "Description for \(title)",
            status: status,
            priority: priority,
            labels: labels,
            parentIds: [],
            comments: [],
            linkedMindSessionIds: [],
            createdAt: "2026-12-12T08:00:00Z",
            updatedAt: updatedAt
        )
    }

    @Test func mindConversationHidesToolsAndPreservesReplies() {
        let transcript: [MindTranscriptEntry] = [
            .init(id: "user", timestamp: "", kind: .userMessage(text: "检查一下")),
            .init(id: "tool", timestamp: "", kind: .toolMessage(toolName: "terminal", text: "完成")),
            .init(id: "system", timestamp: "", kind: .systemMessage(text: "日志")),
            .init(id: "thinking", timestamp: "", kind: .assistantMessage(text: "  ", reasoning: "分析")),
            .init(id: "reply", timestamp: "", kind: .assistantMessage(text: "terminal 已退出", reasoning: "分析"))
        ]
        var draft = MindActiveTurnDraft(
            sessionId: "session", reasoning: "分析",
            toolProgress: [.init(sessionId: "session", toolName: "terminal", status: "running")]
        )
        let conversation = KotoIOSMindConversation(transcript: transcript, draft: draft)
        #expect(conversation.messages.map(\.id) == ["user", "reply"])
        #expect(conversation.messages.last?.kind == .assistantMessage(text: "terminal 已退出"))
        #expect(conversation.streamingReply == nil)
        draft.timeline = [
            .init(messageId: "tool", sessionId: "s", role: .tool, text: "terminal", createdAt: ""),
            .init(messageId: "empty", sessionId: "s", role: .assistant, text: "  ", createdAt: "")
        ]
        let waiting = KotoIOSMindConversation(transcript: [], draft: draft)
        #expect(waiting.messages.isEmpty)
        #expect(waiting.streamingReply == nil)
        #expect(waiting.showsTypingIndicator(isRunning: true))
        #expect(!waiting.showsTypingIndicator(isRunning: false))
        #expect(conversation.showsTypingIndicator(isRunning: true))
        draft.timeline = [
            .init(messageId: "A", sessionId: "s", role: .assistant, text: "先查一下", status: .complete, createdAt: ""),
            .init(messageId: "B", sessionId: "s", role: .tool, text: "web_search", status: .streaming, createdAt: "")
        ]
        let interimToolWait = KotoIOSMindConversation(transcript: [], draft: draft)
        #expect(interimToolWait.messages.map(\.id) == ["msg:A"])
        #expect(interimToolWait.streamingEntryId == nil)
        #expect(interimToolWait.showsTypingIndicator(isRunning: true))

        draft.timeline = [
            .init(messageId: "A", sessionId: "s", role: .assistant, text: "适配", status: .streaming, createdAt: ""),
            .init(messageId: "B", sessionId: "s", role: .tool, text: "web_search", status: .streaming, createdAt: "")
        ]
        let midSegmentPause = KotoIOSMindConversation(transcript: [], draft: draft)
        #expect(midSegmentPause.messages.map(\.id) == ["msg:A"])
        #expect(midSegmentPause.showsTypingIndicator(isRunning: true))

        draft.timeline = [
            .init(messageId: "A", sessionId: "s", role: .assistant, text: "适配器", status: .complete, createdAt: ""),
            .init(messageId: "B", sessionId: "s", role: .tool, text: "B", status: .complete, createdAt: ""),
            .init(messageId: "C", sessionId: "s", role: .assistant, text: "总结", status: .streaming, createdAt: "")
        ]
        let live = KotoIOSMindConversation(transcript: [], draft: draft)
        #expect(live.messages.map(\.id) == ["msg:A", "msg:C"])
        #expect(live.streamingEntryId == "msg:C")
        #expect(live.streamingReply == nil)
        #expect(!live.showsTypingIndicator(isRunning: true))

        let failedTranscript: [MindTranscriptEntry] = [
            .init(id: "tool", timestamp: "", kind: .toolMessage(toolName: "web_search", text: "web_search")),
            .init(id: "err", timestamp: "", kind: .assistantMessage(text: "", status: .error)),
            .init(id: "stop", timestamp: "", kind: .assistantMessage(text: "", status: .interrupted))
        ]
        let failedConversation = KotoIOSMindConversation(transcript: failedTranscript, draft: nil)
        #expect(failedConversation.messages.map(\.id) == ["err", "stop"])
        #expect(failedConversation.messages[0].kind == .assistantMessage(text: "", status: .error))
        #expect(failedConversation.messages[1].kind == .assistantMessage(text: "", status: .interrupted))

        draft.timeline = nil
        draft.text = "正在回复"
        #expect(KotoIOSMindConversation(transcript: [], draft: draft).streamingReply == "正在回复")
    }

    @Test func mindTimelineRowsShowOptimisticNewSessionBubbleAndSharedWaitingRowAcrossLifecycle() {
        let optimistic = MindTranscriptEntry(
            id: "action:new-1",
            timestamp: "2026-12-23T10:00:00Z",
            kind: .userMessage(
                text: "帮我整理今天待办",
                references: [],
                resolvedReferences: [],
                clientActionId: "new-1",
                deliveryState: .pending
            )
        )

        // 1. Brand-new Mind session (before createMindSession returns): optimistic user bubble + shared waiting row
        let brandNew = KotoIOSMindConversation(transcript: [], draft: nil, pendingEntry: optimistic)
        let brandNewRows = brandNew.timelineRows(isRunning: true)
        #expect(brandNewRows.count == 2)
        #expect(brandNewRows[0] == KotoIOSMindTimelineRow(id: "action:new-1", kind: .message(optimistic)))
        #expect(brandNewRows[1] == KotoIOSMindTimelineRow(id: KotoIOSMindConversation.waitingIndicatorEntryId, kind: .waiting))

        // 2. Seamless handoff once session exists with same entry id: no duplicate user bubble
        let handedOff = KotoIOSMindConversation(transcript: [optimistic], draft: nil, pendingEntry: optimistic)
        #expect(handedOff.timelineRows(isRunning: true).map(\.id) == ["action:new-1", KotoIOSMindConversation.waitingIndicatorEntryId])

        // 3. Visible prose streaming hides waiting row
        var draft = MindActiveTurnDraft(sessionId: "mind-1")
        draft.timeline = [
            .init(messageId: "a1", sessionId: "mind-1", role: .assistant, text: "好的，正在整理", status: .streaming, createdAt: "")
        ]
        let streaming = KotoIOSMindConversation(transcript: [optimistic], draft: draft)
        #expect(streaming.timelineRows(isRunning: true).map(\.id) == ["action:new-1", "msg:a1"])

        // 4. Hidden tool gap after interim reply brings waiting row back AND connects consecutive corners
        draft.timeline = [
            .init(messageId: "a1", sessionId: "mind-1", role: .assistant, text: "先查一下看板", status: .complete, createdAt: ""),
            .init(messageId: "t1", sessionId: "mind-1", role: .tool, text: "kanban_list", status: .streaming, createdAt: "")
        ]
        let toolGap = KotoIOSMindConversation(transcript: [optimistic], draft: draft)
        let toolGapRows = toolGap.timelineRows(isRunning: true)
        #expect(toolGapRows.map(\.id) == ["action:new-1", "msg:a1", KotoIOSMindConversation.waitingIndicatorEntryId])
        #expect(toolGapRows[0].groupedWithPrevious == false)
        #expect(toolGapRows[0].groupedWithNext == false)
        #expect(toolGapRows[1].groupedWithPrevious == false)
        #expect(toolGapRows[1].groupedWithNext == true)
        #expect(toolGapRows[2].groupedWithPrevious == true)
        #expect(toolGapRows[2].groupedWithNext == false)

        // 4b. Multiple consecutive assistant prose bubbles connect both ways and into trailing waiting row
        draft.timeline = [
            .init(messageId: "a1", sessionId: "mind-1", role: .assistant, text: "第一段", status: .complete, createdAt: ""),
            .init(messageId: "a2", sessionId: "mind-1", role: .assistant, text: "第二段", status: .complete, createdAt: ""),
            .init(messageId: "t2", sessionId: "mind-1", role: .tool, text: "web_search", status: .streaming, createdAt: "")
        ]
        let multiRows = KotoIOSMindConversation(transcript: [optimistic], draft: draft).timelineRows(isRunning: true)
        #expect(multiRows.map(\.id) == ["action:new-1", "msg:a1", "msg:a2", KotoIOSMindConversation.waitingIndicatorEntryId])
        #expect(multiRows[1].groupedWithPrevious == false && multiRows[1].groupedWithNext == true)
        #expect(multiRows[2].groupedWithPrevious == true && multiRows[2].groupedWithNext == true)
        #expect(multiRows[3].groupedWithPrevious == true && multiRows[3].groupedWithNext == false)

        // 4c. Error assistant bubble does NOT connect into waiting row
        let erroredReply = MindTranscriptEntry(
            id: "msg:err-1",
            timestamp: "2026-12-23T10:01:00Z",
            kind: .assistantMessage(text: "", status: .error)
        )
        let errRows = KotoIOSMindConversation(transcript: [optimistic, erroredReply], draft: nil).timelineRows(isRunning: true)
        #expect(errRows[1].groupedWithNext == false)
        #expect(errRows[2].groupedWithPrevious == false)

        // The same user message and waiting row survive receipt delays.
        let failed = MindTranscriptEntry(
            id: "action:new-1",
            timestamp: "2026-12-23T10:00:00Z",
            kind: .userMessage(
                text: "帮我整理今天待办",
                references: [],
                resolvedReferences: [],
                clientActionId: "new-1",
                deliveryState: .failed(KotoError(code: .timeout, message: "发送超时，结果暂未确认", retryable: true))
            )
        )
        let failedConversation = KotoIOSMindConversation(transcript: [], draft: nil, pendingEntry: failed)
        #expect(failedConversation.timelineRows(isRunning: false) == [
            KotoIOSMindTimelineRow(id: "action:new-1", kind: .message(failed)),
            KotoIOSMindTimelineRow(id: KotoIOSMindConversation.waitingIndicatorEntryId, kind: .waiting)
        ])
    }

    @Test func iosTabsMatchSpecHeaderAndCapsuleLabels() {
        #expect(KotoIOSTab.allCases == [.sessions, .mind, .status])
        #expect(KotoIOSTab.allCases.map(\.icon) == [.folder, .messages, .layoutGrid])
        #expect(KotoIOSTab.mind.tabTitle == "助理")
        #expect(KotoIOSTab.mind.headerTitle == "助理")
        #expect(KotoIOSTab.mind.tabTitle(assistantDisplayName: "小K") == "小K")
        #expect(KotoIOSTab.mind.headerTitle(assistantDisplayName: "小K") == "小K")
        #expect(KotoIOSTab.status.tabTitle == "状态")
        #expect(KotoIOSTab.status.headerTitle == "状态")
        #expect(KotoIOSTab.sessions.tabTitle == "项目")
        #expect(KotoIOSTab.sessions.headerTitle == "项目")
    }

    @Test func taskBoardFilteringAndSortingCoverAllFiveFilterChips() {
        let reviewTask = makeTask(id: "t-review", title: "复查 PR", status: .review, priority: .high)
        let researchTask = makeTask(id: "t-research", title: "调研 APNs", status: .inProgress, priority: .normal)
        let labeledResearch = makeTask(id: "t-label-res", title: "Liquid Glass 调研", status: .todo, labels: ["research"])
        let personalTodo = makeTask(id: "t-todo", title: "整理待办", status: .todo, priority: .urgent)
        let doneTask = makeTask(id: "t-done", title: "已完成迁移", status: .done, priority: .urgent)

        let all = [doneTask, researchTask, personalTodo, reviewTask, labeledResearch]

        let allPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .all)
        #expect(allPres.count(for: .all) == 5)
        #expect(allPres.count(for: .review) == 1)
        #expect(allPres.count(for: .research) == 2)
        #expect(allPres.count(for: .todo) == 1)
        #expect(allPres.count(for: .done) == 1)
        // Active review first, then active priority order, done last
        #expect(allPres.filteredTasks.first?.taskId == "t-review")
        #expect(allPres.filteredTasks.last?.taskId == "t-done")

        let reviewPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .review)
        #expect(reviewPres.filteredTasks.map(\.taskId) == ["t-review"])

        let researchPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .research)
        #expect(Set(researchPres.filteredTasks.map(\.taskId)) == Set(["t-research", "t-label-res"]))

        let todoPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .todo)
        #expect(todoPres.filteredTasks.map(\.taskId) == ["t-todo"])

        let donePres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .done)
        #expect(donePres.filteredTasks.map(\.taskId) == ["t-done"])

        // Toggle completion helpers
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .todo) == .done)
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .review) == .done)
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .done) == .todo)
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .cancelled) == .todo)
    }

    @Test func approvalOrbPresentationAggregatesProposalsAndRuntimeRequests() {
        let empty = KotoIOSApprovalOrbPresentation(pendingDispatchProposalCount: 0, pendingRuntimeRequestCount: 0)
        #expect(!empty.isHighlighted)
        #expect(empty.totalCount == 0)
        #expect(empty.badgeText == nil)

        let active = KotoIOSApprovalOrbPresentation(pendingDispatchProposalCount: 2, pendingRuntimeRequestCount: 3)
        #expect(active.isHighlighted)
        #expect(active.totalCount == 5)
        #expect(active.badgeText == "5")

        let overflow = KotoIOSApprovalOrbPresentation(pendingDispatchProposalCount: 60, pendingRuntimeRequestCount: 55)
        #expect(overflow.totalCount == 115)
        #expect(overflow.badgeText == "99+")
    }

    @Test func deepLinkParserRoutesEnrollAndContextURIs() throws {
        let enrollURL = URL(string: "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=one-time-123&role=client")!
        let parsedEnroll = try KotoIOSDeepLink.parse(enrollURL)
        if case .enroll(let uri) = parsedEnroll {
            #expect(uri.hubURL.absoluteString == "https://hub.example.com")
            #expect(uri.code == "one-time-123")
            #expect(uri.role == .client)
        } else {
            Issue.record("Expected .enroll deep link")
        }

        // Rejects role=machine for client deep link
        let machineEnrollURL = URL(string: "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=abc&role=machine")!
        #expect(throws: KotoCoreError.self) {
            _ = try KotoIOSDeepLink.parse(machineEnrollURL)
        }

        let kanbanURL = URL(string: "koto://kanban/task-42")!
        #expect(try KotoIOSDeepLink.parse(kanbanURL) == .contextReference(.kanbanTask(taskId: "task-42")))

        let sessionURL = URL(string: "koto://machine/m-1/project/p-1/session/s-9")!
        #expect(
            try KotoIOSDeepLink.parse(sessionURL)
                == .contextReference(.codingSession(machineId: "m-1", projectId: "p-1", sessionId: "s-9"))
        )
    }

    // MARK: - Issue #57: Multi-Machine Sessions, Smart Composer, Approval Stack & Read-Only Diff

    private func makeMachine(
        id: String,
        name: String,
        status: KotoMachineStatus = .online,
        panicLocked: Bool = false
    ) -> KotoMachineState {
        KotoMachineState(
            machineId: id,
            name: name,
            platform: "darwin",
            arch: "arm64",
            status: status,
            epochId: "ep-\(id)",
            machineSeq: 1,
            localCeiling: .approveRequired,
            maxRuntimeMode: .autoAcceptEdits,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            panicLocked: panicLocked,
            startedAt: "2026-12-12T06:00:00Z"
        )
    }

    private func makeProject(id: String, machineId: String, name: String) -> KotoProject {
        KotoProject(
            projectId: id,
            machineId: machineId,
            rootPath: "/Users/dev/\(name)",
            name: name,
            createdAt: "2026-12-12T06:00:00Z",
            updatedAt: "2026-12-12T06:00:00Z"
        )
    }

    private func makeCodingSession(
        id: String,
        machineId: String,
        projectId: String,
        title: String,
        status: KotoCodingSessionStatus = .running,
        origin: KotoSessionOrigin = .user,
        sourceMindSessionId: String? = nil,
        pendingRuntimeRequestCount: Int = 0,
        steerTurn: Bool = false,
        lastActivityAt: String = "2026-12-12T10:00:00Z"
    ) -> KotoCodingSession {
        KotoCodingSession(
            sessionId: id,
            projectId: projectId,
            machineId: machineId,
            harnessId: .codex,
            title: title,
            cwd: "/Users/dev/Koto",
            branch: "feat/ios",
            status: status,
            runtimeMode: .approvalRequired,
            interactionMode: .`default`,
            origin: origin,
            sourceMindSessionId: sourceMindSessionId,
            capabilities: KotoHarnessCapabilities(
                resumeSession: true,
                loadSession: true,
                listSessions: true,
                cancelTurn: true,
                steerTurn: steerTurn,
                requestPermission: true,
                thinkingStream: true,
                planStream: false,
                diffStream: true,
                imageInput: true,
                embeddedContext: true,
                rewindCheckpoint: false
            ),
            sessionSeq: 3,
            activeTurnId: status == .running ? "turn-1" : nil,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: pendingRuntimeRequestCount,
            harnessLoaded: true,
            createdAt: "2026-12-12T08:00:00Z",
            updatedAt: lastActivityAt,
            lastActivityAt: lastActivityAt
        )
    }

    @Test func sessionMenuRefreshesOnReopenAndConfirmation() {
        func row(_ status: KotoCodingSessionStatus) -> KotoIOSSessionRowPresentation {
            let session = makeCodingSession(id: "same", machineId: "m", projectId: "p", title: "test", status: status)
            return .init(session: session, projectName: "p", machineName: "m", isTargetMachineOnline: true,
                         isTargetMachinePanicLocked: false, isWritable: true, liveSummary: nil,
                         diffStats: nil, sourceMindSessionId: nil)
        }
        let completed = row(.settled)
        let reopened = row(.idle)
        #expect(completed.id == reopened.id)
        #expect(completed.menu(pending: false).settled)
        #expect(!reopened.menu(pending: false).settled)
        #expect(!reopened.menu(pending: true).writable)
        #expect(reopened.menu(pending: false).writable && reopened.menu(pending: false).idle)
        #expect(completed.menu(pending: false) != reopened.menu(pending: false))
        #expect(reopened.menu(pending: true) != reopened.menu(pending: false))
    }

    @Test func sessionsListFiltersByMachineGroupsSettledAndExtractsLiveSummaryAndDiffStats() {
        let macOnline = makeMachine(id: "m-online", name: "Mac Studio", status: .online)
        let macOffline = makeMachine(id: "m-offline", name: "MacBook Air", status: .offline)
        let projA = makeProject(id: "p-a", machineId: "m-online", name: "Koto")
        let projB = makeProject(id: "p-b", machineId: "m-offline", name: "Koto")

        let sAttention = makeCodingSession(
            id: "s-attn",
            machineId: "m-online",
            projectId: "p-a",
            title: "Run DB migration",
            status: .running,
            origin: .mind,
            sourceMindSessionId: "mind-1",
            pendingRuntimeRequestCount: 1,
            lastActivityAt: "2026-12-12T10:05:00Z"
        )
        let sRunning = makeCodingSession(
            id: "s-run",
            machineId: "m-online",
            projectId: "p-a",
            title: "Build iOS diff view",
            status: .running,
            lastActivityAt: "2026-12-12T10:04:00Z"
        )
        let sSettled = makeCodingSession(
            id: "s-done",
            machineId: "m-offline",
            projectId: "p-b",
            title: "Legacy cleanup",
            status: .settled,
            lastActivityAt: "2026-12-12T09:00:00Z"
        )

        let runningDetail = SessionDetailState(
            sessionId: "s-run",
            activeDraft: ActiveTurnDraft(
                sessionId: "s-run",
                turnId: "turn-1",
                text: "Refactoring `KotoIOSDiffWebView` to enforce read-only Unified rendering..."
            ),
            latestDiff: KotoSessionDiffUpdatedPayload(
                sessionId: "s-run",
                diffHash: "dh-1",
                files: [
                    KotoSessionDiffFileSummary(path: "Sources/A.swift", status: .modified, additions: 42, deletions: 7),
                ],
                totalAdditions: 42,
                totalDeletions: 7,
                updatedAt: "2026-12-12T10:04:30Z"
            )
        )

        let indexedOfflineDiff = KotoHubSessionDiffSummaryRecord(
            sessionId: "s-done",
            machineId: "m-offline",
            projectId: "p-b",
            diffHash: "dh-offline",
            branch: "main",
            files: [
                KotoSessionDiffFileSummary(path: "README.md", status: .modified, additions: 5, deletions: 2),
            ],
            totalAdditions: 5,
            totalDeletions: 2,
            updatedAt: "2026-12-12T09:00:00Z"
        )

        let archived = makeCodingSession(id: "s-old", machineId: "m-online", projectId: "p-a",
                                         title: "Archived", status: .archived)
        let allPres = KotoIOSSessionsListPresentation.build(
            sessions: [sSettled, sRunning, sAttention, sRunning, archived],
            machines: [macOnline, macOffline],
            projectsById: ["p-a": projA, "p-b": projB],
            sessionDetailsById: ["s-run": runningDetail],
            diffSummariesBySessionId: [:],
            remoteIndexedDiffSummariesBySessionId: ["s-done": indexedOfflineDiff],
            machinePanicsById: [:],
            isGlobalPanicActive: false,
            isHubConnected: true,
            selectedMachineId: nil
        )

        // Machine filter chips: "全部" + 2 machines
        #expect(allPres.machineFilters.count == 3)
        #expect(allPres.machineFilters[0].machineId == nil)
        #expect(allPres.machineFilters[0].sessionCount == 3)
        #expect(allPres.machineFilters[1].machineId == "m-online")
        #expect(allPres.machineFilters[1].isOnline == true)
        #expect(allPres.machineFilters[2].machineId == "m-offline")
        #expect(allPres.machineFilters[2].isOnline == false)

        // Sections ordered: Empty idle group is hidden
        #expect(allPres.sections.map(\.group) == [.needsAttention, .working, .completed])
        #expect(allPres.sections[0].rows.map(\.session.sessionId) == ["s-attn"])
        #expect(allPres.sections[1].rows.map(\.session.sessionId) == ["s-run"])
        #expect(allPres.sections[2].rows.map(\.session.sessionId) == ["s-done"])

        // Live streaming summary + Diff stats + Mind origin traceability + offline read-only flag
        let attnRow = allPres.sections[0].rows[0]
        #expect(attnRow.sourceMindSessionId == "mind-1")
        #expect(attnRow.isWritable == true)

        let runRow = allPres.sections[1].rows[0]
        #expect(runRow.liveSummary?.contains("KotoIOSDiffWebView") == true)
        #expect(runRow.diffStats?.additions == 42)
        #expect(runRow.diffStats?.deletions == 7)
        #expect(runRow.diffStats?.fileCount == 1)

        let offlineRow = allPres.sections[2].rows[0]
        #expect(offlineRow.isTargetMachineOnline == false)
        #expect(offlineRow.isWritable == false)
        #expect(offlineRow.diffStats?.additions == 5)
        #expect(offlineRow.diffStats?.deletions == 2)

        // Machine filter isolates target machine cleanly
        let filteredPres = KotoIOSSessionsListPresentation.build(
            sessions: [sSettled, sRunning, sAttention],
            machines: [macOnline, macOffline],
            projectsById: ["p-a": projA, "p-b": projB],
            sessionDetailsById: ["s-run": runningDetail],
            diffSummariesBySessionId: [:],
            remoteIndexedDiffSummariesBySessionId: ["s-done": indexedOfflineDiff],
            machinePanicsById: [:],
            isGlobalPanicActive: false,
            isHubConnected: true,
            selectedMachineId: "m-offline"
        )
        #expect(filteredPres.sections.map(\.group) == [.completed])
        #expect(filteredPres.sections[0].rows.map(\.session.sessionId) == ["s-done"])
    }

    @Test func smartCodingComposerActionButtonSwitchesBetweenInterruptSteerQueueAndOffline() {
        // Running + empty input -> red interrupt button enabled
        let runningEmpty = KotoIOSCodingComposerActionButtonState.evaluate(
            isRunningTurn: true,
            draftText: "   ",
            pendingAttachmentCount: 0,
            isWritable: true,
            isSubmitting: false,
            isUploadingAttachments: false,
            supportsSteerTurn: true
        )
        #expect(runningEmpty == .interrupt(isEnabled: true))

        // Running + typed text + steer capability -> immediately switches to send (steer)
        let runningSteer = KotoIOSCodingComposerActionButtonState.evaluate(
            isRunningTurn: true,
            draftText: "Focus on iOS tests first",
            pendingAttachmentCount: 0,
            isWritable: true,
            isSubmitting: false,
            isUploadingAttachments: false,
            supportsSteerTurn: true
        )
        #expect(runningSteer == .send(mode: .steer, isEnabled: true))

        // Running + typed text + no steer capability -> send (queue fallback)
        let runningQueue = KotoIOSCodingComposerActionButtonState.evaluate(
            isRunningTurn: true,
            draftText: "Also update docs next",
            pendingAttachmentCount: 0,
            isWritable: true,
            isSubmitting: false,
            isUploadingAttachments: false,
            supportsSteerTurn: false
        )
        #expect(runningQueue == .send(mode: .queue, isEnabled: true))

        // Idle + empty -> disabled normal send
        let idleEmpty = KotoIOSCodingComposerActionButtonState.evaluate(
            isRunningTurn: false,
            draftText: "",
            pendingAttachmentCount: 0,
            isWritable: true,
            isSubmitting: false,
            isUploadingAttachments: false,
            supportsSteerTurn: false
        )
        #expect(idleEmpty == .send(mode: .normal, isEnabled: false))

        // Offline protects both interrupt and send
        let offlineRunning = KotoIOSCodingComposerActionButtonState.evaluate(
            isRunningTurn: true,
            draftText: "",
            pendingAttachmentCount: 0,
            isWritable: false,
            isSubmitting: false,
            isUploadingAttachments: false,
            supportsSteerTurn: true
        )
        #expect(offlineRunning == .interrupt(isEnabled: false))

        let offlineTyped = KotoIOSCodingComposerActionButtonState.evaluate(
            isRunningTurn: false,
            draftText: "Preserved draft",
            pendingAttachmentCount: 0,
            isWritable: false,
            isSubmitting: false,
            isUploadingAttachments: false,
            supportsSteerTurn: false
        )
        #expect(offlineTyped == .send(mode: .normal, isEnabled: false))
    }

    @Test func permanentPermissionRequiresExplicitConfirmation() {
        #expect(KotoRuntimeRequestPolicy.confirmedDecision(.acceptAlways) == nil)
        #expect(KotoRuntimeRequestPolicy.confirmedDecision(.acceptAlways, confirmedAlways: true) == .acceptAlways)
        #expect(KotoRuntimeRequestPolicy.confirmedDecision(.accept) == .accept)
        #expect(KotoRuntimeRequestPolicy.confirmedDecision(.acceptForSession) == .acceptForSession)
    }

    @Test func approvalStackAggregatesProposalsAndRuntimeRequestsWithOfflineAndSupplementalPayload() {
        let macOnline = makeMachine(id: "m-online", name: "Mac Studio", status: .online)
        let macOffline = makeMachine(id: "m-offline", name: "MacBook Air", status: .offline)
        let projOnline = makeProject(id: "p-1", machineId: "m-online", name: "Koto")
        let projOffline = makeProject(id: "p-2", machineId: "m-offline", name: "Web")

        let sessOnline = makeCodingSession(
            id: "s-1",
            machineId: "m-online",
            projectId: "p-1",
            title: "Run tests",
            status: .awaitingApproval,
            pendingRuntimeRequestCount: 1
        )
        let sessOffline = makeCodingSession(
            id: "s-2",
            machineId: "m-offline",
            projectId: "p-2",
            title: "Deploy script",
            status: .awaitingApproval,
            pendingRuntimeRequestCount: 1
        )

        let reqOnline = KotoRuntimeRequest(
            requestId: "rr-1",
            sessionId: "s-1",
            turnId: "t-1",
            kind: .permission,
            status: .pending,
            title: "Execute swift test",
            message: "Needs permission to run swift test",
            options: [
                KotoRuntimeRequestOption(optionId: "allow-1", name: "Allow once", kind: "allow_once", decision: .accept),
                KotoRuntimeRequestOption(optionId: "allow-sess", name: "Allow for session", kind: "allow_session", decision: .acceptForSession),
                KotoRuntimeRequestOption(optionId: "deny-1", name: "Deny", kind: "reject_once", decision: .decline),
            ],
            createdAt: "2026-12-12T10:01:00Z"
        )

        let proposal = KotoDispatchProposal(
            proposalId: "dp-1",
            status: .pending,
            action: .continueCodingSession,
            sourceMindSessionId: "mind-1",
            sourceMindTurnId: "mt-1",
            targetMachineId: "m-online",
            targetMachineName: "Mac Studio",
            targetProjectId: "p-1",
            targetProjectName: "Koto",
            targetHarnessId: .codex,
            title: "Continue iOS diff",
            prompt: "Add read-only diff view",
            workspace: KotoDispatchProposalWorkspace(target: .main, branch: "master", dirty: false),
            requestedRuntimeMode: .approvalRequired,
            requestedInteractionMode: .`default`,
            mindMaxRuntimeMode: .autoAcceptEdits,
            ttlSeconds: 900,
            createdAt: "2026-12-12T10:00:00Z",
            expiresAt: "2026-12-12T10:15:00Z",
            updatedAt: "2026-12-12T10:00:00Z"
        )

        let stack = KotoIOSApprovalStackPresentation.build(
            pendingDispatchProposals: [proposal],
            pendingRuntimeRequests: [reqOnline],
            sessionsById: ["s-1": sessOnline, "s-2": sessOffline],
            projectsById: ["p-1": projOnline, "p-2": projOffline],
            machinesById: ["m-online": macOnline, "m-offline": macOffline],
            isHubConnected: true,
            totalPendingApprovalCount: 3
        )

        #expect(stack.totalCount == 3)
        #expect(stack.proposals.count == 1)
        #expect(stack.runtimeRequests.count == 1)
        #expect(stack.runtimeRequests[0].machineName == "Mac Studio")
        #expect(stack.runtimeRequests[0].projectName == "Koto")
        #expect(stack.runtimeRequests[0].isTargetMachineOnline == true)
        #expect(stack.runtimeRequests[0].isActionable == true)
        #expect(stack.unloadedRuntimeRequestSessions.map(\.sessionId) == ["s-2"])

        // Runtime Request option matching & supplemental decline instruction payload
        #expect(KotoRuntimeRequestPolicy.matchingOptionId(in: reqOnline, for: .accept) == "allow-1")
        #expect(KotoRuntimeRequestPolicy.matchingOptionId(in: reqOnline, for: .acceptForSession) == "allow-sess")
        #expect(KotoRuntimeRequestPolicy.matchingOptionId(in: reqOnline, for: .decline) == "deny-1")
        #expect(KotoRuntimeRequestPolicy.declineResponsePayload(note: "   ") == nil)
        #expect(
            KotoRuntimeRequestPolicy.declineResponsePayload(note: "改用只读命令检查")
                == ["note": .string("改用只读命令检查")]
        )
    }

    @Test func missingOrNonOnlineMachineFailsClosedAsOfflineReadOnly() {
        let degradedMachine = makeMachine(id: "m-degraded", name: "Degraded Box", status: .degraded)
        let projMissing = makeProject(id: "p-missing", machineId: "m-missing", name: "GhostRepo")
        let projDegraded = makeProject(id: "p-degraded", machineId: "m-degraded", name: "DegradedRepo")

        let sessionWithMissingMachine = makeCodingSession(
            id: "s-missing-machine",
            machineId: "m-missing",
            projectId: "p-missing",
            title: "Session on unindexed machine",
            status: .awaitingApproval,
            pendingRuntimeRequestCount: 1
        )
        let sessionWithDegradedMachine = makeCodingSession(
            id: "s-degraded-machine",
            machineId: "m-degraded",
            projectId: "p-degraded",
            title: "Session on degraded machine",
            status: .running
        )

        let listPres = KotoIOSSessionsListPresentation.build(
            sessions: [sessionWithMissingMachine, sessionWithDegradedMachine],
            machines: [degradedMachine],
            projectsById: ["p-missing": projMissing, "p-degraded": projDegraded],
            sessionDetailsById: [:],
            diffSummariesBySessionId: [:],
            remoteIndexedDiffSummariesBySessionId: [:],
            machinePanicsById: [:],
            isGlobalPanicActive: false,
            isHubConnected: true,
            selectedMachineId: nil
        )

        // All filter and degraded machine filter fail closed when no machine is `.online`
        #expect(listPres.machineFilters[0].isOnline == false)
        #expect(listPres.machineFilters[1].isOnline == false)

        let missingRow = listPres.sections.flatMap(\.rows).first { $0.session.sessionId == "s-missing-machine" }
        #expect(missingRow != nil)
        #expect(missingRow?.isTargetMachineOnline == false)
        #expect(missingRow?.isWritable == false)

        let degradedRow = listPres.sections.flatMap(\.rows).first { $0.session.sessionId == "s-degraded-machine" }
        #expect(degradedRow != nil)
        #expect(degradedRow?.isTargetMachineOnline == false)
        #expect(degradedRow?.isWritable == false)

        // Approval Stack also fails closed when session's machine == nil or non-online
        let reqOnMissingMachine = KotoRuntimeRequest(
            requestId: "rr-missing",
            sessionId: "s-missing-machine",
            turnId: "t-1",
            kind: .permission,
            status: .pending,
            title: "Run command on missing machine",
            options: [],
            createdAt: "2026-12-12T10:01:00Z"
        )
        let reqOnDegradedMachine = KotoRuntimeRequest(
            requestId: "rr-degraded",
            sessionId: "s-degraded-machine",
            turnId: "t-2",
            kind: .permission,
            status: .pending,
            title: "Run command on degraded machine",
            options: [],
            createdAt: "2026-12-12T10:02:00Z"
        )

        let stack = KotoIOSApprovalStackPresentation.build(
            pendingDispatchProposals: [],
            pendingRuntimeRequests: [reqOnMissingMachine, reqOnDegradedMachine],
            sessionsById: [
                "s-missing-machine": sessionWithMissingMachine,
                "s-degraded-machine": sessionWithDegradedMachine,
            ],
            projectsById: ["p-missing": projMissing, "p-degraded": projDegraded],
            machinesById: ["m-degraded": degradedMachine],
            isHubConnected: true,
            totalPendingApprovalCount: 2
        )

        #expect(stack.runtimeRequests.count == 2)
        for item in stack.runtimeRequests {
            #expect(item.isTargetMachineOnline == false)
            #expect(item.isActionable == false)
        }
    }

    @Test func readOnlyDiffPresentationNormalizesLiveAndOfflineIndexedSummaries() {
        let liveSummary = KotoSessionDiffSummaryResult(
            sessionId: "s-1",
            cwd: "/Users/dev/Koto",
            branch: "feat/ios",
            isGitRepository: true,
            diffHash: "live-hash-1",
            files: [
                KotoGitDiffFileSummary(
                    path: "apple/Apps/KotoIOS/KotoIOSDiffWebView.swift",
                    status: .added,
                    staged: false,
                    unstaged: true,
                    untracked: true,
                    additions: 120,
                    deletions: 0,
                    diffHash: "file-hash-1"
                ),
                KotoGitDiffFileSummary(
                    path: "apple/Apps/KotoIOS/KotoIOSRootView.swift",
                    status: .modified,
                    staged: true,
                    unstaged: false,
                    untracked: false,
                    additions: 18,
                    deletions: 4,
                    diffHash: "file-hash-2"
                ),
            ],
            totalAdditions: 138,
            totalDeletions: 4,
            stagedCount: 1,
            unstagedCount: 1,
            generatedAt: "2026-12-12T10:10:00Z"
        )

        let livePres = KotoIOSReadOnlyDiffPresentation.build(
            liveSummary: liveSummary,
            liveEventDiff: nil,
            remoteIndexedSummary: nil,
            isTargetMachineOnline: true
        )
        #expect(livePres.diffHash == "live-hash-1")
        #expect(livePres.files.count == 2)
        #expect(livePres.files[0].statusBadge == "A")
        #expect(livePres.files[1].statusBadge == "M")
        #expect(livePres.totalAdditions == 138)
        #expect(livePres.totalDeletions == 4)
        #expect(livePres.isOfflineIndexOnly == false)

        let offlineIndexed = KotoHubSessionDiffSummaryRecord(
            sessionId: "s-2",
            machineId: "m-offline",
            projectId: "p-2",
            diffHash: "idx-hash-2",
            branch: "main",
            files: [
                KotoSessionDiffFileSummary(
                    path: "docs/README.md",
                    status: .deleted,
                    additions: 0,
                    deletions: 25
                ),
            ],
            totalAdditions: 0,
            totalDeletions: 25,
            updatedAt: "2026-12-12T09:00:00Z"
        )

        let offlinePres = KotoIOSReadOnlyDiffPresentation.build(
            liveSummary: nil,
            liveEventDiff: nil,
            remoteIndexedSummary: offlineIndexed,
            isTargetMachineOnline: false
        )
        #expect(offlinePres.diffHash == "idx-hash-2")
        #expect(offlinePres.files.count == 1)
        #expect(offlinePres.files[0].statusBadge == "D")
        #expect(offlinePres.isOfflineIndexOnly == true)
    }
}

@Test func mindQuestionHistorySurvivesEmptyProse() {
    let request = KotoRuntimeRequest(
        requestId: "q", sessionId: "mind", turnId: "t", kind: .elicitation,
        status: .resolved, title: "选择", options: [],
        requestedSchema: ["questions": .array([.object(["id": .string("a"), "question": .string("选哪个？")])])],
        responsePayload: ["a": .string("甲")], createdAt: "2026-12-23T12:00:00Z"
    )
    let message = KotoMindMessage(messageId: "m", sessionId: "mind", role: .assistant,
                                  questionRequest: request, text: "", createdAt: request.createdAt)
    let conversation = KotoIOSMindConversation(transcript: [.init(from: message)], draft: nil)
    #expect(conversation.messages.count == 1)
}

@Test func nativeMindAnswersUseOneUserBubbleDuringAndAfterTurn() {
    let request = KotoRuntimeRequest(
        requestId: "clarify:q", sessionId: "mind", turnId: "t", kind: .elicitation,
        status: .resolved, title: "选择", options: [],
        requestedSchema: ["async": .bool(false), "questions": .array([
            .object(["id": .string("a"), "question": .string("选哪个？"), "multiSelect": .bool(true),
                     "options": .array([.object(["value": .string("one"), "label": .string("甲")])])]),
            .object(["id": .string("b"), "question": .string("为什么？")])
        ])],
        decision: .accept, responsePayload: ["a": .array([.string("one"), .string("乙")]), "b": .string("喜欢")],
        createdAt: "2026-12-23T12:00:00Z", resolvedAt: "2026-12-23T12:01:00Z"
    )
    let message = KotoMindMessage(messageId: "m", sessionId: "mind", role: .assistant,
                                  questionRequest: request, text: "", createdAt: request.createdAt)
    var draft = MindActiveTurnDraft(sessionId: "mind", turnId: "t")
    draft.timeline = [message]
    let live = KotoIOSMindConversation(transcript: [], draft: draft)
    let saved = KotoIOSMindConversation(transcript: [.init(from: message)], draft: nil)
    #expect(live.messages == saved.messages)
    #expect(saved.messages.count == 1)
    #expect(saved.messages.first?.questionHistory == nil)
    #expect(saved.messages.first?.timestamp == request.resolvedAt)
    guard case .userMessage(let text, _, _, _, _) = saved.messages.first?.kind else {
        Issue.record("Expected a user reply")
        return
    }
    #expect(text == "选哪个？\n甲、乙\n\n为什么？\n喜欢")
}

extension KotoIOSPresentationTests {
    @Test func repeatedLiveRowsKeepOneSegmentAndLatestApprovalFromHistory() {
        func approval(_ status: KotoMindApprovalStatus) -> KotoMindMessage {
            let a = KotoMindApproval(requestId: "r", title: "读取", target: "目录", impact: "列出文件",
                command: "ls", choices: [.once], bindingId: "b", sessionId: "s", turnId: "t",
                messageId: "card", createdAt: "", status: status)
            return .init(messageId: "card", sessionId: "s", role: .assistant, approval: a,
                         text: "", turnId: "t", createdAt: "")
        }
        let first = KotoMindMessage(messageId: "first", sessionId: "s", role: .assistant, text: "先检查", createdAt: "")
        let next = KotoMindMessage(messageId: "next", sessionId: "s", role: .assistant, text: "找到问题", status: .streaming, createdAt: "")
        var draft = MindActiveTurnDraft(sessionId: "s", turnId: "t")
        draft.timeline = [first, approval(.pending), next, next]
        let history = [first, approval(.approved)].map(MindTranscriptEntry.init(from:))
        let conversation = KotoIOSMindConversation(transcript: history, draft: draft)
        #expect(conversation.messages.compactMap(\.messageId) == ["first", "card", "next"])
        #expect(conversation.messages.compactMap(\.approval).first?.status == .approved)
        #expect(conversation.streamingEntryId == "msg:next")
    }
}
