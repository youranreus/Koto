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
    public static func isSettled(_ status: KotoCodingSessionStatus) -> Bool {
        status == .settled || status == .archived
    }

    public static func group(for session: KotoCodingSession) -> KotoSessionSidebarGroup {
        if session.pendingRuntimeRequestCount > 0 {
            return .needsAttention
        }
        switch session.status {
        case .awaitingApproval, .failed, .interrupted:
            return .needsAttention
        case .settled, .archived:
            return .completed
        case .running, .idle, .unknown:
            return .inProgress
        }
    }

    public static func sections(
        sessions: [KotoCodingSession],
        projectsById: [String: KotoProject],
        machinesById: [String: KotoMachineState] = [:],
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
            if let branch = session.branch, branch.lowercased().contains(needle) {
                return true
            }
            if let project = projectsById[session.projectId],
               project.name.lowercased().contains(needle) || project.rootPath.lowercased().contains(needle) {
                return true
            }
            if session.machineId.lowercased().contains(needle) {
                return true
            }
            if let machine = machinesById[session.machineId],
               machine.name.lowercased().contains(needle) {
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

    /// Builds grouped command-palette search results with deterministic flat indices and `⌘1`–`⌘9` shortcut slots.
    public static func searchResult(
        sessions: [KotoCodingSession],
        projectsById: [String: KotoProject],
        machinesById: [String: KotoMachineState] = [:],
        searchQuery: String
    ) -> KotoSessionSearchResult {
        let grouped = sections(
            sessions: sessions,
            projectsById: projectsById,
            machinesById: machinesById,
            searchQuery: searchQuery
        )

        var flatItems: [KotoSessionSearchItem] = []
        var resultSections: [KotoSessionSearchSection] = []
        var nextIndex = 0

        for section in grouped {
            var sectionItems: [KotoSessionSearchItem] = []
            sectionItems.reserveCapacity(section.sessions.count)
            for session in section.sessions {
                let shortcut = nextIndex < 9 ? (nextIndex + 1) : nil
                let item = KotoSessionSearchItem(
                    session: session,
                    globalIndex: nextIndex,
                    shortcutNumber: shortcut
                )
                sectionItems.append(item)
                flatItems.append(item)
                nextIndex += 1
            }
            resultSections.append(
                KotoSessionSearchSection(group: section.group, items: sectionItems)
            )
        }

        return KotoSessionSearchResult(sections: resultSections, flatItems: flatItems)
    }
}

public struct KotoSessionSearchItem: Sendable, Equatable, Identifiable {
    public let session: KotoCodingSession
    public let globalIndex: Int
    public let shortcutNumber: Int?

    public var id: String { session.sessionId }

    public init(session: KotoCodingSession, globalIndex: Int, shortcutNumber: Int?) {
        self.session = session
        self.globalIndex = globalIndex
        self.shortcutNumber = shortcutNumber
    }
}

public struct KotoSessionSearchSection: Sendable, Equatable, Identifiable {
    public let group: KotoSessionSidebarGroup
    public let items: [KotoSessionSearchItem]

    public var id: String { group.id }

    public init(group: KotoSessionSidebarGroup, items: [KotoSessionSearchItem]) {
        self.group = group
        self.items = items
    }
}

public struct KotoSessionSearchResult: Sendable, Equatable {
    public let sections: [KotoSessionSearchSection]
    public let flatItems: [KotoSessionSearchItem]

    public var isEmpty: Bool { flatItems.isEmpty }

    public init(sections: [KotoSessionSearchSection], flatItems: [KotoSessionSearchItem]) {
        self.sections = sections
        self.flatItems = flatItems
    }
}

/// Pure formatting helpers for compact 2-line sidebar session rows and the `⌘K` search palette.
public enum KotoSidebarSessionPresentation: Sendable {
    public static func rowMetadataText(
        projectName: String,
        machineName: String,
        isRemoteOffline: Bool
    ) -> String {
        let base = "\(projectName) · \(machineName)"
        return isRemoteOffline ? "\(base) · 离线" : base
    }

    public static func searchSubtitleText(
        projectName: String,
        machineName: String,
        branch: String?,
        isRemoteOffline: Bool
    ) -> String {
        var parts = [projectName, machineName]
        if let branch {
            let trimmed = branch.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                parts.append(trimmed)
            }
        }
        if isRemoteOffline {
            parts.append("离线")
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Dual-Axis Strategy Policy & Ceiling Enforcement

public enum KotoStrategyPolicy: Sendable {
    public static let allRuntimeModes: [KotoRuntimeMode] = [
        .approvalRequired,
        .autoAcceptEdits,
        .auto,
        .fullAccess,
    ]

    public static let allInteractionModes: [KotoInteractionMode] = [
        .`default`,
        .plan,
    ]

    public static func supports(_ mode: KotoRuntimeMode, availableModes: [String]?) -> Bool {
        guard let availableModes else { return true }
        switch mode {
        case .approvalRequired, .fullAccess: return availableModes.contains("default")
        case .autoAcceptEdits: return availableModes.contains("accept-edits")
        case .auto: return availableModes.contains("auto")
        case .unknown: return false
        }
    }

    public static func supportsInteraction(_ mode: KotoInteractionMode, availableModes: [String]?) -> Bool {
        guard let availableModes else { return true }
        switch mode {
        case .default: return true
        case .plan: return availableModes.contains("plan")
        case .unknown: return false
        }
    }

    public static func rank(of mode: KotoRuntimeMode) -> Int {
        switch mode {
        case .approvalRequired: return 0
        case .autoAcceptEdits: return 1
        case .auto: return 2
        case .fullAccess: return 3
        case .unknown: return Int.max
        }
    }

    /// Computes the effective maximum `RuntimeMode` allowed by the Machine and Project ceilings.
    /// Fails closed to `.approvalRequired` when `machineMax` has not yet been fetched.
    public static func effectiveMaxRuntimeMode(
        machineMax: KotoRuntimeMode?,
        projectMax: KotoRuntimeMode?,
        origin: KotoSessionOrigin = .user,
        mindMax: KotoRuntimeMode? = nil
    ) -> KotoRuntimeMode {
        var ceiling = normalizeOrFailClosed(machineMax)
        if let projectMax {
            let normalizedProject = normalizeOrFailClosed(projectMax)
            if rank(of: normalizedProject) < rank(of: ceiling) {
                ceiling = normalizedProject
            }
        }
        if origin == .mind, let mindMax {
            let normalizedMind = normalizeOrFailClosed(mindMax)
            if rank(of: normalizedMind) < rank(of: ceiling) {
                ceiling = normalizedMind
            }
        }
        return ceiling
    }

    public static func isAllowed(_ mode: KotoRuntimeMode, ceiling: KotoRuntimeMode) -> Bool {
        if case .unknown = mode { return false }
        return rank(of: mode) <= rank(of: normalizeOrFailClosed(ceiling))
    }

    public static func clamped(_ mode: KotoRuntimeMode, ceiling: KotoRuntimeMode) -> KotoRuntimeMode {
        let normalizedCeiling = normalizeOrFailClosed(ceiling)
        return isAllowed(mode, ceiling: normalizedCeiling) ? mode : normalizedCeiling
    }

    public static func icon(for mode: KotoRuntimeMode) -> KotoIconName {
        switch mode {
        case .approvalRequired, .unknown: return .shield
        case .autoAcceptEdits: return .pencil
        case .auto: return .terminal
        case .fullAccess: return .laugh
        }
    }

    public static func displayName(for mode: KotoRuntimeMode) -> String {
        switch mode {
        case .approvalRequired: return "需审批"
        case .autoAcceptEdits: return "自动改文件"
        case .auto: return "自动执行"
        case .fullAccess: return "完全访问"
        case .unknown(let raw): return raw
        }
    }

    public static func shortDescription(for mode: KotoRuntimeMode) -> String {
        switch mode {
        case .approvalRequired: return "高危工具与命令逐项确认"
        case .autoAcceptEdits: return "文件编辑自动批准，命令仍需确认"
        case .auto: return "常规工具自动执行"
        case .fullAccess: return "无拦截完全权限"
        case .unknown(let raw): return raw
        }
    }

    public static func displayName(for mode: KotoInteractionMode) -> String {
        switch mode {
        case .`default`: return "默认"
        case .plan: return "计划"
        case .unknown(let raw): return raw
        }
    }

    public static func shortDescription(for mode: KotoInteractionMode) -> String {
        switch mode {
        case .`default`: return "直接推进实现与执行"
        case .plan: return "先输出方案与步骤，确认后再改"
        case .unknown(let raw): return raw
        }
    }

    private static func normalizeOrFailClosed(_ mode: KotoRuntimeMode?) -> KotoRuntimeMode {
        guard let mode else { return .approvalRequired }
        if case .unknown = mode { return .approvalRequired }
        return mode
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
        case .newSession:
            return "__new_session__"
        }
    }
}

public struct KotoComposerGateState: Sendable, Equatable {
    public let canSend: Bool
    public let isReadOnly: Bool
    public let willQueueNextTurn: Bool
    public let willSteerActiveTurn: Bool
    public let offlineNotice: String?
    public let draftWorkspaceError: String?
    public let placeholder: String

    public init(
        canSend: Bool,
        isReadOnly: Bool,
        willQueueNextTurn: Bool = false,
        willSteerActiveTurn: Bool = false,
        offlineNotice: String?,
        draftWorkspaceError: String? = nil,
        placeholder: String
    ) {
        self.canSend = canSend
        self.isReadOnly = isReadOnly
        self.willQueueNextTurn = willQueueNextTurn
        self.willSteerActiveTurn = willSteerActiveTurn
        self.offlineNotice = offlineNotice
        self.draftWorkspaceError = draftWorkspaceError
        self.placeholder = placeholder
    }

    public static func evaluate(
        connectionState: ConnectionRouterState,
        draftText: String,
        target: KotoComposerTarget,
        isSubmitting: Bool = false,
        isRunningTurn: Bool = false,
        supportsSteerTurn: Bool = false,
        queuedTurnCount: Int = 0,
        pendingAttachmentCount: Int = 0,
        isUploadingAttachments: Bool = false,
        isDraftWorkspaceValid: Bool = true,
        draftWorkspaceError: String? = nil
    ) -> KotoComposerGateState {
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasPayload = !trimmed.isEmpty || pendingAttachmentCount > 0

        let isReadOnly = !connectionState.isConnected
        let offlineNotice: String?
        switch connectionState {
        case .connected:
            offlineNotice = nil
        case .connecting:
            offlineNotice = "正在连接本机后台服务，草稿已保留…"
        case .reconnecting:
            offlineNotice = "本机后台服务已离线，正在自动重连（只读浏览缓存，草稿已保留）"
        case .disconnected:
            offlineNotice = "本机后台服务未运行，当前为只读缓存浏览（草稿已保留）"
        case .incompatible(let err):
            offlineNotice = "协议版本不兼容：\(err.message)"
        }

        let willQueueNextTurn: Bool
        let willSteerActiveTurn: Bool
        let placeholder: String
        switch target {
        case .existingSession:
            willSteerActiveTurn = isRunningTurn && supportsSteerTurn
            willQueueNextTurn = isRunningTurn && !supportsSteerTurn
            if isReadOnly {
                placeholder = "本机后台服务离线，输入内容将作为草稿保留…"
            } else if willSteerActiveTurn {
                placeholder = "回合执行中，输入消息将原地纠偏当前回合…"
            } else if willQueueNextTurn {
                placeholder = queuedTurnCount > 0
                    ? "已有 \(queuedTurnCount) 条排队，继续输入将排队为下一轮…"
                    : "回合执行中，输入消息将排队为下一轮…"
            } else {
                placeholder = "继续输入指令…"
            }
        case .newSession(let projectId):
            willQueueNextTurn = false
            willSteerActiveTurn = false
            if projectId == nil {
                placeholder = "请先添加并选择项目…"
            } else {
                placeholder = isReadOnly ? "本机后台服务离线，首轮草稿将保留…" : "输入首条指令，Enter 发送…"
            }
        }

        let hasValidTarget: Bool
        let effectiveWorkspaceError: String?
        switch target {
        case .existingSession:
            hasValidTarget = true
            effectiveWorkspaceError = nil
        case .newSession(let projectId):
            hasValidTarget = projectId != nil && isDraftWorkspaceValid
            effectiveWorkspaceError = (projectId != nil && !isDraftWorkspaceValid) ? draftWorkspaceError : nil
        }

        let canSend = !isReadOnly && !isSubmitting && !isUploadingAttachments && hasValidTarget && hasPayload

        return KotoComposerGateState(
            canSend: canSend,
            isReadOnly: isReadOnly,
            willQueueNextTurn: willQueueNextTurn,
            willSteerActiveTurn: willSteerActiveTurn,
            offlineNotice: offlineNotice,
            draftWorkspaceError: effectiveWorkspaceError,
            placeholder: placeholder
        )
    }

    /// Multi-machine-aware gate evaluation for local loopback AND Hub-routed remote Coding Sessions.
    /// When `isTargetLocalMachine == true`, delegates verbatim to `evaluate(...)` to guarantee zero regression in pure local mode.
    public static func evaluateForTargetMachine(
        isTargetLocalMachine: Bool,
        localConnectionState: ConnectionRouterState,
        hubConnectionState: HubConnectionState,
        targetMachineName: String?,
        targetMachineStatus: KotoMachineStatus?,
        draftText: String,
        target: KotoComposerTarget,
        isSubmitting: Bool = false,
        isRunningTurn: Bool = false,
        supportsSteerTurn: Bool = false,
        queuedTurnCount: Int = 0,
        pendingAttachmentCount: Int = 0,
        isUploadingAttachments: Bool = false,
        isDraftWorkspaceValid: Bool = true,
        draftWorkspaceError: String? = nil
    ) -> KotoComposerGateState {
        if isTargetLocalMachine {
            return evaluate(
                connectionState: localConnectionState,
                draftText: draftText,
                target: target,
                isSubmitting: isSubmitting,
                isRunningTurn: isRunningTurn,
                supportsSteerTurn: supportsSteerTurn,
                queuedTurnCount: queuedTurnCount,
                pendingAttachmentCount: pendingAttachmentCount,
                isUploadingAttachments: isUploadingAttachments,
                isDraftWorkspaceValid: isDraftWorkspaceValid,
                draftWorkspaceError: draftWorkspaceError
            )
        }

        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasPayload = !trimmed.isEmpty || pendingAttachmentCount > 0
        let machineLabel = targetMachineName?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            ? targetMachineName!
            : "远程设备"

        let isReadOnly: Bool
        let offlineNotice: String?
        if !hubConnectionState.isConnected {
            isReadOnly = true
            switch hubConnectionState {
            case .connecting:
                offlineNotice = "正在连接 Hub，远程会话当前为只读浏览（草稿已保留）…"
            case .reconnecting:
                offlineNotice = "Hub 连接已断开，正在自动重连（只读浏览历史记录，草稿已保留）"
            case .unauthorized(let err):
                offlineNotice = "Hub 凭证已失效（\(err.message)），请前往设置重新配对"
            case .incompatible(let err):
                offlineNotice = "Hub 协议版本不兼容：\(err.message)"
            case .unconfigured, .disconnected:
                offlineNotice = "Hub 未连接，远程会话当前为只读浏览（草稿已保留）"
            case .connected:
                offlineNotice = nil
            }
        } else if targetMachineStatus == .offline {
            isReadOnly = true
            offlineNotice = "远程设备「\(machineLabel)」已离线，当前为只读浏览历史记录与变更摘要（草稿已保留）"
        } else {
            isReadOnly = false
            offlineNotice = nil
        }

        let willQueueNextTurn: Bool
        let willSteerActiveTurn: Bool
        let placeholder: String
        switch target {
        case .existingSession:
            willSteerActiveTurn = isRunningTurn && supportsSteerTurn
            willQueueNextTurn = isRunningTurn && !supportsSteerTurn
            if isReadOnly {
                placeholder = "远程设备「\(machineLabel)」离线，输入内容将作为草稿保留…"
            } else if willSteerActiveTurn {
                placeholder = "回合执行中，输入消息将原地纠偏当前回合…"
            } else if willQueueNextTurn {
                placeholder = queuedTurnCount > 0
                    ? "已有 \(queuedTurnCount) 条排队，继续输入将排队为下一轮…"
                    : "回合执行中，输入消息将排队为下一轮…"
            } else {
                placeholder = "在「\(machineLabel)」继续输入指令…"
            }
        case .newSession(let projectId):
            willQueueNextTurn = false
            willSteerActiveTurn = false
            if projectId == nil {
                placeholder = "请先添加并选择项目…"
            } else if isReadOnly {
                placeholder = "远程设备「\(machineLabel)」离线，首轮草稿将保留…"
            } else {
                placeholder = "在「\(machineLabel)」输入首条指令，Enter 发送…"
            }
        }

        let hasValidTarget: Bool
        let effectiveWorkspaceError: String?
        switch target {
        case .existingSession:
            hasValidTarget = true
            effectiveWorkspaceError = nil
        case .newSession(let projectId):
            hasValidTarget = projectId != nil && isDraftWorkspaceValid
            effectiveWorkspaceError = (projectId != nil && !isDraftWorkspaceValid) ? draftWorkspaceError : nil
        }

        let canSend = !isReadOnly && !isSubmitting && !isUploadingAttachments && hasValidTarget && hasPayload

        return KotoComposerGateState(
            canSend: canSend,
            isReadOnly: isReadOnly,
            willQueueNextTurn: willQueueNextTurn,
            willSteerActiveTurn: willSteerActiveTurn,
            offlineNotice: offlineNotice,
            draftWorkspaceError: effectiveWorkspaceError,
            placeholder: placeholder
        )
    }
}

// MARK: - Multi-Machine Project Grouping for Draft-First Selector

public struct KotoDraftProjectMachineGroup: Sendable, Equatable, Identifiable {
    public let machineId: String
    public let machineName: String
    public let isLocalMachine: Bool
    public let status: KotoMachineStatus
    public let isWritable: Bool
    public let projects: [KotoProject]

    public var id: String { machineId }

    public init(
        machineId: String,
        machineName: String,
        isLocalMachine: Bool,
        status: KotoMachineStatus,
        isWritable: Bool,
        projects: [KotoProject]
    ) {
        self.machineId = machineId
        self.machineName = machineName
        self.isLocalMachine = isLocalMachine
        self.status = status
        self.isWritable = isWritable
        self.projects = projects
    }
}

public enum KotoDraftProjectGrouper: Sendable {
    public static func groups(
        projects: [KotoProject],
        machinesById: [String: KotoMachineState],
        localMachineId: String?,
        isLocalConnected: Bool,
        isHubConnected: Bool
    ) -> [KotoDraftProjectMachineGroup] {
        var byMachine: [String: [KotoProject]] = [:]
        for project in projects {
            byMachine[project.machineId, default: []].append(project)
        }

        let rawGroups: [KotoDraftProjectMachineGroup] = byMachine.map { machineId, items in
            let isLocal = localMachineId != nil && machineId == localMachineId
            let machine = machinesById[machineId]
            let status: KotoMachineStatus
            if isLocal {
                status = isLocalConnected ? (machine?.status ?? .online) : .offline
            } else {
                status = isHubConnected ? (machine?.status ?? .offline) : .offline
            }
            let isWritable = isLocal ? isLocalConnected : (isHubConnected && status != .offline)
            let name = machine?.name ?? (isLocal ? "本机" : machineId)
            let sortedProjects = items.sorted { lhs, rhs in
                if lhs.name != rhs.name {
                    return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
                }
                return lhs.projectId < rhs.projectId
            }
            return KotoDraftProjectMachineGroup(
                machineId: machineId,
                machineName: name,
                isLocalMachine: isLocal,
                status: status,
                isWritable: isWritable,
                projects: sortedProjects
            )
        }

        return rawGroups.sorted { lhs, rhs in
            if lhs.isLocalMachine != rhs.isLocalMachine {
                return lhs.isLocalMachine
            }
            if lhs.isWritable != rhs.isWritable {
                return lhs.isWritable
            }
            if lhs.machineName != rhs.machineName {
                return lhs.machineName.localizedCaseInsensitiveCompare(rhs.machineName) == .orderedAscending
            }
            return lhs.machineId < rhs.machineId
        }
    }
}

// MARK: - Attachment Composer Policy & Formatting

public struct KotoLargeTextAttachmentSplit: Sendable, Equatable {
    public let attachmentText: String
    public let retainedDraftText: String

    public init(attachmentText: String, retainedDraftText: String) {
        self.attachmentText = attachmentText
        self.retainedDraftText = retainedDraftText
    }
}

public enum KotoAttachmentComposerPolicy: Sendable {
    public static func shouldConvertPastedTextToAttachment(_ text: String) -> Bool {
        text.utf8.count > KotoAttachmentLimits.pasteTextThresholdBytes
    }

    /// Detects when entering or pasting text exceeds the 32 KiB inline threshold and returns
    /// the text payload to convert into a `text/plain` attachment alongside any retained draft prefix.
    public static func extractLargeTextForAttachment(
        previous: String,
        new: String
    ) -> KotoLargeTextAttachmentSplit? {
        let addedBytes = new.utf8.count - previous.utf8.count
        if addedBytes > KotoAttachmentLimits.pasteTextThresholdBytes,
           !previous.isEmpty,
           new.hasPrefix(previous) {
            let pasted = String(new.dropFirst(previous.count))
            if shouldConvertPastedTextToAttachment(pasted) {
                return KotoLargeTextAttachmentSplit(
                    attachmentText: pasted,
                    retainedDraftText: previous
                )
            }
        }
        guard shouldConvertPastedTextToAttachment(new) else { return nil }
        return KotoLargeTextAttachmentSplit(
            attachmentText: new,
            retainedDraftText: ""
        )
    }

    public static func validateAddition(currentCount: Int, byteSize: Int) -> String? {
        if currentCount >= KotoAttachmentLimits.maxPerMessage {
            return "单条消息最多附加 \(KotoAttachmentLimits.maxPerMessage) 个附件"
        }
        if byteSize <= 0 {
            return "附件内容为空，无法添加"
        }
        if byteSize > KotoAttachmentLimits.maxFileBytes {
            return "单个附件不能超过 10 MiB（当前 \(formatByteSize(byteSize))）"
        }
        return nil
    }

    public static func makePastedTextFilename(date: Date = Date()) -> String {
        "pasted-text-\(timestampSlug(for: date)).txt"
    }

    public static func makePastedImageFilename(date: Date = Date()) -> String {
        "screenshot-\(timestampSlug(for: date)).png"
    }

    public static func formatByteSize(_ bytes: Int) -> String {
        if bytes < 1024 {
            return "\(bytes) B"
        }
        let kib = Double(bytes) / 1024.0
        if kib < 1024.0 {
            return String(format: "%.1f KiB", kib)
        }
        let mib = kib / 1024.0
        return String(format: "%.1f MiB", mib)
    }

    private static func timestampSlug(for date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "HHmmss"
        return formatter.string(from: date)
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
    public let adeSegments: [KotoADETimelineSegment]
    public let activeStream: KotoActiveStreamPresentation?
    public let pendingRuntimeRequests: [KotoRuntimeRequest]

    public static func build(
        from detail: SessionDetailState?,
        session: KotoCodingSession?
    ) -> KotoTimelinePresentation {
        guard let detail else {
            return KotoTimelinePresentation(
                entries: [],
                items: [],
                adeSegments: [],
                activeStream: nil,
                pendingRuntimeRequests: []
            )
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
        let adeSegments = KotoADETimelineBuilder.build(
            entries: detail.transcript,
            activeStream: activeStream,
            turns: [detail.activeTurn].compactMap { $0 }
        )

        return KotoTimelinePresentation(
            entries: detail.transcript,
            items: groupedItems,
            adeSegments: adeSegments,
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
            case .userMessage, .assistantMessage, .thinking, .turnStatus, .handoffReceived:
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

// MARK: - Capability-Gated Session Todo, Context & Quota Presentation

public struct KotoContextUsagePresentation: Sendable, Equatable {
    public let totalTokens: Int
    public let inputTokens: Int
    public let outputTokens: Int
    public let modelContextWindow: Int?
    public let usedFraction: Double?
    public let summaryText: String

    public init(
        totalTokens: Int,
        inputTokens: Int,
        outputTokens: Int,
        modelContextWindow: Int?,
        usedFraction: Double?,
        summaryText: String
    ) {
        self.totalTokens = totalTokens
        self.inputTokens = inputTokens
        self.outputTokens = outputTokens
        self.modelContextWindow = modelContextWindow
        self.usedFraction = usedFraction
        self.summaryText = summaryText
    }
}

public struct KotoSessionTelemetryPresentation: Sendable, Equatable {
    public let todoSteps: [KotoSessionPlanStep]
    public let todoExplanation: String?
    public let completedTodoCount: Int
    public let contextUsage: KotoContextUsagePresentation?
    public let quota: KotoSessionQuotaTelemetry?

    public var showsTodoSection: Bool {
        !todoSteps.isEmpty
    }

    public var showsContextOrQuotaSection: Bool {
        contextUsage != nil || quota != nil
    }

    public static func build(
        capabilities: KotoHarnessCapabilities?,
        detail: SessionDetailState?
    ) -> KotoSessionTelemetryPresentation {
        let supportsPlan = capabilities?.planStream ?? false
        let steps = supportsPlan ? (detail?.latestPlan?.steps ?? []) : []
        let explanation = supportsPlan ? detail?.latestPlan?.explanation : nil
        let completedCount = steps.filter { $0.status == .completed }.count

        let contextUsage: KotoContextUsagePresentation?
        if let usage = detail?.latestTelemetry?.tokenUsage {
            let fraction: Double?
            let summary: String
            if let window = usage.modelContextWindow, window > 0 {
                let clamped = min(1.0, max(0.0, Double(usage.totalTokens) / Double(window)))
                fraction = clamped
                let pct = Int((clamped * 100).rounded())
                summary = "\(formatTokenCount(usage.totalTokens)) / \(formatTokenCount(window)) (\(pct)%)"
            } else {
                fraction = nil
                summary = "\(formatTokenCount(usage.totalTokens)) tokens"
            }
            contextUsage = KotoContextUsagePresentation(
                totalTokens: usage.totalTokens,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                modelContextWindow: usage.modelContextWindow,
                usedFraction: fraction,
                summaryText: summary
            )
        } else {
            contextUsage = nil
        }

        let quota = detail?.latestTelemetry?.quota

        return KotoSessionTelemetryPresentation(
            todoSteps: steps,
            todoExplanation: explanation,
            completedTodoCount: completedCount,
            contextUsage: contextUsage,
            quota: quota
        )
    }

    public static func formatTokenCount(_ count: Int) -> String {
        if count >= 1_000_000 {
            return String(format: "%.1fM", Double(count) / 1_000_000.0)
        }
        if count >= 1_000 {
            return String(format: "%.1fK", Double(count) / 1_000.0)
        }
        return "\(count)"
    }
}

public enum KotoMetricsByteFormatter: Sendable {
    public static func format(bytes: Int) -> String {
        let value = Double(max(0, bytes))
        let gb = value / 1_073_741_824.0
        if gb >= 1.0 {
            return String(format: "%.1f GB", gb)
        }
        let mb = value / 1_048_576.0
        return String(format: "%.0f MB", mb)
    }
}

/// Shared Runtime Request option matching & response payload helpers used across `KotoMac` and `KotoIOS`.
public enum KotoRuntimeRequestPolicy: Sendable {
    public static func matchingOptionId(
        in request: KotoRuntimeRequest,
        for decision: KotoRuntimeRequestDecision
    ) -> String? {
        if let directMatch = request.options.first(where: { $0.decision == decision }) {
            return directMatch.optionId
        }
        switch decision {
        case .accept:
            return request.options.first(where: { $0.kind == "allow_once" })?.optionId
        case .acceptForSession:
            return request.options.first(where: { $0.kind == "allow_session" || $0.kind == "allow_for_session" })?.optionId
        case .acceptAlways:
            return request.options.first(where: { $0.kind == "allow_always" })?.optionId
        case .decline:
            return request.options.first(where: { $0.kind == "reject_once" || $0.kind == "reject_always" })?.optionId
        case .unknown:
            return nil
        }
    }

    /// Builds an optional structured response payload carrying a user's supplemental instruction on decline.
    public static func declineResponsePayload(note: String?) -> [String: KotoJSONValue]? {
        guard let trimmed = note?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else {
            return nil
        }
        return ["note": .string(trimmed)]
    }
}
