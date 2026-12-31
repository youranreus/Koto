import Foundation
import KotoProtocol
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
#endif

// MARK: - Cross-Platform APNs Live Activity Attributes (ADR 0032 / Spec #179)

public enum KotoLiveActivityDefaults: Sendable {
    public static let defaultURL = "koto://sessions"
    public static let maxBannerRows = 5
    public static let maxExpandedRows = 3
    public static let runningStaleIntervalSeconds: TimeInterval = 10 * 60
    public static let waitingOrTerminalStaleIntervalSeconds: TimeInterval = 15 * 60
}

#if canImport(ActivityKit) && os(iOS)
/// Shared ActivityKit attributes contract used by Hub Push-to-Start, `KotoIOS`, and `KotoIOSWidgets`.
public struct KotoAgentActivityAttributes: ActivityAttributes, Sendable {
    public struct ContentState: Codable, Hashable, Sendable {
        /// JSON-encoded `KotoApnsActivityAggregateState`.
        public var props: String
        public var alertURL: String?

        public init(props: String) {
            self.props = props
        }
    }

    public var url: String?

    public init(url: String? = KotoLiveActivityDefaults.defaultURL) {
        self.url = url
    }
}
#endif

// MARK: - Notification & Live Activity Deep Link Parser

public enum KotoNotificationDeepLink: Sendable, Equatable {
    case codingSession(sessionId: String)
    case mindSession(sessionId: String)
    case sessionsList
    case approval(kind: KotoApprovalKind, approvalId: String)
    case approvalsList

    public static func parse(_ url: URL) -> KotoNotificationDeepLink? {
        parse(url.absoluteString)
    }

    public static func parse(_ raw: String) -> KotoNotificationDeepLink? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.lowercased().hasPrefix("koto://") else {
            return nil
        }

        let remainder = String(trimmed.dropFirst("koto://".count))
        let pathOnly = remainder.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first
            .map(String.init) ?? remainder
        let withoutFragment = pathOnly.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first
            .map(String.init) ?? pathOnly

        let rawSegments = withoutFragment
            .split(separator: "/", omittingEmptySubsequences: true)
            .map(String.init)
        guard let head = rawSegments.first?.lowercased() else {
            return nil
        }

        switch head {
        case "sessions":
            return .sessionsList

        case "session":
            guard rawSegments.count >= 2,
                  let decoded = decodeSegment(rawSegments[1]),
                  !decoded.isEmpty else {
                return nil
            }
            return .codingSession(sessionId: decoded)

        case "mind":
            guard rawSegments.count >= 2,
                  let decoded = decodeSegment(rawSegments[1]),
                  !decoded.isEmpty else {
                return nil
            }
            return .mindSession(sessionId: decoded)

        case "approval", "approvals":
            if rawSegments.count == 1 {
                return .approvalsList
            }
            guard rawSegments.count >= 3,
                  let kindSegment = decodeSegment(rawSegments[1]),
                  let approvalId = decodeSegment(rawSegments[2]),
                  !approvalId.isEmpty else {
                return nil
            }
            switch kindSegment.lowercased() {
            case "dispatch_proposal":
                return .approval(kind: .dispatchProposal, approvalId: approvalId)
            case "mind_approval":
                return .approval(kind: .mindApproval, approvalId: approvalId)
            case "mind_question":
                return .approval(kind: .mindQuestion, approvalId: approvalId)
            case "runtime_request":
                return .approval(kind: .runtimeRequest, approvalId: approvalId)
            default:
                return nil
            }

        case "machine":
            // Also support canonical koto://machine/<m>/project/<p>/session/<s>
            if rawSegments.count >= 6,
               rawSegments[2].lowercased() == "project",
               rawSegments[4].lowercased() == "session",
               let sessionId = decodeSegment(rawSegments[5]),
               !sessionId.isEmpty {
                return .codingSession(sessionId: sessionId)
            }
            return nil

        default:
            return nil
        }
    }

    private static func decodeSegment(_ raw: String) -> String? {
        let decoded = raw.removingPercentEncoding ?? raw
        let trimmed = decoded.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

// MARK: - Shared Live Activity Read-Only Presentation Model

/// Semantic visual tone mapped to `KotoDesignTokens.Colors` by `KotoIOSWidgets`.
public enum KotoLiveActivitySemanticTone: String, Sendable, Equatable, Hashable {
    case attention
    case danger
    case running
    case completed
    case stale
}

/// Semantic icon intent mapped to `KotoIconName` by `KotoIOSWidgets` (never SF Symbol strings).
public enum KotoLiveActivitySemanticIcon: String, Sendable, Equatable, Hashable {
    case approval
    case question
    case failed
    case running
    case starting
    case completed
    case stale
}

/// Compact Dynamic Island trailing slot representation.
public enum KotoLiveActivityCompactTrailing: Sendable, Equatable {
    case runningIndicator
    case label(String, tone: KotoLiveActivitySemanticTone)
}

public struct KotoLiveActivityRowPresentation: Sendable, Equatable, Identifiable {
    public let id: String
    public let kind: KotoApnsActivityRowKind
    public let title: String
    public let projectName: String?
    public let machineName: String?
    public let subtitle: String?
    public let phase: KotoApnsActivityPhase
    public let originalPhase: KotoApnsActivityPhase
    public let statusLabel: String
    public let tone: KotoLiveActivitySemanticTone
    public let icon: KotoLiveActivitySemanticIcon
    public let isDimmed: Bool
    public let updatedAt: String
    public let deepLink: String
    public let deepLinkURL: URL?

    public init(
        id: String,
        kind: KotoApnsActivityRowKind,
        title: String,
        projectName: String?,
        machineName: String?,
        subtitle: String?,
        phase: KotoApnsActivityPhase,
        originalPhase: KotoApnsActivityPhase,
        statusLabel: String,
        tone: KotoLiveActivitySemanticTone,
        icon: KotoLiveActivitySemanticIcon,
        isDimmed: Bool,
        updatedAt: String,
        deepLink: String
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.projectName = projectName
        self.machineName = machineName
        self.subtitle = subtitle
        self.phase = phase
        self.originalPhase = originalPhase
        self.statusLabel = statusLabel
        self.tone = tone
        self.icon = icon
        self.isDimmed = isDimmed
        self.updatedAt = updatedAt
        self.deepLink = deepLink
        self.deepLinkURL = URL(string: deepLink)
    }
}

/// Platform-independent presentation model decoded from `KotoAgentActivityAttributes.ContentState.props`.
/// Shared between `KotoCore`, `KotoIOS`, and `KotoIOSWidgets`.
public struct KotoLiveActivityPresentationModel: Sendable, Equatable {
    public let activeCount: Int
    public let attentionCount: Int
    public let hasFailed: Bool
    public let isStale: Bool
    public let updatedAt: String?
    public let rows: [KotoLiveActivityRowPresentation]
    public let leadingTone: KotoLiveActivitySemanticTone
    public let headerSummary: String
    public let mediumBannerSummary: String
    public let expandedStatusSummary: String
    public let minimalIcon: KotoLiveActivitySemanticIcon
    public let compactTrailing: KotoLiveActivityCompactTrailing
    public let deepLink: String
    public let deepLinkURL: URL?

    public var expandedRows: [KotoLiveActivityRowPresentation] {
        Array(rows.prefix(KotoLiveActivityDefaults.maxExpandedRows))
    }

    public var bannerRows: [KotoLiveActivityRowPresentation] {
        Array(rows.prefix(KotoLiveActivityDefaults.maxBannerRows))
    }

    public var primaryRow: KotoLiveActivityRowPresentation? {
        rows.first
    }

    public init(
        propsJSON: String,
        isStale: Bool = false,
        alertURL: String? = nil,
        fallbackURL: String? = KotoLiveActivityDefaults.defaultURL
    ) {
        let aggregate = Self.decodeProps(propsJSON)
        self.init(aggregate: aggregate, isStale: isStale, alertURL: alertURL, fallbackURL: fallbackURL)
    }

    public init(
        aggregate: KotoApnsActivityAggregateState?,
        isStale: Bool = false,
        alertURL: String? = nil,
        fallbackURL: String? = KotoLiveActivityDefaults.defaultURL
    ) {
        self.isStale = isStale
        self.updatedAt = aggregate?.updatedAt

        let rawRows = aggregate?.activities ?? []
        let mappedRows: [KotoLiveActivityRowPresentation] = rawRows.map { row in
            let effectivePhase = Self.effectivePhase(for: row.phase, isStale: isStale)
            let isDimmed = effectivePhase == .stale
            return KotoLiveActivityRowPresentation(
                id: row.rowKey,
                kind: row.kind,
                title: row.title,
                projectName: row.projectName,
                machineName: row.machineName,
                subtitle: row.subtitle,
                phase: effectivePhase,
                originalPhase: row.phase,
                statusLabel: Self.statusLabel(for: effectivePhase),
                tone: Self.tone(for: effectivePhase),
                icon: Self.icon(for: effectivePhase),
                isDimmed: isDimmed,
                updatedAt: row.updatedAt,
                deepLink: row.deepLink
            )
        }

        let sortedRows = mappedRows.sorted { lhs, rhs in
            let lp = Self.priority(for: lhs.phase)
            let rp = Self.priority(for: rhs.phase)
            if lp != rp {
                return lp < rp
            }
            let lt = Self.parseISO8601(lhs.updatedAt)
            let rt = Self.parseISO8601(rhs.updatedAt)
            if let lt, let rt, lt != rt {
                return lt > rt
            }
            return lhs.id < rhs.id
        }

        let boundedRows = Array(sortedRows.prefix(KotoLiveActivityDefaults.maxBannerRows))
        self.rows = boundedRows

        let computedAttention = boundedRows.filter {
            $0.phase == .waitingForApproval || $0.phase == .waitingForInput
        }.count
        let computedHasFailed = boundedRows.contains { $0.phase == .failed }
        let effectiveActiveCount = isStale ? 0 : max(0, aggregate?.activeCount ?? 0)

        self.attentionCount = computedAttention
        self.hasFailed = computedHasFailed
        self.activeCount = effectiveActiveCount

        if let top = boundedRows.first {
            self.leadingTone = top.tone
        } else if isStale {
            self.leadingTone = .stale
        } else if effectiveActiveCount > 0 {
            self.leadingTone = .running
        } else {
            self.leadingTone = .completed
        }

        if computedAttention > 0 {
            self.headerSummary = "\(computedAttention) 项待处理"
        } else if effectiveActiveCount > 0 {
            self.headerSummary = "\(effectiveActiveCount) 个会话运行中"
        } else if computedHasFailed {
            self.headerSummary = "执行失败"
        } else if isStale {
            self.headerSummary = "状态已过期"
        } else {
            self.headerSummary = "会话已完成"
        }

        if effectiveActiveCount > 0 && computedAttention > 0 {
            self.mediumBannerSummary = "\(effectiveActiveCount) 个会话运行中 · \(computedAttention) 项待处理"
        } else if effectiveActiveCount > 0 {
            self.mediumBannerSummary = "\(effectiveActiveCount) 个会话运行中"
        } else if computedAttention > 0 {
            self.mediumBannerSummary = "\(computedAttention) 项待处理"
        } else if computedHasFailed {
            self.mediumBannerSummary = "执行失败"
        } else if isStale {
            self.mediumBannerSummary = "状态已过期"
        } else {
            self.mediumBannerSummary = "会话已完成"
        }

        if effectiveActiveCount > 0 {
            self.expandedStatusSummary = "进行中"
        } else if computedHasFailed {
            self.expandedStatusSummary = "执行失败"
        } else if isStale {
            self.expandedStatusSummary = "状态已过期"
        } else {
            self.expandedStatusSummary = "会话已完成"
        }

        if let rowIcon = boundedRows.first?.icon {
            self.minimalIcon = rowIcon
        } else if isStale {
            self.minimalIcon = .stale
        } else if effectiveActiveCount > 0 {
            self.minimalIcon = .running
        } else {
            self.minimalIcon = .completed
        }

        if let top = boundedRows.first {
            switch top.phase {
            case .waitingForApproval:
                self.compactTrailing = .label("等待审批", tone: .attention)
            case .waitingForInput:
                self.compactTrailing = .label("等待回复", tone: .attention)
            case .failed:
                self.compactTrailing = .label("失败", tone: .danger)
            case .running, .starting:
                self.compactTrailing = .runningIndicator
            case .stale:
                self.compactTrailing = .label("状态过期", tone: .stale)
            case .completed, .unknown:
                self.compactTrailing = effectiveActiveCount > 0
                    ? .runningIndicator
                    : .label("已完成", tone: .completed)
            }
        } else if effectiveActiveCount > 0 {
            self.compactTrailing = .runningIndicator
        } else if isStale {
            self.compactTrailing = .label("状态过期", tone: .stale)
        } else {
            self.compactTrailing = .label("已完成", tone: .completed)
        }

        let normalizedFallback = fallbackURL?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedLink: String
        if let alertURL, KotoNotificationDeepLink.parse(alertURL) != nil {
            resolvedLink = alertURL
        } else if let firstLink = boundedRows.first?.deepLink.trimmingCharacters(in: .whitespacesAndNewlines),
           !firstLink.isEmpty {
            resolvedLink = firstLink
        } else if let normalizedFallback, !normalizedFallback.isEmpty {
            resolvedLink = normalizedFallback
        } else {
            resolvedLink = KotoLiveActivityDefaults.defaultURL
        }
        self.deepLink = resolvedLink
        self.deepLinkURL = URL(string: resolvedLink)
    }

    // MARK: - Encoding / Decoding & Phase Mapping

    public static func encodeProps(_ aggregate: KotoApnsActivityAggregateState) -> String? {
        guard let data = try? JSONEncoder().encode(aggregate) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    public static func decodeProps(_ propsJSON: String) -> KotoApnsActivityAggregateState? {
        let trimmed = propsJSON.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let data = trimmed.data(using: .utf8) else {
            return nil
        }
        return try? JSONDecoder().decode(KotoApnsActivityAggregateState.self, from: data)
    }

    public static func effectivePhase(
        for phase: KotoApnsActivityPhase,
        isStale: Bool
    ) -> KotoApnsActivityPhase {
        guard isStale else { return phase }
        switch phase {
        case .completed, .failed:
            return phase
        case .waitingForApproval, .waitingForInput, .running, .starting, .stale, .unknown:
            return .stale
        }
    }

    public static func priority(for phase: KotoApnsActivityPhase) -> Int {
        switch phase {
        case .waitingForApproval, .waitingForInput:
            return 0
        case .failed:
            return 1
        case .starting, .running:
            return 2
        case .completed, .stale, .unknown:
            return 3
        }
    }

    public static func statusLabel(for phase: KotoApnsActivityPhase) -> String {
        switch phase {
        case .waitingForApproval:
            return "等待审批"
        case .waitingForInput:
            return "等待回复"
        case .failed:
            return "失败"
        case .running:
            return "运行中"
        case .starting:
            return "连接中"
        case .completed:
            return "已完成"
        case .stale, .unknown:
            return "状态过期"
        }
    }

    public static func tone(for phase: KotoApnsActivityPhase) -> KotoLiveActivitySemanticTone {
        switch phase {
        case .waitingForApproval, .waitingForInput:
            return .attention
        case .failed:
            return .danger
        case .running, .starting:
            return .running
        case .completed:
            return .completed
        case .stale, .unknown:
            return .stale
        }
    }

    public static func icon(for phase: KotoApnsActivityPhase) -> KotoLiveActivitySemanticIcon {
        switch phase {
        case .waitingForApproval:
            return .approval
        case .waitingForInput:
            return .question
        case .failed:
            return .failed
        case .running:
            return .running
        case .starting:
            return .starting
        case .completed:
            return .completed
        case .stale, .unknown:
            return .stale
        }
    }

    private static func parseISO8601(_ value: String) -> Date? {
        let withFractional = ISO8601DateFormatter()
        withFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let parsed = withFractional.date(from: value) {
            return parsed
        }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: value)
    }
}

// MARK: - Live Activity Controller Seam (Isolates ActivityKit for Headless Tests & macOS)

/// Testable protocol seam isolating iOS `ActivityKit` from `ApnsNotificationCoordinator`.
public protocol LiveActivityControlling: Sendable {
    func areLiveActivitiesEnabled() -> Bool
    func observePushToStartTokens(_ handler: @escaping @Sendable (String) -> Void)
    func observeActivityPushTokens(_ handler: @escaping @Sendable (String, String) -> Void)
    func activeActivityIds() -> [String]
    func currentProps(for activityId: String) -> String?
    func pushToken(for activityId: String) -> String?
    func startActivity(propsJson: String, staleDate: Date?) async -> String?
    func updateActivity(activityId: String, propsJson: String, staleDate: Date?) async
    func endAllActivities() async
    func dismissEndedActivities() async
}

/// Default no-op Live Activity controller for macOS and headless test environments.
public struct NoOpLiveActivityController: LiveActivityControlling, Sendable {
    public init() {}

    public func areLiveActivitiesEnabled() -> Bool { false }
    public func observePushToStartTokens(_ handler: @escaping @Sendable (String) -> Void) {}
    public func observeActivityPushTokens(_ handler: @escaping @Sendable (String, String) -> Void) {}
    public func activeActivityIds() -> [String] { [] }
    public func currentProps(for activityId: String) -> String? { nil }
    public func pushToken(for activityId: String) -> String? { nil }
    public func startActivity(propsJson: String, staleDate: Date?) async -> String? { nil }
    public func updateActivity(activityId: String, propsJson: String, staleDate: Date?) async {}
    public func endAllActivities() async {}
    public func dismissEndedActivities() async {}
}
