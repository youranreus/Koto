import Foundation
import Observation

/// An editable, terminal-local buffer. Staging text has no transport or pasteboard side effects.
@MainActor
@Observable
public final class KotoTerminalCommands {
    public var draft: String?

    public init() {}

    public func confirm(send: (Data) async throws -> Void) async rethrows {
        guard let command = draft, !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        draft = nil
        do {
            try await send(Data((command + "\r").utf8))
        } catch {
            if draft == nil { draft = command }
            throw error
        }
    }

    public static func suggestions(in markdown: String) -> [String] {
        var result: [String] = []
        var lines: [Substring] = []
        var language: String?
        for line in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if let hint = language {
                if trimmed == "```" {
                    if ["", "sh", "bash", "zsh", "shell", "fish"].contains(hint), !lines.isEmpty {
                        result.append(lines.joined(separator: "\n"))
                    }
                    language = nil
                    lines.removeAll()
                } else {
                    lines.append(line)
                }
            } else if trimmed.hasPrefix("```") {
                language = trimmed.dropFirst(3).trimmingCharacters(in: .whitespaces).lowercased()
            }
        }
        return result
    }
}

extension KotoStore {
    @discardableResult
    public func appendTerminalOutput(_ selection: String, sessionID: String) -> Bool {
        guard !selection.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return appendComposerFeedback(
            "请根据以下终端输出定位并修复问题。\n\n" + ComposerQuoteFormatting.codeBlock(selection),
            sessionID: sessionID
        )
    }
}

extension KotoSessionFileLocation {
    /// Resolve a diagnostic lexically. A remote cwd must never be resolved on the local filesystem.
    public init?(terminalToken: String, directory: String, workspace: String) {
        let token = terminalToken.trimmingCharacters(in: CharacterSet(charactersIn: "()[]<>\",;:"))
        guard let match = token.wholeMatch(of: #/([^:\s]+):(\d+)(?::\d+)?/#),
              let line = Int(match.2), (1...Int(Int32.max)).contains(line) else { return nil }
        let path = String(match.1)
        let cwd = directory.hasPrefix("file:") ? URL(string: directory)?.path(percentEncoded: false) : directory
        guard let cwd, cwd.hasPrefix("/"), workspace.hasPrefix("/") else { return nil }
        var parts: [Substring] = []
        for part in (path.hasPrefix("/") ? path : cwd + "/" + path).split(separator: "/") {
            switch part {
            case ".": continue
            case "..": guard parts.popLast() != nil else { return nil }
            default: parts.append(part)
            }
        }
        let root = workspace.split(separator: "/")
        guard parts.starts(with: root) else { return nil }
        self.init(path: parts.dropFirst(root.count).joined(separator: "/"), lines: line...line)
    }
}
