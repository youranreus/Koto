import Foundation
import KotoCore
import KotoProtocol
import Testing
@testable import KotoDesign

@Suite("ADE Agent Reply Timeline & Aggregators")
struct KotoADETimelinePresentationTests {
    @Test func assistantAnchorSurvivesHistoryPrependAndStreamFinalization() {
        let draft = KotoActiveStreamPresentation(turnId: "t2", thinking: "", toolCalls: [], markdown: "正文", isRunning: true)
        let streaming = KotoADETimelineBuilder.build(entries: [], activeStream: draft)
        let final = KotoADETimelineBuilder.build(entries: [
            TranscriptEntry(id: "a1", seq: 1, turnId: "t1", timestamp: "", kind: .assistantMessage(text: "旧消息")),
            TranscriptEntry(id: "a2", seq: 2, turnId: "t2", timestamp: "", kind: .assistantMessage(text: "正文"))
        ])
        #expect(streaming.last?.id == final.last?.id)
        #expect(Set(final.map(\.id)).count == 2)
    }

    @Test func durationFormatterFollowsNarrowCeilRules() {
        #expect(KotoADEDurationFormatter.formatNarrow(durationMs: nil) == nil)
        #expect(KotoADEDurationFormatter.formatNarrow(durationMs: 0) == nil)
        #expect(KotoADEDurationFormatter.formatNarrow(durationMs: 250) == "1秒")
        #expect(KotoADEDurationFormatter.formatNarrow(durationMs: 32_100) == "33秒")
        #expect(KotoADEDurationFormatter.formatNarrow(durationMs: 120_000) == "2分钟")
        #expect(KotoADEDurationFormatter.formatNarrow(durationMs: 125_000) == "2分钟5秒")
        #expect(KotoADEDurationFormatter.formatNarrow(durationMs: 3_780_000) == "1小时3分钟")
        #expect(KotoADEDurationFormatter.formatWorkHeaderDetails(durationMs: 33_000) == "用时 33秒")
        #expect(KotoADEDurationFormatter.formatTooltipSubtitle(durationMs: 33_000) == "已工作 33秒")
    }

    @Test func relativeTimestampFormatterUsesGrokBuildBucketsWithoutWeekBucket() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-12), now: now) == "刚刚")
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-300), now: now) == "5分钟前")
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-7_200), now: now) == "2小时前")
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-86_400), now: now) == "1天前")
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-14 * 86_400), now: now) == "14天前")
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-29 * 86_400), now: now) == "29天前")
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-65 * 86_400), now: now) == "2个月前")
        #expect(KotoADETimestampFormatter.formatRelative(date: now.addingTimeInterval(-400 * 86_400), now: now) == "1年前")
    }

    @Test func stepGroupAggregatorMatchesSlotOrderAndDedupeContract() {
        var steps: [KotoADEStepItem] = []
        // 10 file reads (intentionally reading the same file twice to verify reads are NOT deduped)
        for index in 0..<10 {
            let path = index < 2 ? "/repo/A.swift" : "/repo/File\(index).swift"
            steps.append(
                .toolCall(
                    id: "r-\(index)",
                    summary: KotoToolCallSummary(
                        toolCallId: "r-\(index)",
                        title: "Read",
                        kind: "read",
                        status: .completed,
                        rawInput: .object(["path": .string(path)])
                    )
                )
            )
        }
        for index in 0..<3 {
            steps.append(.toolCall(id: "s-\(index)", summary: KotoToolCallSummary(toolCallId: "s-\(index)", title: "Grep", kind: "grep", status: .completed)))
        }
        steps.append(.toolCall(id: "f-0", summary: KotoToolCallSummary(toolCallId: "f-0", title: "WebFetch", kind: "web_fetch", status: .completed)))
        for index in 0..<2 {
            steps.append(.toolCall(id: "c-\(index)", summary: KotoToolCallSummary(toolCallId: "c-\(index)", title: "bash", kind: "command", status: .completed)))
        }

        let header = KotoADEStepGroupAggregator.summarize(steps: steps)
        #expect(header.action == "已探索")
        #expect(header.details == "10 个文件, 3 次搜索, 1 次获取, 运行了 2 个命令")
        #expect(header.combinedText == "已探索 10 个文件, 3 次搜索, 1 次获取, 运行了 2 个命令")
    }

    @Test func stepGroupAggregatorDeduplicatesEditsAndHandlesMixedVerbAndFallback() {
        let edit1 = KotoToolCallSummary(
            toolCallId: "e-1",
            title: "Edit",
            kind: "edit",
            status: .completed,
            rawInput: .object(["path": .string("/repo/KotoDesign.swift")])
        )
        let edit2SamePath = KotoToolCallSummary(
            toolCallId: "e-2",
            title: "Edit",
            kind: "edit",
            status: .completed,
            rawInput: .object(["path": .string("/repo/KotoDesign.swift")])
        )
        let read1 = KotoToolCallSummary(toolCallId: "r-1", title: "Read", kind: "read", status: .completed, rawInput: .object(["path": .string("/repo/A.swift")]))
        let read2 = KotoToolCallSummary(toolCallId: "r-2", title: "Read", kind: "read", status: .completed, rawInput: .object(["path": .string("/repo/B.swift")]))
        let customUnknown = KotoToolCallSummary(toolCallId: "u-1", title: "CustomWidget", kind: "mystery_op", status: .completed)

        let header = KotoADEStepGroupAggregator.summarize(
            steps: [
                .toolCall(id: "e-1", summary: edit1),
                .toolCall(id: "e-2", summary: edit2SamePath),
                .toolCall(id: "r-1", summary: read1),
                .toolCall(id: "r-2", summary: read2),
                .toolCall(id: "u-1", summary: customUnknown),
            ]
        )

        #expect(header.action == "已编辑")
        #expect(header.details == "KotoDesign.swift, 已探索 2 个文件, 1 个工具")
    }

    @Test func timelineBuilderProjectsTwoTierGroupsUnwrapsSingleToolAndCollectsRawMarkdown() {
        let entries: [TranscriptEntry] = [
            TranscriptEntry(id: "u1", seq: 1, turnId: "t1", timestamp: "2026-10-12T10:00:00Z", kind: .userMessage(text: "Check status", attachments: [], clientActionId: nil, deliveryState: .confirmed(seq: 1))),
            TranscriptEntry(id: "th1", seq: 2, turnId: "t1", timestamp: "2026-10-12T10:00:01Z", kind: .thinking(text: "Inspecting files")),
            TranscriptEntry(id: "tc1", seq: 3, turnId: "t1", timestamp: "2026-10-12T10:00:05Z", kind: .toolCall(KotoToolCallSummary(toolCallId: "tc1", title: "Read A", kind: "read", status: .completed))),
            TranscriptEntry(id: "tc2", seq: 4, turnId: "t1", timestamp: "2026-10-12T10:00:10Z", kind: .toolCall(KotoToolCallSummary(toolCallId: "tc2", title: "Subagent", kind: "task", status: .completed))),
            TranscriptEntry(id: "tc3", seq: 5, turnId: "t1", timestamp: "2026-10-12T10:00:15Z", kind: .toolCall(KotoToolCallSummary(toolCallId: "tc3", title: "Grep B", kind: "grep", status: .completed))),
            TranscriptEntry(id: "a1", seq: 6, turnId: "t1", timestamp: "2026-10-12T10:00:25Z", kind: .assistantMessage(text: "First paragraph.")),
            TranscriptEntry(id: "a2", seq: 7, turnId: "t1", timestamp: "2026-10-12T10:00:34Z", kind: .assistantMessage(text: "Second paragraph.")),
            TranscriptEntry(id: "u2", seq: 8, turnId: "t2", timestamp: "2026-10-12T10:01:00Z", kind: .userMessage(text: "Quick read", attachments: [], clientActionId: nil, deliveryState: .confirmed(seq: 8))),
            TranscriptEntry(id: "tc4", seq: 9, turnId: "t2", timestamp: "2026-10-12T10:01:01Z", kind: .toolCall(KotoToolCallSummary(toolCallId: "tc4", title: "Read README", kind: "read", status: .completed))),
            TranscriptEntry(id: "a3", seq: 10, turnId: "t2", timestamp: "2026-10-12T10:01:04Z", kind: .assistantMessage(text: "All clear.")),
        ]

        let segments = KotoADETimelineBuilder.build(entries: entries)
        #expect(segments.count == 4)

        // Turn 1: historical turn with WorkGroup (33s), task breaking StepGroups, raw markdown joined by \n\n
        if case .assistantTurn(let turn1) = segments[1] {
            #expect(turn1.isLatestCompletedTurn == false)
            #expect(turn1.workGroup != nil)
            #expect(turn1.workGroup?.headerDetails == "用时 33秒")
            // Work items: stepGroup([th1, tc1]), standaloneTool(tc2 task), singleStep(tc3)
            #expect(turn1.workGroup?.items.count == 3)
            if case .stepGroup(_, let steps, _) = turn1.workGroup?.items[0] {
                #expect(steps.count == 2)
            } else {
                Issue.record("Expected first work item to be StepGroup([thinking, read])")
            }
            if case .standaloneTool(_, let summary) = turn1.workGroup?.items[1] {
                #expect(summary.toolCallId == "tc2")
            } else {
                Issue.record("Expected task tool call to break StepGroup as standaloneTool")
            }
            #expect(turn1.markdownIDs == ["a1", "a2"])
            #expect(turn1.copyableMarkdown == "First paragraph.\n\nSecond paragraph.")
        } else {
            Issue.record("Expected segment[1] to be assistantTurn")
        }

        // Turn 2: latest completed turn, single standalone tool NOT wrapped in WorkGroup (oZe anti-nesting)
        if case .assistantTurn(let turn2) = segments[3] {
            #expect(turn2.isLatestCompletedTurn == true)
            #expect(turn2.workGroup == nil)
            #expect(turn2.unwrappedWorkItems.count == 1)
            #expect(turn2.copyableMarkdown == "All clear.")
        } else {
            Issue.record("Expected segment[3] to be assistantTurn")
        }
    }

    @Test func startingLabelMatchesMacFormattingRules() {
        #expect(KotoHarnessDescriptor.formatStartingLabel(for: .claude) == "正在启动 Claude")
        #expect(KotoHarnessDescriptor.formatStartingLabel(for: .codex) == "正在启动 Codex")
        #expect(KotoHarnessDescriptor.formatStartingLabel(for: .claude, catalogDisplayName: "Claude Code") == "正在启动 Claude Code")
        #expect(KotoHarnessDescriptor.formatStartingLabel(for: .unknown("本地智能体"), catalogDisplayName: "本地智能体") == "正在启动本地智能体")
        #expect(KotoHarnessDescriptor.formatStartingLabel(for: nil, catalogDisplayName: "  ") == "正在启动智能体")
    }

    @Test func pendingUserMessageProjectsSingleRunningTurnAndStopsImmediatelyOnFailure() throws {
        let coldSession = KotoCodingSession(
            sessionId: "s-cold",
            projectId: "p-1",
            machineId: "m-1",
            harnessId: .claude,
            title: "Cold session",
            cwd: "/repo",
            status: .idle,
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
                diffStream: false,
                imageInput: true,
                embeddedContext: true,
                rewindCheckpoint: false
            ),
            sessionSeq: 1,
            activeTurnId: nil,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: false,
            createdAt: "2026-12-23T09:00:00Z",
            updatedAt: "2026-12-23T09:00:00Z",
            lastActivityAt: "2026-12-23T09:00:00Z"
        )

        // 1. Cold session with trailing pending user message -> emits single running turn with startingLabel
        let pendingDetail = SessionDetailState(
            sessionId: "s-cold",
            transcript: [
                TranscriptEntry(
                    id: "action:a1",
                    seq: nil,
                    turnId: nil,
                    timestamp: "2026-12-23T09:00:01Z",
                    kind: .userMessage(text: "Hello", attachments: [], clientActionId: "a1", deliveryState: .pending)
                )
            ]
        )
        let pendingTimeline = KotoTimelinePresentation.build(from: pendingDetail, session: coldSession)
        let runningTurns = pendingTimeline.adeSegments.compactMap { segment -> KotoADEAssistantTurn? in
            if case .assistantTurn(let turn) = segment, turn.isRunning { return turn }
            return nil
        }
        #expect(runningTurns.count == 1)
        let coldTurn = try #require(runningTurns.first)
        let coldCtx = KotoCodingWorkingStateContext.resolve(
            for: coldTurn,
            in: pendingTimeline.adeSegments,
            session: coldSession,
            isStopping: false,
            isHubConnected: true,
            isTargetMachineOnline: true,
            pendingRuntimeRequests: []
        )
        #expect(coldCtx.startingLabel == "正在启动 Claude")
        #expect(!coldCtx.isStopping)
        #expect(!coldCtx.isReconnecting)

        // 2. Once harnessLoaded flips to true (warm session), startingLabel clears -> computeTailStatus uses 正在规划下一步
        let warmSession = KotoCodingSession(
            sessionId: coldSession.sessionId,
            projectId: coldSession.projectId,
            machineId: coldSession.machineId,
            harnessId: coldSession.harnessId,
            title: coldSession.title,
            cwd: coldSession.cwd,
            status: .running,
            runtimeMode: coldSession.runtimeMode,
            interactionMode: coldSession.interactionMode,
            origin: coldSession.origin,
            capabilities: coldSession.capabilities,
            sessionSeq: 2,
            activeTurnId: "t1",
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: coldSession.createdAt,
            updatedAt: coldSession.updatedAt,
            lastActivityAt: coldSession.lastActivityAt
        )
        let warmCtx = KotoCodingWorkingStateContext.resolve(
            for: coldTurn,
            in: pendingTimeline.adeSegments,
            session: warmSession,
            isStopping: true,
            isHubConnected: false,
            isTargetMachineOnline: true,
            pendingRuntimeRequests: []
        )
        #expect(warmCtx.startingLabel == nil)
        #expect(warmCtx.isStopping == true)
        #expect(warmCtx.isReconnecting == true)

        // 3. Explicit failure or timeout drops the running turn immediately
        let failedDetail = SessionDetailState(
            sessionId: "s-cold",
            transcript: [
                TranscriptEntry(
                    id: "action:a1",
                    seq: nil,
                    turnId: nil,
                    timestamp: "2026-12-23T09:00:01Z",
                    kind: .userMessage(
                        text: "Hello",
                        attachments: [],
                        clientActionId: "a1",
                        deliveryState: .failed(KotoError(code: .timeout, message: "连接中断或回执延迟，发送结果尚未确认", retryable: true))
                    )
                )
            ]
        )
        let failedTimeline = KotoTimelinePresentation.build(from: failedDetail, session: coldSession)
        let failedRunningCount = failedTimeline.adeSegments.filter {
            if case .assistantTurn(let turn) = $0 { return turn.isRunning }
            return false
        }.count
        #expect(failedRunningCount == 0)
    }

    @Test func midTurnSteerOrQueueNeverDuplicatesRunningTurnAndPropagatesBlockingTitles() throws {
        let runningSession = KotoCodingSession(
            sessionId: "s-run",
            projectId: "p-1",
            machineId: "m-1",
            harnessId: .codex,
            title: "Running",
            cwd: "/repo",
            status: .running,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            origin: .user,
            capabilities: KotoHarnessCapabilities(
                resumeSession: true, loadSession: true, listSessions: true,
                cancelTurn: true, steerTurn: true, requestPermission: true,
                thinkingStream: true, planStream: false, diffStream: false,
                imageInput: true, embeddedContext: true, rewindCheckpoint: false
            ),
            sessionSeq: 4,
            activeTurnId: "t1",
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 1,
            harnessLoaded: false,
            createdAt: "2026-12-23T09:00:00Z",
            updatedAt: "2026-12-23T09:00:00Z",
            lastActivityAt: "2026-12-23T09:00:00Z"
        )
        let approvalReq = KotoRuntimeRequest(
            requestId: "rr-1",
            sessionId: "s-run",
            turnId: "t1",
            kind: .permission,
            status: .pending,
            title: "运行 swift test",
            options: [],
            createdAt: "2026-12-23T09:00:05Z"
        )
        let detail = SessionDetailState(
            sessionId: "s-run",
            activeTurn: KotoSessionTurn(
                turnId: "t1",
                sessionId: "s-run",
                status: .running,
                prompt: "First",
                runtimeMode: .approvalRequired,
                interactionMode: .default,
                createdAt: "2026-12-23T09:00:00Z"
            ),
            pendingRuntimeRequests: [approvalReq],
            transcript: [
                TranscriptEntry(id: "u1", seq: 1, turnId: "t1", timestamp: "2026-12-23T09:00:00Z", kind: .userMessage(text: "First", attachments: [], clientActionId: nil, deliveryState: .confirmed(seq: 1))),
                TranscriptEntry(id: "tc1", seq: 2, turnId: "t1", timestamp: "2026-12-23T09:00:01Z", kind: .toolCall(KotoToolCallSummary(toolCallId: "tc1", title: "Read A", kind: "read", status: .completed))),
                TranscriptEntry(id: "action:steer-1", seq: nil, turnId: nil, timestamp: "2026-12-23T09:00:02Z", kind: .userMessage(text: "Steer me", attachments: [], clientActionId: "steer-1", deliveryState: .pending))
            ]
        )

        let timeline = KotoTimelinePresentation.build(from: detail, session: runningSession)
        let runningTurns = timeline.adeSegments.compactMap { segment -> KotoADEAssistantTurn? in
            if case .assistantTurn(let turn) = segment, turn.isRunning { return turn }
            return nil
        }
        // Only ONE running turn (no duplicate working row)
        #expect(runningTurns.count == 1)

        // Because earlier block of t1 already had tc1, startingLabel must stay nil even if harnessLoaded were false
        let activeTurn = try #require(runningTurns.first)
        let ctx = KotoCodingWorkingStateContext.resolve(
            for: activeTurn,
            in: timeline.adeSegments,
            session: runningSession,
            isStopping: false,
            isHubConnected: true,
            isTargetMachineOnline: true,
            pendingRuntimeRequests: detail.pendingRuntimeRequests
        )
        #expect(ctx.startingLabel == nil)
        #expect(ctx.pendingApprovalTitle == "运行 swift test")
        #expect(ctx.pendingQuestionTitle == nil)
    }

    @Test func runningSessionWithoutHydratedActiveTurnStillProjectsWorkingTurn() throws {
        let runningSession = KotoCodingSession(
            sessionId: "s-gap",
            projectId: "p-1",
            machineId: "m-1",
            harnessId: .claude,
            title: "Gap session",
            cwd: "/repo",
            status: .running,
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
                diffStream: false,
                imageInput: true,
                embeddedContext: true,
                rewindCheckpoint: false
            ),
            sessionSeq: 2,
            activeTurnId: nil,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: true,
            createdAt: "2026-12-23T09:00:00Z",
            updatedAt: "2026-12-23T09:00:01Z",
            lastActivityAt: "2026-12-23T09:00:01Z"
        )
        let detail = SessionDetailState(
            sessionId: "s-gap",
            activeTurn: nil,
            transcript: [
                TranscriptEntry(
                    id: "action:a1",
                    seq: 2,
                    turnId: "turn-9",
                    timestamp: "2026-12-23T09:00:01Z",
                    kind: .userMessage(text: "hello", attachments: [], clientActionId: "a1", deliveryState: .confirmed(seq: 2))
                )
            ]
        )

        let timeline = KotoTimelinePresentation.build(from: detail, session: runningSession)
        let runningTurns = timeline.adeSegments.compactMap { segment -> KotoADEAssistantTurn? in
            if case .assistantTurn(let turn) = segment, turn.isRunning { return turn }
            return nil
        }
        #expect(runningTurns.count == 1)
        #expect(runningTurns.first?.turnId == "turn-9")
    }

    @Test func planUpdateEntriesStayInWorkItemsAndFormatMacAlignedCopy() {
        let checklistPayload = KotoSessionPlanUpdatedPayload(
            sessionId: "s1",
            turnId: "t1",
            explanation: "先验证构建",
            steps: [
                KotoSessionPlanStep(step: "构建真机包", status: .completed),
                KotoSessionPlanStep(step: "等待上线", status: .inProgress),
                KotoSessionPlanStep(step: "安装应用", status: .pending),
            ],
            updatedAt: "2026-12-25T10:00:00Z"
        )
        let clearedPayload = KotoSessionPlanUpdatedPayload(
            sessionId: "s1",
            turnId: "t1",
            steps: [],
            updatedAt: "2026-12-25T10:00:01Z"
        )
        let prosePayload = KotoSessionPlanUpdatedPayload(
            sessionId: "s1",
            turnId: "t1",
            explanation: "先改时间线再测移动端",
            steps: [],
            updatedAt: "2026-12-25T10:00:02Z"
        )

        #expect(KotoSessionPlanPresentation.timelineTitle(for: checklistPayload) == "更新任务进度 · 1/3")
        #expect(KotoSessionPlanPresentation.timelineDetail(for: checklistPayload) == "先验证构建\n已完成 · 构建真机包\n进行中 · 等待上线\n待处理 · 安装应用")
        #expect(!KotoSessionPlanPresentation.isProseOnly(checklistPayload))

        #expect(KotoSessionPlanPresentation.timelineTitle(for: clearedPayload) == "清空任务进度")
        #expect(KotoSessionPlanPresentation.timelineDetail(for: clearedPayload) == "任务清单已清空")
        #expect(!KotoSessionPlanPresentation.isProseOnly(clearedPayload))

        #expect(KotoSessionPlanPresentation.timelineTitle(for: prosePayload) == "计划")
        #expect(KotoSessionPlanPresentation.timelineDetail(for: prosePayload) == "先改时间线再测移动端")
        #expect(KotoSessionPlanPresentation.isProseOnly(prosePayload))

        let entries: [TranscriptEntry] = [
            TranscriptEntry(id: "u1", seq: 1, turnId: "t1", timestamp: "2026-12-25T10:00:00Z", kind: .userMessage(text: "构建", attachments: [], clientActionId: nil, deliveryState: .confirmed(seq: 1))),
            TranscriptEntry(id: "t1:plan:seq:2", seq: 2, turnId: "t1", timestamp: "2026-12-25T10:00:01Z", kind: .planUpdate(checklistPayload)),
            TranscriptEntry(id: "a1", seq: 3, turnId: "t1", timestamp: "2026-12-25T10:00:02Z", kind: .assistantMessage(text: "已完成构建")),
        ]
        let segments = KotoADETimelineBuilder.build(entries: entries)
        guard segments.count == 2, case .assistantTurn(let turn) = segments[1] else {
            Issue.record("Expected userMessage + assistantTurn")
            return
        }
        #expect(turn.markdownSegments == ["已完成构建"])
        let workItems = turn.workGroup?.items ?? turn.unwrappedWorkItems
        #expect(workItems.count == 1)
        if case .planUpdate(let id, let payload) = workItems.first {
            #expect(id == "t1:plan:seq:2")
            #expect(payload == checklistPayload)
        } else {
            Issue.record("Expected planUpdate work item")
        }
    }
}

@Test func directSubagentsSplitTheReplyAtLaunch() throws {
    let children = try JSONDecoder().decode([KotoSubagentSummary].self, from: Data("""
    [{"sessionId":"s","threadId":"a","turnId":"t","afterSeq":1,"firstChunk":2,"startedAt":"","title":"A","status":"running"},
     {"sessionId":"s","threadId":"b","parentThreadId":"a","turnId":"t","afterSeq":1,"firstChunk":2,"startedAt":"","title":"B","status":"running"}]
    """.utf8))
    let entries = [1,2].map { i in TranscriptEntry(id: String(i), seq: i, turnId: "t", timestamp: "", kind: .assistantMessage(text: String(i))) }
    let segments = KotoADETimelineBuilder.build(entries: entries, subagents: children)
    #expect(segments.map(\.id) == ["ade-turn-t","subagent-a","ade-entry-2"])
}
