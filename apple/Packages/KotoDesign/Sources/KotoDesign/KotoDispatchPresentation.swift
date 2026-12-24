import Foundation
import KotoCore
import KotoProtocol
import SwiftUI

// MARK: - Dispatch Policy Tightening & Ceiling Helpers (ADR-0005)

public enum KotoDispatchPolicyPresentation: Sendable {
    public static let allAuthorizationLevels: [KotoAuthorizationLevel] = [
        .contextOnly,
        .readOnly,
        .approveRequired,
        .autoDispatch,
    ]

    public static func rank(of level: KotoAuthorizationLevel) -> Int {
        switch level {
        case .contextOnly: return 0
        case .readOnly: return 1
        case .approveRequired: return 2
        case .autoDispatch: return 3
        case .unknown: return Int.max
        }
    }

    public static func isAllowed(
        _ level: KotoAuthorizationLevel,
        ceiling: KotoAuthorizationLevel
    ) -> Bool {
        if case .unknown = level { return false }
        return rank(of: level) <= rank(of: normalizeOrFailClosed(ceiling))
    }

    public static func clamped(
        _ level: KotoAuthorizationLevel,
        ceiling: KotoAuthorizationLevel
    ) -> KotoAuthorizationLevel {
        let normalizedCeiling = normalizeOrFailClosed(ceiling)
        return isAllowed(level, ceiling: normalizedCeiling) ? level : normalizedCeiling
    }

    /// Returns only authorization levels strictly <= `ceiling` (prevents UI from ever proposing an escalation).
    public static func allowedAuthorizationLevels(
        ceiling: KotoAuthorizationLevel
    ) -> [KotoAuthorizationLevel] {
        let normalizedCeiling = normalizeOrFailClosed(ceiling)
        return allAuthorizationLevels.filter { rank(of: $0) <= rank(of: normalizedCeiling) }
    }

    /// Returns only `RuntimeMode` values strictly <= `ceiling` (for `mindMaxRuntimeMode` caps).
    public static func allowedRuntimeModes(
        ceiling: KotoRuntimeMode
    ) -> [KotoRuntimeMode] {
        KotoStrategyPolicy.allRuntimeModes.filter {
            KotoStrategyPolicy.isAllowed($0, ceiling: ceiling)
        }
    }

    /// Returns `RuntimeMode` values allowed by both `ceiling` and the target Harness capabilities.
    public static func allowedRuntimeModes(
        for harnessId: KotoHarnessId?,
        capabilities: KotoHarnessCapabilities? = nil,
        ceiling: KotoRuntimeMode
    ) -> [KotoRuntimeMode] {
        KotoStrategyPolicy.allowedRuntimeModes(
            for: harnessId,
            capabilities: capabilities,
            ceiling: ceiling
        )
    }

    public static func effectiveMachineAuthorizationLevel(
        for machine: KotoMachineState,
        isPanicLocked: Bool
    ) -> KotoAuthorizationLevel {
        let ceiling = normalizeOrFailClosed(machine.localCeiling)
        if isPanicLocked || machine.panicLocked == true {
            return clamped(.readOnly, ceiling: ceiling)
        }
        return clamped(machine.effectiveAuthorizationLevel ?? ceiling, ceiling: ceiling)
    }

    public static func effectiveMachineMindMaxRuntimeMode(
        for machine: KotoMachineState
    ) -> KotoRuntimeMode {
        KotoStrategyPolicy.clamped(
            machine.effectiveMindMaxRuntimeMode ?? machine.mindMaxRuntimeMode,
            ceiling: machine.mindMaxRuntimeMode
        )
    }

    public static func effectiveProjectAuthorizationLevel(
        project: KotoProject,
        machine: KotoMachineState?,
        isPanicLocked: Bool
    ) -> KotoAuthorizationLevel {
        let machineCeiling: KotoAuthorizationLevel = machine.map {
            effectiveMachineAuthorizationLevel(for: $0, isPanicLocked: isPanicLocked)
        } ?? .readOnly
        return clamped(project.authorizationLevel ?? machineCeiling, ceiling: machineCeiling)
    }

    public static func effectiveProjectMindMaxRuntimeMode(
        project: KotoProject,
        machine: KotoMachineState?
    ) -> KotoRuntimeMode {
        var ceiling = machine.map { effectiveMachineMindMaxRuntimeMode(for: $0) } ?? .approvalRequired
        if let projectMax = project.maxRuntimeMode {
            ceiling = KotoStrategyPolicy.clamped(ceiling, ceiling: projectMax)
        }
        return KotoStrategyPolicy.clamped(project.mindMaxRuntimeMode ?? ceiling, ceiling: ceiling)
    }

    public static func shortLabel(for level: KotoAuthorizationLevel) -> String {
        switch level {
        case .contextOnly: return "仅上下文"
        case .readOnly: return "只读"
        case .approveRequired: return "需审批"
        case .autoDispatch: return "自动派发"
        case .unknown(let raw): return raw
        }
    }

    public static func rawLabel(for level: KotoAuthorizationLevel) -> String {
        switch level {
        case .contextOnly: return "context-only"
        case .readOnly: return "read-only"
        case .approveRequired: return "approve-required"
        case .autoDispatch: return "auto-dispatch"
        case .unknown(let raw): return raw
        }
    }

    public static func displayLabel(for level: KotoAuthorizationLevel) -> String {
        if case .unknown(let raw) = level {
            return raw
        }
        return shortLabel(for: level)
    }

    public static func description(for level: KotoAuthorizationLevel) -> String {
        switch level {
        case .contextOnly: return "仅共享索引上下文，禁止在线读取源码与跨设备派发"
        case .readOnly: return "允许在线只读查看源码与 Git 状态，禁止跨设备派发"
        case .approveRequired: return "跨设备写操作会生成 15 分钟有效的派发请求，经批准后执行"
        case .autoDispatch: return "在安全护栏内自动派发受管 Worktree 编码任务"
        case .unknown(let raw): return raw
        }
    }

    public static func tint(for level: KotoAuthorizationLevel) -> Color {
        switch level {
        case .contextOnly: return KotoDesignTokens.Colors.statusOffline
        case .readOnly: return KotoDesignTokens.Colors.textSecondary
        case .approveRequired: return KotoDesignTokens.Colors.statusAttention
        case .autoDispatch: return KotoDesignTokens.accentColor
        case .unknown: return KotoDesignTokens.Colors.statusOffline
        }
    }

    private static func normalizeOrFailClosed(_ level: KotoAuthorizationLevel) -> KotoAuthorizationLevel {
        if case .unknown = level {
            return .readOnly
        }
        return level
    }
}

// MARK: - Dispatch Proposal Presentation (TTL Countdown, Labels, Workspace & Gating)

public struct KotoDispatchProposalCountdown: Sendable, Equatable {
    public let text: String
    public let remainingSeconds: Int
    public let isExpired: Bool
    public let isUrgent: Bool

    public init(text: String, remainingSeconds: Int, isExpired: Bool, isUrgent: Bool) {
        self.text = text
        self.remainingSeconds = remainingSeconds
        self.isExpired = isExpired
        self.isUrgent = isUrgent
    }
}

public enum KotoDispatchProposalPresentation: Sendable {
    public static func actionLabel(for action: KotoDispatchProposalAction) -> String {
        switch action {
        case .createCodingSession: return "新建会话"
        case .continueCodingSession: return "续写会话"
        case .handoffCodingSession: return "跨设备或切换智能体交接"
        case .interruptCodingSession: return "中断会话"
        case .unknown(let raw): return raw
        }
    }

    public static func actionIcon(for action: KotoDispatchProposalAction) -> KotoIconName {
        switch action {
        case .createCodingSession: return .messageSquarePlus
        case .continueCodingSession: return .redo2
        case .handoffCodingSession: return .arrowLeftRight
        case .interruptCodingSession: return .circleStop
        case .unknown: return .shieldAlert
        }
    }

    public static func actionIconVariant(for action: KotoDispatchProposalAction) -> KubaiLineVariant {
        switch action {
        case .createCodingSession, .interruptCodingSession, .unknown:
            return .fill
        case .continueCodingSession, .handoffCodingSession:
            return .outline
        }
    }

    public static func statusPresentation(
        for status: KotoDispatchProposalStatus
    ) -> (label: String, tint: Color) {
        switch status {
        case .pending:
            return ("待审批", KotoDesignTokens.Colors.statusAttention)
        case .approved:
            return ("已批准", KotoDesignTokens.Colors.statusOnline)
        case .rejected:
            return ("已拒绝", KotoDesignTokens.Colors.statusDanger)
        case .expired:
            return ("已过期", KotoDesignTokens.Colors.statusOffline)
        case .cancelled:
            return ("已作废", KotoDesignTokens.Colors.statusDanger)
        case .unknown(let raw):
            return (raw, KotoDesignTokens.Colors.statusOffline)
        }
    }

    public static func workspaceTargetLabel(for target: KotoDispatchWorkspaceTarget) -> String {
        switch target {
        case .main: return "主工作区"
        case .newWorktree: return "新建 Worktree"
        case .existingWorktree: return "受管 Worktree"
        case .unknown(let raw): return raw
        }
    }

    public static func workspaceSummary(
        for workspace: KotoDispatchProposalWorkspace,
        worktreePath: String? = nil
    ) -> String {
        var parts: [String] = [workspaceTargetLabel(for: workspace.target)]
        if let branch = workspace.branch, !branch.isEmpty {
            parts.append("分支 \(branch)")
        } else if let createBranch = workspace.createWorktree?.branch, !createBranch.isEmpty {
            parts.append("新分支 \(createBranch)")
        }
        if let dirty = workspace.dirty {
            if dirty {
                if let count = workspace.changedFilesCount, count > 0 {
                    parts.append("有 \(count) 处未提交更改")
                } else {
                    parts.append("有未提交更改")
                }
            } else {
                parts.append("工作区干净")
            }
        }
        if let path = worktreePath?.trimmingCharacters(in: .whitespacesAndNewlines), !path.isEmpty {
            parts.append(path)
        }
        return parts.joined(separator: " · ")
    }

    public static func ttlCountdown(
        expiresAt: String,
        now: Date = Date()
    ) -> KotoDispatchProposalCountdown {
        guard let expiresDate = KotoStore.parseDispatchISO8601(expiresAt) else {
            return KotoDispatchProposalCountdown(
                text: "15 分钟内有效",
                remainingSeconds: 900,
                isExpired: false,
                isUrgent: false
            )
        }
        let delta = Int(floor(expiresDate.timeIntervalSince(now)))
        if delta <= 0 {
            return KotoDispatchProposalCountdown(
                text: "已过期",
                remainingSeconds: 0,
                isExpired: true,
                isUrgent: true
            )
        }
        let minutes = delta / 60
        let seconds = delta % 60
        let formatted: String
        if minutes > 0 {
            formatted = String(format: "剩余 %d 分 %02d 秒", minutes, seconds)
        } else {
            formatted = "剩余 \(seconds) 秒"
        }
        return KotoDispatchProposalCountdown(
            text: formatted,
            remainingSeconds: delta,
            isExpired: false,
            isUrgent: delta < 180
        )
    }

    public static func approvalBlockReason(
        isHubConnected: Bool,
        isTargetMachineOnline: Bool,
        isTargetMachinePanicLocked: Bool,
        isExpired: Bool
    ) -> String? {
        if !isHubConnected {
            return "Hub 未连接，当前处于离线只读模式，无法审批或派发"
        }
        if isExpired {
            return "派发请求已超过 15 分钟有效期，已自动失效"
        }
        if isTargetMachinePanicLocked {
            return "目标设备处于紧急停止锁定状态，请先解除锁定"
        }
        if !isTargetMachineOnline {
            return "目标设备当前离线，暂不可批准跨设备派发（可选择拒绝）"
        }
        return nil
    }
}
