import Foundation
import KotoProtocol

public struct KotoSessionFileLocation: Equatable, Sendable {
    public let path: String
    public let lines: ClosedRange<Int>?

    public static let previewURLScheme = "koto-session-file"

    /// Use an absolute URL so platform text controls can dispatch workspace links in-app.
    public var previewURL: URL? {
        var components = URLComponents()
        components.scheme = Self.previewURLScheme
        components.path = "/" + path
        components.fragment = lines.map(ComposerQuoteFormatting.lineLabel)
        return components.url
    }

    public init?(path: String, lines: ClosedRange<Int>? = nil) {
        guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\0"),
              !path.split(separator: "/").contains("..") else { return nil }
        self.path = path
        self.lines = lines
    }

    public init?(url: URL, cwd: String) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.host == nil || (url.isFileURL && components.host == ""),
              components.query == nil else { return nil }

        if components.scheme == Self.previewURLScheme {
            guard components.path.hasPrefix("/") else { return nil }
            let relativePath = String(components.path.dropFirst())
            guard !relativePath.isEmpty, !relativePath.hasPrefix("/"), !relativePath.contains("\0") else { return nil }
            if let fragment = components.fragment {
                guard let range = Self.parseLines(fragment) else { return nil }
                self.lines = range
            } else {
                self.lines = nil
            }
            self.path = relativePath
            return
        }

        var path = components.path
        var lines: ClosedRange<Int>?
        // A basename link such as README.md:12 is parsed by Foundation as an opaque URL.
        if let scheme = components.scheme, !url.isFileURL {
            guard !["http", "https", "mailto", "tel", "ftp", "koto"].contains(scheme.lowercased()), Self.parseLines(path) != nil else { return nil }
            path = scheme + ":" + path
        }
        if let fragment = components.fragment {
            guard let range = Self.parseLines(fragment) else { return nil }
            lines = range
        } else if let colon = path.lastIndex(of: ":"), let range = Self.parseLines(String(path.suffix(from: path.index(after: colon)))) {
            path = String(path[..<colon])
            lines = range
        }
        if path.hasPrefix("/") {
            let root = cwd.hasSuffix("/") ? cwd : cwd + "/"
            guard cwd.hasPrefix("/"), path.hasPrefix(root) else { return nil }
            path = String(path.dropFirst(root.count))
        } else if url.isFileURL {
            return nil
        }
        while path.hasPrefix("./") { path.removeFirst(2) }
        guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\0") else { return nil }
        self.path = path
        self.lines = lines
    }

    private static func parseLines(_ text: String) -> ClosedRange<Int>? {
        let fields = text.split(separator: "-", omittingEmptySubsequences: false)
        func line(_ value: Substring) -> Int? {
            let digits = value.hasPrefix("L") ? value.dropFirst() : value
            guard digits.utf8.allSatisfy({ (48...57).contains($0) }),
                  let number = Int(digits), (1...Int(Int32.max)).contains(number) else { return nil }
            return number
        }
        guard (1...2).contains(fields.count), let first = fields.first.flatMap(line),
              let last = fields.last.flatMap(line), first <= last else { return nil }
        return first...last
    }
}

public enum KotoSessionFileFailure: Equatable, Sendable {
    case offline, forbidden, notFound, unsupported, failed

    init(_ error: Error) {
        guard let error = error as? KotoCoreError else { self = .failed; return }
        switch error {
        case .readOnlyDisconnected, .transportClosed: self = .offline
        default:
            switch error.kotoError?.code {
            case .machineDisconnected: self = .offline
            case .forbidden, .unauthorized: self = .forbidden
            case .notFound: self = .notFound
            case .invalidRequest: self = .unsupported
            default: self = .failed
            }
        }
    }
}

public struct KotoSessionFileTab: Identifiable, Equatable, Sendable {
    public var id: String { path }
    public var path: String { snapshot.path }
    public let snapshot: KotoProjectFileReadResult
    public internal(set) var targetLines: ClosedRange<Int>?
    public internal(set) var selection: ClosedRange<Int>?
    var selectionAnchor: Int?

    public var lines: [String] {
        guard snapshot.endLine >= snapshot.startLine else { return [] }
        return snapshot.content.components(separatedBy: "\n")
    }

    // Never present a fragment at either page boundary as a complete source line.
    public var canQuoteSelection: Bool {
        guard let selection else { return false }
        return selection.lowerBound >= snapshot.startLine + (snapshot.firstLinePartial == true ? 1 : 0)
            && selection.upperBound <= snapshot.endLine - ((snapshot.lastLinePartial ?? snapshot.truncated) ? 1 : 0)
    }
}

public struct KotoSessionFilePane: Equatable, Sendable {
    public internal(set) var browser = KotoSessionBrowser()
    public internal(set) var tabs: [KotoSessionFileTab] = []
    public internal(set) var workbench = KotoWorkbenchTabs()
    public var selectedPath: String? {
        if case .file(let path) = workbench.selected { return path }
        return nil
    }
    public internal(set) var pendingLocation: KotoSessionFileLocation?
    public internal(set) var failure: KotoSessionFileFailure?
    public internal(set) var isVisible = false
    var requestID: UUID?

    public var selectedTab: KotoSessionFileTab? {
        tabs.first { $0.path == selectedPath }
    }
}

extension KotoStore {
    public func openSessionFile(
        _ location: KotoSessionFileLocation, sessionID: String, pinned: Bool = false, lineByteOffset: Int? = nil
    ) async {
        await navigate(location, sessionID: sessionID, pinned: pinned, historyIndex: nil, lineByteOffset: lineByteOffset)
    }

    func navigate(_ location: KotoSessionFileLocation, sessionID: String, pinned: Bool, historyIndex: Int?, lineByteOffset: Int? = nil) async {
        guard let session = sessionsById[sessionID] else { return }
        if location.lines == nil, isMachineWritable(session.machineId),
           var pane = sessionFilePanes[sessionID], pane.tabs.contains(where: { $0.path == location.path }) {
            pane.browser.record(location, historyIndex: historyIndex)
            pane.browser.reveal(location.path, directory: false)
            _ = pane.workbench.openFile(location.path, pin: pinned)
            sessionFilePanes[sessionID] = pane
            showWorkbenchTab(.file(location.path), sessionID: sessionID)
            return
        }
        let requestID = UUID()
        sessionFilePanes[sessionID, default: .init()].requestID = requestID
        sessionFilePanes[sessionID]?.pendingLocation = location
        sessionFilePanes[sessionID]?.failure = nil
        sessionFilePanes[sessionID]?.isVisible = true
        defer {
            if sessionFilePanes[sessionID]?.requestID == requestID {
                sessionFilePanes[sessionID]?.pendingLocation = nil
                sessionFilePanes[sessionID]?.requestID = nil
            }
        }

        do {
            let result: KotoProjectFileReadResult = try await sendRoutedMachineRequest(
                targetMachineId: session.machineId,
                method: "project.file.read",
                params: KotoProjectFileReadParams(
                    projectId: session.projectId, path: location.path, sessionId: sessionID,
                    startLine: location.lines?.lowerBound, lineByteOffset: lineByteOffset
                )
            )
            guard !Task.isCancelled, var pane = sessionFilePanes[sessionID], pane.requestID == requestID else { return }
            guard result.machineId == session.machineId, result.projectId == session.projectId else {
                pane.failure = .failed
                sessionFilePanes[sessionID] = pane
                return
            }
            let tab = KotoSessionFileTab(snapshot: result, targetLines: location.lines)
            if let index = pane.tabs.firstIndex(where: { $0.path == tab.path }) {
                pane.tabs[index] = tab
            } else {
                pane.tabs.append(tab)
            }
            if let previous = pane.workbench.openFile(tab.path, pin: pinned) {
                pane.tabs.removeAll { $0.path == previous }
            }
            pane.browser.record(location, historyIndex: historyIndex)
            pane.browser.reveal(tab.path, directory: false)
            pane.workbench.scrollPositions[.file(tab.path)] = location.lines?.lowerBound
            sessionFilePanes[sessionID] = pane
        } catch {
            guard !Task.isCancelled, sessionFilePanes[sessionID]?.requestID == requestID else { return }
            if (error as? KotoCoreError)?.kotoError?.details?["directory"] == .bool(true) {
                showWorkbenchTab(.file(nil), sessionID: sessionID)
                sessionFilePanes[sessionID]?.browser.reveal(location.path, directory: true)
                sessionFilePanes[sessionID]?.browser.record(location, historyIndex: historyIndex)
            } else {
                sessionFilePanes[sessionID]?.failure = KotoSessionFileFailure(error)
            }
        }
    }

    public func selectSessionFile(path: String, sessionID: String) {
        showWorkbenchTab(.file(path), sessionID: sessionID)
    }

    public func closeSessionFile(path: String, sessionID: String) {
        closeWorkbenchTab(.file(path), sessionID: sessionID)
    }

    public func hideSessionFiles(sessionID: String) {
        sessionFilePanes[sessionID]?.isVisible = false
        sessionFilePanes[sessionID]?.requestID = nil
        sessionFilePanes[sessionID]?.pendingLocation = nil
    }

    public func selectSessionFileLine(_ line: Int, extending: Bool, sessionID: String) {
        guard var pane = sessionFilePanes[sessionID],
              let index = pane.tabs.firstIndex(where: { $0.path == pane.selectedPath }) else { return }
        let snapshot = pane.tabs[index].snapshot
        guard line >= snapshot.startLine, line <= snapshot.endLine else { return }
        let anchor = extending ? pane.tabs[index].selectionAnchor ?? line : line
        pane.tabs[index].selectionAnchor = anchor
        pane.tabs[index].selection = min(anchor, line)...max(anchor, line)
        sessionFilePanes[sessionID] = pane
    }

    @discardableResult
    public func quoteSessionFileSelection(sessionID: String) -> Bool {
        guard let pane = sessionFilePanes[sessionID], pane.isVisible,
              pane.pendingLocation == nil, pane.failure == nil,
              let tab = pane.selectedTab, tab.canQuoteSelection, let lines = tab.selection else { return false }
        let start = lines.lowerBound - tab.snapshot.startLine
        let end = lines.upperBound - tab.snapshot.startLine
        let content = tab.lines
        guard content.indices.contains(start), content.indices.contains(end) else { return false }
        let snippet = content[start...end].joined(separator: "\n")
        return appendFileQuote(path: tab.path, lines: lines, snippet: snippet, sessionID: sessionID)
    }

    func appendFileQuote(path: String, lines: ClosedRange<Int>, snippet: String, sessionID: String) -> Bool {
        var fence = "```"
        let longestRun = snippet.split(whereSeparator: { $0 != "`" }).map(\.count).max() ?? 0
        if longestRun >= fence.count { fence = String(repeating: "`", count: longestRun + 1) }
        var link = URLComponents()
        link.path = "./" + path
        let lineLabel = ComposerQuoteFormatting.lineLabel(lines)
        link.fragment = lineLabel
        guard let destination = link.string else { return false }
        let quote = "> [\(lineLabel)](<\(destination)>)\n\n\(fence)\n\(snippet)\n\(fence)\n"
        setComposerDraft(ComposerQuoteFormatting.appending(quote, to: composerDraft(for: sessionID)), for: sessionID)
        return true
    }
}
