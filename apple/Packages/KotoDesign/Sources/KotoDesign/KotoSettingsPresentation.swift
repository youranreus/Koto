import CoreImage
import Foundation
import KotoCore
import KotoProtocol
import SwiftUI

// MARK: - Settings Tabs & Onboarding Steps

public enum KotoSettingsTab: String, CaseIterable, Identifiable, Sendable {
    case general
    case assistant
    case harness
    case project
    case hub

    public static let harnesses: KotoSettingsTab = .harness
    public static let projects: KotoSettingsTab = .project

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .general: return "通用"
        case .assistant: return "助理"
        case .harness: return "智能体"
        case .project: return "项目"
        case .hub: return "Hub 与多机"
        }
    }

    public var subtitle: String {
        switch self {
        case .general: return "外部编辑器、本机后台服务与初始化引导"
        case .assistant: return "模型服务商、默认模型、思考深度与人格设定"
        case .harness: return "管理本机编码智能体、默认模型与运行参数"
        case .project: return "管理已添加的项目文件夹与 Worktree 初始化脚本"
        case .hub: return "配对自建 Hub、管理设备授权策略与本机安全上限"
        }
    }

    public var icon: KotoIconName {
        switch self {
        case .general: return .sliders
        case .assistant: return .sparkles
        case .harness: return .zap
        case .project: return .folder
        case .hub: return .network
        }
    }
}

public enum KotoOnboardingMode: String, CaseIterable, Identifiable, Sendable {
    case localWorkbench
    case remoteOnly

    public var id: String { rawValue }
}

public enum KotoOnboardingStep: Int, CaseIterable, Identifiable, Sendable {
    case welcome = 1
    case permissions = 2
    case keychain = 3
    case harnesses = 4
    case ready = 5
    case remoteHub = 6

    public var id: Int { rawValue }

    public var shortTitle: String {
        switch self {
        case .welcome: return "欢迎"
        case .permissions: return "系统权限"
        case .keychain: return "钥匙串授权"
        case .harnesses: return "编码智能体"
        case .ready: return "添加项目"
        case .remoteHub: return "连接自建 Hub"
        }
    }
}

// MARK: - Harness Track Ordering & Presentation

public enum KotoHarnessSettingsPresentation: Sendable {
    public static let canonicalOrder: [KotoHarnessId] = [
        .antigravity,
        .codex,
        .claude,
        .cursor,
        .acp,
    ]

    public static func transportSubtitle(for harnessId: KotoHarnessId) -> String {
        switch harnessId {
        case .antigravity: return "agy acp"
        case .codex: return "codex app-server"
        case .claude: return "Agent SDK"
        case .cursor: return "Grok Build SDK"
        case .acp: return "通用 ACP CLI"
        case .unknown(let raw): return raw
        }
    }

    public static func key(for harnessId: KotoHarnessId) -> String {
        switch harnessId {
        case .antigravity: return "antigravity"
        case .codex: return "codex"
        case .claude: return "claude"
        case .cursor: return "cursor"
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
            statusMessage: "尚未配置",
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
                rewindCheckpoint: false,
                availableModes: harnessId == .cursor ? ["auto", "full-access"] : nil,
                supportedRuntimeModes: harnessId == .cursor ? [.auto, .fullAccess] : nil,
                canSwitchRuntimeMode: harnessId == .cursor ? false : nil,
                requiresCliPath: harnessId == .cursor ? false : nil
            )
        )
    }

    public static func authStatusText(for entry: KotoHarnessCatalogEntry) -> String? {
        switch entry.status {
        case .ready:
            switch entry.authSource {
            case .apiKey:
                return entry.harnessId == .cursor ? "已通过 CURSOR_API_KEY 认证" : "已通过 API Key 认证"
            case .oauth:
                if let email = entry.account?.email?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !email.isEmpty {
                    return "已登录（\(email)）"
                }
                return "已通过浏览器登录"
            case .cli:
                return "已认证"
            case .unknown(let raw):
                return raw.isEmpty ? "已认证" : raw
            case nil:
                if let email = entry.account?.email?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !email.isEmpty {
                    return "已登录（\(email)）"
                }
                return entry.harnessId == .cursor ? "已登录" : nil
            }
        case .notAuthenticated:
            return "未登录"
        case .notInstalled:
            return "未安装"
        case .error:
            if let message = entry.statusMessage?.trimmingCharacters(in: .whitespacesAndNewlines),
               !message.isEmpty {
                return message
            }
            return "不可用"
        case .unknown(let raw):
            return raw.isEmpty ? nil : raw
        }
    }

    /// Read-only guidance displayed on iOS (and read-only status surfaces) when a Harness needs desktop sign-in.
    public static func readOnlyAuthGuidance(
        for entry: KotoHarnessCatalogEntry,
        machineName: String? = nil
    ) -> String? {
        guard entry.harnessId == .cursor else { return nil }
        switch entry.status {
        case .notAuthenticated:
            let trimmedMachine = machineName?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let trimmedMachine, !trimmedMachine.isEmpty {
                return "请在「\(trimmedMachine)」的桌面端完成 Grok Build 登录，或在智能体环境变量中配置 CURSOR_API_KEY"
            }
            return "请在对应设备的桌面端完成 Grok Build 登录，或在智能体环境变量中配置 CURSOR_API_KEY"
        case .error:
            if let message = entry.statusMessage?.trimmingCharacters(in: .whitespacesAndNewlines),
               !message.isEmpty {
                return message
            }
            return "请在对应设备的桌面端检查 Grok Build 登录状态或环境变量配置"
        case .ready, .notInstalled, .unknown:
            return nil
        }
    }

    public static func runtimeModeLockedReason(for harnessId: KotoHarnessId) -> String {
        let name = KotoHarnessDescriptor.descriptor(for: harnessId).displayName
        return "\(name) 暂不支持中途切换执行权限，请交接或新建会话"
    }

    public static func ceilingTooLowMessage(
        for harnessId: KotoHarnessId,
        displayName: String? = nil,
        minimumMode: KotoRuntimeMode = .auto
    ) -> String {
        let trimmed = displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedName = (trimmed?.isEmpty == false)
            ? trimmed!
            : KotoHarnessDescriptor.descriptor(for: harnessId).displayName
        let minLabel = KotoStrategyPolicy.displayName(for: minimumMode)
        return "当前设备或项目权限上限低于「\(minLabel)」，无法使用 \(resolvedName)"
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
        case (.cursor, _):
            return ""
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
                label: "检查中",
                tint: KotoDesignTokens.accentColor,
                showsCommandHelper: false,
                helperActionTitle: "复制命令",
                recommendedCommand: nil
            )
        }

        let trimmedHint = installHint?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawCommand = (trimmedHint?.isEmpty == false)
            ? trimmedHint!
            : KotoHarnessSettingsPresentation.defaultCommandHint(for: harnessId, status: status)
        let resolvedCommand = rawCommand.isEmpty ? nil : rawCommand
        let hasCommand = resolvedCommand != nil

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
                showsCommandHelper: hasCommand,
                helperActionTitle: "复制登录命令",
                recommendedCommand: resolvedCommand
            )
        case .notInstalled:
            return KotoHarnessProbePresentation(
                label: "未安装",
                tint: KotoDesignTokens.Colors.statusOffline,
                showsCommandHelper: hasCommand,
                helperActionTitle: "复制安装命令",
                recommendedCommand: resolvedCommand
            )
        case .error:
            return KotoHarnessProbePresentation(
                label: "不可用",
                tint: KotoDesignTokens.Colors.statusDanger,
                showsCommandHelper: hasCommand,
                helperActionTitle: "复制排查命令",
                recommendedCommand: resolvedCommand
            )
        case .unknown(let raw):
            return KotoHarnessProbePresentation(
                label: raw,
                tint: KotoDesignTokens.Colors.statusOffline,
                showsCommandHelper: hasCommand,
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

// MARK: - 5-Step Onboarding Policy

public enum KotoOnboardingPolicy: Sendable {
    public static func steps(for mode: KotoOnboardingMode) -> [KotoOnboardingStep] {
        switch mode {
        case .localWorkbench:
            return [.welcome, .permissions, .keychain, .harnesses, .ready]
        case .remoteOnly:
            return [.welcome, .remoteHub]
        }
    }

    public static func stepIndex(of step: KotoOnboardingStep, in mode: KotoOnboardingMode) -> Int {
        steps(for: mode).firstIndex(of: step) ?? 0
    }

    public static func nextStep(after step: KotoOnboardingStep, in mode: KotoOnboardingMode) -> KotoOnboardingStep? {
        let sequence = steps(for: mode)
        guard let index = sequence.firstIndex(of: step), index + 1 < sequence.count else {
            return nil
        }
        return sequence[index + 1]
    }

    public static func previousStep(before step: KotoOnboardingStep, in mode: KotoOnboardingMode) -> KotoOnboardingStep? {
        let sequence = steps(for: mode)
        guard let index = sequence.firstIndex(of: step), index > 0 else {
            return nil
        }
        return sequence[index - 1]
    }

    public static func readyEnabledCount(in entries: [KotoHarnessCatalogEntry]) -> Int {
        entries.filter { $0.enabled && $0.status == .ready }.count
    }

    /// Zero-dead-end policy: users can always finish onboarding and configure harnesses later.
    public static func canCompleteOnboarding(entries: [KotoHarnessCatalogEntry]) -> Bool {
        _ = entries
        return true
    }

    /// Cold-start onboarding gate: presents immediately on first launch before local daemon/harness probes run.
    /// Once completed or explicitly skipped & persisted, never auto-interrupts future launches.
    public static func shouldPresentAutomatically(
        hasCompletedOnboarding: Bool,
        hasSkippedThisLaunch: Bool,
        hasEvaluatedStartup: Bool = false,
        isSettingsPresented: Bool = false
    ) -> Bool {
        guard !hasCompletedOnboarding,
              !hasSkippedThisLaunch,
              !hasEvaluatedStartup,
              !isSettingsPresented else {
            return false
        }
        return true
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
    public static func rows(
        for config: KotoMachineConfigView?,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) -> [KotoSecurityCeilingRow] {
        guard let config else {
            return [
                KotoSecurityCeilingRow(key: "localCeiling", title: "本机授权上限", rawValue: "—", displayValue: "未连接"),
                KotoSecurityCeilingRow(key: "maxRuntimeMode", title: "会话权限上限", rawValue: "—", displayValue: "未连接"),
                KotoSecurityCeilingRow(key: "mindMaxRuntimeMode", title: "\(assistantDisplayName)派发权限上限", rawValue: "—", displayValue: "未连接"),
                KotoSecurityCeilingRow(key: "allowRemoteTerminal", title: "允许远程终端", rawValue: "—", displayValue: "未连接"),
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
                title: "会话权限上限",
                rawValue: rawString(for: config.maxRuntimeMode),
                displayValue: KotoStrategyPolicy.displayName(for: config.maxRuntimeMode)
            ),
            KotoSecurityCeilingRow(
                key: "mindMaxRuntimeMode",
                title: "\(assistantDisplayName)派发权限上限",
                rawValue: rawString(for: config.mindMaxRuntimeMode),
                displayValue: KotoStrategyPolicy.displayName(for: config.mindMaxRuntimeMode)
            ),
            KotoSecurityCeilingRow(
                key: "allowRemoteTerminal",
                title: "允许远程终端",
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
        case .approveRequired: return "需审批"
        case .autoDispatch: return "自动派发"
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

// MARK: - Hub Pairing, Machine Status & QR Code Presentation

public struct KotoHubConnectionSummary: Sendable, Equatable {
    public let label: String
    public let detail: String?
    public let tint: Color
    public let isConnected: Bool

    public init(label: String, detail: String?, tint: Color, isConnected: Bool) {
        self.label = label
        self.detail = detail
        self.tint = tint
        self.isConnected = isConnected
    }
}

public enum KotoHubConnectionPresentation: Sendable {
    public static func summary(for state: HubConnectionState) -> KotoHubConnectionSummary {
        switch state {
        case .unconfigured:
            return KotoHubConnectionSummary(
                label: "未配对",
                detail: "当前运行于纯本机模式",
                tint: KotoDesignTokens.Colors.statusOffline,
                isConnected: false
            )
        case .disconnected:
            return KotoHubConnectionSummary(
                label: "离线",
                detail: "已保存 Hub 凭证，但尚未建立连接",
                tint: KotoDesignTokens.Colors.statusOffline,
                isConnected: false
            )
        case .connecting(let attempt):
            return KotoHubConnectionSummary(
                label: "连接中",
                detail: attempt > 1 ? "正在连接 Hub（第 \(attempt) 次尝试）…" : "正在建立连接…",
                tint: KotoDesignTokens.Colors.statusRunning,
                isConnected: false
            )
        case .connected(let info):
            return KotoHubConnectionSummary(
                label: "在线",
                detail: info.hubUrl,
                tint: KotoDesignTokens.Colors.statusOnline,
                isConnected: true
            )
        case .reconnecting(let attempt, _, let lastError):
            return KotoHubConnectionSummary(
                label: "重连中",
                detail: lastError ?? "连接中断，正在自动重连（第 \(attempt) 次）…",
                tint: KotoDesignTokens.Colors.statusAttention,
                isConnected: false
            )
        case .unauthorized(let error):
            return KotoHubConnectionSummary(
                label: "凭证已失效",
                detail: error.message,
                tint: KotoDesignTokens.Colors.statusDanger,
                isConnected: false
            )
        case .incompatible(let error):
            return KotoHubConnectionSummary(
                label: "协议不兼容",
                detail: error.message,
                tint: KotoDesignTokens.Colors.statusDanger,
                isConnected: false
            )
        }
    }

    public static func machineStatusBadge(for status: KotoMachineStatus) -> (label: String, tint: Color) {
        switch status {
        case .online:
            return ("在线", KotoDesignTokens.Colors.statusOnline)
        case .degraded:
            return ("降级", KotoDesignTokens.Colors.statusAttention)
        case .draining:
            return ("排空中", KotoDesignTokens.Colors.statusAttention)
        case .offline:
            return ("离线", KotoDesignTokens.Colors.statusOffline)
        case .unknown(let raw):
            return (raw, KotoDesignTokens.Colors.statusOffline)
        }
    }
}

public enum KotoMachineEnrollCommandFormatter: Sendable {
    public static func command(for enrollURI: String) -> String {
        let escaped = enrollURI
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
            .replacingOccurrences(of: "$", with: "\\$")
            .replacingOccurrences(of: "`", with: "\\`")
        return "koto-machine enroll \"\(escaped)\""
    }
}

/// Cross-platform (macOS 26 + iOS 26) zero-dependency QR code generator using CoreImage `CIQRCodeGenerator`.
/// Reuses a single shared `CIContext` and caches rendered `CGImage`s per `(payload, scale, correctionLevel)`
/// so SwiftUI `body` re-evaluations never synchronously re-rasterize QR codes.
public enum KotoQRCodeRenderer: Sendable {
    private struct CacheKey: Hashable, Sendable {
        let payload: String
        let scaleBits: UInt64
        let correctionLevel: String
    }

    private final class RendererCache: @unchecked Sendable {
        private let lock = NSLock()
        // CoreImage CIContext is explicitly thread-safe and designed for long-lived reuse.
        let context = CIContext(options: nil)
        private var images: [CacheKey: CGImage] = [:]
        private var order: [CacheKey] = []
        private let maxEntries = 16

        func image(for key: CacheKey) -> CGImage? {
            lock.withLock {
                images[key]
            }
        }

        func store(_ image: CGImage, for key: CacheKey) -> CGImage {
            lock.withLock {
                if let existing = images[key] {
                    return existing
                }
                if order.count >= maxEntries, let evicted = order.first {
                    order.removeFirst()
                    images.removeValue(forKey: evicted)
                }
                images[key] = image
                order.append(key)
                return image
            }
        }
    }

    private static let cache = RendererCache()

    public static func renderCGImage(
        from payload: String,
        scale: CGFloat = 8.0,
        correctionLevel: String = "M"
    ) -> CGImage? {
        guard !payload.isEmpty, let data = payload.data(using: .utf8) else {
            return nil
        }
        let clampedScale = max(1.0, scale)
        let key = CacheKey(
            payload: payload,
            scaleBits: Double(clampedScale).bitPattern,
            correctionLevel: correctionLevel
        )
        if let cached = cache.image(for: key) {
            return cached
        }
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else {
            return nil
        }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue(correctionLevel, forKey: "inputCorrectionLevel")
        guard let outputImage = filter.outputImage else {
            return nil
        }
        let transformed = outputImage.transformed(by: CGAffineTransform(scaleX: clampedScale, y: clampedScale))
        guard let cgImage = cache.context.createCGImage(transformed, from: transformed.extent) else {
            return nil
        }
        return cache.store(cgImage, for: key)
    }
}
