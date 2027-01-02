import Foundation
import KotoCore
import KotoProtocol
import SwiftUI

public enum KotoIOSTab: String, CaseIterable, Identifiable, Sendable {
    case sessions, mind, status

    public var id: String { rawValue }

    /// Fractional tab index under the finger, including the space between buttons.
    public static func position(at x: CGFloat, width: CGFloat, gap: CGFloat) -> CGFloat {
        min(CGFloat(allCases.count - 1), max(0, (x - width / 2) / (width + gap)))
    }

    public var tabTitle: String { tabTitle(assistantDisplayName: KotoStore.defaultAssistantDisplayName) }
    public var headerTitle: String { tabTitle }

    public func tabTitle(assistantDisplayName: String) -> String {
        switch self {
        case .sessions: return "项目"
        case .mind: return assistantDisplayName
        case .status: return "状态"
        }
    }

    public func headerTitle(assistantDisplayName: String) -> String {
        tabTitle(assistantDisplayName: assistantDisplayName)
    }

    public var icon: KotoIconName {
        switch self {
        case .sessions: return .folder
        case .mind: return .messages
        case .status: return .layoutGrid
        }
    }
}

public enum KotoIOSMindTimelineRowKind: Sendable, Equatable {
    case message(MindTranscriptEntry)
    case waiting
}

public struct KotoIOSMindTimelineRow: Identifiable, Sendable, Equatable {
    public let id: String
    public let kind: KotoIOSMindTimelineRowKind
    public let groupedWithPrevious: Bool
    public let groupedWithNext: Bool

    public init(
        id: String,
        kind: KotoIOSMindTimelineRowKind,
        groupedWithPrevious: Bool = false,
        groupedWithNext: Bool = false
    ) {
        self.id = id
        self.kind = kind
        self.groupedWithPrevious = groupedWithPrevious
        self.groupedWithNext = groupedWithNext
    }
}

/// Project the conversation before grouping timestamps or deciding whether to follow the last row.
public struct KotoIOSMindConversation: Sendable {
    public static let liveReplyEntryId = "live-reply"
    public static let waitingIndicatorEntryId = "mind-waiting"

    public let messages: [MindTranscriptEntry]
    public let streamingReply: String?
    public let streamingEntryId: String?
    private let activelyStreamingProse: Bool

    public func showsTypingIndicator(isRunning: Bool) -> Bool {
        guard !activelyStreamingProse, streamingReply == nil else { return false }
        if isRunning { return true }
        guard case .userMessage(_, _, _, _, .failed(let error)) = messages.last?.kind else { return false }
        return error.isUnknownSendOutcome
    }

    public func timelineRows(isRunning: Bool) -> [KotoIOSMindTimelineRow] {
        var rawRows: [(id: String, kind: KotoIOSMindTimelineRowKind)] = messages.map {
            (id: $0.id, kind: .message($0))
        }
        if let streamingReply {
            let liveEntry = MindTranscriptEntry(
                id: Self.liveReplyEntryId,
                timestamp: "",
                kind: .assistantMessage(text: streamingReply)
            )
            rawRows.append((id: liveEntry.id, kind: .message(liveEntry)))
        }
        if showsTypingIndicator(isRunning: isRunning) {
            rawRows.append((id: Self.waitingIndicatorEntryId, kind: .waiting))
        }

        return rawRows.indices.map { index in
            let current = rawRows[index]
            let prev = index > 0 ? rawRows[index - 1].kind : nil
            let next = index + 1 < rawRows.count ? rawRows[index + 1].kind : nil
            return KotoIOSMindTimelineRow(
                id: current.id,
                kind: current.kind,
                groupedWithPrevious: prev.map { Self.connectsAdjacent($0, current.kind) } ?? false,
                groupedWithNext: next.map { Self.connectsAdjacent(current.kind, $0) } ?? false
            )
        }
    }

    private static func isConnectableAssistantProse(_ kind: KotoIOSMindTimelineRowKind, previous: Bool) -> Bool {
        guard case .message(let entry) = kind,
              case .assistantMessage(let text, _, let status) = entry.kind else {
            return false
        }
        guard entry.htmlSnapshot == nil else { return false }
        let blocks = text.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "\n\n")
        let edge = (previous ? blocks.last : blocks.first) ?? ""
        if previous ? edge.range(of: #"!\[[^\]]*\]\([^\n]*\)$"#, options: .regularExpression) != nil : edge.hasPrefix("![") { return false }
        if edge.range(of: #"(?m)^\s*\|?\s*:?-+:?\s*\|"#, options: .regularExpression) != nil { return false }
        let hasError = status == .error || status == .unknownOutcome
        return !hasError && hasText(text)
    }

    private static func isConnectableUserMessage(_ kind: KotoIOSMindTimelineRowKind, asPrevious: Bool) -> Bool {
        guard case .message(let entry) = kind,
              case .userMessage(_, let references, _, _, let delivery) = entry.kind else {
            return false
        }
        if asPrevious {
            if case .failed = delivery { return false }
            if !references.isEmpty { return false }
        }
        return true
    }

    private static func connectsAdjacent(
        _ previous: KotoIOSMindTimelineRowKind,
        _ next: KotoIOSMindTimelineRowKind
    ) -> Bool {
        if isConnectableAssistantProse(previous, previous: true) {
            if isConnectableAssistantProse(next, previous: false) { return true }
            if case .waiting = next { return true }
        }
        if isConnectableUserMessage(previous, asPrevious: true),
           isConnectableUserMessage(next, asPrevious: false) {
            return true
        }
        return false
    }

    public init(
        transcript: [MindTranscriptEntry],
        draft: MindActiveTurnDraft?,
        pendingEntry: MindTranscriptEntry? = nil
    ) {
        var baseTranscript = transcript
        if let pendingEntry, !baseTranscript.contains(where: { $0.id == pendingEntry.id }) {
            baseTranscript.append(pendingEntry)
        }
        var ids = Set(baseTranscript.map { $0.messageId.map { "msg:" + $0 } ?? $0.id })
        var isStreamingProse = false
        var activeEntryId: String?
        for row in draft?.timeline ?? [] {
            switch row.role {
            case .assistant:
                guard Self.hasText(row.text) else { continue }
                if row.status == .streaming || row.status == nil {
                    isStreamingProse = true
                    activeEntryId = "msg:\(row.messageId)"
                } else {
                    isStreamingProse = false
                    activeEntryId = nil
                }
            case .tool:
                if row.status == .streaming || row.status == nil {
                    isStreamingProse = false
                    activeEntryId = nil
                }
            case .user, .system, .unknown:
                break
            }
        }
        activelyStreamingProse = isStreamingProse
        streamingEntryId = activeEntryId
        let live = (draft?.timeline ?? []).map(MindTranscriptEntry.init(from:)).filter { ids.insert($0.id).inserted }
        messages = (baseTranscript + live).compactMap { entry in
            switch entry.kind {
            case .userMessage:
                return entry
            case .assistantMessage(let text, _, let status):
                if !Self.hasText(text), let answer = Self.clarificationReply(entry) { return answer }
                let isTerminalIssue = status == .error || status == .interrupted || status == .unknownOutcome
                guard entry.approval != nil || Self.hasText(text) || isTerminalIssue || entry.questionHistory != nil else { return nil }
                var reply = entry
                reply.kind = .assistantMessage(text: text, status: isTerminalIssue ? status : nil)
                return reply
            case .toolMessage, .systemMessage:
                return nil
            }
        }
        streamingReply = draft?.timeline == nil ? draft.flatMap { Self.hasText($0.text) ? $0.text : nil } : nil
    }

    // Only native clarification lacks a separate user message in the timeline.
    private static func clarificationReply(_ entry: MindTranscriptEntry) -> MindTranscriptEntry? {
        guard let request = entry.questionRequest, request.status == .resolved,
              request.decision == .accept, request.requestedSchema?["async"] == .bool(false),
              let group = request.questionGroup, let payload = request.responsePayload else { return nil }
        let answers = group.questions.compactMap { question -> String? in
            guard let label = question.answerLabel(payload[question.id]), hasText(label) else { return nil }
            return "\(question.text)\n\(label)"
        }
        guard !answers.isEmpty else { return nil }
        var reply = entry
        reply.questionRequest = nil
        reply.timestamp = request.resolvedAt ?? entry.timestamp
        reply.kind = .userMessage(text: answers.joined(separator: "\n\n"), references: [],
                                  resolvedReferences: [], clientActionId: nil, deliveryState: .confirmed(seq: 0))
        return reply
    }

    private static func hasText(_ text: String) -> Bool {
        text.contains { !$0.isWhitespace }
    }
}

// MARK: - iOS Task Board Filtering & Quick Completion Presentation

/// Mobile Task board filter chips (`全部 / 待复查 / 自主研究 / 个人待办 / 已完成`).
public enum KotoIOSTaskFilter: String, CaseIterable, Identifiable, Sendable {
    case all
    case review
    case research
    case todo
    case done

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .all: return "全部"
        case .review: return "待复查"
        case .research: return "自主研究"
        case .todo: return "个人待办"
        case .done: return "已完成"
        }
    }

    public func matches(_ task: KotoKanbanTask) -> Bool {
        switch self {
        case .all:
            return true
        case .review:
            return task.status == .review
        case .research:
            return Self.isAutonomousResearch(task)
        case .todo:
            return Self.isPersonalTodo(task)
        case .done:
            return Self.isCompleted(task)
        }
    }

    public static func isCompleted(_ task: KotoKanbanTask) -> Bool {
        task.status == .done || task.status == .cancelled
    }

    public static func isAutonomousResearch(_ task: KotoKanbanTask) -> Bool {
        guard !isCompleted(task), task.status != .review else { return false }
        if task.status == .inProgress || task.status == .scheduled {
            return true
        }
        return task.labels.contains { raw in
            let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return lower == "research"
                || lower == "自主研究"
                || lower.contains("research")
                || lower.contains("研究")
        }
    }

    public static func isPersonalTodo(_ task: KotoKanbanTask) -> Bool {
        guard !isCompleted(task), task.status != .review else { return false }
        switch task.status {
        case .triage, .todo, .ready, .blocked, .unknown:
            return !isAutonomousResearch(task)
        case .inProgress, .scheduled, .review, .done, .cancelled:
            return false
        }
    }
}

public struct KotoIOSTaskBoardPresentation: Sendable, Equatable {
    public let filteredTasks: [KotoKanbanTask]
    public let countsByFilter: [KotoIOSTaskFilter: Int]
    public let reviewCount: Int

    public init(
        filteredTasks: [KotoKanbanTask],
        countsByFilter: [KotoIOSTaskFilter: Int],
        reviewCount: Int
    ) {
        self.filteredTasks = filteredTasks
        self.countsByFilter = countsByFilter
        self.reviewCount = reviewCount
    }

    public func count(for filter: KotoIOSTaskFilter) -> Int {
        countsByFilter[filter] ?? 0
    }

    /// Computes the next status for one-tap completion toggle:
    /// `.done`/`.cancelled` restores to `.todo`; any active status marks `.done`.
    public static func nextToggleStatus(for status: KotoKanbanTaskStatus) -> KotoKanbanTaskStatus {
        switch status {
        case .done, .cancelled:
            return .todo
        default:
            return .done
        }
    }

    public static func build(
        tasks: [KotoKanbanTask],
        filter: KotoIOSTaskFilter,
        searchQuery: String = ""
    ) -> KotoIOSTaskBoardPresentation {
        let needle = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let searchMatched: [KotoKanbanTask] = tasks.filter { task in
            guard !needle.isEmpty else { return true }
            if task.title.lowercased().contains(needle) { return true }
            if task.description.lowercased().contains(needle) { return true }
            if task.taskId.lowercased().contains(needle) { return true }
            if task.labels.contains(where: { $0.lowercased().contains(needle) }) { return true }
            return KotoKanbanTaskStatusPresentation.label(for: task.status).lowercased().contains(needle)
        }

        var counts: [KotoIOSTaskFilter: Int] = [:]
        for candidateFilter in KotoIOSTaskFilter.allCases {
            counts[candidateFilter] = searchMatched.filter { candidateFilter.matches($0) }.count
        }

        let filtered = searchMatched
            .filter { filter.matches($0) }
            .sorted { lhs, rhs in
                let lhsDone = KotoIOSTaskFilter.isCompleted(lhs)
                let rhsDone = KotoIOSTaskFilter.isCompleted(rhs)
                if lhsDone != rhsDone {
                    return !lhsDone
                }
                let lhsReview = lhs.status == .review
                let rhsReview = rhs.status == .review
                if lhsReview != rhsReview {
                    return lhsReview
                }
                let lhsPrio = KotoKanbanTaskStatusPresentation.priorityRank(for: lhs.priority)
                let rhsPrio = KotoKanbanTaskStatusPresentation.priorityRank(for: rhs.priority)
                if lhsPrio != rhsPrio {
                    return lhsPrio < rhsPrio
                }
                if lhs.updatedAt != rhs.updatedAt {
                    return lhs.updatedAt > rhs.updatedAt
                }
                return lhs.taskId < rhs.taskId
            }

        return KotoIOSTaskBoardPresentation(
            filteredTasks: filtered,
            countsByFilter: counts,
            reviewCount: tasks.filter { $0.status == .review }.count
        )
    }
}

// MARK: - iOS Floating Approval Orb Presentation

/// Presentation state for the standalone circular Liquid Glass Approval Orb on the right of the bottom bar.
public struct KotoIOSApprovalOrbPresentation: Sendable, Equatable {
    public let pendingDispatchProposalCount: Int
    public let pendingRuntimeRequestCount: Int
    public let totalCount: Int
    public let isHighlighted: Bool
    public let badgeText: String?
    public let accessibilityLabel: String

    public init(
        pendingDispatchProposalCount: Int,
        pendingRuntimeRequestCount: Int
    ) {
        let proposals = max(0, pendingDispatchProposalCount)
        let requests = max(0, pendingRuntimeRequestCount)
        let total = proposals + requests

        self.pendingDispatchProposalCount = proposals
        self.pendingRuntimeRequestCount = requests
        self.totalCount = total
        self.isHighlighted = total > 0
        if total == 0 {
            self.badgeText = nil
            self.accessibilityLabel = "审批中心，当前无待审批事项"
        } else {
            self.badgeText = total > 99 ? "99+" : "\(total)"
            self.accessibilityLabel = "审批中心，共 \(total) 项待审批（\(proposals) 项派发请求，\(requests) 项权限与提问）"
        }
    }
}

// MARK: - iOS Deep Link Routing (`koto://enroll`, `koto://kanban/...`, `koto://machine/...`)

public enum KotoIOSDeepLink: Sendable, Equatable {
    case enroll(KotoEnrollURI)
    case contextReference(KotoContextReferenceTarget)

    public static func parse(_ url: URL) throws -> KotoIOSDeepLink {
        try parse(url.absoluteString)
    }

    public static func parse(_ raw: String) throws -> KotoIOSDeepLink {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.lowercased().hasPrefix("koto://") else {
            throw KotoCoreError.invalidEnrollURI("Unsupported URL scheme: expected koto://")
        }

        let remainder = String(trimmed.dropFirst("koto://".count))
        let authority = remainder
            .split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
            .first?
            .split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
            .first?
            .lowercased() ?? ""

        if authority == "enroll" {
            let parsed = try KotoEnrollURI.parseClient(trimmed)
            return .enroll(parsed)
        }

        if let target = KotoMindReferenceParser.parse(uri: trimmed) {
            return .contextReference(target)
        }

        throw KotoCoreError.invalidEnrollURI("Unsupported koto:// deep link: \(trimmed)")
    }
}

// MARK: - iOS Multi-Machine Sessions Tab Presentation (#57)

public struct KotoIOSMachineFilterItem: Sendable, Equatable, Identifiable {
    public let machineId: String?
    public let title: String
    public let isOnline: Bool
    public let isPanicLocked: Bool
    public let sessionCount: Int
    public let attentionCount: Int

    public var id: String { machineId ?? "__all__" }

    public init(
        machineId: String?,
        title: String,
        isOnline: Bool,
        isPanicLocked: Bool,
        sessionCount: Int,
        attentionCount: Int
    ) {
        self.machineId = machineId
        self.title = title
        self.isOnline = isOnline
        self.isPanicLocked = isPanicLocked
        self.sessionCount = sessionCount
        self.attentionCount = attentionCount
    }
}

public struct KotoIOSSessionDiffStats: Sendable, Equatable {
    public let additions: Int
    public let deletions: Int
    public let fileCount: Int
    public let diffHash: String?

    public var hasChanges: Bool {
        fileCount > 0 || additions > 0 || deletions > 0
    }

    public init(additions: Int, deletions: Int, fileCount: Int, diffHash: String?) {
        self.additions = additions
        self.deletions = deletions
        self.fileCount = fileCount
        self.diffHash = diffHash
    }
}

public struct KotoIOSSessionRowPresentation: Sendable, Equatable, Identifiable {
    public let session: KotoCodingSession
    public let projectName: String
    public let machineName: String
    public let isTargetMachineOnline: Bool
    public let isTargetMachinePanicLocked: Bool
    public let isWritable: Bool
    public let liveSummary: String?
    public let diffStats: KotoIOSSessionDiffStats?
    public let sourceMindSessionId: String?

    public var id: String { session.sessionId }

    public var canEdit: Bool { isWritable && !isTargetMachinePanicLocked }

    public var isIdle: Bool {
        session.status != .running && session.status != .awaitingApproval &&
            session.activeTurnId == nil && session.queuedTurnCount == 0 &&
            session.pendingRuntimeRequestCount == 0
    }

    /// SwiftUI can reuse the native context menu when a session moves between sections.
    /// Rebuild its host only when the actions, their targets or availability change.
    public struct MenuState: Hashable, Sendable {
        let sessionId: String
        let machineId: String
        let title: String
        let source: String?
        public let settled: Bool
        public let writable: Bool
        public let idle: Bool
        public let pending: Bool
    }

    public func menu(pending: Bool) -> MenuState {
        MenuState(sessionId: id, machineId: session.machineId, title: session.title,
                  source: sourceMindSessionId, settled: session.status == .settled,
                  writable: canEdit && !pending, idle: isIdle, pending: pending)
    }


    public init(
        session: KotoCodingSession,
        projectName: String,
        machineName: String,
        isTargetMachineOnline: Bool,
        isTargetMachinePanicLocked: Bool,
        isWritable: Bool,
        liveSummary: String?,
        diffStats: KotoIOSSessionDiffStats?,
        sourceMindSessionId: String?
    ) {
        self.session = session
        self.projectName = projectName
        self.machineName = machineName
        self.isTargetMachineOnline = isTargetMachineOnline
        self.isTargetMachinePanicLocked = isTargetMachinePanicLocked
        self.isWritable = isWritable
        self.liveSummary = liveSummary
        self.diffStats = diffStats
        self.sourceMindSessionId = sourceMindSessionId
    }
}

public enum KotoIOSSessionGroup: String, Sendable, CaseIterable {
    case needsAttention = "需要关注"
    case inProgress = "进行中"
    case working = "工作中"
    case completed = "已完成"

    public var title: String { rawValue }
    public var id: String { rawValue }
    public var isCollapsibleByDefault: Bool { self == .completed }

    init(session: KotoCodingSession) {
        switch KotoSessionSidebarGrouper.group(for: session) {
        case .needsAttention: self = .needsAttention
        case .inProgress: self = session.status == .running ? .working : .inProgress
        case .completed: self = .completed
        }
    }
}

public struct KotoIOSSessionsSectionPresentation: Sendable, Equatable, Identifiable {
    public let group: KotoIOSSessionGroup
    public let rows: [KotoIOSSessionRowPresentation]

    public var id: String { group.id }

    public init(group: KotoIOSSessionGroup, rows: [KotoIOSSessionRowPresentation]) {
        self.group = group
        self.rows = rows
    }
}

public struct KotoIOSSessionsListPresentation: Sendable, Equatable {
    public let machineFilters: [KotoIOSMachineFilterItem]
    public let sections: [KotoIOSSessionsSectionPresentation]
    public let totalSessionCount: Int
    public let filteredSessionCount: Int

    public init(
        machineFilters: [KotoIOSMachineFilterItem],
        sections: [KotoIOSSessionsSectionPresentation],
        totalSessionCount: Int,
        filteredSessionCount: Int
    ) {
        self.machineFilters = machineFilters
        self.sections = sections
        self.totalSessionCount = totalSessionCount
        self.filteredSessionCount = filteredSessionCount
    }

    public static func build(
        sessions: [KotoCodingSession],
        machines: [KotoMachineState],
        projectsById: [String: KotoProject],
        sessionDetailsById: [String: SessionDetailState],
        diffSummariesBySessionId: [String: KotoSessionDiffSummaryResult],
        remoteIndexedDiffSummariesBySessionId: [String: KotoHubSessionDiffSummaryRecord],
        machinePanicsById: [String: KotoPanicLockState],
        isGlobalPanicActive: Bool,
        isHubConnected: Bool,
        selectedMachineId: String?,
        searchQuery: String = "",
        includeLiveSummaries: Bool = true
    ) -> KotoIOSSessionsListPresentation {
        let machinesById = Dictionary(uniqueKeysWithValues: machines.map { ($0.machineId, $0) })

        var latest: [String: KotoCodingSession] = [:]
        for session in sessions where session.sessionSeq >= (latest[session.sessionId]?.sessionSeq ?? -1) {
            latest[session.sessionId] = session
        }
        let sessions = latest.values.filter { $0.status != .archived }
        var countsByMachine: [String: Int] = [:]
        var attentionByMachine: [String: Int] = [:]
        var totalAttention = 0
        for session in sessions {
            countsByMachine[session.machineId, default: 0] += 1
            if KotoSessionSidebarGrouper.group(for: session) == .needsAttention {
                attentionByMachine[session.machineId, default: 0] += 1
                totalAttention += 1
            }
        }

        var filters: [KotoIOSMachineFilterItem] = [
            KotoIOSMachineFilterItem(
                machineId: nil,
                title: "全部",
                isOnline: isHubConnected && machines.contains(where: { $0.status == .online }),
                isPanicLocked: isGlobalPanicActive,
                sessionCount: sessions.count,
                attentionCount: totalAttention
            ),
        ]

        for machine in machines {
            let online = isHubConnected && machine.status == .online
            let panicLocked = isGlobalPanicActive
                || machinePanicsById[machine.machineId]?.active == true
                || machine.panicLocked == true
            filters.append(
                KotoIOSMachineFilterItem(
                    machineId: machine.machineId,
                    title: machine.name,
                    isOnline: online,
                    isPanicLocked: panicLocked,
                    sessionCount: countsByMachine[machine.machineId] ?? 0,
                    attentionCount: attentionByMachine[machine.machineId] ?? 0
                )
            )
        }

        let machineScopedSessions: [KotoCodingSession]
        if let selectedMachineId {
            machineScopedSessions = sessions.filter { $0.machineId == selectedMachineId }
        } else {
            machineScopedSessions = sessions
        }

        let grouped = KotoSessionSidebarGrouper.sections(
            sessions: machineScopedSessions,
            projectsById: projectsById,
            machinesById: machinesById,
            searchQuery: searchQuery
        )

        let membersByGroup = Dictionary(grouping: grouped.flatMap(\.sessions), by: KotoIOSSessionGroup.init(session:))
        let sections: [KotoIOSSessionsSectionPresentation] = KotoIOSSessionGroup.allCases.compactMap { group in
            guard let members = membersByGroup[group] else { return nil }
            let rows = members.map { session -> KotoIOSSessionRowPresentation in
                let machine = machinesById[session.machineId]
                let online = isHubConnected && (machine?.status == .online)
                let panicLocked = isGlobalPanicActive
                    || machinePanicsById[session.machineId]?.active == true
                    || machine?.panicLocked == true
                let projectName = projectsById[session.projectId]?.name ?? session.projectId
                let machineName = machine?.name ?? session.machineId
                let detail = sessionDetailsById[session.sessionId]

                let summary = includeLiveSummaries ? extractLiveSummary(session: session, detail: detail) : nil
                let diffStats = extractDiffStats(
                    liveSummary: diffSummariesBySessionId[session.sessionId],
                    liveEvent: detail?.latestDiff,
                    indexedSummary: remoteIndexedDiffSummariesBySessionId[session.sessionId]
                )

                return KotoIOSSessionRowPresentation(
                    session: session,
                    projectName: projectName,
                    machineName: machineName,
                    isTargetMachineOnline: online,
                    isTargetMachinePanicLocked: panicLocked,
                    isWritable: online,
                    liveSummary: summary,
                    diffStats: diffStats,
                    sourceMindSessionId: session.origin == .mind ? session.sourceMindSessionId : nil
                )
            }
            return KotoIOSSessionsSectionPresentation(group: group, rows: rows)
        }

        let filteredCount = sections.reduce(0) { $0 + $1.rows.count }

        return KotoIOSSessionsListPresentation(
            machineFilters: filters,
            sections: sections,
            totalSessionCount: sessions.count,
            filteredSessionCount: filteredCount
        )
    }

    public static func extractLiveSummary(
        session: KotoCodingSession,
        detail: SessionDetailState?
    ) -> String? {
        if let draft = detail?.activeDraft {
            if let text = compactSingleLine(draft.text) {
                return text
            }
            if let runningTool = draft.toolCalls.last {
                return "正在执行：\(runningTool.title)"
            }
            if let thinking = compactSingleLine(draft.thinking) {
                return "思考：\(thinking)"
            }
        }

        if let pendingReq = detail?.pendingRuntimeRequests.first(where: { $0.status == .pending }) {
            return "待审批：\(pendingReq.title)"
        }

        if let transcript = detail?.transcript {
            for entry in transcript.reversed() {
                switch entry.kind {
                case .assistantMessage(let text):
                    if let compact = compactSingleLine(text) {
                        return compact
                    }
                case .toolCall(let summary):
                    return "工具：\(summary.title)"
                case .userMessage(let text, _, _, _, _):
                    if let compact = compactSingleLine(text) {
                        return compact
                    }
                case .turnStatus(_, _, let errorMessage):
                    if let compact = compactSingleLine(errorMessage ?? "") {
                        return compact
                    }
                default:
                    continue
                }
            }
        }

        if session.pendingRuntimeRequestCount > 0 {
            return "等待审批（\(session.pendingRuntimeRequestCount) 项）"
        }
        if session.status == .running {
            return "智能体正在执行当前回合…"
        }
        if session.status == .interrupted {
            return "回合已中断"
        }
        if session.status == .failed {
            return "最近回合执行失败"
        }
        return nil
    }

    public static func extractDiffStats(
        liveSummary: KotoSessionDiffSummaryResult?,
        liveEvent: KotoSessionDiffUpdatedPayload?,
        indexedSummary: KotoHubSessionDiffSummaryRecord?
    ) -> KotoIOSSessionDiffStats? {
        if let liveSummary, liveSummary.isGitRepository,
           (!liveSummary.files.isEmpty || liveSummary.totalAdditions > 0 || liveSummary.totalDeletions > 0) {
            return KotoIOSSessionDiffStats(
                additions: liveSummary.totalAdditions,
                deletions: liveSummary.totalDeletions,
                fileCount: liveSummary.files.count,
                diffHash: liveSummary.diffHash
            )
        }
        if let liveEvent,
           (!liveEvent.files.isEmpty || liveEvent.totalAdditions > 0 || liveEvent.totalDeletions > 0) {
            return KotoIOSSessionDiffStats(
                additions: liveEvent.totalAdditions,
                deletions: liveEvent.totalDeletions,
                fileCount: liveEvent.files.count,
                diffHash: liveEvent.diffHash
            )
        }
        if let indexedSummary,
           (!indexedSummary.files.isEmpty || indexedSummary.totalAdditions > 0 || indexedSummary.totalDeletions > 0) {
            return KotoIOSSessionDiffStats(
                additions: indexedSummary.totalAdditions,
                deletions: indexedSummary.totalDeletions,
                fileCount: indexedSummary.files.count,
                diffHash: indexedSummary.diffHash
            )
        }
        return nil
    }

    private static func compactSingleLine(_ raw: String, limit: Int = 110) -> String? {
        let collapsed = raw
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !collapsed.isEmpty else { return nil }
        if collapsed.count <= limit {
            return collapsed
        }
        return String(collapsed.prefix(limit)) + "…"
    }
}

// MARK: - iOS Smart Coding Composer Action Button (Interrupt vs Steer/Queue Send) (#57)

public enum KotoIOSCodingSendMode: Sendable, Equatable {
    case normal
    case steer
    case queue
}

/// Deterministic state machine for the smart Send / Interrupt circular button in `KotoIOSCodingSessionDetailView`.
/// - When running AND input is empty (no text, no attachments) -> red square Interrupt button `■`.
/// - The instant the user enters text (or stages an attachment) -> Send button `↑` (`steer` or `queue` fallback).
/// - When offline / read-only -> disabled cleanly without losing draft text.
public enum KotoIOSCodingComposerActionButtonState: Sendable, Equatable {
    case interrupt(isEnabled: Bool)
    case send(mode: KotoIOSCodingSendMode, isEnabled: Bool)

    public static func evaluate(
        isRunningTurn: Bool,
        draftText: String,
        pendingAttachmentCount: Int,
        isWritable: Bool,
        isSubmitting: Bool,
        isUploadingAttachments: Bool,
        supportsSteerTurn: Bool
    ) -> KotoIOSCodingComposerActionButtonState {
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasPayload = !trimmed.isEmpty || pendingAttachmentCount > 0

        if isRunningTurn && !hasPayload {
            return .interrupt(isEnabled: isWritable && !isSubmitting)
        }

        let mode: KotoIOSCodingSendMode
        if isRunningTurn {
            mode = supportsSteerTurn ? .steer : .queue
        } else {
            mode = .normal
        }

        let canSend = isWritable && !isSubmitting && !isUploadingAttachments && hasPayload
        return .send(mode: mode, isEnabled: canSend)
    }

    public var accessibilityLabel: String {
        switch self {
        case .interrupt:
            return "中断当前执行回合"
        case .send(let mode, _):
            switch mode {
            case .normal: return "发送指令"
            case .steer: return "实时注入当前回合"
            case .queue: return "排队为下一轮发送"
            }
        }
    }
}

// MARK: - iOS Global Approval Stack Presentation (#57)

public struct KotoIOSRuntimeRequestItem: Sendable, Equatable, Identifiable {
    public let request: KotoRuntimeRequest
    public let sessionTitle: String
    public let projectName: String
    public let machineId: String?
    public let machineName: String
    public let harnessId: KotoHarnessId?
    public let isTargetMachineOnline: Bool
    public let isActionable: Bool

    public var id: String { request.requestId }

    public init(
        request: KotoRuntimeRequest,
        sessionTitle: String,
        projectName: String,
        machineId: String?,
        machineName: String,
        harnessId: KotoHarnessId?,
        isTargetMachineOnline: Bool,
        isActionable: Bool
    ) {
        self.request = request
        self.sessionTitle = sessionTitle
        self.projectName = projectName
        self.machineId = machineId
        self.machineName = machineName
        self.harnessId = harnessId
        self.isTargetMachineOnline = isTargetMachineOnline
        self.isActionable = isActionable
    }
}

public struct KotoIOSApprovalStackPresentation: Sendable, Equatable {
    public let proposals: [KotoDispatchProposal]
    public let runtimeRequests: [KotoIOSRuntimeRequestItem]
    public let unloadedRuntimeRequestSessions: [KotoCodingSession]
    public let totalCount: Int

    public init(
        proposals: [KotoDispatchProposal],
        runtimeRequests: [KotoIOSRuntimeRequestItem],
        unloadedRuntimeRequestSessions: [KotoCodingSession],
        totalCount: Int
    ) {
        self.proposals = proposals
        self.runtimeRequests = runtimeRequests
        self.unloadedRuntimeRequestSessions = unloadedRuntimeRequestSessions
        self.totalCount = totalCount
    }

    public static func build(
        pendingDispatchProposals: [KotoDispatchProposal],
        pendingRuntimeRequests: [KotoRuntimeRequest],
        sessionsById: [String: KotoCodingSession],
        projectsById: [String: KotoProject],
        machinesById: [String: KotoMachineState],
        isHubConnected: Bool,
        totalPendingApprovalCount: Int
    ) -> KotoIOSApprovalStackPresentation {
        let sortedProposals = pendingDispatchProposals.sorted { lhs, rhs in
            if lhs.expiresAt != rhs.expiresAt { return lhs.expiresAt < rhs.expiresAt }
            if lhs.createdAt != rhs.createdAt { return lhs.createdAt < rhs.createdAt }
            return lhs.proposalId < rhs.proposalId
        }

        let sortedRequests = pendingRuntimeRequests
            .filter { $0.status == .pending }
            .sorted { lhs, rhs in
                if lhs.createdAt != rhs.createdAt { return lhs.createdAt < rhs.createdAt }
                return lhs.requestId < rhs.requestId
            }

        var loadedSessionIds = Set<String>()
        let requestItems: [KotoIOSRuntimeRequestItem] = sortedRequests.map { req in
            loadedSessionIds.insert(req.sessionId)
            let session = sessionsById[req.sessionId]
            let project = session.flatMap { projectsById[$0.projectId] }
            let machine = session.flatMap { machinesById[$0.machineId] }
            let online = isHubConnected && (machine?.status == .online)

            return KotoIOSRuntimeRequestItem(
                request: req,
                sessionTitle: session?.title ?? req.sessionId,
                projectName: project?.name ?? session?.projectId ?? "项目",
                machineId: session?.machineId,
                machineName: machine?.name ?? session?.machineId ?? "设备",
                harnessId: session?.harnessId,
                isTargetMachineOnline: online,
                isActionable: online
            )
        }

        let unloadedSessions = sessionsById.values
            .filter { $0.pendingRuntimeRequestCount > 0 && !loadedSessionIds.contains($0.sessionId) }
            .sorted { lhs, rhs in
                if lhs.lastActivityAt != rhs.lastActivityAt { return lhs.lastActivityAt > rhs.lastActivityAt }
                return lhs.sessionId < rhs.sessionId
            }

        return KotoIOSApprovalStackPresentation(
            proposals: sortedProposals,
            runtimeRequests: requestItems,
            unloadedRuntimeRequestSessions: unloadedSessions,
            totalCount: max(totalPendingApprovalCount, sortedProposals.count + requestItems.count)
        )
    }
}

// MARK: - iOS Read-Only Per-File Unified Diff Presentation (#57)

public struct KotoIOSDiffFileRow: Sendable, Equatable, Identifiable {
    public let path: String
    public let previousPath: String?
    public let status: KotoDiffFileStatus
    public let additions: Int
    public let deletions: Int
    public let isBinary: Bool
    public let fileDiffHash: String?

    public var id: String { path }

    public var statusBadge: String {
        switch status {
        case .added: return "A"
        case .modified: return "M"
        case .deleted: return "D"
        case .renamed: return "R"
        case .unknown(let raw): return String(raw.prefix(1)).uppercased()
        }
    }

    public var statusTint: Color {
        switch status {
        case .added: return KotoDesignTokens.Colors.statusOnline
        case .modified: return KotoDesignTokens.Colors.statusAttention
        case .deleted: return KotoDesignTokens.Colors.statusDanger
        case .renamed: return KotoDesignTokens.accentColor
        case .unknown: return KotoDesignTokens.Colors.textSecondary
        }
    }

    public init(
        path: String,
        previousPath: String? = nil,
        status: KotoDiffFileStatus,
        additions: Int,
        deletions: Int,
        isBinary: Bool = false,
        fileDiffHash: String? = nil
    ) {
        self.path = path
        self.previousPath = previousPath
        self.status = status
        self.additions = additions
        self.deletions = deletions
        self.isBinary = isBinary
        self.fileDiffHash = fileDiffHash
    }
}

public struct KotoIOSReadOnlyDiffPresentation: Sendable, Equatable {
    public let diffHash: String?
    public let branch: String?
    public let isGitRepository: Bool
    public let files: [KotoIOSDiffFileRow]
    public let totalAdditions: Int
    public let totalDeletions: Int
    public let isOfflineIndexOnly: Bool

    public var isEmpty: Bool {
        files.isEmpty
    }

    public init(
        diffHash: String?,
        branch: String?,
        isGitRepository: Bool,
        files: [KotoIOSDiffFileRow],
        totalAdditions: Int,
        totalDeletions: Int,
        isOfflineIndexOnly: Bool
    ) {
        self.diffHash = diffHash
        self.branch = branch
        self.isGitRepository = isGitRepository
        self.files = files
        self.totalAdditions = totalAdditions
        self.totalDeletions = totalDeletions
        self.isOfflineIndexOnly = isOfflineIndexOnly
    }

    public static func build(
        liveSummary: KotoSessionDiffSummaryResult?,
        liveEventDiff: KotoSessionDiffUpdatedPayload?,
        remoteIndexedSummary: KotoHubSessionDiffSummaryRecord?,
        isTargetMachineOnline: Bool
    ) -> KotoIOSReadOnlyDiffPresentation {
        if let liveSummary {
            let rows = liveSummary.files.map { file in
                KotoIOSDiffFileRow(
                    path: file.path,
                    previousPath: file.previousPath,
                    status: file.status,
                    additions: file.additions,
                    deletions: file.deletions,
                    isBinary: file.binary == true,
                    fileDiffHash: file.diffHash
                )
            }
            return KotoIOSReadOnlyDiffPresentation(
                diffHash: liveSummary.diffHash,
                branch: liveSummary.branch,
                isGitRepository: liveSummary.isGitRepository,
                files: rows,
                totalAdditions: liveSummary.totalAdditions,
                totalDeletions: liveSummary.totalDeletions,
                isOfflineIndexOnly: !isTargetMachineOnline
            )
        }

        if let liveEventDiff {
            let rows = liveEventDiff.files.map { file in
                KotoIOSDiffFileRow(
                    path: file.path,
                    previousPath: file.previousPath,
                    status: file.status,
                    additions: file.additions,
                    deletions: file.deletions
                )
            }
            return KotoIOSReadOnlyDiffPresentation(
                diffHash: liveEventDiff.diffHash,
                branch: nil,
                isGitRepository: true,
                files: rows,
                totalAdditions: liveEventDiff.totalAdditions,
                totalDeletions: liveEventDiff.totalDeletions,
                isOfflineIndexOnly: !isTargetMachineOnline
            )
        }

        if let remoteIndexedSummary {
            let rows = remoteIndexedSummary.files.map { file in
                KotoIOSDiffFileRow(
                    path: file.path,
                    previousPath: file.previousPath,
                    status: file.status,
                    additions: file.additions,
                    deletions: file.deletions
                )
            }
            return KotoIOSReadOnlyDiffPresentation(
                diffHash: remoteIndexedSummary.diffHash,
                branch: remoteIndexedSummary.branch,
                isGitRepository: true,
                files: rows,
                totalAdditions: remoteIndexedSummary.totalAdditions,
                totalDeletions: remoteIndexedSummary.totalDeletions,
                isOfflineIndexOnly: !isTargetMachineOnline
            )
        }

        return KotoIOSReadOnlyDiffPresentation(
            diffHash: nil,
            branch: nil,
            isGitRepository: true,
            files: [],
            totalAdditions: 0,
            totalDeletions: 0,
            isOfflineIndexOnly: !isTargetMachineOnline
        )
    }
}
