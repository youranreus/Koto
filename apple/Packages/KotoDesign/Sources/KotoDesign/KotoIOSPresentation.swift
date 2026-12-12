import Foundation
import KotoCore
import KotoProtocol
import SwiftUI

// MARK: - iOS 26 Navigation Tabs (docs/spec/koto-v1.md §5.2 & Issue #13)

/// Top-level 3-tab navigation model for `KotoIOS`.
public enum KotoIOSTab: String, CaseIterable, Identifiable, Sendable {
    case mind
    case task
    case sessions

    public var id: String { rawValue }

    /// Compact label inside the floating bottom 3-tab Liquid Glass capsule.
    public var tabTitle: String {
        switch self {
        case .mind: return "Mind"
        case .task: return "Task"
        case .sessions: return "会话"
        }
    }

    /// Left-aligned top Liquid Glass header capsule title.
    public var headerTitle: String {
        switch self {
        case .mind: return "Mind"
        case .task: return "Task 看板"
        case .sessions: return "多机实时监看"
        }
    }

    public var systemImage: String {
        switch self {
        case .mind: return "sparkles"
        case .task: return "checklist"
        case .sessions: return "laptopcomputer.and.iphone"
        }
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
            self.accessibilityLabel = "审批中心，共 \(total) 项待审批（\(proposals) 项跨机派发，\(requests) 项会话权限）"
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
