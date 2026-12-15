import Foundation
import KotoProtocol

extension KotoSessionFileLocation {
    /// Navigate only when a direct preview command identifies one workspace destination.
    public static func requestedPreview(prompt: String, reply: String, cwd: String) -> Self? {
        let request = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let command = request.range(
            of: #"^(?:(?:请帮我|请|帮我)?(?:打开预览|预览|在工作台打开)|(?:please )?preview\b)"#,
            options: [.regularExpression, .caseInsensitive]
        ) else { return nil }
        let target = request[command.upperBound...]
            .trimmingCharacters(in: .whitespaces.union(CharacterSet(charactersIn: "`「」“”！!。")))
        guard !target.isEmpty, !target.contains(where: \.isNewline),
              target.range(of: #"[?？]|怎么|如何|为什么|吗$|呢$"#, options: .regularExpression) == nil,
              let markdown = try? AttributedString(markdown: reply) else { return nil }

        var match: Self?
        for (url, range) in markdown.runs[\.link] {
            guard let url, let location = Self(url: url, cwd: cwd),
                  !location.path.split(separator: "/").contains("..") else { continue }
            let label = String(markdown[range].characters)
            let name = (location.path as NSString).lastPathComponent
            let matchesLabel = !target.contains("/") && !target.contains(".") && target == label
            guard target == location.path || target == name || matchesLabel else { continue }
            if let match, match != location { return nil }
            match = location
        }
        return match
    }
}

public struct KotoSessionBrowser: Equatable, Sendable {
    public internal(set) var directories: [String: [KotoProjectDirectoryEntry]] = [:]
    public internal(set) var expanded: Set<String> = ["."]
    public internal(set) var focusedDirectory: String?
    public internal(set) var failures: [String: KotoSessionFileFailure] = [:]
    var requests: [String: UUID] = [:]
    var history: [KotoSessionFileLocation] = []
    var cursor = -1
    public var canGoBack: Bool { cursor > 0 }
    public var canGoForward: Bool { history.indices.contains(cursor + 1) }

    mutating func record(_ location: KotoSessionFileLocation, historyIndex: Int?) {
        if let historyIndex {
            cursor = historyIndex
        } else if history.indices.contains(cursor), history[cursor] == location {
            return
        } else {
            history.removeSubrange((cursor + 1)...)
            history.append(location)
            if history.count > 100 { history.removeFirst() }
            cursor = history.count - 1
        }
    }

    mutating func reveal(_ path: String, directory: Bool) {
        let components = path.split(separator: "/")
        let parents = components.dropLast(directory ? 0 : 1)
        var ancestor = ""
        for part in parents {
            ancestor = ancestor.isEmpty ? String(part) : ancestor + "/" + part
            expanded.insert(ancestor)
        }
        focusedDirectory = directory ? ancestor : nil
    }
}

extension KotoStore {
    public func navigateSessionHistory(back: Bool, sessionID: String) async {
        guard let browser = sessionFilePanes[sessionID]?.browser else { return }
        let index = browser.cursor + (back ? -1 : 1)
        guard browser.history.indices.contains(index) else { return }
        await navigate(browser.history[index], sessionID: sessionID, pinned: false, historyIndex: index)
    }

    public func toggleSessionDirectory(_ path: String, sessionID: String) {
        guard var pane = sessionFilePanes[sessionID] else { return }
        if !pane.browser.expanded.insert(path).inserted {
            pane.browser.expanded.remove(path)
        }
        pane.browser.focusedDirectory = path
        sessionFilePanes[sessionID] = pane
    }

    public func loadSessionDirectory(_ path: String, sessionID: String, refresh: Bool = false) async {
        guard let session = sessionsById[sessionID],
              let browser = sessionFilePanes[sessionID]?.browser,
              browser.expanded.contains(path), !path.hasPrefix("/"),
              !path.split(separator: "/").contains(".."),
              refresh || (browser.directories[path] == nil && browser.requests[path] == nil) else { return }
        let id = UUID()
        sessionFilePanes[sessionID]?.browser.requests[path] = id
        sessionFilePanes[sessionID]?.browser.failures[path] = nil
        defer {
            if sessionFilePanes[sessionID]?.browser.requests[path] == id {
                sessionFilePanes[sessionID]?.browser.requests[path] = nil
            }
        }
        do {
            let result: KotoProjectDirectoryListResult = try await sendRoutedMachineRequest(
                targetMachineId: session.machineId, method: "project.directory.list",
                params: KotoProjectDirectoryListParams(projectId: session.projectId, sessionId: sessionID, path: path)
            )
            guard sessionFilePanes[sessionID]?.browser.requests[path] == id else { return }
            guard result.path == path, result.machineId == session.machineId,
                  result.sessionId == sessionID, result.projectId == session.projectId else {
                sessionFilePanes[sessionID]?.browser.failures[path] = .failed
                return
            }
            sessionFilePanes[sessionID]?.browser.directories[path] = result.entries
        } catch {
            guard sessionFilePanes[sessionID]?.browser.requests[path] == id else { return }
            sessionFilePanes[sessionID]?.browser.failures[path] = KotoSessionFileFailure(error)
        }
    }
}
