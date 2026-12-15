import Foundation

/// An immutable selection from one displayed page, shared by copy and draft actions.
public struct KotoCodeSelection: Sendable, Equatable {
    public let path: String
    public let lines: ClosedRange<Int>
    public let snippet: String

    public var pathWithLines: String {
        path + "#" + ComposerQuoteFormatting.lineLabel(lines)
    }
}

extension KotoSessionFileTab {
    public var codeSelection: KotoCodeSelection? {
        guard canQuoteSelection, let selection else { return nil }
        let start = selection.lowerBound - snapshot.startLine
        let end = selection.upperBound - snapshot.startLine
        let content = lines
        guard content.indices.contains(start), content.indices.contains(end) else { return nil }
        return KotoCodeSelection(path: path, lines: selection, snippet: content[start...end].joined(separator: "\n"))
    }
}

private extension KotoSessionFileLocation {
    /// Simple references retain the composer's original Markdown. The angle brackets
    /// distinguish encoded links from legacy raw paths containing literal percent signs.
    var composerLink: String? {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "():"))
        guard let encoded = path.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        let suffix = lines.map { "#" + ComposerQuoteFormatting.lineLabel($0) } ?? ""
        let destination = lines == nil && encoded == path ? path : "<./\(encoded)\(suffix)>"
        let label = (path as NSString).lastPathComponent
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "[", with: "\\[")
            .replacingOccurrences(of: "]", with: "\\]")
            .replacingOccurrences(of: "\n", with: "\\n")
            .replacingOccurrences(of: "\r", with: "\\r")
        return "[\(label)\(suffix)](\(destination))"
    }
}

extension KotoStore {
    @discardableResult
    public func quoteSessionFileSelection(sessionID: String) -> Bool {
        guard let pane = sessionFilePanes[sessionID], pane.isVisible,
              pane.pendingLocation == nil, pane.failure == nil,
              let selection = pane.selectedTab?.codeSelection else { return false }
        return appendFileQuote(selection, sessionID: sessionID)
    }

    func appendFileQuote(_ selection: KotoCodeSelection, sessionID: String) -> Bool {
        guard let link = KotoSessionFileLocation(path: selection.path, lines: selection.lines)?.composerLink else { return false }
        return appendComposerFeedback("> \(link)\n\n" + ComposerQuoteFormatting.codeBlock(selection.snippet), sessionID: sessionID)
    }

    @discardableResult
    public func appendWorkspaceReference(path: String, isDirectory: Bool = false, sessionID: String) -> Bool {
        let destination = isDirectory && !path.hasSuffix("/") ? path + "/" : path
        guard let link = KotoSessionFileLocation(path: destination)?.composerLink else { return false }
        return appendComposerFeedback(link + "\n", sessionID: sessionID)
    }

    @discardableResult
    public func appendDiffSelection(_ selection: DiffLineSelectionQuote, sessionID: String) -> Bool {
        guard selection.startLine > 0, selection.endLine >= selection.startLine else { return false }
        return appendComposerFeedback(selection.formattedComposerQuote(), sessionID: sessionID)
    }

    /// Append to the editable session draft only. Sending still requires the composer's submit action.
    @discardableResult
    public func appendComposerFeedback(_ feedback: String, sessionID: String) -> Bool {
        guard sessionsById[sessionID] != nil, !feedback.isEmpty else { return false }
        let draft = ComposerQuoteFormatting.appending(feedback, to: composerDraft(for: sessionID))
        setComposerDraft(draft, for: sessionID)
        return true
    }
}
