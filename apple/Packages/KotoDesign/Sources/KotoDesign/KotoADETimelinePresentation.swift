import Foundation
import KotoCore
import KotoProtocol

// MARK: - ADE Duration & Relative Timestamp Formatters

/// Formats work durations following the Grok Build ADE narrow-unit rounding rules (`ceil` to seconds, min 1s).
public enum KotoADEDurationFormatter: Sendable {
    /// Returns nil when `durationMs` is nil or `<= 0`.
    public static func formatNarrow(durationMs: Double?) -> String? {
        guard let durationMs, durationMs > 0 else { return nil }
        let totalSeconds = max(1, Int(ceil(durationMs / 1000.0)))
        if totalSeconds < 60 {
            return "\(totalSeconds)秒"
        }
        if totalSeconds < 3600 {
            let minutes = totalSeconds / 60
            let seconds = totalSeconds % 60
            return seconds == 0 ? "\(minutes)分钟" : "\(minutes)分钟\(seconds)秒"
        }
        let hours = totalSeconds / 3600
        let minutes = (totalSeconds % 3600) / 60
        return minutes == 0 ? "\(hours)小时" : "\(hours)小时\(minutes)分钟"
    }

    public static func formatWorkHeaderDetails(durationMs: Double?) -> String? {
        guard let formatted = formatNarrow(durationMs: durationMs) else { return nil }
        return "用时 \(formatted)"
    }

    public static func formatTooltipSubtitle(durationMs: Double?) -> String? {
        guard let formatted = formatNarrow(durationMs: durationMs) else { return nil }
        return "已工作 \(formatted)"
    }
}

/// Formats relative timestamps and absolute hover tooltips matching Grok Build ADE buckets
/// (`<60s 刚刚`, `<1h 分钟前`, `<24h 小时前`, `<30d 天前` without a week bucket, `<365d 个月前`, `>=365d 年前`).
public enum KotoADETimestampFormatter: Sendable {
    public static func parseISO8601(_ raw: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: raw) {
            return date
        }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: raw)
    }

    public static func formatRelative(date: Date, now: Date = Date()) -> String {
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
        if days < 30 {
            return "\(days)天前"
        }
        if days < 365 {
            let months = max(1, days / 30)
            return "\(months)个月前"
        }
        let years = max(1, days / 365)
        return "\(years)年前"
    }

    public static func formatAbsolute(date: Date, locale: Locale = Locale(identifier: "zh_CN")) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateFormat = "yyyy年M月d日 ah:mm"
        return formatter.string(from: date)
    }
}

// MARK: - Tool Categorization & Multi-Slot StepGroup Aggregation

/// Normalized ADE tool category mapped from `KotoToolCallSummary.kind` / `title` / `rawInput`.
public enum KotoADEToolCategory: String, Sendable, Equatable {
    case edit
    case delete
    case directory
    case read
    case search
    case fetch
    case lint
    case mcp
    case browser
    case image
    case command
    case agent
    case breaking
    case other

    /// Breaking tools (subagent/task, plan, ask question, auth, computer use) split StepGroups.
    public var breaksStepGroup: Bool {
        switch self {
        case .agent, .breaking:
            return true
        default:
            return false
        }
    }

    public static func classify(_ toolCall: KotoToolCallSummary) -> KotoADEToolCategory {
        let rawKind = (toolCall.kind ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let rawTitle = toolCall.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let combined = rawKind.isEmpty ? rawTitle : rawKind

        // Breaking tools first
        if matchesAny(combined, tokens: ["task", "subagent", "delegate", "agent_call"]) {
            return .agent
        }
        if matchesAny(combined, tokens: ["create_plan", "plan", "ask_question", "ask_user", "question", "mcp_auth", "computer_use", "connect_scm"]) {
            return .breaking
        }

        // Browser MCP tools
        if matchesAny(combined, tokens: ["browser", "playwright", "preview_"]) || rawTitle.contains("browser_") {
            return .browser
        }

        // Edits & Deletes
        if matchesAny(combined, tokens: ["delete", "remove_file", "unlink"]) {
            return .delete
        }
        if matchesAny(combined, tokens: ["edit", "write", "patch", "replace", "insert", "apply_patch", "multiedit", "create_file", "move", "copy"]) {
            return .edit
        }

        // Directory listing
        if combined == "ls" || combined == "list" || matchesAny(combined, tokens: ["list_dir", "readdir", "directory"]) {
            return .directory
        }

        // File reads
        if combined == "read" || matchesAny(combined, tokens: ["read_file", "readfile", "view_file", "cat"]) {
            return .read
        }

        // Search
        if matchesAny(combined, tokens: ["search", "grep", "glob", "find", "ripgrep", "semsearch", "web_search", "websearch"]) {
            return .search
        }

        // Fetch
        if matchesAny(combined, tokens: ["fetch", "webfetch", "web_fetch", "http_get", "curl"]) {
            return .fetch
        }

        // Lint / diagnostics
        if matchesAny(combined, tokens: ["lint", "diagnostic", "typecheck"]) {
            return .lint
        }

        // Image generation
        if matchesAny(combined, tokens: ["generate_image", "image_gen", "image"]) {
            return .image
        }

        // Shell / Terminal commands
        if matchesAny(combined, tokens: ["command", "shell", "bash", "exec", "terminal", "run", "powershell"]) {
            return .command
        }

        // MCP
        if matchesAny(combined, tokens: ["mcp"]) {
            return .mcp
        }

        // Fallback heuristic on title when kind is missing or generic
        if !rawKind.isEmpty, rawKind != rawTitle {
            if matchesAny(rawTitle, tokens: ["read ", "读取"]) { return .read }
            if matchesAny(rawTitle, tokens: ["edit ", "write ", "编辑", "写入"]) { return .edit }
            if matchesAny(rawTitle, tokens: ["search", "grep", "glob", "搜索"]) { return .search }
            if matchesAny(rawTitle, tokens: ["fetch", "获取"]) { return .fetch }
            if matchesAny(rawTitle, tokens: ["bash", "shell", "run ", "运行"]) { return .command }
        }

        return .other
    }

    public static func extractPath(from toolCall: KotoToolCallSummary) -> String? {
        if case .object(let dict) = toolCall.rawInput {
            let candidateKeys = ["path", "file_path", "filePath", "target_file", "filename", "file", "dir", "directory"]
            for key in candidateKeys {
                if case .string(let value) = dict[key] {
                    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        return trimmed
                    }
                }
            }
        }
        return nil
    }

    public static func basename(of path: String) -> String {
        let trimmed = path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !trimmed.isEmpty else { return path }
        return (trimmed as NSString).lastPathComponent
    }

    private static func matchesAny(_ value: String, tokens: [String]) -> Bool {
        for token in tokens {
            if value == token || value.contains(token) {
                return true
            }
        }
        return false
    }
}

/// Single step item inside a `StepGroup` or unwrapped work list.
public enum KotoADEStepItem: Sendable, Equatable, Identifiable {
    case thinking(id: String, text: String, isStreaming: Bool)
    case toolCall(id: String, summary: KotoToolCallSummary)

    public var id: String {
        switch self {
        case .thinking(let id, _, _):
            return id
        case .toolCall(let id, _):
            return id
        }
    }

    public var isRunning: Bool {
        switch self {
        case .thinking(_, _, let isStreaming):
            return isStreaming
        case .toolCall(_, let summary):
            return summary.status == .inProgress || summary.status == .pending
        }
    }
}

/// Aggregated header copy (dominant action + comma-separated details) for a `StepGroup`.
public struct KotoADEStepGroupHeader: Sendable, Equatable {
    public let action: String
    public let details: String
    public let isRunning: Bool
    public let hasError: Bool
    public let hasCancelled: Bool

    public var combinedText: String {
        details.isEmpty ? action : "\(action) \(details)"
    }
}

/// Pure aggregator computing exact Grok Build ADE multi-slot counts and dedupe rules.
public enum KotoADEStepGroupAggregator: Sendable {
    public static func summarize(steps: [KotoADEStepItem], isStreaming: Bool = false) -> KotoADEStepGroupHeader {
        let running = isStreaming || steps.contains(where: \.isRunning)
        let toolCalls = steps.compactMap { item -> KotoToolCallSummary? in
            if case .toolCall(_, let summary) = item { return summary }
            return nil
        }

        let hasError = toolCalls.contains(where: { $0.status == .failed })
        let hasCancelled = toolCalls.contains(where: { $0.status == .cancelled })

        // Pure thinking group
        if toolCalls.isEmpty {
            let preview = steps.compactMap { item -> String? in
                if case .thinking(_, let text, _) = item {
                    let firstLine = text.components(separatedBy: .newlines)
                        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .first { !$0.isEmpty }
                    return firstLine
                }
                return nil
            }.first ?? ""
            return KotoADEStepGroupHeader(
                action: running ? "正在思考" : "已思考",
                details: preview,
                isRunning: running,
                hasError: false,
                hasCancelled: false
            )
        }

        // Slot accumulators: edits/deletes deduped by path Set; reads/dirs/etc accumulated without dedupe
        var editPaths: Set<String> = []
        var deletePaths: Set<String> = []
        var directories: [String] = []
        var files: [String] = []
        var searchCount = 0
        var fetchCount = 0
        var hasLint = false
        var mcpOrOtherCount = 0
        var browserCount = 0
        var imageCount = 0
        var commandTitles: [String] = []
        var agentCount = 0

        for tc in toolCalls {
            let category = KotoADEToolCategory.classify(tc)
            let path = KotoADEToolCategory.extractPath(from: tc)
            switch category {
            case .edit:
                // Exclude failed settled edits from edit file count (matches Grok Build ORe)
                if tc.status != .failed {
                    editPaths.insert(path ?? tc.toolCallId)
                }
            case .delete:
                if tc.status != .failed {
                    deletePaths.insert(path ?? tc.toolCallId)
                }
            case .directory:
                directories.append(path.map(KotoADEToolCategory.basename) ?? tc.title)
            case .read:
                files.append(path.map(KotoADEToolCategory.basename) ?? tc.title)
            case .search:
                searchCount += 1
            case .fetch:
                fetchCount += 1
            case .lint:
                hasLint = true
            case .mcp, .other, .breaking:
                mcpOrOtherCount += 1
            case .browser:
                browserCount += 1
            case .image:
                imageCount += 1
            case .command:
                if tc.status != .cancelled {
                    commandTitles.append(tc.title)
                }
            case .agent:
                agentCount += 1
            }
        }

        // Pure browser actions
        if browserCount > 0
            && editPaths.isEmpty && deletePaths.isEmpty && directories.isEmpty && files.isEmpty
            && searchCount == 0 && fetchCount == 0 && !hasLint && mcpOrOtherCount == 0
            && imageCount == 0 && commandTitles.isEmpty && agentCount == 0 {
            return KotoADEStepGroupHeader(
                action: running ? "正在运行" : "已运行",
                details: "\(browserCount) 次浏览器操作",
                isRunning: running,
                hasError: hasError,
                hasCancelled: hasCancelled
            )
        }

        // Pure command group
        if !commandTitles.isEmpty
            && editPaths.isEmpty && deletePaths.isEmpty && directories.isEmpty && files.isEmpty
            && searchCount == 0 && fetchCount == 0 && !hasLint && mcpOrOtherCount == 0
            && browserCount == 0 && imageCount == 0 && agentCount == 0 {
            let details: String
            if commandTitles.count == 1, !commandTitles[0].isEmpty {
                details = commandTitles[0]
            } else {
                details = "\(commandTitles.count) 个命令"
            }
            return KotoADEStepGroupHeader(
                action: running ? "正在运行" : "已运行",
                details: details,
                isRunning: running,
                hasError: hasError,
                hasCancelled: hasCancelled
            )
        }

        // Pure image generation group
        if imageCount > 0
            && editPaths.isEmpty && deletePaths.isEmpty && directories.isEmpty && files.isEmpty
            && searchCount == 0 && fetchCount == 0 && !hasLint && mcpOrOtherCount == 0
            && browserCount == 0 && commandTitles.isEmpty && agentCount == 0 {
            return KotoADEStepGroupHeader(
                action: running ? "正在生成" : "已生成",
                details: "\(imageCount) 张图片",
                isRunning: running,
                hasError: hasError,
                hasCancelled: hasCancelled
            )
        }

        // Build exploration clauses in strict Grok Build slot order:
        // directories -> files -> searches -> fetches -> lints -> mcp/other -> browser -> images -> commands -> agents
        var explorationParts: [String] = []
        if !directories.isEmpty {
            if directories.count == 1 && explorationParts.isEmpty && editPaths.isEmpty && deletePaths.isEmpty {
                explorationParts.append(directories[0])
            } else {
                explorationParts.append("\(directories.count) 个目录")
            }
        }
        if !files.isEmpty {
            if files.count == 1 && explorationParts.isEmpty && editPaths.isEmpty && deletePaths.isEmpty {
                explorationParts.append(files[0])
            } else {
                explorationParts.append("\(files.count) 个文件")
            }
        }
        if searchCount > 0 {
            explorationParts.append("\(searchCount) 次搜索")
        }
        if fetchCount > 0 {
            explorationParts.append("\(fetchCount) 次获取")
        }
        if hasLint {
            explorationParts.append("lint 结果")
        }
        if mcpOrOtherCount > 0 {
            explorationParts.append("\(mcpOrOtherCount) 个工具")
        }
        if browserCount > 0 {
            explorationParts.append("\(browserCount) 次浏览器操作")
        }
        if imageCount > 0 {
            explorationParts.append("\(imageCount) 张图片")
        }
        if !commandTitles.isEmpty {
            explorationParts.append("运行了 \(commandTitles.count) 个命令")
        }
        if agentCount > 0 {
            explorationParts.append("\(agentCount) 个智能体")
        }

        // Determine dominant verb and combine parts with half-width ", "
        if !editPaths.isEmpty {
            let action = running ? "正在编辑" : "已编辑"
            var parts: [String] = []
            if editPaths.count == 1, let onlyPath = editPaths.first, !onlyPath.isEmpty {
                let base = KotoADEToolCategory.basename(of: onlyPath)
                parts.append(base == onlyPath && onlyPath.hasPrefix("tc-") ? "1 个文件" : base)
            } else {
                parts.append("\(editPaths.count) 个文件")
            }
            if !deletePaths.isEmpty {
                parts.append("删除了 \(deletePaths.count) 个文件")
            }
            if !explorationParts.isEmpty {
                var prefixed = explorationParts
                prefixed[0] = "已探索 \(prefixed[0])"
                parts.append(contentsOf: prefixed)
            }
            return KotoADEStepGroupHeader(
                action: action,
                details: parts.joined(separator: ", "),
                isRunning: running,
                hasError: hasError,
                hasCancelled: hasCancelled
            )
        }

        if !deletePaths.isEmpty {
            let action = running ? "正在删除" : "已删除"
            var parts: [String] = ["\(deletePaths.count) 个文件"]
            if !explorationParts.isEmpty {
                var prefixed = explorationParts
                prefixed[0] = "已探索 \(prefixed[0])"
                parts.append(contentsOf: prefixed)
            }
            return KotoADEStepGroupHeader(
                action: action,
                details: parts.joined(separator: ", "),
                isRunning: running,
                hasError: hasError,
                hasCancelled: hasCancelled
            )
        }

        let action = running ? "正在探索" : "已探索"
        let details = explorationParts.isEmpty ? "\(toolCalls.count) 个工具" : explorationParts.joined(separator: ", ")
        return KotoADEStepGroupHeader(
            action: action,
            details: details,
            isRunning: running,
            hasError: hasError,
            hasCancelled: hasCancelled
        )
    }
}

// MARK: - Two-Tier ADE Turn Projection (WorkGroup -> StepGroup / Standalone)

public enum KotoSessionPlanPresentation: Sendable {
    public static func isProseOnly(_ payload: KotoSessionPlanUpdatedPayload) -> Bool {
        payload.steps.isEmpty
            && !(payload.explanation?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    public static func timelineTitle(for payload: KotoSessionPlanUpdatedPayload) -> String {
        if isProseOnly(payload) {
            return "计划"
        }
        if payload.steps.isEmpty {
            return "清空任务进度"
        }
        let completed = payload.steps.filter { $0.status == .completed }.count
        return "更新任务进度 · \(completed)/\(payload.steps.count)"
    }

    public static func timelineDetail(for payload: KotoSessionPlanUpdatedPayload) -> String {
        if isProseOnly(payload) {
            return payload.explanation ?? ""
        }
        let stepLines = payload.steps.map { step -> String in
            let label: String
            switch step.status {
            case .pending: label = "待处理"
            case .inProgress: label = "进行中"
            case .completed: label = "已完成"
            case .unknown: label = "状态未知"
            }
            return "\(label) · \(step.step)"
        }
        let body = ([payload.explanation ?? ""] + stepLines).filter { !$0.isEmpty }.joined(separator: "\n")
        return body.isEmpty ? "任务清单已清空" : body
    }
}

public enum KotoADEWorkItem: Sendable, Equatable, Identifiable {
    case stepGroup(id: String, steps: [KotoADEStepItem], isStreaming: Bool)
    case singleStep(KotoADEStepItem)
    case standaloneTool(id: String, summary: KotoToolCallSummary)
    case planUpdate(id: String, payload: KotoSessionPlanUpdatedPayload)
    case contextCompaction(id: String, payload: KotoSessionContextCompactionPayload)
    case requestHistory(KotoRuntimeRequest)
    case intermediateMarkdown(id: String, text: String)

    public var id: String {
        switch self {
        case .stepGroup(let id, _, _):
            return id
        case .singleStep(let step):
            return step.id
        case .standaloneTool(let id, _):
            return id
        case .planUpdate(let id, _):
            return id
        case .contextCompaction(let id, _):
            return id
        case .requestHistory(let request):
            return "req:\(request.requestId)"
        case .intermediateMarkdown(let id, _):
            return id
        }
    }
}

public struct KotoADEWorkGroup: Sendable, Equatable, Identifiable {
    public let id: String
    public let items: [KotoADEWorkItem]
    public let durationMs: Double?

    public var headerAction: String { "已工作" }
    public var headerDetails: String {
        KotoADEDurationFormatter.formatWorkHeaderDetails(durationMs: durationMs) ?? ""
    }
}

public struct KotoADEAssistantTurn: Sendable, Equatable, Identifiable {
    public let id: String
    public let turnId: String?
    public let workGroup: KotoADEWorkGroup?
    public let unwrappedWorkItems: [KotoADEWorkItem]
    public var replyImages: [String: [ReplyImage]] = [:]
    public let markdownIDs: [String]
    public let markdownSegments: [String]
    public let completedAt: Date?
    public let workDurationMs: Double?
    public let isLatestCompletedTurn: Bool
    public let isRunning: Bool

    /// Raw Markdown payload for the Footer Copy button (excludes all tool calls & thinking).
    public var copyableMarkdown: String {
        markdownSegments
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n\n")
    }

    public var hasWorkContent: Bool {
        workGroup != nil || !unwrappedWorkItems.isEmpty
    }
}

/// Tail status inputs forwarded to the shared Web `CodingTurnView` (`computeTailStatus`).
public struct KotoCodingWorkingStateContext: Sendable, Equatable, Hashable {
    public let startingLabel: String?
    public let isStopping: Bool
    public let isReconnecting: Bool
    public let pendingApprovalTitle: String?
    public let pendingQuestionTitle: String?

    public static let idle = KotoCodingWorkingStateContext(
        startingLabel: nil,
        isStopping: false,
        isReconnecting: false,
        pendingApprovalTitle: nil,
        pendingQuestionTitle: nil
    )

    public init(
        startingLabel: String?,
        isStopping: Bool,
        isReconnecting: Bool,
        pendingApprovalTitle: String?,
        pendingQuestionTitle: String?
    ) {
        self.startingLabel = startingLabel
        self.isStopping = isStopping
        self.isReconnecting = isReconnecting
        self.pendingApprovalTitle = pendingApprovalTitle
        self.pendingQuestionTitle = pendingQuestionTitle
    }

    public static func resolve(
        for turn: KotoADEAssistantTurn,
        in segments: [KotoADETimelineSegment],
        session: KotoCodingSession?,
        harnessDisplayName: String? = nil,
        isStopping: Bool,
        isHubConnected: Bool,
        isTargetMachineOnline: Bool,
        pendingRuntimeRequests: [KotoRuntimeRequest]
    ) -> KotoCodingWorkingStateContext {
        guard turn.isRunning else { return .idle }

        let hasEarlierContentInSameTurn: Bool
        if let turnId = turn.turnId {
            hasEarlierContentInSameTurn = segments.contains { segment in
                guard case .assistantTurn(let other) = segment,
                      other.id != turn.id,
                      other.turnId == turnId else {
                    return false
                }
                return other.hasWorkContent || !other.markdownSegments.isEmpty
            }
        } else {
            hasEarlierContentInSameTurn = false
        }

        let hasAnyContentInTurn = turn.hasWorkContent
            || !turn.markdownSegments.isEmpty
            || hasEarlierContentInSameTurn

        let startingLabel: String?
        if session?.harnessLoaded == false && !hasAnyContentInTurn {
            startingLabel = KotoHarnessDescriptor.formatStartingLabel(
                for: session?.harnessId,
                catalogDisplayName: harnessDisplayName
            )
        } else {
            startingLabel = nil
        }

        let activeRequests = pendingRuntimeRequests.filter { $0.status == .pending }
        let approvalTitle = activeRequests.first(where: { $0.kind == .permission })?.title
        let questionTitle = activeRequests.first(where: { $0.kind == .elicitation })?.title

        return KotoCodingWorkingStateContext(
            startingLabel: startingLabel,
            isStopping: isStopping,
            isReconnecting: !isHubConnected || !isTargetMachineOnline,
            pendingApprovalTitle: approvalTitle,
            pendingQuestionTitle: questionTitle
        )
    }
}

public enum KotoADETimelineSegment: Sendable, Equatable, Identifiable {
    case userMessage(TranscriptEntry)
    case assistantTurn(KotoADEAssistantTurn)
    case turnStatus(TranscriptEntry)
    case handoffReceived(TranscriptEntry)
    case subagent(KotoSubagentSummary)

    public var id: String {
        switch self {
        case .userMessage(let entry):
            return entry.id
        case .assistantTurn(let turn):
            return turn.id
        case .turnStatus(let entry):
            return entry.id
        case .subagent(let child): return "subagent-\(child.threadId)"
        case .handoffReceived(let entry):
            return entry.id
        }
    }
}

/// Projects flat `TranscriptEntry` + optional `KotoActiveStreamPresentation` into two-tier ADE segments.
public enum KotoADETimelineBuilder: Sendable {
    private struct PendingTurnBuffer {
        var id: String
        var turnId: String?
        var entries: [TranscriptEntry] = []
    }

    public static func build(
        entries: [TranscriptEntry],
        activeStream: KotoActiveStreamPresentation? = nil,
        turns: [KotoSessionTurn] = [],
        subagents: [KotoSubagentSummary] = []
    ) -> [KotoADETimelineSegment] {
        let turnMetadataById = Dictionary(uniqueKeysWithValues: turns.map { ($0.turnId, $0) })

        var rawSegments: [KotoADETimelineSegment] = []
        var currentBuffer: PendingTurnBuffer?
        // A steer can split one turn into several visible blocks. Keep the first
        // block stable across draft promotion and key later blocks by their entry.
        var seenTurns: Set<String> = []
        func blockID(turnId: String?, fallback: String) -> String {
            guard let turnId, seenTurns.insert(turnId).inserted else { return "ade-entry-\(fallback)" }
            return "ade-turn-\(turnId)"
        }

        func flushBuffer(isRunning: Bool) {
            guard let buffer = currentBuffer, !buffer.entries.isEmpty else {
                currentBuffer = nil
                return
            }
            let turn = materializeTurn(
                buffer: buffer,
                activeStream: nil,
                isRunning: isRunning,
                turnMeta: buffer.turnId.flatMap { turnMetadataById[$0] }
            )
            rawSegments.append(.assistantTurn(turn))
            currentBuffer = nil
        }

        var pending = subagents.filter { $0.parentThreadId == nil }[...]
        func insertChild(_ child: KotoSubagentSummary) {
            flushBuffer(isRunning: false)
            rawSegments.append(.subagent(child))
        }
        for entry in entries {
            let position = (entry.afterSeq ?? entry.seq ?? Int.max, entry.firstChunk ?? 0)
            while let child = pending.first, (child.afterSeq, child.firstChunk) <= position {
                insertChild(child)
                pending.removeFirst()
            }
            switch entry.kind {
            case .runtimeRequest(let request) where request.status != .resolved && request.status != .cancelled:
                continue
            case .strategyUpdated, .harnessLifecycle:
                continue

            case .userMessage:
                flushBuffer(isRunning: false)
                rawSegments.append(.userMessage(entry))

            case .handoffReceived:
                flushBuffer(isRunning: false)
                rawSegments.append(.handoffReceived(entry))

            case .turnStatus(let status, _, _):
                flushBuffer(isRunning: false)
                if status == .failed || status == .interrupted || status == .cancelled {
                    rawSegments.append(.turnStatus(entry))
                }

            case .thinking, .toolCall, .planUpdate, .contextCompaction, .assistantMessage, .runtimeRequest:
                if let existing = currentBuffer {
                    // Start a new turn if both have explicit differing turnIds
                    if let existingTurnId = existing.turnId,
                       let nextTurnId = entry.turnId,
                       existingTurnId != nextTurnId {
                        flushBuffer(isRunning: false)
                        currentBuffer = PendingTurnBuffer(id: blockID(turnId: entry.turnId, fallback: entry.id), turnId: entry.turnId, entries: [entry])
                    } else {
                        currentBuffer?.entries.append(entry)
                        if currentBuffer?.turnId == nil {
                            currentBuffer?.turnId = entry.turnId
                        }
                    }
                } else {
                    currentBuffer = PendingTurnBuffer(id: blockID(turnId: entry.turnId, fallback: entry.id), turnId: entry.turnId, entries: [entry])
                }
            }
        }

        for child in pending { insertChild(child) }

        // If an activeStream matches the trailing buffer's turnId (or follows a userMessage), attach it cleanly
        if let activeStream, activeStream.hasContent {
            if let existing = currentBuffer,
               existing.turnId == nil || existing.turnId == activeStream.turnId {
                let turn = materializeTurn(
                    buffer: existing,
                    activeStream: activeStream,
                    isRunning: activeStream.isRunning,
                    turnMeta: turnMetadataById[activeStream.turnId]
                )
                rawSegments.append(.assistantTurn(turn))
                currentBuffer = nil
            } else {
                flushBuffer(isRunning: false)
                let streamBuffer = PendingTurnBuffer(
                    id: blockID(turnId: activeStream.turnId, fallback: "stream-\(activeStream.turnId)"),
                    turnId: activeStream.turnId,
                    entries: []
                )
                let turn = materializeTurn(
                    buffer: streamBuffer,
                    activeStream: activeStream,
                    isRunning: activeStream.isRunning,
                    turnMeta: turnMetadataById[activeStream.turnId]
                )
                rawSegments.append(.assistantTurn(turn))
            }
        } else {
            flushBuffer(isRunning: false)
        }

        // Mark the last completed assistant turn with `isLatestCompletedTurn = true`
        var lastCompletedTurnIndex: Int?
        for index in rawSegments.indices.reversed() {
            if case .assistantTurn(let turn) = rawSegments[index], !turn.isRunning {
                lastCompletedTurnIndex = index
                break
            }
        }

        guard let lastCompletedTurnIndex else { return rawSegments }
        return rawSegments.enumerated().map { index, segment in
            guard index == lastCompletedTurnIndex,
                  case .assistantTurn(let turn) = segment else {
                return segment
            }
            return .assistantTurn(
                KotoADEAssistantTurn(
                    id: turn.id,
                    turnId: turn.turnId,
                    workGroup: turn.workGroup,
                    unwrappedWorkItems: turn.unwrappedWorkItems,
                    replyImages: turn.replyImages,
                    markdownIDs: turn.markdownIDs,
                    markdownSegments: turn.markdownSegments,
                    completedAt: turn.completedAt,
                    workDurationMs: turn.workDurationMs,
                    isLatestCompletedTurn: true,
                    isRunning: turn.isRunning
                )
            )
        }
    }

    private static func materializeTurn(
        buffer: PendingTurnBuffer,
        activeStream: KotoActiveStreamPresentation?,
        isRunning: Bool,
        turnMeta: KotoSessionTurn?
    ) -> KotoADEAssistantTurn {
        // Split entries into trailing contiguous assistant messages (the final answer) vs preceding work entries
        var splitIndex = buffer.entries.count
        while splitIndex > 0 {
            if case .assistantMessage = buffer.entries[splitIndex - 1].kind {
                splitIndex -= 1
            } else {
                break
            }
        }

        let workEntries = Array(buffer.entries[..<splitIndex])
        let finalAssistantEntries = Array(buffer.entries[splitIndex...])

        var workItems = groupWorkItems(from: workEntries, isStreaming: false)

        // Append live activeStream work items if present
        if let activeStream {
            var liveSteps: [KotoADEStepItem] = []
            if !activeStream.thinking.isEmpty {
                liveSteps.append(
                    .thinking(
                        id: "stream-thinking-\(activeStream.turnId)",
                        text: activeStream.thinking,
                        isStreaming: activeStream.isRunning && activeStream.markdown.isEmpty
                    )
                )
            }
            for tc in activeStream.toolCalls {
                let category = KotoADEToolCategory.classify(tc)
                if category.breaksStepGroup {
                    if !liveSteps.isEmpty {
                        workItems.append(makeWorkItem(from: liveSteps, idPrefix: liveSteps[0].id, isStreaming: activeStream.isRunning))
                        liveSteps.removeAll(keepingCapacity: true)
                    }
                    workItems.append(.standaloneTool(id: "stream-tool-\(tc.toolCallId)", summary: tc))
                } else {
                    liveSteps.append(.toolCall(id: "stream-tool-\(tc.toolCallId)", summary: tc))
                }
            }
            if !liveSteps.isEmpty {
                workItems.append(makeWorkItem(from: liveSteps, idPrefix: liveSteps[0].id, isStreaming: activeStream.isRunning))
            }
        }

        var markdownIDs = finalAssistantEntries.map(\.id)
        var markdownSegments = finalAssistantEntries.compactMap { entry -> String? in
            if case .assistantMessage(let text) = entry.kind { return text }
            return nil
        }
        if let activeStream, !activeStream.markdown.isEmpty {
            markdownIDs.append("stream-answer-\(activeStream.turnId)")
            markdownSegments.append(activeStream.markdown)
        }

        // Timestamps & duration calculation (matches Grok Build dB + I3r)
        let parsedDates = buffer.entries.compactMap { KotoADETimestampFormatter.parseISO8601($0.timestamp) }
        let metaStart = turnMeta?.startedAt.flatMap(KotoADETimestampFormatter.parseISO8601)
        let metaEnd = turnMeta?.completedAt.flatMap(KotoADETimestampFormatter.parseISO8601)

        let earliestDate = [metaStart, parsedDates.min()].compactMap { $0 }.min()
        let completedAt = metaEnd ?? parsedDates.max()

        let workDurationMs: Double?
        if let earliestDate, let completedAt {
            let deltaMs = completedAt.timeIntervalSince(earliestDate) * 1000.0
            workDurationMs = deltaMs > 0 ? deltaMs : nil
        } else {
            workDurationMs = nil
        }

        // Tier 1 WorkGroup wrapping rule (Grok Build mZe + oZe):
        // Wrap when turn is completed, has final markdown + work items, and doesn't collapse to a single non-thinking standalone tool.
        let shouldWrapInWorkGroup: Bool
        if !isRunning && !workItems.isEmpty && !markdownSegments.isEmpty {
            if workItems.count == 1 {
                switch workItems[0] {
                case .stepGroup:
                    shouldWrapInWorkGroup = true
                case .singleStep(let step):
                    if case .thinking = step {
                        shouldWrapInWorkGroup = true
                    } else {
                        // Single standalone tool does not double-wrap in WorkGroup (oZe)
                        shouldWrapInWorkGroup = false
                    }
                case .standaloneTool, .planUpdate, .contextCompaction:
                    shouldWrapInWorkGroup = false
                case .intermediateMarkdown, .requestHistory:
                    shouldWrapInWorkGroup = true
                }
            } else {
                shouldWrapInWorkGroup = true
            }
        } else {
            shouldWrapInWorkGroup = false
        }

        let workGroup: KotoADEWorkGroup? = shouldWrapInWorkGroup
            ? KotoADEWorkGroup(id: "work-\(buffer.id)", items: workItems, durationMs: workDurationMs)
            : nil

        return KotoADEAssistantTurn(
            id: buffer.id,
            turnId: buffer.turnId,
            workGroup: workGroup,
            unwrappedWorkItems: shouldWrapInWorkGroup ? [] : workItems,
            replyImages: Dictionary(buffer.entries.compactMap { entry in
                entry.replyImages.map { (entry.id, $0) }
            }, uniquingKeysWith: { _, last in last }),
            markdownIDs: markdownIDs,
            markdownSegments: markdownSegments,
            completedAt: completedAt,
            workDurationMs: workDurationMs,
            isLatestCompletedTurn: false,
            isRunning: isRunning
        )
    }

    private static func groupWorkItems(from entries: [TranscriptEntry], isStreaming: Bool) -> [KotoADEWorkItem] {
        var result: [KotoADEWorkItem] = []
        var pendingSteps: [KotoADEStepItem] = []

        func flushPending() {
            guard !pendingSteps.isEmpty else { return }
            result.append(makeWorkItem(from: pendingSteps, idPrefix: pendingSteps[0].id, isStreaming: isStreaming))
            pendingSteps.removeAll(keepingCapacity: true)
        }

        for entry in entries {
            switch entry.kind {
            case .runtimeRequest(let request):
                flushPending()
                result.append(.requestHistory(request))
            case .planUpdate(let payload):
                flushPending()
                result.append(.planUpdate(id: entry.id, payload: payload))
            case .contextCompaction(let payload):
                flushPending()
                result.append(.contextCompaction(id: entry.id, payload: payload))
            case .thinking(let text):
                pendingSteps.append(.thinking(id: entry.id, text: text, isStreaming: false))

            case .toolCall(let summary):
                let category = KotoADEToolCategory.classify(summary)
                if category.breaksStepGroup {
                    flushPending()
                    result.append(.standaloneTool(id: entry.id, summary: summary))
                } else {
                    pendingSteps.append(.toolCall(id: entry.id, summary: summary))
                }

            case .assistantMessage(let text):
                // Intermediate assistant prose breaks adjacent StepGroups and stays visible inside WorkGroup
                flushPending()
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    result.append(.intermediateMarkdown(id: entry.id, text: text))
                }
            default:
                continue
            }
        }
        flushPending()
        return result
    }

    private static func makeWorkItem(
        from steps: [KotoADEStepItem],
        idPrefix: String,
        isStreaming: Bool
    ) -> KotoADEWorkItem {
        if steps.count == 1 && !isStreaming {
            return .singleStep(steps[0])
        }
        return .stepGroup(id: "step-group-\(idPrefix)", steps: steps, isStreaming: isStreaming)
    }
}
