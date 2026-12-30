import Foundation
import KotoProtocol

// MARK: - Composer Keyboard Send Contract (IME-Safe)

public enum KotoComposerKeyboardAction: Sendable, Equatable {
    case send
    case insertNewline
    case ignore
}

/// Pure keyboard contract for the ADE Composer editor:
/// - Default `Enter` sends when not in IME composition (`!hasMarkedText`).
/// - `Shift+Enter` inserts a newline.
/// - `⌘+Enter` also sends when not in IME composition.
public enum KotoComposerKeyboardPolicy: Sendable {
    public static func action(
        isReturnKey: Bool,
        hasShift: Bool,
        hasCommand: Bool,
        hasControl: Bool,
        hasOption: Bool,
        hasMarkedText: Bool
    ) -> KotoComposerKeyboardAction {
        guard isReturnKey, !hasMarkedText else {
            return .ignore
        }
        if hasCommand && !hasControl && !hasOption {
            return .send
        }
        if hasShift && !hasCommand && !hasControl && !hasOption {
            return .insertNewline
        }
        if !hasShift && !hasCommand && !hasControl && !hasOption {
            return .send
        }
        return .ignore
    }
}

// MARK: - Merged Harness / Model / Thinking Picker Presentation

public struct KotoComposerHarnessGroup: Sendable, Equatable, Identifiable {
    public let harnessId: KotoHarnessId
    public let displayName: String
    public let isSelectable: Bool
    public let disabledReason: String?
    public let models: [KotoHarnessModelInfo]
    public let defaultModelId: String?

    public var id: String { KotoHarnessSettingsPresentation.key(for: harnessId) }

    public init(
        harnessId: KotoHarnessId,
        displayName: String,
        isSelectable: Bool,
        disabledReason: String?,
        models: [KotoHarnessModelInfo],
        defaultModelId: String?
    ) {
        self.harnessId = harnessId
        self.displayName = displayName
        self.isSelectable = isSelectable
        self.disabledReason = disabledReason
        self.models = models
        self.defaultModelId = defaultModelId
    }
}

public struct KotoComposerModelPickerPresentation: Sendable, Equatable {
    public let isHarnessLocked: Bool
    public let activeHarnessId: KotoHarnessId
    public let activeModelId: String?
    public let activeModelLabel: String
    public let activeThinkingLevel: String?
    public let activeThinkingLabel: String?
    public let availableThinkingLevels: [KotoHarnessThinkingOption]
    public let groups: [KotoComposerHarnessGroup]

    public var supportsFastMode: Bool {
        groups.first { $0.harnessId == activeHarnessId }?
            .models.first { $0.id == activeModelId }?.supportsFastMode == true
    }

    public var showsThinkingPicker: Bool {
        !availableThinkingLevels.isEmpty
    }

    public var compactTriggerTitle: String {
        if let activeThinkingLabel, !activeThinkingLabel.isEmpty {
            return "\(activeModelLabel) · \(activeThinkingLabel)"
        }
        return activeModelLabel
    }

    public static func buildForNewSession(
        catalogEntries: [KotoHarnessCatalogEntry],
        selectedHarnessId: KotoHarnessId,
        selectedModelId: String?,
        selectedThinkingLevel: String?
    ) -> KotoComposerModelPickerPresentation {
        let ordered = KotoHarnessSettingsPresentation.orderedEntries(from: catalogEntries)
        let groups = ordered
            .filter { $0.enabled && $0.status != .notInstalled }
            .map { makeGroup(from: $0) }
        let activeEntry = ordered.first(where: { $0.harnessId == selectedHarnessId })
            ?? KotoHarnessSettingsPresentation.fallbackEntry(for: selectedHarnessId)

        let resolvedModelId = resolveModelId(preferred: selectedModelId, entry: activeEntry)
        let matchedModel = resolvedModelId.flatMap { id in
            activeEntry.models.first(where: { $0.id == id })
        }
        let modelLabel = matchedModel?.name ?? resolvedModelId ?? KotoHarnessDescriptor.descriptor(for: selectedHarnessId).displayName
        let thinkingLevels = matchedModel?.supportedThinkingLevels ?? []
        let resolvedThinking = resolveThinkingLevel(
            preferred: selectedThinkingLevel,
            options: thinkingLevels,
            fallback: matchedModel?.defaultThinkingLevel ?? activeEntry.defaultThinkingLevel ?? activeEntry.detectedDefaultThinkingLevel
        )
        let thinkingLabel = resolvedThinking.flatMap { value in
            thinkingLevels.first(where: { $0.value == value })?.label ?? value
        }

        return KotoComposerModelPickerPresentation(
            isHarnessLocked: false,
            activeHarnessId: selectedHarnessId,
            activeModelId: resolvedModelId,
            activeModelLabel: modelLabel,
            activeThinkingLevel: resolvedThinking,
            activeThinkingLabel: thinkingLabel,
            availableThinkingLevels: thinkingLevels,
            groups: groups
        )
    }

    public static func buildForExistingSession(
        session: KotoCodingSession,
        catalogEntries: [KotoHarnessCatalogEntry]
    ) -> KotoComposerModelPickerPresentation {
        let ordered = KotoHarnessSettingsPresentation.orderedEntries(from: catalogEntries)
        let activeEntry = ordered.first(where: { $0.harnessId == session.harnessId })
            ?? KotoHarnessSettingsPresentation.fallbackEntry(for: session.harnessId)
        let lockedGroup = KotoComposerHarnessGroup(
            harnessId: activeEntry.harnessId,
            displayName: activeEntry.displayName,
            isSelectable: true,
            disabledReason: nil,
            models: activeEntry.models,
            defaultModelId: KotoHarnessModelSelectionPolicy.effectiveModelId(for: activeEntry)
        )

        let resolvedModelId = resolveModelId(preferred: session.model, entry: activeEntry)
        let matchedModel = resolvedModelId.flatMap { id in
            activeEntry.models.first(where: { $0.id == id })
        }
        let modelLabel = matchedModel?.name ?? resolvedModelId ?? KotoHarnessDescriptor.descriptor(for: session.harnessId).displayName

        // Prefer live session-advertised thinking levels when present (e.g. ACP dynamic thought_level),
        // falling back to catalog model metadata.
        let thinkingLevels: [KotoHarnessThinkingOption]
        if let sessionLevels = session.availableThinkingLevels {
            thinkingLevels = sessionLevels
        } else {
            thinkingLevels = matchedModel?.supportedThinkingLevels ?? []
        }

        let resolvedThinking = resolveThinkingLevel(
            preferred: session.thinkingLevel,
            options: thinkingLevels,
            fallback: matchedModel?.defaultThinkingLevel ?? activeEntry.defaultThinkingLevel ?? activeEntry.detectedDefaultThinkingLevel
        )
        let thinkingLabel = resolvedThinking.flatMap { value in
            thinkingLevels.first(where: { $0.value == value })?.label ?? value
        }

        return KotoComposerModelPickerPresentation(
            isHarnessLocked: true,
            activeHarnessId: session.harnessId,
            activeModelId: resolvedModelId,
            activeModelLabel: modelLabel,
            activeThinkingLevel: resolvedThinking,
            activeThinkingLabel: thinkingLabel,
            availableThinkingLevels: thinkingLevels,
            groups: [lockedGroup]
        )
    }

    public static func preferredReadyHarnessId(
        in catalogEntries: [KotoHarnessCatalogEntry],
        fallback: KotoHarnessId = .antigravity
    ) -> KotoHarnessId {
        let ordered = KotoHarnessSettingsPresentation.orderedEntries(from: catalogEntries)
        if let preferred = ordered.first(where: { $0.harnessId == fallback && $0.enabled && $0.status == .ready }) {
            return preferred.harnessId
        }
        if let anyReady = ordered.first(where: { $0.enabled && $0.status == .ready }) {
            return anyReady.harnessId
        }
        return fallback
    }

    private static func makeGroup(from entry: KotoHarnessCatalogEntry) -> KotoComposerHarnessGroup {
        let isSelectable = entry.enabled && entry.status == .ready
        let disabledReason: String?
        if !entry.enabled {
            disabledReason = "已停用"
        } else {
            switch entry.status {
            case .ready:
                disabledReason = nil
            case .notInstalled:
                disabledReason = "未安装"
            case .notAuthenticated:
                disabledReason = "未登录"
            case .error:
                disabledReason = "不可用"
            case .unknown(let raw):
                disabledReason = raw
            }
        }

        return KotoComposerHarnessGroup(
            harnessId: entry.harnessId,
            displayName: entry.displayName,
            isSelectable: isSelectable,
            disabledReason: disabledReason,
            models: entry.models,
            defaultModelId: KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)
        )
    }

    private static func resolveModelId(preferred: String?, entry: KotoHarnessCatalogEntry) -> String? {
        if let trimmed = preferred?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
            return trimmed
        }
        return KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry)
    }

    public static func resolveThinkingLevel(
        preferred: String?,
        options: [KotoHarnessThinkingOption],
        fallback: String?
    ) -> String? {
        guard !options.isEmpty else { return nil }
        let validValues = Set(options.map(\.value))
        if let preferred = preferred?.trimmingCharacters(in: .whitespacesAndNewlines),
           !preferred.isEmpty,
           validValues.contains(preferred) {
            return preferred
        }
        if let fallback = fallback?.trimmingCharacters(in: .whitespacesAndNewlines),
           !fallback.isEmpty,
           validValues.contains(fallback) {
            return fallback
        }
        return options.first?.value
    }
}
