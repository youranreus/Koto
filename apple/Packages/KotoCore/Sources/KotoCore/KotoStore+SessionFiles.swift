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
        if path.hasPrefix("/") {
            components.percentEncodedPath = "/%2F" + components.percentEncodedPath.dropFirst(2)
        }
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
            if let fragment = components.fragment {
                guard let range = Self.parseLines(fragment) else { return nil }
                self.init(path: relativePath, lines: range)
            } else {
                self.init(path: relativePath)
            }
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
        self.init(path: path, lines: lines)
    }

    /// Only explicit reader references may target a single file outside the project.
    /// Project search, mentions and automatic preview requests use the stricter initializer.
    public init?(readerLink raw: String, cwd: String, document: String? = nil) {
        guard !raw.isEmpty, !raw.hasPrefix("//"), let url = URL(string: raw),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.query == nil, parts.host == nil || (url.isFileURL && parts.host == "") else { return nil }
        var file = parts.path
        let internalLink = parts.scheme == Self.previewURLScheme
        if internalLink {
            guard file.hasPrefix("/") else { return nil }
            file.removeFirst()
        } else if let scheme = parts.scheme, !url.isFileURL {
            guard Self.parseLines(file) != nil, !["http", "https", "koto", "javascript", "data", "tel", "mailto"].contains(scheme.lowercased()) else { return nil }
            file = scheme + ":" + file
        }
        var range: ClosedRange<Int>?
        if let fragment = parts.fragment {
            guard let parsed = Self.parseLines(fragment) else { return nil }
            range = parsed
        } else if let colon = file.lastIndex(of: ":"), let parsed = Self.parseLines(String(file[file.index(after: colon)...])) {
            range = parsed
            file = String(file[..<colon])
        }
        guard !file.isEmpty, !file.hasPrefix("//"), !file.hasSuffix("/"), !file.contains("\\"),
              !file.contains(":"), file.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        if !internalLink, !file.hasPrefix("/"), !file.hasPrefix("~/"), let document, let slash = document.lastIndex(of: "/") {
            file = String(document[...slash]) + file
        }
        // Resolve on the execution machine. NSString path standardization would
        // expand ~ against the client user's home and consult local symlinks.
        let home = file.hasPrefix("~/")
        let root = cwd.split(separator: "/")
        var segments: [Substring] = home || file.hasPrefix("/") ? [] : root
        for piece in (home ? file.dropFirst(2) : file[...]).split(separator: "/") {
            if piece == "." { continue }
            if piece == ".." {
                guard !segments.isEmpty else { return nil }
                segments.removeLast()
            } else {
                segments.append(piece)
            }
        }
        guard !segments.isEmpty else { return nil }
        if home {
            path = "~/" + segments.joined(separator: "/")
        } else if segments.starts(with: root) {
            guard segments.count > root.count else { return nil }
            path = segments.dropFirst(root.count).joined(separator: "/")
        } else {
            guard cwd.hasPrefix("/") else { return nil }
            path = "/" + segments.joined(separator: "/")
        }
        lines = range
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

public enum KotoSessionFileFailure: Error, Equatable, Sendable {
    case offline, forbidden, notFound, unsupported, tooLarge, damaged, failed

    init(_ error: Error) {
        guard let error = error as? KotoCoreError else { self = .failed; return }
        switch error {
        case .readOnlyDisconnected, .transportClosed: self = .offline
        default:
            switch error.kotoError?.code {
            case .machineDisconnected: self = .offline
            case .forbidden, .unauthorized: self = .forbidden
            case .notFound: self = .notFound
            case .invalidRequest:
                if error.kotoError?.details?["previewTooLarge"] == .bool(true) { self = .tooLarge }
                else if error.kotoError?.details?["damagedDocument"] == .bool(true) { self = .damaged }
                else { self = .unsupported }
            default: self = .failed
            }
        }
    }
}

public struct KotoSessionFileTab: Identifiable, Equatable, Sendable {
    public var id: String { path }
    public var path: String { snapshot.path }
    public internal(set) var snapshot: KotoProjectFileReadResult
    public internal(set) var targetLines: ClosedRange<Int>?
    public internal(set) var selection: ClosedRange<Int>?
    var selectionAnchor: Int?
    var sourceOverride: Bool?
    public internal(set) var previewY = 0
    public var showSource: Bool { sourceOverride ?? (targetLines != nil) }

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

struct FileWorkspace: Equatable, Sendable {
    let machine: String
    let project: String
    let cwd: String
    let worktree: String?

    init(_ session: KotoCodingSession) {
        machine = session.machineId
        project = session.projectId
        cwd = session.cwd
        worktree = session.worktreePath
    }
}

public struct KotoSessionFilePane: Equatable, Sendable {
    var workspace: FileWorkspace?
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
    // A new snapshot may move an existing session. Discard the old bytes and outstanding
    // request IDs together, leaving unrelated tools and terminal instances alone.
    func invalidateMovedFilePanes() {
        for (id, pane) in sessionFilePanes {
            guard let workspace = pane.workspace, let session = sessionsById[id],
                  workspace != FileWorkspace(session) else { continue }
            var fresh = KotoSessionFilePane()
            fresh.workbench = pane.workbench
            for case .file(let path) in pane.workbench.order { fresh.workbench.close(.file(path)) }
            if case .file = pane.workbench.selected { fresh.workbench.show(.file(nil)) }
            fresh.isVisible = pane.isVisible
            sessionFilePanes[id] = fresh
        }
    }

    public func setSessionFileSource(_ enabled: Bool, sessionID: String) {
        guard var pane = sessionFilePanes[sessionID],
              let index = pane.tabs.firstIndex(where: { $0.path == pane.selectedPath }),
              KotoDocumentFormat(path: pane.tabs[index].path)?.requiresBinary == false else { return }
        pane.tabs[index].sourceOverride = enabled
        pane.workbench.saveDocumentState(pane.tabs[index])
        sessionFilePanes[sessionID] = pane
    }

    public func saveDocumentScroll(_ y: Int, path: String, sessionID: String, historyID: UUID? = nil) {
        if let historyID, sessionFilePanes[sessionID]?.workbench.documentHistoryID != historyID { return }
        guard var pane = sessionFilePanes[sessionID], pane.selectedPath == path,
              let index = pane.tabs.firstIndex(where: { $0.path == path }),
              !pane.tabs[index].showSource, pane.tabs[index].previewY != y else { return }
        pane.tabs[index].previewY = max(0, y)
        pane.workbench.saveDocumentState(pane.tabs[index])
        sessionFilePanes[sessionID] = pane
    }

    public func openSessionFile(
        _ location: KotoSessionFileLocation, sessionID: String, pinned: Bool = false, lineByteOffset: Int? = nil
    ) async {
        await navigate(location, sessionID: sessionID, pinned: pinned, historyIndex: nil, lineByteOffset: lineByteOffset)
    }

    func navigate(_ location: KotoSessionFileLocation, sessionID: String, pinned: Bool, historyIndex: Int?, lineByteOffset: Int? = nil) async {
        guard let session = sessionsById[sessionID] else { return }
        if historyIndex == nil, location.lines == nil, isMachineWritable(session.machineId),
           var pane = sessionFilePanes[sessionID], pane.tabs.contains(where: { $0.path == location.path }) {
            pane.browser.reveal(location.path, directory: false)
            _ = pane.workbench.visit(location, pin: pinned, historyIndex: nil, byteOffset: lineByteOffset)
            sessionFilePanes[sessionID] = pane
            showWorkbenchTab(.file(location.path), sessionID: sessionID)
            return
        }
        let requestID = UUID()
        sessionFilePanes[sessionID, default: .init()].requestID = requestID
        sessionFilePanes[sessionID]?.workspace = FileWorkspace(session)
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
                    preview: true,
                    projectId: session.projectId, path: location.path, sessionId: sessionID,
                    startLine: location.lines?.lowerBound, lineByteOffset: lineByteOffset
                )
            )
            guard !Task.isCancelled, var pane = sessionFilePanes[sessionID], pane.requestID == requestID else { return }
            guard result.machineId == session.machineId, result.projectId == session.projectId, result.path == location.path else {
                pane.failure = .failed
                sessionFilePanes[sessionID] = pane
                return
            }
            var tab = KotoSessionFileTab(snapshot: result, targetLines: location.lines)
            if let historyIndex {
                let history = pane.workbench.activeHistory
                guard history.entries.indices.contains(historyIndex),
                      history.entries[historyIndex].location == location else { return }
                tab.sourceOverride = history.entries[historyIndex].sourceOverride
                tab.previewY = history.entries[historyIndex].previewY
            }
            if let index = pane.tabs.firstIndex(where: { $0.path == tab.path }) {
                pane.tabs[index] = tab
            } else {
                pane.tabs.append(tab)
            }
            if let previous = pane.workbench.visit(location, pin: pinned, historyIndex: historyIndex, byteOffset: lineByteOffset) {
                pane.tabs.removeAll { $0.path == previous }
            }
            pane.browser.reveal(tab.path, directory: false)
            sessionFilePanes[sessionID] = pane
        } catch {
            guard !Task.isCancelled, sessionFilePanes[sessionID]?.requestID == requestID else { return }
            if (error as? KotoCoreError)?.kotoError?.details?["directory"] == .bool(true) {
                _ = sessionFilePanes[sessionID]?.workbench.visit(location, pin: false, historyIndex: historyIndex,
                                                                  byteOffset: nil, directory: true)
                sessionFilePanes[sessionID]?.browser.reveal(location.path, directory: true)
            } else {
                sessionFilePanes[sessionID]?.failure = KotoSessionFileFailure(error)
            }
        }
    }

    /// Wait for a content-free hint. A timeout or an older endpoint also triggers
    /// reconciliation, so an event lost while resubscribing cannot leave stale data.
    public func waitForWorkspaceChange(sessionID: String) async {
        guard let session = sessionsById[sessionID], isMachineWritable(session.machineId) else {
            try? await Task.sleep(for: .seconds(4))
            return
        }
        do {
            let _: [String: Bool] = try await sendRoutedMachineRequest(
                targetMachineId: session.machineId, method: "project.directory.watch",
                params: KotoProjectDirectoryListParams(
                    expectedCwd: session.cwd, projectId: session.projectId, sessionId: sessionID, path: "."
                )
            )
            try? await Task.sleep(for: .milliseconds(200))
        } catch {
            try? await Task.sleep(for: .seconds(4))
        }
    }

    public func refreshOpenFile(sessionID: String) async {
        guard let session = sessionsById[sessionID], isMachineWritable(session.machineId),
              let pane = sessionFilePanes[sessionID], pane.isVisible, pane.requestID == nil,
              pane.workspace == FileWorkspace(session), let tab = pane.selectedTab else { return }
        func stillCurrent() -> Bool {
            guard !Task.isCancelled, let current = sessionFilePanes[sessionID] else { return false }
            return current.workspace == pane.workspace && current.isVisible && current.requestID == nil
                && current.selectedTab?.snapshot == tab.snapshot
        }
        do {
            let info: KotoProjectFileChunkResult = try await sendRoutedMachineRequest(
                targetMachineId: session.machineId, method: "project.file.stat",
                params: KotoProjectFileChunkParams(
                    projectId: session.projectId, sessionId: sessionID, expectedCwd: session.cwd,
                    path: tab.path, offset: 0
                )
            )
            guard stillCurrent(), info.machineId == session.machineId, info.projectId == session.projectId,
                  info.path == tab.path, info.sessionId == sessionID, !info.revision.isEmpty,
                  info.data.isEmpty else { return }
            if info.revision == tab.snapshot.revision {
                if pane.failure == .offline || pane.failure == .notFound { sessionFilePanes[sessionID]?.failure = nil }
                return
            }
            let page: KotoProjectFileReadResult = try await sendRoutedMachineRequest(
                targetMachineId: session.machineId, method: "project.file.read",
                params: KotoProjectFileReadParams(
                    preview: tab.snapshot.previewBase64 != nil,
                    projectId: session.projectId, path: tab.path, sessionId: sessionID,
                    startLine: tab.snapshot.startLine, revision: info.revision
                )
            )
            guard stillCurrent(), page.machineId == session.machineId, page.projectId == session.projectId,
                  page.path == tab.path, page.revision == info.revision,
                  var current = sessionFilePanes[sessionID],
                  let index = current.tabs.firstIndex(where: { $0.path == tab.path }) else { return }
            current.tabs[index].snapshot = page
            current.tabs[index].selection = nil
            current.tabs[index].selectionAnchor = nil
            current.failure = nil
            sessionFilePanes[sessionID] = current
        } catch {
            let failure = KotoSessionFileFailure(error)
            if stillCurrent(), failure == .notFound || failure == .forbidden {
                sessionFilePanes[sessionID]?.failure = failure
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
}

extension KotoStore {
    /// Inline readers never select a workbench tab or move an existing source cursor.
    public func readerImageData(_ source: String, sessionID: String, document: String? = nil) async throws -> Data {
        guard let session = sessionsById[sessionID],
              let file = KotoSessionFileLocation(readerLink: source, cwd: session.cwd, document: document),
              file.lines == nil else { throw KotoSessionFileFailure.forbidden }
        var bytes = Data()
        var revision: String?
        var total: Int?
        repeat {
            try Task.checkCancellation()
            let chunk: KotoProjectFileChunkResult = try await sendRoutedMachineRequest(
                targetMachineId: session.machineId, method: "project.file.chunk",
                params: KotoProjectFileChunkParams(projectId: session.projectId, sessionId: sessionID,
                    expectedCwd: session.cwd, path: file.path, offset: bytes.count, revision: revision)
            )
            guard let current = sessionsById[sessionID], FileWorkspace(current) == FileWorkspace(session),
                  chunk.machineId == session.machineId, chunk.projectId == session.projectId,
                  chunk.path == file.path, chunk.sessionId == sessionID, chunk.offset == bytes.count,
                  !chunk.revision.isEmpty, revision == nil || revision == chunk.revision,
                  total == nil || total == chunk.size, chunk.size > bytes.count, chunk.size <= 16 * 1024 * 1024,
                  let part = Data(base64Encoded: chunk.data),
                  part.count == min(256 * 1024, chunk.size - bytes.count) else { throw KotoSessionFileFailure.damaged }
            total = chunk.size
            revision = chunk.revision
            bytes.append(part)
        } while bytes.count != total
        return bytes
    }
}
