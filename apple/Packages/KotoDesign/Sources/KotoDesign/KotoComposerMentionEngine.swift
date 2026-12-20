import Foundation

/// Active composer autocomplete trigger kind (`@` file, `$` skill, `/` slash command / `/skill:xxx`).
public enum KotoComposerTriggerKind: String, Codable, Equatable, Hashable, Sendable {
    case file
    case skill
    case slash

    public var triggerCharacter: Character {
        switch self {
        case .file:
            return "@"
        case .skill:
            return "$"
        case .slash:
            return "/"
        }
    }
}

/// Normalized skill scope for picker badges (`项目` / `用户`).
public enum KotoComposerSkillScope: String, Codable, Equatable, Hashable, Sendable {
    case project
    case user

    public var displayLabel: String {
        switch self {
        case .project:
            return "项目"
        case .user:
            return "用户"
        }
    }

    public var iconName: KotoIconName {
        switch self {
        case .project:
            return .folder
        case .user:
            return .user
        }
    }
}

/// Unified picker item model for `@` files, `$` / `/` skills, and reserved Phase 2 slash commands.
public enum KotoComposerPickerItem: Identifiable, Equatable, Hashable, Sendable {
    case file(
        relativePath: String,
        basename: String,
        directory: String,
        isImage: Bool,
        fileExtension: String
    )
    case skill(
        name: String,
        description: String,
        scope: KotoComposerSkillScope,
        userInvocationOnly: Bool
    )
    case command(
        id: String,
        title: String,
        subtitle: String
    )

    public var id: String {
        switch self {
        case .file(let relativePath, _, _, _, _):
            return "file:\(relativePath)"
        case .skill(let name, _, let scope, _):
            return "skill:\(scope.rawValue):\(name)"
        case .command(let id, _, _):
            return "command:\(id)"
        }
    }

    /// Plain-text Markdown token inserted into the composer when this item is selected.
    public var insertionToken: String {
        switch self {
        case .file(let relativePath, let basename, _, _, _):
            let label = basename.replacingOccurrences(of: "]", with: "\\]")
            let target = relativePath.replacingOccurrences(of: "%", with: "%25")
                .replacingOccurrences(of: " ", with: "%20")
                .replacingOccurrences(of: "(", with: "%28")
                .replacingOccurrences(of: ")", with: "%29")
            return "[\(label)](\(target))"
        case .skill(let name, _, _, _):
            return "$\(name)"
        case .command(let id, _, _):
            return "/\(id)"
        }
    }
}

/// Detected active trigger immediately preceding the caret in the composer.
public struct KotoComposerActiveTrigger: Equatable, Hashable, Sendable {
    public let kind: KotoComposerTriggerKind
    public let query: String
    public let replaceUTF16Range: NSRange
    public let tokenRange: Range<String.Index>

    public init(
        kind: KotoComposerTriggerKind,
        query: String,
        replaceUTF16Range: NSRange,
        tokenRange: Range<String.Index>
    ) {
        self.kind = kind
        self.query = query
        self.replaceUTF16Range = replaceUTF16Range
        self.tokenRange = tokenRange
    }
}

/// Result of replacing an active trigger with a chosen picker item.
public struct KotoComposerReplacementResult: Equatable, Sendable {
    public let text: String
    public let caretUTF16Offset: Int
    public let insertedToken: String

    public init(text: String, caretUTF16Offset: Int, insertedToken: String) {
        self.text = text
        self.caretUTF16Offset = caretUTF16Offset
        self.insertedToken = insertedToken
    }
}

/// Pure, IME-safe trigger detection, skill filtering, and selection replacement engine for Coding Session composers.
public enum KotoComposerMentionEngine: Sendable {
    /// Punctuation allowed immediately before a trigger (`@`, `$`, `/`) or inline `$skill-name` token.
    static let allowedPrecedingPunctuation: Set<Character> = Set(
        "([{\"'<,;:=+-*/" +
        "，。！？；：、（）【】《》「」『』“”‘’〈〉〔〕—…·"
    )

    /// Characters that are valid preceding boundaries for `@`, `$`, and `/` triggers.
    /// Allows whitespace, newlines, punctuation, and non-ASCII characters (e.g. CJK ideographs in
    /// `请看@foo`, `用$review`, `执行/skill:tdd`) while blocking ASCII identifier/email/path characters
    /// (`dev@example.com`, `foo$bar`, `a/b`).
    public static func isAllowedTriggerBoundary(_ character: Character, for kind: KotoComposerTriggerKind) -> Bool {
        if character.isWhitespace || character.isNewline {
            return true
        }
        if kind == .slash && (character == "/" || character == "\\") {
            return false
        }
        if character == "/" {
            return false
        }
        if allowedPrecedingPunctuation.contains(character) {
            return true
        }
        return !character.isASCII
    }

    /// Detects an active `@`, `$`, or `/` trigger immediately preceding `cursorUTF16Offset` (or end of `text`).
    /// Returns `nil` while IME composition is active (`hasMarkedText == true`).
    public static func detectActiveTrigger(
        in text: String,
        cursorUTF16Offset: Int? = nil,
        hasMarkedText: Bool = false
    ) -> KotoComposerActiveTrigger? {
        guard !hasMarkedText, !text.isEmpty else { return nil }

        let utf16 = text.utf16
        let clampedOffset = min(max(0, cursorUTF16Offset ?? utf16.count), utf16.count)
        guard let cursorUTF16Index = utf16.index(
            utf16.startIndex,
            offsetBy: clampedOffset,
            limitedBy: utf16.endIndex
        ), let cursorIndex = cursorUTF16Index.samePosition(in: text) else {
            return nil
        }

        let prefix = text[..<cursorIndex]
        var scanIndex = prefix.endIndex
        while scanIndex > prefix.startIndex {
            let prev = prefix.index(before: scanIndex)
            let ch = prefix[prev]

            if ch.isWhitespace || ch.isNewline {
                return nil
            }

            if let kind = triggerKind(for: ch) {
                // Only treat this character as a trigger if it sits at a valid boundary;
                // otherwise (e.g. `/` inside `@src/App.swift` or `/a/b`), keep scanning backward.
                let atValidBoundary: Bool
                if prev == prefix.startIndex {
                    atValidBoundary = true
                } else {
                    let beforeTrigger = prefix[prefix.index(before: prev)]
                    atValidBoundary = isAllowedTriggerBoundary(beforeTrigger, for: kind)
                }

                if atValidBoundary {
                    let queryStart = prefix.index(after: prev)
                    let query = String(prefix[queryStart..<cursorIndex])

                    // Exclusion rules per trigger kind
                    switch kind {
                    case .skill:
                        // `$` followed by a digit (e.g. `$5`, `$100`, `$20/月`) must NOT trigger.
                        if let first = query.first, first.isNumber {
                            return nil
                        }
                    case .slash:
                        // `/` containing a second `/` or `\` (e.g. `/usr/local/bin`, `/a/b`) must NOT trigger.
                        if query.contains("/") || query.contains("\\") {
                            return nil
                        }
                        // If `/` sits inside an `@path` query with a CJK folder (e.g. `请看@目录/App.swift`),
                        // keep scanning backward so `@目录/App.swift` is matched as `.file`.
                        var lookback = prev
                        var hasFileTriggerEarlierInToken = false
                        while lookback > prefix.startIndex {
                            let earlier = prefix.index(before: lookback)
                            let earlierChar = prefix[earlier]
                            if earlierChar.isWhitespace || earlierChar.isNewline {
                                break
                            }
                            if earlierChar == "@" {
                                let atBoundary = earlier == prefix.startIndex
                                    || isAllowedTriggerBoundary(prefix[prefix.index(before: earlier)], for: .file)
                                if atBoundary {
                                    hasFileTriggerEarlierInToken = true
                                    break
                                }
                            }
                            lookback = earlier
                        }
                        if hasFileTriggerEarlierInToken {
                            scanIndex = prev
                            continue
                        }
                    case .file:
                        break
                    }

                    let startUTF16 = utf16.distance(
                        from: utf16.startIndex,
                        to: prev.samePosition(in: utf16) ?? utf16.startIndex
                    )
                    let lengthUTF16 = clampedOffset - startUTF16
                    return KotoComposerActiveTrigger(
                        kind: kind,
                        query: query,
                        replaceUTF16Range: NSRange(location: startUTF16, length: lengthUTF16),
                        tokenRange: prev..<cursorIndex
                    )
                }
            }

            scanIndex = prev
        }

        return nil
    }

    /// Replaces the active trigger+query range with the selected item's plain-text Markdown token
    /// plus a single trailing space, returning the updated text and new UTF-16 caret offset.
    public static func applySelection(
        _ item: KotoComposerPickerItem,
        to text: String,
        replacing trigger: KotoComposerActiveTrigger
    ) -> KotoComposerReplacementResult {
        let token = item.insertionToken
        let insertion = token + " "
        let nsText = text as NSString

        let clampedLocation = min(max(0, trigger.replaceUTF16Range.location), nsText.length)
        let maxLength = nsText.length - clampedLocation
        let clampedLength = min(max(0, trigger.replaceUTF16Range.length), maxLength)
        let safeRange = NSRange(location: clampedLocation, length: clampedLength)

        let updated = nsText.replacingCharacters(in: safeRange, with: insertion)
        let newCaretOffset = clampedLocation + (insertion as NSString).length

        return KotoComposerReplacementResult(
            text: updated,
            caretUTF16Offset: newCaretOffset,
            insertedToken: token
        )
    }

    /// Filters and ranks skills for `$` and `/` picker queries.
    /// - For `$`: matches skill name and description.
    /// - For `/`: matches `/skill:<name>` prefix as well as `<name>` and description.
    public static func filterSkills(
        _ items: [KotoComposerPickerItem],
        triggerKind: KotoComposerTriggerKind,
        query rawQuery: String,
        displayNames: [String: String] = [:]
    ) -> [KotoComposerPickerItem] {
        let trimmed = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        let effectiveNeedle: String
        if triggerKind == .slash {
            if trimmed.hasPrefix("skill:") {
                effectiveNeedle = String(trimmed.dropFirst("skill:".count))
            } else if !trimmed.isEmpty && "skill:".hasPrefix(trimmed) {
                effectiveNeedle = ""
            } else {
                effectiveNeedle = trimmed
            }
        } else {
            effectiveNeedle = trimmed
        }

        var scored: [(item: KotoComposerPickerItem, score: Int, scopeRank: Int, name: String)] = []

        for item in items {
            guard case .skill(let name, let description, let scope, _) = item else {
                continue
            }
            let lowerName = name.lowercased()
            let labels = [lowerName, displayNames[item.id]?.lowercased() ?? ""]
            let lowerDesc = description.lowercased()
            let scopeRank = scope == .project ? 0 : 1

            if effectiveNeedle.isEmpty {
                scored.append((item, 100, scopeRank, lowerName))
                continue
            }

            if labels.contains(effectiveNeedle) {
                scored.append((item, 1000, scopeRank, lowerName))
            } else if labels.contains(where: { $0.hasPrefix(effectiveNeedle) }) {
                scored.append((item, 800, scopeRank, lowerName))
            } else if labels.contains(where: { $0.contains(effectiveNeedle) }) {
                scored.append((item, 600, scopeRank, lowerName))
            } else if isSubsequence(effectiveNeedle, of: lowerName) {
                scored.append((item, 400, scopeRank, lowerName))
            } else if lowerDesc.contains(effectiveNeedle) {
                scored.append((item, 250, scopeRank, lowerName))
            }
        }

        scored.sort { lhs, rhs in
            if lhs.score != rhs.score { return lhs.score > rhs.score }
            if lhs.scopeRank != rhs.scopeRank { return lhs.scopeRank < rhs.scopeRank }
            return lhs.name < rhs.name
        }

        var seen = Set<String>()
        return scored.filter { seen.insert($0.name).inserted }.map(\.item)
    }

    private static func triggerKind(for character: Character) -> KotoComposerTriggerKind? {
        switch character {
        case "@":
            return .file
        case "$":
            return .skill
        case "/":
            return .slash
        default:
            return nil
        }
    }

    private static func isSubsequence(_ needle: String, of haystack: String) -> Bool {
        var needleIndex = needle.startIndex
        for ch in haystack {
            if needleIndex == needle.endIndex { return true }
            if ch == needle[needleIndex] {
                needleIndex = needle.index(after: needleIndex)
            }
        }
        return needleIndex == needle.endIndex
    }
}
