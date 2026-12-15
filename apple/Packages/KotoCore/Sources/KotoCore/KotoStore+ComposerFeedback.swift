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

extension KotoStore {
    @discardableResult
    public func quoteSessionFileSelection(sessionID: String) -> Bool {
        guard let pane = sessionFilePanes[sessionID], pane.isVisible,
              pane.pendingLocation == nil, pane.failure == nil,
              let selection = pane.selectedTab?.codeSelection else { return false }
        return appendFileQuote(path: selection.path, lines: selection.lines, snippet: selection.snippet, sessionID: sessionID)
    }

    func appendFileQuote(path: String, lines: ClosedRange<Int>, snippet: String, sessionID: String) -> Bool {
        var link = URLComponents()
        link.path = "./" + path
        let lineLabel = ComposerQuoteFormatting.lineLabel(lines)
        link.fragment = lineLabel
        guard let destination = link.string else { return false }
        let basename = (path as NSString).lastPathComponent
        let quote = "> [\(basename)#\(lineLabel)](<\(destination)>)\n\n" + ComposerQuoteFormatting.codeBlock(snippet)
        return appendComposerFeedback(quote, sessionID: sessionID)
    }

    @discardableResult
    public func appendWorkspaceReference(path: String, sessionID: String) -> Bool {
        guard KotoSessionFileLocation(path: path) != nil else { return false }
        let basename = (path as NSString).lastPathComponent
        return appendComposerFeedback("[\(basename)](\(path))\n", sessionID: sessionID)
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
