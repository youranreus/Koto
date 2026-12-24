import Foundation
import KotoCore
import KotoProtocol
import SwiftUI

// MARK: - Mind Sidebar Hero Anchor Presentation

/// Pure presentation state for the top Mind anchor entry in the sidebar.
/// Displays Hub connection state, review-pending Task count, and a reserved M4
/// Dispatch Proposal badge slot (0 in M3, cleanly rendered only when > 0).
public struct KotoMindAnchorPresentation: Sendable, Equatable {
    public let hubStatusLabel: String
    public let hubStatusTint: Color
    public let isHubConnected: Bool
    public let isHubConfigured: Bool
    public let onlineMachineCount: Int
    public let totalMachineCount: Int
    public let reviewPendingTaskCount: Int
    public let pendingDispatchProposalCount: Int
    public let sidecarStatusLabel: String?
    public let sidecarNeedsAttention: Bool
    public let subtitleText: String

    public var reviewHintText: String? {
        guard reviewPendingTaskCount > 0 else { return nil }
        return "\(reviewPendingTaskCount) 待复查"
    }

    public var showsDispatchProposalBadge: Bool {
        pendingDispatchProposalCount > 0
    }

    public init(
        hubStatusLabel: String,
        hubStatusTint: Color,
        isHubConnected: Bool,
        isHubConfigured: Bool,
        onlineMachineCount: Int,
        totalMachineCount: Int,
        reviewPendingTaskCount: Int,
        pendingDispatchProposalCount: Int,
        sidecarStatusLabel: String?,
        sidecarNeedsAttention: Bool,
        subtitleText: String
    ) {
        self.hubStatusLabel = hubStatusLabel
        self.hubStatusTint = hubStatusTint
        self.isHubConnected = isHubConnected
        self.isHubConfigured = isHubConfigured
        self.onlineMachineCount = onlineMachineCount
        self.totalMachineCount = totalMachineCount
        self.reviewPendingTaskCount = reviewPendingTaskCount
        self.pendingDispatchProposalCount = pendingDispatchProposalCount
        self.sidecarStatusLabel = sidecarStatusLabel
        self.sidecarNeedsAttention = sidecarNeedsAttention
        self.subtitleText = subtitleText
    }

    public static func build(
        hubConnectionState: HubConnectionState,
        isHubConfigured: Bool,
        sidecar: KotoMindSidecarHealth?,
        machines: [KotoMachineState],
        onlineMachineCount: Int,
        tasks: [KotoKanbanTask],
        pendingDispatchProposalCount: Int = 0,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) -> KotoMindAnchorPresentation {
        let hubSummary = KotoHubConnectionPresentation.summary(for: hubConnectionState)
        let reviewCount = tasks.filter { $0.status == .review }.count
        let clampedProposalCount = max(0, pendingDispatchProposalCount)

        let sidecarInfo = sidecar.map { KotoMindSettingsPresentation.sidecarBadge(for: $0.status) }
        let sidecarNeedsAttention: Bool
        if let status = sidecar?.status {
            sidecarNeedsAttention = (status == .degraded || status == .stopped || status == .restarting)
        } else {
            sidecarNeedsAttention = false
        }

        let subtitle: String
        if hubSummary.isConnected {
            if !machines.isEmpty {
                subtitle = "\(onlineMachineCount)/\(machines.count) 台在线"
            } else {
                subtitle = "\(assistantDisplayName)已就绪"
            }
        } else if !isHubConfigured {
            subtitle = "配对 Hub 以启用\(assistantDisplayName)"
        } else {
            switch hubConnectionState {
            case .connecting:
                subtitle = "正在连接 Hub…"
            case .reconnecting:
                subtitle = "Hub 重连中 · 只读缓存"
            case .unauthorized:
                subtitle = "Hub 凭证失效 · 需重新配对"
            case .incompatible:
                subtitle = "Hub 协议不兼容"
            case .disconnected, .unconfigured:
                subtitle = "Hub 离线 · 只读缓存"
            case .connected:
                subtitle = "\(assistantDisplayName)已就绪"
            }
        }

        return KotoMindAnchorPresentation(
            hubStatusLabel: hubSummary.label,
            hubStatusTint: hubSummary.tint,
            isHubConnected: hubSummary.isConnected,
            isHubConfigured: isHubConfigured,
            onlineMachineCount: onlineMachineCount,
            totalMachineCount: machines.count,
            reviewPendingTaskCount: reviewCount,
            pendingDispatchProposalCount: clampedProposalCount,
            sidecarStatusLabel: sidecarInfo?.label,
            sidecarNeedsAttention: sidecarNeedsAttention,
            subtitleText: subtitle
        )
    }
}

// MARK: - koto:// Context Reference Parsing & Chip Resolution

public enum KotoContextReferenceTarget: Sendable, Equatable, Hashable {
    case codingSession(machineId: String?, projectId: String?, sessionId: String)
    case kanbanTask(taskId: String)
    case project(machineId: String?, projectId: String)
    case machine(machineId: String)

    public var kind: KotoMindContextReferenceKind {
        switch self {
        case .codingSession: return .session
        case .kanbanTask: return .kanban
        case .project: return .project
        case .machine: return .machine
        }
    }
}

public struct KotoMindReferenceChipPresentation: Sendable, Equatable, Identifiable {
    public let id: String
    public let canonicalURI: String
    public let kind: KotoMindContextReferenceKind
    public let title: String
    public let subtitle: String?
    public let icon: KotoIconName
    public let target: KotoContextReferenceTarget?
    public let isUnavailable: Bool

    public init(
        canonicalURI: String,
        kind: KotoMindContextReferenceKind,
        title: String,
        subtitle: String?,
        icon: KotoIconName,
        target: KotoContextReferenceTarget?,
        isUnavailable: Bool
    ) {
        self.id = canonicalURI
        self.canonicalURI = canonicalURI
        self.kind = kind
        self.title = title
        self.subtitle = subtitle
        self.icon = icon
        self.target = target
        self.isUnavailable = isUnavailable
    }
}

extension KotoMachineState {
    public var deviceIcon: KotoIconName {
        switch formFactor {
        case .laptop: return .laptop
        case .mini: return .miniPc
        case .allInOne: return .desktop
        case .desktop: return .pcTower
        case .server: return .serverRack
        case .unknown, nil: return .monitor
        }
    }
}

public enum KotoMindReferenceParser: Sendable {
    public static let maxReferencesPerMessage: Int = 20
    public static let maxPinsPerSession: Int = 20

    private static let inlineReferenceRegex: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"@?koto://[A-Za-z0-9._~/%-]+"#,
        options: [.caseInsensitive]
    )

    public static func icon(for kind: KotoMindContextReferenceKind) -> KotoIconName {
        switch kind {
        case .session: return .messagesSquare
        case .kanban: return .listChecks
        case .project: return .folder
        case .machine: return .monitor
        case .unknown: return .link
        }
    }

    public static func kindLabel(for kind: KotoMindContextReferenceKind) -> String {
        switch kind {
        case .session: return "会话"
        case .kanban: return "任务"
        case .project: return "项目"
        case .machine: return "设备"
        case .unknown(let raw): return raw
        }
    }

    public enum InlineContent: Equatable, Sendable {
        case text(AttributedString)
        case reference(uri: String, label: String?)
        case attachment(id: String, label: String)
    }

    /// Preserve the original message for copying. Only render context links as mentions.
    public static func inlineContent(_ source: String, additionalURIs: [String] = []) -> [InlineContent] {
        let content = (try? AttributedString(markdown: source, options: .init(
            interpretedSyntax: .inlineOnlyPreservingWhitespace
        ))) ?? AttributedString(source)
        var parts: [InlineContent] = []
        var attachments = Set<String>()
        for (link, range) in content.runs[\.link] {
            let span = content[range]
            if let link, link.scheme == "koto-attachment" {
                let label = String(span.characters)
                let id = link.lastPathComponent
                if link.absoluteString != "koto-attachment://file/\(id)" ||
                    id.range(of: #"^[A-Za-z0-9_-]{1,128}$"#, options: .regularExpression) == nil {
                    parts.append(.text(AttributedString(label)))
                } else if attachments.insert(id).inserted {
                    parts.append(.attachment(id: id, label: label))
                }
                continue
            }
            if let link, let uri = KotoURIParser.canonicalizeContextReferenceURI(link.absoluteString) {
                parts.append(.reference(uri: uri, label: String(span.characters)))
                continue
            }
            for run in span.runs {
                let fragment = AttributedString(span[run.range])
                guard link == nil, run.inlinePresentationIntent?.contains(.code) != true else {
                    parts.append(.text(fragment))
                    continue
                }
                let text = String(fragment.characters)
                var start = text.startIndex
                for (match, uri) in referenceMatches(in: text) {
                    if start < match.lowerBound {
                        parts.append(.text(AttributedString(String(text[start..<match.lowerBound]), attributes: run.attributes)))
                    }
                    parts.append(.reference(uri: uri, label: nil))
                    start = match.upperBound
                }
                if start < text.endIndex {
                    parts.append(.text(AttributedString(String(text[start...]), attributes: run.attributes)))
                }
            }
        }
        // Older drafts stored references outside the text, without insertion offsets.
        if !additionalURIs.isEmpty {
            var seen = Set<String>()
            for case .reference(let uri, _) in parts { seen.insert(uri) }
            for raw in additionalURIs {
                guard let uri = KotoURIParser.canonicalizeContextReferenceURI(raw),
                      seen.insert(uri).inserted else { continue }
                if !parts.isEmpty { parts.append(.text(AttributedString(" "))) }
                parts.append(.reference(uri: uri, label: nil))
            }
        }
        return parts
    }

    static func referenceMatches(in text: String) -> [(Range<String.Index>, String)] {
        guard let regex = inlineReferenceRegex else { return [] }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.matches(in: text, range: range).compactMap { match in
            guard let bounds = Range(match.range, in: text) else { return nil }
            var token = text[bounds]
            while let last = token.last, ".,;:!?".contains(last) { token.removeLast() }
            guard let uri = KotoURIParser.canonicalizeContextReferenceURI(String(token)) else { return nil }
            return (token.startIndex..<token.endIndex, uri)
        }
    }

    public static func extractReferenceURIs(from text: String) -> [String] {
        var seen = Set<String>()
        return referenceMatches(in: text).compactMap { _, uri in seen.insert(uri).inserted ? uri : nil }
    }

    /// Parses any valid `koto://...` or `@koto://...` context reference URI into a typed navigation target.
    /// Rejects `koto://enroll` and malformed URIs.
    public static func parse(uri raw: String) -> KotoContextReferenceTarget? {
        guard let canonical = KotoURIParser.canonicalizeContextReferenceURI(raw) else {
            return nil
        }
        guard canonical.lowercased().hasPrefix("koto://") else {
            return nil
        }
        let remainder = String(canonical.dropFirst("koto://".count))
        let parts = remainder.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard let head = parts.first?.lowercased() else { return nil }
        let segments = parts.dropFirst().compactMap { $0.removingPercentEncoding }
        guard segments.count == parts.count - 1 else { return nil }

        switch head {
        case "kanban":
            guard segments.count == 1 else { return nil }
            return .kanbanTask(taskId: segments[0])
        case "machine":
            if segments.count == 1 {
                return .machine(machineId: segments[0])
            }
            if segments.count == 3, segments[1] == "project" {
                return .project(machineId: segments[0], projectId: segments[2])
            }
            if segments.count == 5, segments[1] == "project", segments[3] == "session" {
                return .codingSession(machineId: segments[0], projectId: segments[2], sessionId: segments[4])
            }
            return nil
        case "project":
            if segments.count == 1 {
                return .project(machineId: nil, projectId: segments[0])
            }
            if segments.count == 2 {
                return .project(machineId: segments[0], projectId: segments[1])
            }
            return nil
        case "session":
            guard segments.count == 1 else { return nil }
            return .codingSession(machineId: nil, projectId: nil, sessionId: segments[0])
        default:
            return nil
        }
    }

    public static func resolveChipPresentation(
        uri rawURI: String,
        explicitLabel: String? = nil,
        resolved: KotoMindResolvedReference? = nil,
        machinesById: [String: KotoMachineState],
        projectsById: [String: KotoProject],
        sessionsById: [String: KotoCodingSession],
        tasksById: [String: KotoKanbanTask]
    ) -> KotoMindReferenceChipPresentation {
        let canonical = KotoURIParser.canonicalizeContextReferenceURI(rawURI) ?? rawURI
        let target = parse(uri: canonical)
        let trimmedLabel = explicitLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackLabel = (trimmedLabel?.isEmpty == false) ? trimmedLabel : resolved?.title

        switch target {
        case .codingSession(let machineId, let projectId, let sessionId):
            if let session = sessionsById[sessionId] {
                let projectName = projectsById[session.projectId]?.name
                let machineName = machinesById[session.machineId]?.name
                let sub = [projectName, machineName].compactMap { $0 }.joined(separator: " · ")
                let title = session.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? (fallbackLabel ?? sessionId)
                    : session.title
                return KotoMindReferenceChipPresentation(
                    canonicalURI: canonical,
                    kind: .session,
                    title: title,
                    subtitle: sub.isEmpty ? nil : sub,
                    icon: icon(for: .session),
                    target: target,
                    isUnavailable: false
                )
            }
            let projectName = projectId.flatMap { projectsById[$0]?.name }
            let machineName = machineId.flatMap { machinesById[$0]?.name }
            let sub = [projectName, machineName].compactMap { $0 }.joined(separator: " · ")
            return KotoMindReferenceChipPresentation(
                canonicalURI: canonical,
                kind: .session,
                title: fallbackLabel ?? sessionId,
                subtitle: sub.isEmpty ? nil : sub,
                icon: icon(for: .session),
                target: target,
                isUnavailable: resolved?.resolved != true
            )

        case .kanbanTask(let taskId):
            if let task = tasksById[taskId] {
                let statusLabel = KotoKanbanTaskStatusPresentation.label(for: task.status)
                return KotoMindReferenceChipPresentation(
                    canonicalURI: canonical,
                    kind: .kanban,
                    title: task.title,
                    subtitle: "任务 · \(statusLabel)",
                    icon: icon(for: .kanban),
                    target: target,
                    isUnavailable: false
                )
            }
            return KotoMindReferenceChipPresentation(
                canonicalURI: canonical,
                kind: .kanban,
                title: fallbackLabel ?? taskId,
                subtitle: "任务",
                icon: icon(for: .kanban),
                target: target,
                isUnavailable: resolved?.resolved != true
            )

        case .project(let machineId, let projectId):
            if let project = projectsById[projectId] {
                let machineName = machinesById[project.machineId]?.name
                return KotoMindReferenceChipPresentation(
                    canonicalURI: canonical,
                    kind: .project,
                    title: project.name,
                    subtitle: machineName,
                    icon: icon(for: .project),
                    target: target,
                    isUnavailable: false
                )
            }
            let machineName = machineId.flatMap { machinesById[$0]?.name }
            return KotoMindReferenceChipPresentation(
                canonicalURI: canonical,
                kind: .project,
                title: fallbackLabel ?? projectId,
                subtitle: machineName,
                icon: icon(for: .project),
                target: target,
                isUnavailable: resolved?.resolved != true
            )

        case .machine(let machineId):
            if let machine = machinesById[machineId] {
                let badge = KotoHubConnectionPresentation.machineStatusBadge(for: machine.status)
                return KotoMindReferenceChipPresentation(
                    canonicalURI: canonical,
                    kind: .machine,
                    title: machine.name,
                    subtitle: "设备 · \(badge.label)",
                    icon: machine.deviceIcon,
                    target: target,
                    isUnavailable: false
                )
            }
            return KotoMindReferenceChipPresentation(
                canonicalURI: canonical,
                kind: .machine,
                title: fallbackLabel ?? machineId,
                subtitle: "设备",
                icon: icon(for: .machine),
                target: target,
                isUnavailable: resolved?.resolved != true
            )

        case nil:
            let kind = resolved?.kind ?? .unknown("link")
            return KotoMindReferenceChipPresentation(
                canonicalURI: canonical,
                kind: kind,
                title: fallbackLabel ?? canonical,
                subtitle: nil,
                icon: icon(for: kind),
                target: nil,
                isUnavailable: true
            )
        }
    }
}

// MARK: - Cross-Machine @koto:// Autocomplete Engine

public struct KotoMindMentionQuery: Sendable, Equatable {
    public let tokenRange: Range<String.Index>
    public let query: String

    public init(tokenRange: Range<String.Index>, query: String) {
        self.tokenRange = tokenRange
        self.query = query
    }
}

public struct KotoMindMentionCandidate: Sendable, Equatable, Identifiable {
    public let id: String
    public let uri: String
    public let kind: KotoMindContextReferenceKind
    public let title: String
    public let subtitle: String
    public let statusLabel: String?
    public let icon: KotoIconName
    public let isOnline: Bool

    public init(
        uri: String,
        kind: KotoMindContextReferenceKind,
        title: String,
        subtitle: String,
        statusLabel: String? = nil,
        icon: KotoIconName,
        isOnline: Bool
    ) {
        self.id = uri
        self.uri = uri
        self.kind = kind
        self.title = title
        self.subtitle = subtitle
        self.statusLabel = statusLabel
        self.icon = icon
        self.isOnline = isOnline
    }
}

public enum KotoMindMentionAutocompleteEngine: Sendable {
    /// Detects an active `@<query>` mention immediately preceding `cursorUTF16Offset` (or end of `text`).
    /// Ignores email addresses (e.g. `dev@example.com`) by requiring `@` to be at start-of-string or preceded
    /// by whitespace / opening punctuation.
    public static func detectActiveMention(
        in text: String,
        cursorUTF16Offset: Int? = nil
    ) -> KotoMindMentionQuery? {
        guard !text.isEmpty else { return nil }
        let utf16 = text.utf16
        let clampedOffset = min(max(0, cursorUTF16Offset ?? utf16.count), utf16.count)
        guard let cursorUTF16Index = utf16.index(utf16.startIndex, offsetBy: clampedOffset, limitedBy: utf16.endIndex),
              let cursorIndex = cursorUTF16Index.samePosition(in: text) else {
            return nil
        }

        let prefix = text[..<cursorIndex]
        // Scan backward until whitespace/newline or `@`
        var scanIndex = prefix.endIndex
        while scanIndex > prefix.startIndex {
            let prev = prefix.index(before: scanIndex)
            let ch = prefix[prev]
            if ch.isWhitespace || ch.isNewline {
                return nil
            }
            if ch == "@" {
                // Ensure `@` is at start of text or preceded by whitespace / opening delimiter
                if prev > prefix.startIndex {
                    let beforeAt = prefix[prefix.index(before: prev)]
                    let allowedBoundary = beforeAt.isWhitespace || beforeAt.isNewline || "([{\"'「『（【,，;；:：".contains(beforeAt)
                    if !allowedBoundary {
                        return nil
                    }
                }
                let queryStart = prefix.index(after: prev)
                let query = String(prefix[queryStart..<cursorIndex])
                return KotoMindMentionQuery(tokenRange: prev..<cursorIndex, query: query)
            }
            scanIndex = prev
        }
        return nil
    }

    /// Strips the active `@query` trigger token from `text` when the user inserts a structured reference chip.
    public static func stripMentionToken(
        from text: String,
        mention: KotoMindMentionQuery
    ) -> String {
        guard mention.tokenRange.lowerBound >= text.startIndex,
              mention.tokenRange.upperBound <= text.endIndex else {
            return text
        }
        var updated = text
        updated.removeSubrange(mention.tokenRange)
        return updated
    }

    /// Replaces the active `@query` trigger token with `@<uri> ` inline.
    public static func insertInlineReference(
        _ uri: String,
        into text: String,
        replacing mention: KotoMindMentionQuery
    ) -> String {
        guard mention.tokenRange.lowerBound >= text.startIndex,
              mention.tokenRange.upperBound <= text.endIndex else {
            return text
        }
        let canonical = KotoURIParser.canonicalizeContextReferenceURI(uri) ?? uri
        var updated = text
        let suffixNeedsSpace: Bool
        if mention.tokenRange.upperBound < text.endIndex {
            let nextChar = text[mention.tokenRange.upperBound]
            suffixNeedsSpace = !nextChar.isWhitespace && !nextChar.isNewline
        } else {
            suffixNeedsSpace = true
        }
        let replacement = suffixNeedsSpace ? "@\(canonical) " : "@\(canonical)"
        updated.replaceSubrange(mention.tokenRange, with: replacement)
        return updated
    }

    /// Builds ranked cross-machine autocomplete candidates across Coding Sessions, Tasks, Projects, and Machines.
    public static func candidates(
        query rawQuery: String,
        machines: [KotoMachineState],
        projects: [KotoProject],
        sessions: [KotoCodingSession],
        tasks: [KotoKanbanTask],
        excludingURIs: Set<String> = [],
        limit: Int = 24
    ) -> [KotoMindMentionCandidate] {
        let needle = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let machinesById = Dictionary(uniqueKeysWithValues: machines.map { ($0.machineId, $0) })
        let projectsById = Dictionary(uniqueKeysWithValues: projects.map { ($0.projectId, $0) })

        var scored: [(candidate: KotoMindMentionCandidate, score: Int, orderKey: String)] = []

        func matchScore(title: String, haystacks: [String], kindBonus: Int, onlineBonus: Int) -> Int? {
            if needle.isEmpty {
                return kindBonus + onlineBonus
            }
            let lowerTitle = title.lowercased()
            if lowerTitle == needle {
                return 1000 + kindBonus + onlineBonus
            }
            if lowerTitle.hasPrefix(needle) {
                return 700 + kindBonus + onlineBonus
            }
            if lowerTitle.contains(needle) {
                return 500 + kindBonus + onlineBonus
            }
            for item in haystacks {
                let lower = item.lowercased()
                if lower.hasPrefix(needle) {
                    return 350 + kindBonus + onlineBonus
                }
                if lower.contains(needle) {
                    return 200 + kindBonus + onlineBonus
                }
            }
            return nil
        }

        // 1. Coding Sessions
        for session in sessions {
            let uri = KotoURIFormatter.session(
                machineId: session.machineId,
                projectId: session.projectId,
                sessionId: session.sessionId
            )
            if excludingURIs.contains(uri) { continue }
            let machine = machinesById[session.machineId]
            let project = projectsById[session.projectId]
            let machineName = machine?.name ?? session.machineId
            let projectName = project?.name ?? session.projectId
            let isOnline = machine?.status != .offline
            let title = session.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? "未命名会话"
                : session.title
            let subtitleParts = [projectName, machineName, session.branch].compactMap { value -> String? in
                guard let value, !value.isEmpty else { return nil }
                return value
            }
            let statusLabel = Self.sessionStatusLabel(
                for: session.status,
                pendingRuntimeRequestCount: session.pendingRuntimeRequestCount
            )
            let haystacks = [
                uri,
                session.sessionId,
                projectName,
                machineName,
                session.branch ?? "",
                KotoHarnessDescriptor.descriptor(for: session.harnessId).displayName,
                "session",
            ]
            let isSettled = KotoSessionSidebarGrouper.isSettled(session.status)
            let kindBonus = isSettled ? 25 : 40
            let onlineBonus = isOnline ? 10 : 0
            if let score = matchScore(title: title, haystacks: haystacks, kindBonus: kindBonus, onlineBonus: onlineBonus) {
                scored.append((
                    candidate: KotoMindMentionCandidate(
                        uri: uri,
                        kind: .session,
                        title: title,
                        subtitle: subtitleParts.joined(separator: " · "),
                        statusLabel: statusLabel,
                        icon: KotoMindReferenceParser.icon(for: .session),
                        isOnline: isOnline
                    ),
                    score: score,
                    orderKey: "0-\(session.lastActivityAt)-\(session.sessionId)"
                ))
            }
        }

        // 2. Tasks
        for task in tasks {
            let uri = KotoURIFormatter.kanban(taskId: task.taskId)
            if excludingURIs.contains(uri) { continue }
            let statusLabel = KotoKanbanTaskStatusPresentation.label(for: task.status)
            let priorityLabel = KotoKanbanTaskStatusPresentation.priorityLabel(for: task.priority)
            let subtitle = task.labels.isEmpty
                ? "任务 · \(priorityLabel)"
                : "任务 · \(task.labels.prefix(3).joined(separator: ", "))"
            let haystacks = [uri, task.taskId, task.description, statusLabel, "task", "kanban"] + task.labels
            let kindBonus = (task.status == .done || task.status == .cancelled) ? 20 : 38
            if let score = matchScore(title: task.title, haystacks: haystacks, kindBonus: kindBonus, onlineBonus: 10) {
                scored.append((
                    candidate: KotoMindMentionCandidate(
                        uri: uri,
                        kind: .kanban,
                        title: task.title,
                        subtitle: subtitle,
                        statusLabel: statusLabel,
                        icon: KotoMindReferenceParser.icon(for: .kanban),
                        isOnline: true
                    ),
                    score: score,
                    orderKey: "1-\(task.updatedAt)-\(task.taskId)"
                ))
            }
        }

        // 3. Projects
        for project in projects {
            let uri = KotoURIFormatter.project(machineId: project.machineId, projectId: project.projectId)
            if excludingURIs.contains(uri) { continue }
            let machine = machinesById[project.machineId]
            let machineName = machine?.name ?? project.machineId
            let isOnline = machine?.status != .offline
            let subtitle = "\(machineName) · \(project.rootPath)"
            let haystacks = [uri, project.projectId, project.rootPath, machineName, project.repoIdentity ?? "", "project"]
            if let score = matchScore(title: project.name, haystacks: haystacks, kindBonus: 30, onlineBonus: isOnline ? 10 : 0) {
                scored.append((
                    candidate: KotoMindMentionCandidate(
                        uri: uri,
                        kind: .project,
                        title: project.name,
                        subtitle: subtitle,
                        statusLabel: isOnline ? nil : "离线",
                        icon: KotoMindReferenceParser.icon(for: .project),
                        isOnline: isOnline
                    ),
                    score: score,
                    orderKey: "2-\(project.name.lowercased())-\(project.projectId)"
                ))
            }
        }

        // 4. Machines
        for machine in machines {
            let uri = KotoURIFormatter.machine(machineId: machine.machineId)
            if excludingURIs.contains(uri) { continue }
            let badge = KotoHubConnectionPresentation.machineStatusBadge(for: machine.status)
            let isOnline = machine.status != .offline
            let subtitle = "\(machine.platform) · \(machine.arch)"
            let haystacks = [uri, machine.machineId, machine.platform, machine.arch, badge.label, "machine"]
            if let score = matchScore(title: machine.name, haystacks: haystacks, kindBonus: 26, onlineBonus: isOnline ? 10 : 0) {
                scored.append((
                    candidate: KotoMindMentionCandidate(
                        uri: uri,
                        kind: .machine,
                        title: machine.name,
                        subtitle: subtitle,
                        statusLabel: badge.label,
                        icon: machine.deviceIcon,
                        isOnline: isOnline
                    ),
                    score: score,
                    orderKey: "3-\(machine.name.lowercased())-\(machine.machineId)"
                ))
            }
        }

        return scored
            .sorted { lhs, rhs in
                if lhs.score != rhs.score {
                    return lhs.score > rhs.score
                }
                return lhs.orderKey < rhs.orderKey
            }
            .prefix(max(1, limit))
            .map(\.candidate)
    }

    private static func sessionStatusLabel(
        for status: KotoCodingSessionStatus,
        pendingRuntimeRequestCount: Int
    ) -> String {
        if status == .awaitingApproval || pendingRuntimeRequestCount > 0 {
            return "等待审批"
        }
        switch status {
        case .running: return "运行中"
        case .idle: return "就绪"
        case .interrupted: return "已中断"
        case .failed: return "失败"
        case .settled, .archived: return "已完成"
        case .awaitingApproval: return "等待审批"
        case .unknown(let raw): return raw
        }
    }
}

// MARK: - prompt.resolve_unknown & Mind Composer Gating

public struct KotoMindUnknownTurnPresentation: Sendable, Equatable {
    public let sessionId: String
    public let admissionId: String
    public let executionGeneration: Int
    public let title: String
    public let detailText: String
    public let metadataText: String
    public let confirmButtonTitle: String
    public let canConfirm: Bool
    public let isResolving: Bool
    public let errorMessage: String?

    public init(
        sessionId: String,
        admissionId: String,
        executionGeneration: Int,
        title: String,
        detailText: String,
        metadataText: String,
        confirmButtonTitle: String,
        canConfirm: Bool,
        isResolving: Bool,
        errorMessage: String?
    ) {
        self.sessionId = sessionId
        self.admissionId = admissionId
        self.executionGeneration = executionGeneration
        self.title = title
        self.detailText = detailText
        self.metadataText = metadataText
        self.confirmButtonTitle = confirmButtonTitle
        self.canConfirm = canConfirm
        self.isResolving = isResolving
        self.errorMessage = errorMessage
    }

    public static func build(
        from unknownTurn: KotoMindUnknownTurn,
        isResolving: Bool,
        errorMessage: String?,
        isHubConnected: Bool = true,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) -> KotoMindUnknownTurnPresentation {
        let reasonText = unknownTurn.reason?.trimmingCharacters(in: .whitespacesAndNewlines)
        let detail: String
        if let reasonText, !reasonText.isEmpty {
            detail = "上一回合在执行期间中断（\(reasonText)）。为避免重复执行操作，Koto 不会静默重放该回合，请确认恢复状态后再继续。"
        } else {
            detail = "上一回合因\(assistantDisplayName)服务重启或断连导致状态未明。为避免重复执行操作，Koto 不会静默重放该回合，请确认恢复状态后再继续。"
        }
        var metaParts = [
            "admission: \(unknownTurn.admissionId)",
            "gen: \(unknownTurn.executionGeneration)",
        ]
        if let seq = unknownTurn.sequence {
            metaParts.append("seq: \(seq)")
        }
        return KotoMindUnknownTurnPresentation(
            sessionId: unknownTurn.sessionId,
            admissionId: unknownTurn.admissionId,
            executionGeneration: unknownTurn.executionGeneration,
            title: "存在未明中断回合，需手动确认恢复",
            detailText: detail,
            metadataText: metaParts.joined(separator: " · "),
            confirmButtonTitle: isResolving ? "正在确认恢复…" : "确认恢复状态",
            canConfirm: isHubConnected && !isResolving,
            isResolving: isResolving,
            errorMessage: errorMessage
        )
    }
}

public struct KotoMindComposerGateState: Sendable, Equatable {
    public let canSend: Bool
    public let isReadOnly: Bool
    public let isBlockedByUnknownTurn: Bool
    public let offlineNotice: String?
    public let placeholder: String

    public init(
        canSend: Bool,
        isReadOnly: Bool,
        isBlockedByUnknownTurn: Bool,
        offlineNotice: String?,
        placeholder: String
    ) {
        self.canSend = canSend
        self.isReadOnly = isReadOnly
        self.isBlockedByUnknownTurn = isBlockedByUnknownTurn
        self.offlineNotice = offlineNotice
        self.placeholder = placeholder
    }

    public static func evaluate(
        hubConnectionState: HubConnectionState,
        sidecarStatus: KotoMindSidecarStatus?,
        hasUnknownTurn: Bool,
        draftText: String,
        pendingAttachmentCount: Int,
        stagedReferenceCount: Int,
        isSubmitting: Bool,
        isUploadingAttachments: Bool,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) -> KotoMindComposerGateState {
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasPayload = !trimmed.isEmpty || pendingAttachmentCount > 0 || stagedReferenceCount > 0

        let isReadOnly: Bool
        let offlineNotice: String?
        switch hubConnectionState {
        case .connected:
            isReadOnly = false
            if sidecarStatus == .restarting || sidecarStatus == .starting {
                offlineNotice = "\(assistantDisplayName)服务正在启动中，请稍候…"
            } else if sidecarStatus == .degraded || sidecarStatus == .stopped {
                offlineNotice = "\(assistantDisplayName)服务当前异常（\(KotoMindSettingsPresentation.sidecarBadge(for: sidecarStatus ?? .stopped).label)），发送可能失败"
            } else {
                offlineNotice = nil
            }
        case .connecting:
            isReadOnly = true
            offlineNotice = "正在连接 Hub，草稿已保留…"
        case .reconnecting:
            isReadOnly = true
            offlineNotice = "Hub 连接已断开，正在自动重连（只读浏览历史，草稿已保留）"
        case .unauthorized(let err):
            isReadOnly = true
            offlineNotice = "Hub 凭证已失效（\(err.message)），请前往设置重新配对"
        case .incompatible(let err):
            isReadOnly = true
            offlineNotice = "Hub 协议版本不兼容：\(err.message)"
        case .unconfigured:
            isReadOnly = true
            offlineNotice = "尚未配对 Hub，配对后即可与\(assistantDisplayName)交流"
        case .disconnected:
            isReadOnly = true
            offlineNotice = "Hub 当前离线，只读浏览本地缓存（草稿已保留）"
        }

        let placeholder: String
        if isReadOnly {
            placeholder = "Hub 离线，输入内容将作为草稿保留…"
        } else if hasUnknownTurn {
            placeholder = "请先在上方确认恢复未明回合状态…"
        } else {
            placeholder = "向\(assistantDisplayName)提问，输入 @ 引用跨设备项目、会话、任务或设备…"
        }

        let canSend = !isReadOnly
            && !hasUnknownTurn
            && !isSubmitting
            && !isUploadingAttachments
            && hasPayload

        return KotoMindComposerGateState(
            canSend: canSend,
            isReadOnly: isReadOnly,
            isBlockedByUnknownTurn: hasUnknownTurn,
            offlineNotice: offlineNotice,
            placeholder: placeholder
        )
    }

    /// Ensures `mind.session.send` always receives a protocol-compliant non-empty `text` string
    /// when a user submits attachments or `@koto://` chips with an otherwise empty editor.
    public static func resolvedOutboundText(
        draftText: String,
        attachmentCount: Int,
        referenceCount: Int
    ) -> String? {
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return trimmed
        }
        if attachmentCount > 0 && referenceCount > 0 {
            return "请结合引用的上下文查看附件。"
        }
        if attachmentCount > 0 {
            return "请查看附加的文件。"
        }
        if referenceCount > 0 {
            return "请结合引用的上下文进行总结与分析。"
        }
        return nil
    }
}

/// Converts Mind streaming tool progress & persisted tool messages into standard `KotoToolCallSummary`
/// so Mind timeline seamlessly reuses the 24-28pt lightweight `KotoToolCallDisclosure` rows.
public enum KotoMindToolDisclosureMapper: Sendable {
    public static func mapProgress(_ payload: KotoMindToolProgressPayload, index: Int) -> KotoToolCallSummary {
        let normalized = payload.status.lowercased()
        let status: KotoToolCallStatus
        if normalized.contains("run") || normalized.contains("progress") || normalized.contains("start") {
            status = .inProgress
        } else if normalized.contains("fail") || normalized.contains("error") {
            status = .failed
        } else if normalized.contains("cancel") {
            status = .cancelled
        } else if normalized.contains("pend") || normalized.contains("queue") {
            status = .pending
        } else {
            status = .completed
        }
        let outputValue: KotoJSONValue? = payload.summary.flatMap {
            $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : .string($0)
        }
        return KotoToolCallSummary(
            toolCallId: payload.toolCallId ?? "mind-tool-\(index)-\(payload.toolName)",
            title: payload.toolName,
            kind: "mind",
            status: status,
            rawInput: nil,
            rawOutput: outputValue
        )
    }

    public static func mapToolMessage(
        entryId: String,
        toolName: String,
        toolCallId: String?,
        text: String
    ) -> KotoToolCallSummary {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return KotoToolCallSummary(
            toolCallId: toolCallId ?? entryId,
            title: toolName,
            kind: "mind",
            status: .completed,
            rawInput: nil,
            rawOutput: trimmed.isEmpty ? nil : .string(trimmed)
        )
    }
}

// MARK: - Task Kanban 3-Column Projection & Status Helpers

public enum KotoKanbanColumnKind: String, CaseIterable, Identifiable, Sendable {
    case todo
    case inProgress
    case reviewAndDone

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .todo: return "待办"
        case .inProgress: return "进行中"
        case .reviewAndDone: return "待复查 / 完成"
        }
    }

    public var defaultTransitionStatus: KotoKanbanTaskStatus {
        switch self {
        case .todo: return .todo
        case .inProgress: return .inProgress
        case .reviewAndDone: return .review
        }
    }

    public var accentColor: Color {
        switch self {
        case .todo: return KotoDesignTokens.Colors.textSecondary
        case .inProgress: return KotoDesignTokens.Colors.statusRunning
        case .reviewAndDone: return KotoDesignTokens.Colors.statusAttention
        }
    }
}

public enum KotoKanbanTaskStatusPresentation: Sendable {
    public static let coreTransitionStatuses: [KotoKanbanTaskStatus] = [
        .todo,
        .inProgress,
        .review,
        .done,
    ]

    public static let allPriorities: [KotoKanbanTaskPriority] = [
        .low,
        .normal,
        .high,
        .urgent,
    ]

    public static func columnKind(for status: KotoKanbanTaskStatus) -> KotoKanbanColumnKind {
        switch status {
        case .triage, .todo, .ready, .scheduled, .blocked, .unknown:
            return .todo
        case .inProgress:
            return .inProgress
        case .review, .done, .cancelled:
            return .reviewAndDone
        }
    }

    public static func label(for status: KotoKanbanTaskStatus) -> String {
        switch status {
        case .triage: return "待分诊"
        case .todo: return "待办"
        case .ready: return "就绪"
        case .inProgress: return "进行中"
        case .review: return "待复查"
        case .scheduled: return "已挂起"
        case .blocked: return "阻塞"
        case .done: return "已完成"
        case .cancelled: return "已取消"
        case .unknown(let raw): return raw
        }
    }

    public static func tint(for status: KotoKanbanTaskStatus) -> Color {
        switch status {
        case .inProgress:
            return KotoDesignTokens.Colors.statusRunning
        case .review:
            return KotoDesignTokens.Colors.statusAttention
        case .done:
            return KotoDesignTokens.Colors.statusOnline
        case .blocked:
            return KotoDesignTokens.Colors.statusDanger
        case .scheduled:
            return KotoDesignTokens.Colors.statusHandoffText
        case .triage, .todo, .ready, .cancelled, .unknown:
            return KotoDesignTokens.Colors.textSecondary
        }
    }

    public static func priorityLabel(for priority: KotoKanbanTaskPriority) -> String {
        switch priority {
        case .urgent: return "紧急"
        case .high: return "高"
        case .normal: return "常规"
        case .low: return "低"
        case .unknown(let raw): return raw
        }
    }

    public static func priorityTint(for priority: KotoKanbanTaskPriority) -> Color {
        switch priority {
        case .urgent: return KotoDesignTokens.Colors.statusDanger
        case .high: return KotoDesignTokens.Colors.statusAttention
        case .normal: return KotoDesignTokens.Colors.textSecondary
        case .low, .unknown: return KotoDesignTokens.Colors.textTertiary
        }
    }

    public static func priorityRank(for priority: KotoKanbanTaskPriority) -> Int {
        switch priority {
        case .urgent: return 0
        case .high: return 1
        case .normal: return 2
        case .low: return 3
        case .unknown: return 4
        }
    }

    private static let iso8601StandardStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: false)
    private static let iso8601FractionalStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let scheduledSummaryFormatStyle = Date.VerbatimFormatStyle(
        format: "\(month: .twoDigits)-\(day: .twoDigits) \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits)",
        locale: Locale(identifier: "zh_CN"),
        timeZone: .autoupdatingCurrent,
        calendar: Calendar(identifier: .gregorian)
    )

    public static func formatISO8601Until(_ date: Date) -> String {
        Self.iso8601StandardStyle.format(date)
    }

    public static func parseISO8601(_ isoTimestamp: String?) -> Date? {
        guard let isoTimestamp, !isoTimestamp.isEmpty else { return nil }
        return (try? Self.iso8601FractionalStyle.parse(isoTimestamp))
            ?? (try? Self.iso8601StandardStyle.parse(isoTimestamp))
    }

    public static func formatScheduledSummary(isoTimestamp: String?) -> String? {
        guard let isoTimestamp, !isoTimestamp.isEmpty else { return nil }
        guard let date = parseISO8601(isoTimestamp) else {
            return isoTimestamp
        }
        return Self.scheduledSummaryFormatStyle.format(date)
    }
}

public struct KotoKanbanBoardColumnGroup: Sendable, Equatable, Identifiable {
    public let kind: KotoKanbanColumnKind
    public let tasks: [KotoKanbanTask]

    public var id: String { kind.id }

    public init(kind: KotoKanbanColumnKind, tasks: [KotoKanbanTask]) {
        self.kind = kind
        self.tasks = tasks
    }
}

public struct KotoKanbanBoardPresentation: Sendable, Equatable {
    public let columns: [KotoKanbanBoardColumnGroup]
    public let reviewCount: Int
    public let inProgressCount: Int
    public let todoCount: Int
    public let doneCount: Int
    public let totalVisibleCount: Int

    public init(
        columns: [KotoKanbanBoardColumnGroup],
        reviewCount: Int,
        inProgressCount: Int,
        todoCount: Int,
        doneCount: Int,
        totalVisibleCount: Int
    ) {
        self.columns = columns
        self.reviewCount = reviewCount
        self.inProgressCount = inProgressCount
        self.todoCount = todoCount
        self.doneCount = doneCount
        self.totalVisibleCount = totalVisibleCount
    }

    public static func build(
        tasks: [KotoKanbanTask],
        includeDone: Bool = true,
        searchQuery: String = ""
    ) -> KotoKanbanBoardPresentation {
        let needle = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        let filtered = tasks.filter { task in
            if !includeDone && (task.status == .done || task.status == .cancelled) {
                return false
            }
            guard !needle.isEmpty else { return true }
            if task.title.lowercased().contains(needle) { return true }
            if task.description.lowercased().contains(needle) { return true }
            if task.taskId.lowercased().contains(needle) { return true }
            if task.labels.contains(where: { $0.lowercased().contains(needle) }) { return true }
            return KotoKanbanTaskStatusPresentation.label(for: task.status).lowercased().contains(needle)
        }

        var buckets: [KotoKanbanColumnKind: [KotoKanbanTask]] = [
            .todo: [],
            .inProgress: [],
            .reviewAndDone: [],
        ]
        for task in filtered {
            let column = KotoKanbanTaskStatusPresentation.columnKind(for: task.status)
            buckets[column, default: []].append(task)
        }

        func sortColumn(_ kind: KotoKanbanColumnKind, items: [KotoKanbanTask]) -> [KotoKanbanTask] {
            items.sorted { lhs, rhs in
                if kind == .reviewAndDone {
                    let lhsRank = lhs.status == .review ? 0 : (lhs.status == .done ? 1 : 2)
                    let rhsRank = rhs.status == .review ? 0 : (rhs.status == .done ? 1 : 2)
                    if lhsRank != rhsRank {
                        return lhsRank < rhsRank
                    }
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
        }

        let columns = KotoKanbanColumnKind.allCases.map { kind in
            KotoKanbanBoardColumnGroup(
                kind: kind,
                tasks: sortColumn(kind, items: buckets[kind] ?? [])
            )
        }

        let reviewCount = tasks.filter { $0.status == .review }.count
        let inProgressCount = tasks.filter { $0.status == .inProgress }.count
        let doneCount = tasks.filter { $0.status == .done || $0.status == .cancelled }.count
        let todoCount = tasks.count - reviewCount - inProgressCount - doneCount

        return KotoKanbanBoardPresentation(
            columns: columns,
            reviewCount: reviewCount,
            inProgressCount: inProgressCount,
            todoCount: max(0, todoCount),
            doneCount: doneCount,
            totalVisibleCount: filtered.count
        )
    }
}

// MARK: - Right Mind Drawer Tabs, Machine Posture & Mind Settings

public enum KotoMindDrawerTab: String, CaseIterable, Identifiable, Sendable {
    case overview
    case machines
    case kanban

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .overview: return "概览"
        case .machines: return "设备状态"
        case .kanban: return "任务看板"
        }
    }

    public var icon: KotoIconName {
        switch self {
        case .overview: return .sparkles
        case .machines: return .desktop
        case .kanban: return .layoutTemplate
        }
    }
}

public struct KotoMindMachinePostureItem: Sendable, Equatable, Identifiable {
    public let machineId: String
    public let name: String
    public let isLocal: Bool
    public let deviceIcon: KotoIconName
    public let platformArchLabel: String
    public let status: KotoMachineStatus
    public let statusLabel: String
    public let statusTint: Color
    public let localCeilingLabel: String
    public let effectiveAuthorizationLabel: String
    public let maxRuntimeModeLabel: String
    public let mindMaxRuntimeModeLabel: String
    public let effectiveMindMaxRuntimeModeLabel: String
    public let allowRemoteTerminal: Bool
    public let isPanicLocked: Bool
    public let panicReason: String?
    public let activeCodingSessionCount: Int
    public let runningSessionCount: Int
    public let pendingApprovalCount: Int
    public let pendingDispatchProposalCount: Int
    public let projectCount: Int
    public let machineURI: String

    public var id: String { machineId }

    public init(
        machineId: String,
        name: String,
        isLocal: Bool,
        deviceIcon: KotoIconName = .monitor,
        platformArchLabel: String,
        status: KotoMachineStatus,
        statusLabel: String,
        statusTint: Color,
        localCeilingLabel: String,
        effectiveAuthorizationLabel: String? = nil,
        maxRuntimeModeLabel: String,
        mindMaxRuntimeModeLabel: String,
        effectiveMindMaxRuntimeModeLabel: String? = nil,
        allowRemoteTerminal: Bool,
        isPanicLocked: Bool = false,
        panicReason: String? = nil,
        activeCodingSessionCount: Int,
        runningSessionCount: Int,
        pendingApprovalCount: Int,
        pendingDispatchProposalCount: Int = 0,
        projectCount: Int,
        machineURI: String
    ) {
        self.machineId = machineId
        self.name = name
        self.isLocal = isLocal
        self.deviceIcon = deviceIcon
        self.platformArchLabel = platformArchLabel
        self.status = status
        self.statusLabel = statusLabel
        self.statusTint = statusTint
        self.localCeilingLabel = localCeilingLabel
        self.effectiveAuthorizationLabel = effectiveAuthorizationLabel ?? localCeilingLabel
        self.maxRuntimeModeLabel = maxRuntimeModeLabel
        self.mindMaxRuntimeModeLabel = mindMaxRuntimeModeLabel
        self.effectiveMindMaxRuntimeModeLabel = effectiveMindMaxRuntimeModeLabel ?? mindMaxRuntimeModeLabel
        self.allowRemoteTerminal = allowRemoteTerminal
        self.isPanicLocked = isPanicLocked
        self.panicReason = panicReason
        self.activeCodingSessionCount = activeCodingSessionCount
        self.runningSessionCount = runningSessionCount
        self.pendingApprovalCount = pendingApprovalCount
        self.pendingDispatchProposalCount = pendingDispatchProposalCount
        self.projectCount = projectCount
        self.machineURI = machineURI
    }
}

public enum KotoMindMachinePosturePresentation: Sendable {
    public static func authorizationLabel(for level: KotoAuthorizationLevel) -> String {
        KotoDispatchPolicyPresentation.displayLabel(for: level)
    }

    public static func build(
        machines: [KotoMachineState],
        projects: [KotoProject],
        sessions: [KotoCodingSession],
        localMachineId: String?,
        isLocalConnected: Bool,
        isHubConnected: Bool,
        globalPanicActive: Bool = false,
        machinePanicsById: [String: KotoPanicLockState] = [:],
        pendingDispatchProposalsByMachineId: [String: Int] = [:]
    ) -> [KotoMindMachinePostureItem] {
        let items: [KotoMindMachinePostureItem] = machines.map { machine in
            let isLocal = localMachineId != nil && machine.machineId == localMachineId
            let effectiveStatus: KotoMachineStatus
            if isLocal {
                effectiveStatus = isLocalConnected ? machine.status : .offline
            } else {
                effectiveStatus = isHubConnected ? machine.status : .offline
            }
            let badge = KotoHubConnectionPresentation.machineStatusBadge(for: effectiveStatus)
            let machineSessions = sessions.filter { $0.machineId == machine.machineId }
            let activeSessions = machineSessions.filter { !KotoSessionSidebarGrouper.isSettled($0.status) }
            let runningCount = activeSessions.filter { $0.status == .running }.count
            let pendingCount = activeSessions.reduce(0) { $0 + $1.pendingRuntimeRequestCount }
            let projectCount = projects.filter { $0.machineId == machine.machineId }.count
            let panicLock = machinePanicsById[machine.machineId]
            let isPanicLocked = globalPanicActive || (panicLock?.active == true) || (machine.panicLocked == true)
            let panicReason = panicLock?.reason ?? machine.panicReason
            let effectiveAuth = KotoDispatchPolicyPresentation.effectiveMachineAuthorizationLevel(
                for: machine,
                isPanicLocked: isPanicLocked
            )
            let effectiveMindMax = KotoDispatchPolicyPresentation.effectiveMachineMindMaxRuntimeMode(for: machine)

            return KotoMindMachinePostureItem(
                machineId: machine.machineId,
                name: machine.name,
                isLocal: isLocal,
                deviceIcon: machine.deviceIcon,
                platformArchLabel: "\(machine.platform) · \(machine.arch)",
                status: effectiveStatus,
                statusLabel: badge.label,
                statusTint: badge.tint,
                localCeilingLabel: authorizationLabel(for: machine.localCeiling),
                effectiveAuthorizationLabel: authorizationLabel(for: effectiveAuth),
                maxRuntimeModeLabel: KotoStrategyPolicy.displayName(for: machine.maxRuntimeMode),
                mindMaxRuntimeModeLabel: KotoStrategyPolicy.displayName(for: machine.mindMaxRuntimeMode),
                effectiveMindMaxRuntimeModeLabel: KotoStrategyPolicy.displayName(for: effectiveMindMax),
                allowRemoteTerminal: machine.allowRemoteTerminal,
                isPanicLocked: isPanicLocked,
                panicReason: panicReason,
                activeCodingSessionCount: activeSessions.count,
                runningSessionCount: runningCount,
                pendingApprovalCount: pendingCount,
                pendingDispatchProposalCount: pendingDispatchProposalsByMachineId[machine.machineId] ?? 0,
                projectCount: projectCount,
                machineURI: KotoURIFormatter.machine(machineId: machine.machineId)
            )
        }

        return items.sorted { lhs, rhs in
            if lhs.isLocal != rhs.isLocal { return lhs.isLocal }
            let lhsOnline = lhs.status == .online
            let rhsOnline = rhs.status == .online
            if lhsOnline != rhsOnline { return lhsOnline }
            if lhs.name != rhs.name {
                return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
            }
            return lhs.machineId < rhs.machineId
        }
    }
}

public struct KotoMindProviderApiKeyDisplayStatus: Sendable, Equatable {
    public let provider: String
    public let configured: Bool
    public let maskedKey: String?
    public let source: KotoMindSettingSource

    public var summaryText: String {
        configured
            ? "\(maskedKey ?? "已配置") · \(KotoMindSettingsPresentation.apiKeySourceLabel(for: source))"
            : "未配置"
    }

    public init(
        provider: String,
        configured: Bool,
        maskedKey: String?,
        source: KotoMindSettingSource
    ) {
        self.provider = provider
        self.configured = configured
        self.maskedKey = maskedKey
        self.source = source
    }
}

public enum KotoMindSettingsPresentation: Sendable {
    public static let commonProviders: [String] = [
        "anthropic",
        "openai",
        "openrouter",
        "google",
        "deepseek",
        "xai",
    ]

    public static let reasoningEffortOptions: [(value: String, label: String)] = [
        ("", "默认"),
        ("low", "低"),
        ("medium", "中"),
        ("high", "高"),
    ]

    public static func sidecarBadge(for status: KotoMindSidecarStatus) -> (label: String, tint: Color) {
        switch status {
        case .ready:
            return ("就绪", KotoDesignTokens.Colors.statusOnline)
        case .starting, .restarting:
            return ("启动中", KotoDesignTokens.Colors.statusRunning)
        case .degraded:
            return ("降级", KotoDesignTokens.Colors.statusAttention)
        case .stopped:
            return ("已停止", KotoDesignTokens.Colors.statusOffline)
        case .unknown(let raw):
            return (raw, KotoDesignTokens.Colors.statusOffline)
        }
    }

    public static func apiKeySourceLabel(for source: KotoMindSettingSource) -> String {
        switch source {
        case .user: return "用户配置"
        case .envSeed: return "初始环境种子"
        case .unset: return "未配置"
        case .unknown(let raw): return raw
        }
    }

    public static func lockedKeyDescription(for key: String) -> String {
        let lower = key.lowercased()
        if lower.contains("channel") || lower.contains("telegram") || lower.contains("discord") || lower.contains("slack") {
            return "\(key)（外部 IM 通道已由 Hub 托管层强制禁用）"
        }
        if lower.contains("listen") || lower.contains("port") || lower.contains("host") {
            return "\(key)（仅限 Hub 内部回环，禁止对外监听）"
        }
        if lower.contains("auto_decompose") || lower.contains("review_dispatch") {
            return "\(key)（托管安全基线锁定关闭）"
        }
        return key
    }

    /// Resolves the masked API key status for the provider currently edited in the settings form.
    /// Searches `settings.providerKeys` case-insensitively first, and falls back to the saved
    /// primary provider status only when the edited provider matches `settings.provider` (or is empty).
    public static func apiKeyStatus(
        forProviderDraft providerDraft: String,
        in settings: KotoMindSettings
    ) -> KotoMindProviderApiKeyDisplayStatus {
        let trimmedDraft = providerDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetProvider = trimmedDraft.isEmpty ? settings.provider : trimmedDraft
        let normalizedTarget = targetProvider.lowercased()

        if let matched = settings.providerKeys.first(where: {
            $0.provider.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == normalizedTarget
        }) {
            return KotoMindProviderApiKeyDisplayStatus(
                provider: matched.provider,
                configured: matched.configured,
                maskedKey: matched.maskedKey,
                source: matched.source
            )
        }

        if normalizedTarget == settings.provider.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            return KotoMindProviderApiKeyDisplayStatus(
                provider: settings.provider,
                configured: settings.apiKeyConfigured,
                maskedKey: settings.apiKeyMasked,
                source: settings.apiKeySource
            )
        }

        return KotoMindProviderApiKeyDisplayStatus(
            provider: targetProvider,
            configured: false,
            maskedKey: nil,
            source: .unset
        )
    }

    /// Computes a minimal `KotoMindSettingsUpdateParams` diff.
    /// Guarantees masked keys from read responses are NEVER echoed back as plaintext updates,
    /// supports explicit API key clearing (`apiKey: ""`), and supports resetting `reasoningEffort`
    /// back to default (`reasoningEffort: ""`).
    public static func buildUpdateParams(
        current: KotoMindSettings?,
        displayName: String? = nil,
        model: String,
        provider: String,
        reasoningEffort: String,
        newApiKeyDraft: String,
        shouldClearApiKey: Bool,
        soulMarkdown: String
    ) -> KotoMindSettingsUpdateParams? {
        let nextDisplayName: String?
        if let displayName {
            let trimmedDisplayName = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
            let currentDisplayName = current?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            nextDisplayName = (trimmedDisplayName != currentDisplayName) ? trimmedDisplayName : nil
        } else {
            nextDisplayName = nil
        }

        let trimmedModel = model.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedProvider = provider.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedEffort = reasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedKey = newApiKeyDraft.trimmingCharacters(in: .whitespacesAndNewlines)

        let nextModel: String? = (!trimmedModel.isEmpty && trimmedModel != current?.model) ? trimmedModel : nil
        let nextProvider: String? = (!trimmedProvider.isEmpty && trimmedProvider != current?.provider) ? trimmedProvider : nil

        let currentEffort = current?.reasoningEffort?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let nextEffort: String? = (trimmedEffort != currentEffort) ? trimmedEffort : nil

        let nextApiKey: String?
        let nextApiKeyProvider: String?
        if shouldClearApiKey {
            nextApiKey = ""
            nextApiKeyProvider = trimmedProvider.isEmpty ? current?.provider : trimmedProvider
        } else if !trimmedKey.isEmpty {
            nextApiKey = trimmedKey
            nextApiKeyProvider = trimmedProvider.isEmpty ? current?.provider : trimmedProvider
        } else {
            nextApiKey = nil
            nextApiKeyProvider = nil
        }

        let nextSoul: String? = (soulMarkdown != current?.soulMarkdown) ? soulMarkdown : nil

        if nextDisplayName == nil && nextModel == nil && nextProvider == nil && nextEffort == nil && nextApiKey == nil && nextSoul == nil {
            return nil
        }

        return KotoMindSettingsUpdateParams(
            displayName: nextDisplayName,
            model: nextModel,
            provider: nextProvider,
            reasoningEffort: nextEffort,
            apiKey: nextApiKey,
            apiKeyProvider: nextApiKeyProvider,
            soulMarkdown: nextSoul
        )
    }
}

// MARK: - Mind Turn Grouping (Thinking & Tool Collapse for Historical & Live Turns)

/// Individual non-final work item inside a Mind assistant turn (thinking step, intermediate note, or tool call).
public enum KotoMindWorkItem: Identifiable, Equatable, Sendable {
    case thinking(id: String, text: String)
    case intermediateReply(id: String, text: String)
    case toolCall(id: String, toolCall: KotoToolCallSummary)

    public var id: String {
        switch self {
        case .thinking(let id, _): return id
        case .intermediateReply(let id, _): return id
        case .toolCall(let id, _): return id
        }
    }
}

/// Aggregated assistant turn combining consecutive thinking/tool entries into one collapsible work group
/// followed by the turn's final assistant reply text.
public struct KotoMindAssistantTurnGroup: Identifiable, Equatable, Sendable {
    public let id: String
    public let turnId: String?
    public let workItems: [KotoMindWorkItem]
    public let finalReplyText: String
    public let finalReplyEntryId: String?
    public let isCollapsedByDefault: Bool

    public var hasWorkItems: Bool { !workItems.isEmpty }

    public var thinkingStepCount: Int {
        workItems.reduce(into: 0) { count, item in
            if case .thinking = item { count += 1 }
        }
    }

    public var toolCallCount: Int {
        workItems.reduce(into: 0) { count, item in
            if case .toolCall = item { count += 1 }
        }
    }

    public var workSummaryText: String {
        let tools = toolCallCount
        let thoughts = thinkingStepCount
        if thoughts > 0 && tools > 0 {
            return "已思考并调用 \(tools) 个工具"
        }
        if tools > 0 {
            return "已调用 \(tools) 个工具"
        }
        if thoughts > 0 {
            return "思考过程"
        }
        return "处理过程"
    }

    public init(
        id: String,
        turnId: String?,
        workItems: [KotoMindWorkItem],
        finalReplyText: String,
        finalReplyEntryId: String?,
        isCollapsedByDefault: Bool
    ) {
        self.id = id
        self.turnId = turnId
        self.workItems = workItems
        self.finalReplyText = finalReplyText
        self.finalReplyEntryId = finalReplyEntryId
        self.isCollapsedByDefault = isCollapsedByDefault
    }
}

/// Top-level segment rendered in the Mind conversation stream.
public enum KotoMindTranscriptSegment: Identifiable, Equatable, Sendable {
    case userMessage(MindTranscriptEntry)
    case assistantTurn(KotoMindAssistantTurnGroup)
    case systemMessage(MindTranscriptEntry)

    public var id: String {
        switch self {
        case .userMessage(let entry): return "user:\(entry.id)"
        case .assistantTurn(let group): return group.id
        case .systemMessage(let entry): return "system:\(entry.id)"
        }
    }
}

/// Groups raw `MindTranscriptEntry` items (including reloaded Hub `session.history`) into turn-level
/// segments so historical reasoning & tool calls collapse cleanly into a single group per turn.
public enum KotoMindTurnGrouping: Sendable {
    public static func group(
        entries: [MindTranscriptEntry],
        freshlyCompletedTurnIds: Set<String> = []
    ) -> [KotoMindTranscriptSegment] {
        var segments: [KotoMindTranscriptSegment] = []
        var pendingAssistantEntries: [MindTranscriptEntry] = []

        func flushAssistantBuffer() {
            guard !pendingAssistantEntries.isEmpty else { return }
            let buffer = pendingAssistantEntries
            pendingAssistantEntries.removeAll(keepingCapacity: true)

            var finalReplyIndex: Int?
            for idx in buffer.indices.reversed() {
                if case .assistantMessage(let text, _, _) = buffer[idx].kind,
                   !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    finalReplyIndex = idx
                    break
                }
            }

            var workItems: [KotoMindWorkItem] = []
            var finalReplyText = ""
            var finalReplyEntryId: String?

            for (idx, entry) in buffer.enumerated() {
                switch entry.kind {
                case .assistantMessage(let text, let reasoning, _):
                    let trimmedReasoning = reasoning?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    if !trimmedReasoning.isEmpty {
                        workItems.append(.thinking(id: "\(entry.id)-reasoning", text: trimmedReasoning))
                    }
                    if idx == finalReplyIndex {
                        finalReplyText = text
                        finalReplyEntryId = entry.id
                    } else {
                        let trimmedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !trimmedText.isEmpty {
                            workItems.append(.intermediateReply(id: "\(entry.id)-intermediate", text: trimmedText))
                        }
                    }

                case .toolMessage(let toolName, let toolCallId, let text):
                    let mapped = KotoMindToolDisclosureMapper.mapToolMessage(
                        entryId: entry.id,
                        toolName: toolName,
                        toolCallId: toolCallId,
                        text: text
                    )
                    workItems.append(.toolCall(id: entry.id, toolCall: mapped))

                case .userMessage, .systemMessage:
                    break
                }
            }

            guard !workItems.isEmpty || !finalReplyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return
            }

            let firstEntry = buffer[0]
            let turnId = buffer.compactMap(\.turnId).first
            let groupId = "mind-turn:\(turnId ?? firstEntry.id)"
            let isFreshlyCompleted = freshlyCompletedTurnIds.contains(groupId)
                || (turnId.map { freshlyCompletedTurnIds.contains($0) } ?? false)

            segments.append(
                .assistantTurn(
                    KotoMindAssistantTurnGroup(
                        id: groupId,
                        turnId: turnId,
                        workItems: workItems,
                        finalReplyText: finalReplyText,
                        finalReplyEntryId: finalReplyEntryId,
                        isCollapsedByDefault: !isFreshlyCompleted
                    )
                )
            )
        }

        for entry in entries {
            switch entry.kind {
            case .userMessage:
                flushAssistantBuffer()
                segments.append(.userMessage(entry))
            case .systemMessage:
                flushAssistantBuffer()
                segments.append(.systemMessage(entry))
            case .assistantMessage, .toolMessage:
                pendingAssistantEntries.append(entry)
            }
        }
        flushAssistantBuffer()

        return segments
    }
}

// MARK: - KotoMindPresentation Utilities

/// Shared presentation helpers for Mind conversation rendering.
public enum KotoMindPresentation: Sendable {
    public static let injectedContextHeader = "[Koto Focused Context References]"

    /// Defensively strips the Hub-injected `[Koto Focused Context References]` prompt prefix
    /// from user messages so user bubbles never show raw internal context blocks even when
    /// connected to an un-redeployed Hub.
    ///
    /// Mirrors Hub's `stripInjectedMindContextBlock`: when `text` starts with the header line,
    /// locates the double-newline boundary after the reference lines and returns the remaining
    /// user text trimmed. If not prefixed or nothing remains, returns `text`.
    public static func stripInjectedContextPrefix(_ text: String) -> String {
        let prefixLF = "\(injectedContextHeader)\n"
        let prefixCRLF = "\(injectedContextHeader)\r\n"
        guard text.hasPrefix(prefixLF) || text.hasPrefix(prefixCRLF) else {
            return text
        }

        let boundaryRange: Range<String.Index>?
        let lfBoundary = text.range(of: "\n\n")
        let crlfBoundary = text.range(of: "\r\n\r\n")
        switch (lfBoundary, crlfBoundary) {
        case let (lf?, crlf?):
            boundaryRange = lf.lowerBound <= crlf.lowerBound ? lf : crlf
        case let (lf?, nil):
            boundaryRange = lf
        case let (nil, crlf?):
            boundaryRange = crlf
        case (nil, nil):
            boundaryRange = nil
        }

        guard let boundaryRange else {
            return text
        }

        let remaining = text[boundaryRange.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        return remaining.isEmpty ? text : remaining
    }
}

// MARK: - Mind Message Delivery Failure & Unknown Outcome Presentation (ADR 0027)

public struct KotoMindDeliveryFailurePresentation: Sendable, Equatable {
    public let isUnknownOutcome: Bool
    public let message: String
    public let showsReconcileAction: Bool
    public let reconcileButtonTitle: String
    public let canReconcile: Bool
    public let showsRetryAction: Bool
    public let retryButtonTitle: String
    public let canRetry: Bool
    public let showsEditBackAction: Bool
    public let editBackButtonTitle: String
    public let canEditBack: Bool

    public init(
        isUnknownOutcome: Bool,
        message: String,
        showsReconcileAction: Bool,
        reconcileButtonTitle: String,
        canReconcile: Bool,
        showsRetryAction: Bool,
        retryButtonTitle: String,
        canRetry: Bool,
        showsEditBackAction: Bool,
        editBackButtonTitle: String,
        canEditBack: Bool
    ) {
        self.isUnknownOutcome = isUnknownOutcome
        self.message = message
        self.showsReconcileAction = showsReconcileAction
        self.reconcileButtonTitle = reconcileButtonTitle
        self.canReconcile = canReconcile
        self.showsRetryAction = showsRetryAction
        self.retryButtonTitle = retryButtonTitle
        self.canRetry = canRetry
        self.showsEditBackAction = showsEditBackAction
        self.editBackButtonTitle = editBackButtonTitle
        self.canEditBack = canEditBack
    }

    public static func build(
        error: KotoError,
        isReconciling: Bool,
        hasReconciled: Bool,
        isHubConnected: Bool,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) -> KotoMindDeliveryFailurePresentation {
        let isUnknown = error.isUnknownSendOutcome
        let message = localizedMessage(
            for: error,
            hasReconciled: hasReconciled,
            assistantDisplayName: assistantDisplayName
        )
        let showsReconcile = isUnknown
        let showsRetry = !isUnknown || hasReconciled
        return KotoMindDeliveryFailurePresentation(
            isUnknownOutcome: isUnknown,
            message: message,
            showsReconcileAction: showsReconcile,
            reconcileButtonTitle: isReconciling ? "正在核对…" : "核对发送结果",
            canReconcile: showsReconcile && isHubConnected && !isReconciling,
            showsRetryAction: showsRetry,
            retryButtonTitle: isUnknown ? "重新发送" : "重试",
            canRetry: showsRetry && isHubConnected && !isReconciling,
            showsEditBackAction: true,
            editBackButtonTitle: "退回编辑",
            canEditBack: !isReconciling
        )
    }

    public static func localizedMessage(
        for error: KotoError,
        hasReconciled: Bool = false,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) -> String {
        switch error.code {
        case .timeout:
            return hasReconciled
                ? "未确认到发送记录，请检查会话后再决定是否重发"
                : "发送超时，结果暂未确认"
        case .machineDisconnected:
            return hasReconciled
                ? "未确认到发送记录，请检查会话后再决定是否重发"
                : "连接已断开，结果暂未确认"
        case .rateLimited:
            return "请求过于频繁，请稍后重试"
        case .unauthorized:
            return "Hub 凭证已失效，请前往设置重新配对"
        case .forbidden:
            return "当前没有权限发送消息"
        case .notFound:
            return "未找到对应会话，请退回编辑后重试"
        case .invalidRequest:
            return "消息内容无效，请退回编辑后重试"
        case .conflict:
            return "当前会话状态冲突，请稍后重试"
        case .protocolIncompatible:
            return "客户端与 Hub 协议不兼容，请更新后重试"
        case .slowConsumer, .resyncRequired:
            return "会话正在同步，请稍后重试"
        case .internalError, .protocolError, .alreadyResolved, .unknown:
            let lower = error.message.lowercased()
            if lower.contains("sidecar") || lower.contains("hermes") || lower.contains("unavailable") {
                return "\(assistantDisplayName)服务暂时不可用，请稍后重试"
            }
            if lower.contains("disconnect") || lower.contains("offline") {
                return "当前未连接 Hub，请检查网络后重试"
            }
            return "发送失败，请稍后重试"
        }
    }

    public static func localizedMessage(
        for error: Error,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) -> String {
        if let coreError = error as? KotoCoreError {
            switch coreError {
            case .readOnlyDisconnected:
                return "当前未连接 Hub，请检查网络后重试"
            case .timeout:
                return "操作超时，请稍后重试"
            case .transportClosed:
                return "连接已断开，请检查网络后重试"
            case .hubUnauthorized:
                return "Hub 凭证已失效，请前往设置重新配对"
            case .protocolIncompatible:
                return "客户端与 Hub 协议不兼容，请更新后重试"
            case .wire(let wireError):
                return localizedMessage(for: wireError, assistantDisplayName: assistantDisplayName)
            default:
                return "操作失败，请稍后重试"
            }
        }
        return "操作失败，请稍后重试"
    }
}
