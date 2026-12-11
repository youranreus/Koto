import Foundation
import KotoProtocol
import SwiftUI

// MARK: - Settings Tabs & Onboarding Steps

public enum KotoSettingsTab: String, CaseIterable, Identifiable, Sendable {
    case harness
    case general
    case project

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .harness: return "Harness 与模型"
        case .general: return "通用"
        case .project: return "Project"
        }
    }

    public var subtitle: String {
        switch self {
        case .harness: return "管理本机 Harness 探测状态、启用开关与默认模型 / Thinking 档位"
        case .general: return "外部编辑器偏好、本机只读安全上限与初始化引导"
        case .project: return "管理已登记的本地代码仓库及受管 Worktree 初始化脚本"
        }
    }

    public var systemImage: String {
        switch self {
        case .harness: return "bolt.horizontal"
        case .general: return "slider.horizontal.3"
        case .project: return "folder"
        }
    }
}

public enum KotoOnboardingStep: Int, CaseIterable, Identifiable, Sendable {
    case harnesses = 1
    case projects = 2

    public var id: Int { rawValue }

    public var shortTitle: String {
        switch self {
        case .harnesses: return "探测并启用 Harness"
        case .projects: return "登记首个 Project（可选）"
        }
    }
}

// MARK: - Harness Track Ordering & Presentation

public enum KotoHarnessSettingsPresentation: Sendable {
    public static let canonicalOrder: [KotoHarnessId] = [
        .antigravity,
        .codex,
        .claude,
        .acp,
    ]

    public static func transportSubtitle(for harnessId: KotoHarnessId) -> String {
        switch harnessId {
        case .antigravity: return "agy acp"
        case .codex: return "codex app-server"
        case .claude: return "Agent SDK"
        case .acp: return "通用 ACP CLI"
        case .unknown(let raw): return raw
        }
    }

    public static func key(for harnessId: KotoHarnessId) -> String {
        switch harnessId {
        case .antigravity: return "antigravity"
        case .codex: return "codex"
        case .claude: return "claude"
        case .acp: return "acp"
        case .unknown(let raw): return raw
        }
    }

    public static func orderedEntries(from catalogEntries: [KotoHarnessCatalogEntry]) -> [KotoHarnessCatalogEntry] {
        var byKey: [String: KotoHarnessCatalogEntry] = [:]
        for entry in catalogEntries {
            byKey[key(for: entry.harnessId)] = entry
        }

        var result: [KotoHarnessCatalogEntry] = canonicalOrder.map { harnessId in
            if let existing = byKey[key(for: harnessId)] {
                return existing
            }
            return fallbackEntry(for: harnessId)
        }

        // Preserve any extra/unknown harness entries returned by newer daemons
        for entry in catalogEntries where !canonicalOrder.contains(entry.harnessId) {
            result.append(entry)
        }
        return result
    }

    public static func fallbackEntry(for harnessId: KotoHarnessId) -> KotoHarnessCatalogEntry {
        KotoHarnessCatalogEntry(
            harnessId: harnessId,
            displayName: KotoHarnessDescriptor.descriptor(for: harnessId).displayName,
            enabled: harnessId != .acp,
            status: .notInstalled,
            statusMessage: "尚未探测",
            installHint: defaultCommandHint(for: harnessId, status: .notInstalled),
            models: [],
            capabilities: KotoHarnessCapabilities(
                resumeSession: false,
                loadSession: false,
                listSessions: false,
                cancelTurn: false,
                steerTurn: false,
                requestPermission: false,
                thinkingStream: false,
                planStream: false,
                diffStream: false,
                imageInput: false,
                embeddedContext: false,
                rewindCheckpoint: false
            )
        )
    }

    public static func defaultCommandHint(
        for harnessId: KotoHarnessId,
        status: KotoHarnessProbeStatus
    ) -> String {
        switch (harnessId, status) {
        case (.antigravity, .notAuthenticated):
            return "agy login"
        case (.antigravity, _):
            return "agy --version"
        case (.codex, .notAuthenticated):
            return "codex login"
        case (.codex, _):
            return "npm install -g @openai/codex"
        case (.claude, .notAuthenticated):
            return "claude login"
        case (.claude, _):
            return "npm install -g @anthropic-ai/claude-code"
        case (.acp, _):
            return "opencode acp"
        case (.unknown(let raw), _):
            return raw
        }
    }
}

public struct KotoHarnessProbePresentation: Sendable, Equatable {
    public let label: String
    public let tint: Color
    public let showsCommandHelper: Bool
    public let helperActionTitle: String
    public let recommendedCommand: String?

    public static func make(
        harnessId: KotoHarnessId,
        status: KotoHarnessProbeStatus,
        installHint: String?,
        isProbing: Bool
    ) -> KotoHarnessProbePresentation {
        if isProbing {
            return KotoHarnessProbePresentation(
                label: "探测中",
                tint: KotoDesignTokens.accentColor,
                showsCommandHelper: false,
                helperActionTitle: "复制命令",
                recommendedCommand: nil
            )
        }

        let trimmedHint = installHint?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedCommand = (trimmedHint?.isEmpty == false)
            ? trimmedHint!
            : KotoHarnessSettingsPresentation.defaultCommandHint(for: harnessId, status: status)

        switch status {
        case .ready:
            return KotoHarnessProbePresentation(
                label: "就绪",
                tint: KotoDesignTokens.Colors.statusOnline,
                showsCommandHelper: false,
                helperActionTitle: "复制命令",
                recommendedCommand: nil
            )
        case .notAuthenticated:
            return KotoHarnessProbePresentation(
                label: "未登录",
                tint: KotoDesignTokens.Colors.statusAttention,
                showsCommandHelper: true,
                helperActionTitle: "复制登录命令",
                recommendedCommand: resolvedCommand
            )
        case .notInstalled:
            return KotoHarnessProbePresentation(
                label: "未安装",
                tint: KotoDesignTokens.Colors.statusOffline,
                showsCommandHelper: true,
                helperActionTitle: "复制安装命令",
                recommendedCommand: resolvedCommand
            )
        case .error:
            return KotoHarnessProbePresentation(
                label: "探测失败",
                tint: KotoDesignTokens.Colors.statusDanger,
                showsCommandHelper: true,
                helperActionTitle: "复制排查命令",
                recommendedCommand: resolvedCommand
            )
        case .unknown(let raw):
            return KotoHarnessProbePresentation(
                label: raw,
                tint: KotoDesignTokens.Colors.statusOffline,
                showsCommandHelper: true,
                helperActionTitle: "复制命令",
                recommendedCommand: resolvedCommand
            )
        }
    }
}

// MARK: - Model & Thinking Default Selection Policy

public enum KotoHarnessModelSelectionPolicy: Sendable {
    public static func effectiveModelId(for entry: KotoHarnessCatalogEntry) -> String? {
        if let configured = normalized(entry.defaultModel),
           entry.models.isEmpty || entry.models.contains(where: { $0.id == configured }) {
            return configured
        }
        if let detected = normalized(entry.detectedDefaultModel),
           entry.models.isEmpty || entry.models.contains(where: { $0.id == detected }) {
            return detected
        }
        if let flagged = entry.models.first(where: { $0.isDefault == true }) {
            return flagged.id
        }
        return entry.models.first?.id
    }

    public static func effectiveModel(for entry: KotoHarnessCatalogEntry) -> KotoHarnessModelInfo? {
        guard let modelId = effectiveModelId(for: entry) else { return nil }
        return entry.models.first(where: { $0.id == modelId })
    }

    public static func supportedThinkingLevels(for entry: KotoHarnessCatalogEntry) -> [KotoHarnessThinkingOption] {
        effectiveModel(for: entry)?.supportedThinkingLevels ?? []
    }

    public static func effectiveThinkingLevel(for entry: KotoHarnessCatalogEntry) -> String? {
        guard let model = effectiveModel(for: entry), !model.supportedThinkingLevels.isEmpty else {
            return nil
        }
        let supportedValues = Set(model.supportedThinkingLevels.map(\.value))
        if let configured = normalized(entry.defaultThinkingLevel), supportedValues.contains(configured) {
            return configured
        }
        if let detected = normalized(entry.detectedDefaultThinkingLevel), supportedValues.contains(detected) {
            return detected
        }
        if let modelDefault = normalized(model.defaultThinkingLevel), supportedValues.contains(modelDefault) {
            return modelDefault
        }
        return model.supportedThinkingLevels.first?.value
    }

    public static func patchForModelSelection(
        entry: KotoHarnessCatalogEntry,
        selectedModelId: String
    ) -> KotoHarnessConfigPatch {
        let model = entry.models.first(where: { $0.id == selectedModelId })
        let nextThinking: String
        if let model, !model.supportedThinkingLevels.isEmpty {
            let supported = Set(model.supportedThinkingLevels.map(\.value))
            if let current = normalized(entry.defaultThinkingLevel), supported.contains(current) {
                nextThinking = current
            } else if let modelDefault = normalized(model.defaultThinkingLevel), supported.contains(modelDefault) {
                nextThinking = modelDefault
            } else {
                nextThinking = model.supportedThinkingLevels[0].value
            }
        } else {
            // Explicitly clear stale defaultThinkingLevel on daemon config.json
            nextThinking = ""
        }

        return KotoHarnessConfigPatch(
            harnessId: entry.harnessId,
            defaultModel: selectedModelId,
            defaultThinkingLevel: nextThinking
        )
    }

    private static func normalized(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }
}

// MARK: - 2-Step Onboarding Policy

public enum KotoOnboardingPolicy: Sendable {
    public static func readyEnabledCount(in entries: [KotoHarnessCatalogEntry]) -> Int {
        entries.filter { $0.enabled && $0.status == .ready }.count
    }

    public static func canCompleteOnboarding(entries: [KotoHarnessCatalogEntry]) -> Bool {
        readyEnabledCount(in: entries) > 0
    }

    public static func shouldPresentAutomatically(
        hasCompletedOnboarding: Bool,
        hasSkippedThisLaunch: Bool,
        hasEvaluatedStartup: Bool = false,
        isSettingsPresented: Bool = false,
        isConnected: Bool,
        hasReceivedCatalog: Bool,
        entries: [KotoHarnessCatalogEntry]
    ) -> Bool {
        guard !hasEvaluatedStartup, !hasSkippedThisLaunch, !isSettingsPresented, isConnected, hasReceivedCatalog else {
            return false
        }
        if !hasCompletedOnboarding {
            return true
        }
        return !canCompleteOnboarding(entries: entries)
    }

    public static func harnessesToAutoEnable(
        entries: [KotoHarnessCatalogEntry],
        manuallyToggledHarnessIds: [KotoHarnessId]
    ) -> [KotoHarnessId] {
        entries.compactMap { entry in
            guard entry.status == .ready,
                  !entry.enabled,
                  !manuallyToggledHarnessIds.contains(entry.harnessId) else {
                return nil
            }
            return entry.harnessId
        }
    }
}

// MARK: - ADR-0005 Read-Only Security Ceiling Presentation

public struct KotoSecurityCeilingRow: Identifiable, Equatable, Sendable {
    public let key: String
    public let title: String
    public let rawValue: String
    public let displayValue: String

    public var id: String { key }
}

public enum KotoSecurityCeilingPresentation: Sendable {
    public static func rows(for config: KotoMachineConfigView?) -> [KotoSecurityCeilingRow] {
        guard let config else {
            return [
                KotoSecurityCeilingRow(key: "localCeiling", title: "本机授权上限", rawValue: "—", displayValue: "未连接"),
                KotoSecurityCeilingRow(key: "maxRuntimeMode", title: "人工会话权限上限", rawValue: "—", displayValue: "未连接"),
                KotoSecurityCeilingRow(key: "mindMaxRuntimeMode", title: "Mind 派发权限上限", rawValue: "—", displayValue: "未连接"),
                KotoSecurityCeilingRow(key: "allowRemoteTerminal", title: "允许远端终端", rawValue: "—", displayValue: "未连接"),
            ]
        }

        return [
            KotoSecurityCeilingRow(
                key: "localCeiling",
                title: "本机授权上限",
                rawValue: rawString(for: config.localCeiling),
                displayValue: displayName(for: config.localCeiling)
            ),
            KotoSecurityCeilingRow(
                key: "maxRuntimeMode",
                title: "人工会话权限上限",
                rawValue: rawString(for: config.maxRuntimeMode),
                displayValue: KotoStrategyPolicy.displayName(for: config.maxRuntimeMode)
            ),
            KotoSecurityCeilingRow(
                key: "mindMaxRuntimeMode",
                title: "Mind 派发权限上限",
                rawValue: rawString(for: config.mindMaxRuntimeMode),
                displayValue: KotoStrategyPolicy.displayName(for: config.mindMaxRuntimeMode)
            ),
            KotoSecurityCeilingRow(
                key: "allowRemoteTerminal",
                title: "允许远端终端",
                rawValue: config.allowRemoteTerminal ? "true" : "false",
                displayValue: config.allowRemoteTerminal ? "允许" : "禁止（默认）"
            ),
        ]
    }

    public static func configFileURL(
        kotoHomeOverride: String? = ProcessInfo.processInfo.environment["KOTO_HOME"],
        homeDirectory: URL = URL.homeDirectory
    ) -> URL {
        let baseDirectory: URL
        if let override = kotoHomeOverride?.trimmingCharacters(in: .whitespacesAndNewlines),
           !override.isEmpty {
            baseDirectory = URL(fileURLWithPath: override, isDirectory: true)
        } else {
            baseDirectory = homeDirectory.appendingPathComponent(".koto", isDirectory: true)
        }
        return baseDirectory
            .appendingPathComponent("userdata", isDirectory: true)
            .appendingPathComponent("config.json", isDirectory: false)
    }

    public static func rawString(for level: KotoAuthorizationLevel) -> String {
        switch level {
        case .contextOnly: return "context-only"
        case .readOnly: return "read-only"
        case .approveRequired: return "approve-required"
        case .autoDispatch: return "auto-dispatch"
        case .unknown(let raw): return raw
        }
    }

    public static func displayName(for level: KotoAuthorizationLevel) -> String {
        switch level {
        case .contextOnly: return "仅上下文"
        case .readOnly: return "只读"
        case .approveRequired: return "需审批派发"
        case .autoDispatch: return "允许自动派发"
        case .unknown(let raw): return raw
        }
    }

    public static func rawString(for mode: KotoRuntimeMode) -> String {
        switch mode {
        case .approvalRequired: return "approval-required"
        case .autoAcceptEdits: return "auto-accept-edits"
        case .auto: return "auto"
        case .fullAccess: return "full-access"
        case .unknown(let raw): return raw
        }
    }
}
