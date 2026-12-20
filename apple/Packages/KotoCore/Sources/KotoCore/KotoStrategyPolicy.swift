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

    private static func normalizeOrFailClosed(_ mode: KotoRuntimeMode?) -> KotoRuntimeMode {
        guard let mode else { return .approvalRequired }
        if case .unknown = mode { return .approvalRequired }
        return mode
    }
}
