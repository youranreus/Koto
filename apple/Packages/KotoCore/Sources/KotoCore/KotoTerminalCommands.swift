import Foundation
import Observation

/// An editable, terminal-local buffer. Staging text has no transport or pasteboard side effects.
@MainActor
@Observable
public final class KotoTerminalCommands {
    public var draft: String?

    public init() {}

    public func stage(_ command: String) {
        let previous = draft ?? ""
        draft = previous.isEmpty ? command : previous + "\n" + command
    }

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
    /// Match the clicked token in a complete logical line. A suffix after an
    /// ambiguous space must not open a different file in the same worktree.
    public init?(terminalLine text: String, offset: Int, directory: String, workspace: String) {
        guard offset >= 0, offset < text.count else { return nil }
        let click = text.index(text.startIndex, offsetBy: offset)
        let tokens = text.matches(of: #/"[^"]+"(?::\d+(?::\d+)?)?|'[^']+'(?::\d+(?::\d+)?)?|[^\s"'()<>]+/#)
        guard let token = tokens.first(where: { $0.range.contains(click) }) else { return nil }
        let prefix = text[..<token.range.lowerBound].trimmingCharacters(in: .whitespaces)
        let quoted = token.0.first == "\"" || token.0.first == "'"
        guard quoted || prefix.isEmpty || prefix.hasSuffix("(") || prefix.hasSuffix(":")
            || prefix == "at" || prefix.hasSuffix(" at") || prefix == "-->" else { return nil }
        self.init(terminalToken: String(token.0), directory: directory, workspace: workspace)
    }

    /// Resolve a diagnostic lexically. A remote cwd must never be resolved on the local filesystem.
    public init?(terminalToken: String, directory: String, workspace: String) {
        var token = terminalToken.trimmingCharacters(in: CharacterSet(charactersIn: "()[]<>,;:"))
        if let quote = token.first, quote == "\"" || quote == "'" {
            guard let close = token.dropFirst().firstIndex(of: quote) else { return nil }
            token.remove(at: close)
            token.removeFirst()
        } else if token.contains(where: \.isWhitespace) { return nil }
        guard let match = token.wholeMatch(of: #/([^:]+):(\d+)(?::\d+)?/#),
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
