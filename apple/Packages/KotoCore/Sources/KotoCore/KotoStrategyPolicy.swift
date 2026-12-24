import KotoProtocol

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
        if case .unknown = mode { return false }
        guard let availableModes else { return true }
        switch mode {
        case .approvalRequired:
            return availableModes.contains("approval-required") || availableModes.contains("default")
        case .autoAcceptEdits:
            return availableModes.contains("auto-accept-edits") || availableModes.contains("accept-edits")
        case .auto:
            return availableModes.contains("auto")
        case .fullAccess:
            return availableModes.contains("full-access") || availableModes.contains("default")
        case .unknown:
            return false
        }
    }

    public static func supports(_ mode: KotoRuntimeMode, capabilities: KotoHarnessCapabilities?) -> Bool {
        supports(mode, harnessId: nil, capabilities: capabilities, availableModes: nil)
    }

    public static func supports(
        _ mode: KotoRuntimeMode,
        harnessId: KotoHarnessId?,
        capabilities: KotoHarnessCapabilities?,
        availableModes: [String]? = nil
    ) -> Bool {
        if case .unknown = mode { return false }
        if let supportedRuntimeModes = capabilities?.supportedRuntimeModes {
            return supportedRuntimeModes.contains(mode)
        }
        if let declaredModes = capabilities?.availableModes ?? availableModes {
            return supports(mode, availableModes: declaredModes)
        }
        if harnessId == .cursor {
            return mode == .auto || mode == .fullAccess
        }
        return true
    }

    public static func canSwitchRuntimeMode(capabilities: KotoHarnessCapabilities?) -> Bool {
        capabilities?.canSwitchRuntimeMode ?? true
    }

    public static func canSwitchRuntimeMode(
        for harnessId: KotoHarnessId,
        capabilities: KotoHarnessCapabilities?
    ) -> Bool {
        if let explicit = capabilities?.canSwitchRuntimeMode {
            return explicit
        }
        return harnessId != .cursor
    }

    public static func minimumSupportedRuntimeMode(
        for harnessId: KotoHarnessId? = nil,
        capabilities: KotoHarnessCapabilities?
    ) -> KotoRuntimeMode? {
        allRuntimeModes.first {
            supports($0, harnessId: harnessId, capabilities: capabilities)
        }
    }

    public static func allowedRuntimeModes(
        for harnessId: KotoHarnessId? = nil,
        capabilities: KotoHarnessCapabilities?,
        ceiling: KotoRuntimeMode
    ) -> [KotoRuntimeMode] {
        allRuntimeModes.filter {
            isAllowed($0, ceiling: ceiling) && supports($0, harnessId: harnessId, capabilities: capabilities)
        }
    }

    /// Resolves the default `KotoRuntimeMode` for a Harness under `ceiling`.
    /// - Returns `preferred` when both supported and within `ceiling`.
    /// - When `preferred` exceeds `ceiling`, picks the highest allowed mode at or below `ceiling`.
    /// - When `preferred` is unsupported (e.g. `.approvalRequired` for `.cursor`), converges upward
    ///   to the lowest supported mode within `ceiling` (e.g. `.auto`), or returns `nil` when `ceiling`
    ///   is lower than every mode the Harness supports.
    public static func defaultRuntimeMode(
        for harnessId: KotoHarnessId? = nil,
        capabilities: KotoHarnessCapabilities?,
        ceiling: KotoRuntimeMode,
        preferred: KotoRuntimeMode = .approvalRequired
    ) -> KotoRuntimeMode? {
        let allowed = allowedRuntimeModes(for: harnessId, capabilities: capabilities, ceiling: ceiling)
        guard !allowed.isEmpty else { return nil }
        if allowed.contains(preferred) {
            return preferred
        }
        if let clampedPreferred = allowed.last(where: { rank(of: $0) <= rank(of: preferred) }) {
            return clampedPreferred
        }
        return allowed.first
    }

    public static func supportsInteraction(_ mode: KotoInteractionMode, availableModes: [String]?) -> Bool {
        guard let availableModes else { return true }
        switch mode {
        case .default: return true
        case .plan: return availableModes.contains("plan")
        case .unknown: return false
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

    private static func normalizeOrFailClosed(_ mode: KotoRuntimeMode?) -> KotoRuntimeMode {
        guard let mode else { return .approvalRequired }
        if case .unknown = mode { return .approvalRequired }
        return mode
    }
}
