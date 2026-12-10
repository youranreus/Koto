import Foundation
import KotoCore
import KotoProtocol

// MARK: - Sidebar Grouping & Search Filtering

public enum KotoSessionSidebarGroup: String, Sendable, Equatable, CaseIterable, Identifiable {
    case needsAttention
    case inProgress
    case completed

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .needsAttention: return "需要关注"
        case .inProgress: return "进行中"
        case .completed: return "已完成"
        }
    }

    public var isCollapsibleByDefault: Bool {
        self == .completed
    }
}

public struct KotoSessionSidebarSection: Sendable, Equatable, Identifiable {
    public let group: KotoSessionSidebarGroup
    public let sessions: [KotoCodingSession]

    public var id: String { group.id }

    public init(group: KotoSessionSidebarGroup, sessions: [KotoCodingSession]) {
        self.group = group
        self.sessions = sessions
    }
}

/// Pure, deterministic grouper & filter for the flat Coding Session sidebar list.
public enum KotoSessionSidebarGrouper: Sendable {
    public static func group(for session: KotoCodingSession) -> KotoSessionSidebarGroup {
        if session.pendingRuntimeRequestCount > 0 {
            return .needsAttention
        }
        switch session.status {
        case .awaitingApproval, .failed, .interrupted:
            return .needsAttention
        case .archived:
            return .completed
        case .running, .idle, .unknown:
            return .inProgress
        }
    }

    public static func sections(
        sessions: [KotoCodingSession],
        projectsById: [String: KotoProject],
        searchQuery: String
    ) -> [KotoSessionSidebarSection] {
        let needle = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        let filtered = sessions.filter { session in
            guard !needle.isEmpty else { return true }
            if session.title.lowercased().contains(needle) {
                return true
            }
            if session.cwd.lowercased().contains(needle) {
                return true
            }
            if let project = projectsById[session.projectId],
               project.name.lowercased().contains(needle) || project.rootPath.lowercased().contains(needle) {
                return true
            }
            let harnessName = KotoHarnessDescriptor.descriptor(for: session.harnessId).displayName.lowercased()
            return harnessName.contains(needle)
        }

        let sorted = filtered.sorted { lhs, rhs in
            if lhs.lastActivityAt != rhs.lastActivityAt {
                return lhs.lastActivityAt > rhs.lastActivityAt
            }
            return lhs.sessionId < rhs.sessionId
        }

        var buckets: [KotoSessionSidebarGroup: [KotoCodingSession]] = [
            .needsAttention: [],
            .inProgress: [],
            .completed: [],
        ]
        for session in sorted {
            buckets[group(for: session), default: []].append(session)
        }

        return KotoSessionSidebarGroup.allCases.compactMap { group in
            let items = buckets[group] ?? []
            guard !items.isEmpty else { return nil }
            return KotoSessionSidebarSection(group: group, sessions: items)
        }
    }
}

// MARK: - Composer Offline / Read-Only Gating

public enum KotoComposerTarget: Sendable, Equatable {
    case existingSession(sessionId: String)
    case newSession(projectId: String?)

    public var draftKey: String {
        switch self {
        case .existingSession(let sessionId):
            return sessionId
        case .newSession(let projectId):
            if let projectId {
                return "__new_session__:\(projectId)"
            }
            return "__new_session__"
        }
    }
}

public struct KotoComposerGateState: Sendable, Equatable {
    public let canSend: Bool
    public let isReadOnly: Bool
    public let offlineNotice: String?
    public let placeholder: String

    public init(
        canSend: Bool,
        isReadOnly: Bool,
        offlineNotice: String?,
        placeholder: String
    ) {
        self.canSend = canSend
        self.isReadOnly = isReadOnly
        self.offlineNotice = offlineNotice
        self.placeholder = placeholder
    }

    public static func evaluate(
        connectionState: ConnectionRouterState,
        draftText: String,
        target: KotoComposerTarget,
        isSubmitting: Bool = false
    ) -> KotoComposerGateState {
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)

        let isReadOnly = !connectionState.isConnected
        let offlineNotice: String?
        switch connectionState {
        case .connected:
            offlineNotice = nil
        case .connecting:
            offlineNotice = "正在连接本机 koto-machine，草稿已保留…"
        case .reconnecting:
            offlineNotice = "本机 koto-machine 已离线，正在自动重连（只读浏览缓存，草稿已保留）"
        case .disconnected:
            offlineNotice = "本机 koto-machine 未运行，当前为只读缓存浏览（草稿已保留）"
        case .incompatible(let err):
            offlineNotice = "协议版本不兼容：\(err.message)"
        }

        let placeholder: String
        switch target {
        case .existingSession:
            placeholder = isReadOnly ? "本机 Machine 离线，输入内容将作为草稿保留…" : "继续输入指令…"
        case .newSession(let projectId):
            if projectId == nil {
                placeholder = "请先登记并选择本机 Project…"
            } else {
                placeholder = isReadOnly ? "本机 Machine 离线，首轮草稿将保留…" : "输入首条指令以开启 Coding Session…"
            }
        }

        let hasValidTarget: Bool
        switch target {
        case .existingSession:
            hasValidTarget = true
        case .newSession(let projectId):
            hasValidTarget = projectId != nil
        }

        let canSend = !isReadOnly && !isSubmitting && hasValidTarget && !trimmed.isEmpty

        return KotoComposerGateState(
            canSend: canSend,
            isReadOnly: isReadOnly,
            offlineNotice: offlineNotice,
            placeholder: placeholder
        )
    }
}

// MARK: - Session Timeline Presentation Assembly

public struct KotoActiveStreamPresentation: Sendable, Equatable {
    public let turnId: String
    public let thinking: String
    public let toolCalls: [KotoToolCallSummary]
    public let markdown: String
    public let isRunning: Bool

    public var hasContent: Bool {
        !thinking.isEmpty || !toolCalls.isEmpty || !markdown.isEmpty || isRunning
    }
}

public enum KotoTimelineItem: Sendable, Equatable, Identifiable {
    case entry(TranscriptEntry)
    case toolCallGroup(id: String, toolCalls: [KotoToolCallSummary])

    public var id: String {
        switch self {
        case .entry(let entry):
            return entry.id
        case .toolCallGroup(let id, _):
            return id
        }
    }
}

public struct KotoTimelinePresentation: Sendable, Equatable {
    public let entries: [TranscriptEntry]
    public let items: [KotoTimelineItem]
    public let activeStream: KotoActiveStreamPresentation?
    public let pendingRuntimeRequests: [KotoRuntimeRequest]

    public static func build(
        from detail: SessionDetailState?,
        session: KotoCodingSession?
    ) -> KotoTimelinePresentation {
        guard let detail else {
            return KotoTimelinePresentation(entries: [], items: [], activeStream: nil, pendingRuntimeRequests: [])
        }

        let isTurnRunning = detail.activeTurn != nil || session?.status == .running
        let activeStream: KotoActiveStreamPresentation?

        if let draft = detail.activeDraft {
            // Avoid duplicating tool calls that are already committed in the authoritative transcript
            let committedToolCallIds = Set(detail.transcript.compactMap { entry -> String? in
                if case .toolCall(let summary) = entry.kind {
                    return summary.toolCallId
                }
                return nil
            })
            let liveOnlyToolCalls = draft.toolCalls.filter { !committedToolCallIds.contains($0.toolCallId) }
            let stream = KotoActiveStreamPresentation(
                turnId: draft.turnId,
                thinking: draft.thinking,
                toolCalls: liveOnlyToolCalls,
                markdown: draft.text,
                isRunning: isTurnRunning
            )
            activeStream = stream.hasContent ? stream : nil
        } else if isTurnRunning, let turnId = detail.activeTurn?.turnId ?? session?.activeTurnId {
            activeStream = KotoActiveStreamPresentation(
                turnId: turnId,
                thinking: "",
                toolCalls: [],
                markdown: "",
                isRunning: true
            )
        } else {
            activeStream = nil
        }

        let groupedItems = Self.groupTimelineItems(from: detail.transcript)

        return KotoTimelinePresentation(
            entries: detail.transcript,
            items: groupedItems,
            activeStream: activeStream,
            pendingRuntimeRequests: detail.pendingRuntimeRequests
        )
    }

    private static func groupTimelineItems(from transcript: [TranscriptEntry]) -> [KotoTimelineItem] {
        var result: [KotoTimelineItem] = []
        var pendingTools: [(entry: TranscriptEntry, summary: KotoToolCallSummary)] = []

        func flushPendingTools() {
            guard !pendingTools.isEmpty else { return }
            if pendingTools.count == 1 {
                result.append(.entry(pendingTools[0].entry))
            } else {
                let groupId = "tool-group-\(pendingTools[0].entry.id)"
                result.append(.toolCallGroup(id: groupId, toolCalls: pendingTools.map(\.summary)))
            }
            pendingTools.removeAll(keepingCapacity: true)
        }

        for entry in transcript {
            switch entry.kind {
            case .toolCall(let summary):
                pendingTools.append((entry: entry, summary: summary))
            case .runtimeRequest, .strategyUpdated, .harnessLifecycle:
                // Non-rendered metadata events should not split consecutive tool calls.
                continue
            case .userMessage, .assistantMessage, .thinking, .turnStatus:
                flushPendingTools()
                result.append(.entry(entry))
            }
        }
        flushPendingTools()

        return result
    }
}

// MARK: - Concise Relative Time Formatting

public enum KotoRelativeTimeFormatter: Sendable {
    public static func format(isoTimestamp: String, now: Date = Date()) -> String {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]

        guard let date = fractional.date(from: isoTimestamp) ?? standard.date(from: isoTimestamp) else {
            return ""
        }

        let delta = max(0, now.timeIntervalSince(date))
        if delta < 60 {
            return "刚刚"
        }
        let minutes = Int(delta / 60)
        if minutes < 60 {
            return "\(minutes)分钟前"
        }
        let hours = Int(delta / 3600)
        if hours < 24 {
            return "\(hours)小时前"
        }
        let days = Int(delta / 86_400)
        if days == 1 {
            return "昨天"
        }
        if days < 7 {
            return "\(days)天前"
        }

        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "MM-dd"
        return formatter.string(from: date)
    }
}
