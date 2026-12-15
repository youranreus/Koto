import Foundation
import KotoProtocol

/// Cache key for on-demand Diff patches keyed by `diffHash` (ADR-0008).
public struct DiffPatchCacheKey: Hashable, Sendable {
    public let sessionId: String
    public let diffHash: String
    public let path: String?
    public let scope: KotoGitFileScope

    public init(
        sessionId: String,
        diffHash: String,
        path: String? = nil,
        scope: KotoGitFileScope = .all
    ) {
        self.sessionId = sessionId
        self.diffHash = diffHash
        self.path = path
        self.scope = scope
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(sessionId)
        hasher.combine(diffHash)
        hasher.combine(path)
        hasher.combine(scopeKey)
    }

    private var scopeKey: String {
        switch scope {
        case .all:
            return "all"
        case .staged:
            return "staged"
        case .unstaged:
            return "unstaged"
        case .unknown(let raw):
            return "unknown:\(raw)"
        }
    }
}

/// Bounded in-memory LRU cache for on-demand unified diff patches keyed by `diffHash`.
public struct DiffPatchCache: Sendable {
    public let maxEntries: Int
    private var entries: [DiffPatchCacheKey: KotoSessionDiffPatchResult] = [:]
    private var accessOrder: [DiffPatchCacheKey] = []
    public private(set) var hitCount: Int = 0
    public private(set) var missCount: Int = 0

    public init(maxEntries: Int = 128) {
        self.maxEntries = max(1, maxEntries)
    }

    public var count: Int {
        entries.count
    }

    public mutating func get(_ key: DiffPatchCacheKey) -> KotoSessionDiffPatchResult? {
        guard let value = entries[key] else {
            missCount += 1
            return nil
        }
        hitCount += 1
        touch(key)
        return value
    }

    public func peek(_ key: DiffPatchCacheKey) -> KotoSessionDiffPatchResult? {
        entries[key]
    }

    public mutating func set(_ value: KotoSessionDiffPatchResult, for key: DiffPatchCacheKey) {
        entries[key] = value
        touch(key)
        while accessOrder.count > maxEntries {
            let evicted = accessOrder.removeFirst()
            entries.removeValue(forKey: evicted)
        }
    }

    public mutating func clear(sessionId: String? = nil) {
        if let sessionId {
            entries = entries.filter { $0.key.sessionId != sessionId }
            accessOrder.removeAll { $0.sessionId == sessionId }
        } else {
            entries.removeAll()
            accessOrder.removeAll()
        }
    }

    private mutating func touch(_ key: DiffPatchCacheKey) {
        if let idx = accessOrder.firstIndex(of: key) {
            accessOrder.remove(at: idx)
        }
        accessOrder.append(key)
    }
}

/// Side of a unified or split diff line selection emitted by `@koto/diff-web`.
public enum DiffLineSide: String, Codable, Sendable, Equatable {
    case additions
    case deletions
}

enum ComposerQuoteFormatting {
    static func lineLabel(_ lines: ClosedRange<Int>) -> String {
        let first = "L\(lines.lowerBound)"
        return lines.lowerBound == lines.upperBound ? first : "\(first)-L\(lines.upperBound)"
    }

    static func codeBlock(_ snippet: String) -> String {
        var fence = "```"
        let longestRun = snippet.split(whereSeparator: { $0 != "`" }).map(\.count).max() ?? 0
        if longestRun >= fence.count { fence = String(repeating: "`", count: longestRun + 1) }
        return "\(fence)\n\(snippet)\n\(fence)\n"
    }

    static func appending(_ quote: String, to draft: String) -> String {
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return quote }
        let separation = draft.hasSuffix("\n\n") ? "" : (draft.hasSuffix("\n") ? "\n" : "\n\n")
        return draft + separation + quote
    }
}

/// Structured line-level code selection emitted by `@koto/diff-web` for one-click composer follow-up.
public struct DiffLineSelectionQuote: Codable, Sendable, Equatable {
    public let path: String
    public let startLine: Int
    public let endLine: Int
    public let side: DiffLineSide
    public let snippet: String
    public let diffHash: String?

    public init(
        path: String,
        startLine: Int,
        endLine: Int,
        side: DiffLineSide = .additions,
        snippet: String,
        diffHash: String? = nil
    ) {
        self.path = path
        self.startLine = min(startLine, endLine)
        self.endLine = max(startLine, endLine)
        self.side = side
        self.snippet = snippet
        self.diffHash = diffHash
    }

    public var lineRangeLabel: String {
        ComposerQuoteFormatting.lineLabel(startLine...endLine)
    }

    public var displayBadge: String {
        let sideSuffix = side == .deletions ? " (old)" : ""
        return "\(path):\(lineRangeLabel)\(sideSuffix)"
    }

    public func formattedComposerQuote() -> String {
        let sideSuffix = side == .deletions ? " (old)" : ""
        let header = "> `\(path):\(lineRangeLabel)`\(sideSuffix)"
        return header + "\n" + ComposerQuoteFormatting.codeBlock(snippet)
    }

    public func injectIntoDraft(_ existingDraft: String) -> String {
        ComposerQuoteFormatting.appending(formattedComposerQuote() + "\n", to: existingDraft)
    }
}

extension KotoSessionDiffPatchResult {
    /// Older Machines may cut off in the middle of a line. Never quote that fragment.
    public var reviewPatch: String {
        guard truncated, patch.utf8.last != 10 else { return patch }
        guard let newline = patch.utf8.lastIndex(of: 10) else { return "" }
        return String(decoding: patch.utf8[...newline], as: UTF8.self)
    }
}
