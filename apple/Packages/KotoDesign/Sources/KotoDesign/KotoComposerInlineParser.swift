import Foundation
import KotoCore

// Preview support is narrower than the set of files with image icons.
private func isImageFile(path: String) -> Bool {
    let supported = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "tif", "heic", "heif", "avif", "ico"]
    return supported.contains((path as NSString).pathExtension.lowercased())
}

/// Bidirectional inline segment model projected from plain-text Markdown prompt content.
public enum KotoComposerInlineSegment: Equatable, Hashable, Sendable {
    case text(String)
    case file(basename: String, relativePath: String, isImage: Bool)
    case skill(name: String)

    /// Keep the original token for editing and sending. Only the chip and its
    /// thumbnail resolve encoded workspace links, never legacy paths like "a%20b".
    var displaySegment: Self {
        guard case .file(let label, let target, let isImage) = self else { return self }
        if !target.hasPrefix("<./"), label.contains("\\") {
            var title = ""
            var remaining = label[...]
            while let ch = remaining.popFirst() {
                if ch == "\\", let next = remaining.first, "[]\\".contains(next) {
                    title.append(remaining.removeFirst())
                } else {
                    title.append(ch)
                }
            }
            return .file(basename: title, relativePath: target, isImage: isImage)
        }
        guard target.hasPrefix("<./"), target.hasSuffix(">"),
              let link = URLComponents(string: String(target.dropFirst(3).dropLast())),
              link.scheme == nil, link.host == nil, link.query == nil,
              KotoSessionFileLocation(path: link.path) != nil else { return self }
        let suffix = link.fragment.map { "#" + $0 } ?? ""
        let title = (link.path as NSString).lastPathComponent + suffix
        let image = suffix.isEmpty && !link.path.hasSuffix("/") && isImageFile(path: link.path)
        return .file(basename: title, relativePath: link.path + suffix, isImage: image)
    }

    /// Lossless plain-text Markdown representation of this segment.
    public var plainText: String {
        switch self {
        case .text(let value):
            return value
        case .file(let basename, let relativePath, _):
            return "[\(basename)](\(relativePath))"
        case .skill(let name):
            return "$\(name)"
        }
    }
}

public extension Sequence where Element == KotoComposerInlineSegment {
    /// Serializes parsed segments back to plain-text Markdown with 100% lossless round-trip fidelity.
    func toPlainText() -> String {
        map(\.plainText).joined()
    }
}

/// Pure bidirectional parser projecting plain-text Markdown (`[basename](relativePath)` and `$skill-name`)
/// into inline chip segments while keeping URLs, shell variables, and unknown `$tokens` as plain text.
public enum KotoComposerInlineParser: Sendable {
    private static let excludedURLSchemes: [String] = [
        "http://",
        "https://",
        "mailto:",
        "koto://",
        "ftp://",
        "tel:",
    ]

    public static func parse(
        _ text: String,
        availableSkillNames: Set<String>
    ) -> [KotoComposerInlineSegment] {
        guard !text.isEmpty else { return [] }

        var segments: [KotoComposerInlineSegment] = []
        var textBufferStart = text.startIndex
        var cursor = text.startIndex

        func flushText(upTo end: String.Index) {
            guard textBufferStart < end else { return }
            let slice = String(text[textBufferStart..<end])
            if case .text(let existing) = segments.last {
                segments[segments.count - 1] = .text(existing + slice)
            } else {
                segments.append(.text(slice))
            }
        }

        while cursor < text.endIndex {
            let ch = text[cursor]

            if ch == "[", let match = matchFileLink(in: text, from: cursor) {
                flushText(upTo: cursor)
                segments.append(
                    .file(
                        basename: match.basename,
                        relativePath: match.relativePath,
                        isImage: !match.relativePath.hasSuffix("/") && isImageFile(path: match.relativePath)
                    )
                )
                cursor = match.endIndex
                textBufferStart = cursor
                continue
            }

            if ch == "$", !availableSkillNames.isEmpty,
               isValidSkillBoundary(in: text, before: cursor),
               let match = matchSkillMention(in: text, from: cursor, availableSkillNames: availableSkillNames)
            {
                flushText(upTo: cursor)
                segments.append(.skill(name: match.name))
                cursor = match.endIndex
                textBufferStart = cursor
                continue
            }

            cursor = text.index(after: cursor)
        }

        flushText(upTo: text.endIndex)
        return segments
    }

    public static func toPlainText(_ segments: [KotoComposerInlineSegment]) -> String {
        segments.toPlainText()
    }

    // MARK: - Token Matchers

    private struct FileLinkMatch {
        let basename: String
        let relativePath: String
        let endIndex: String.Index
    }

    private static func matchFileLink(in text: String, from openBracket: String.Index) -> FileLinkMatch? {
        var idx = text.index(after: openBracket)
        let labelStart = idx

        // Scan basename until `]` (disallow nested `[` or newlines)
        while idx < text.endIndex {
            let ch = text[idx]
            if ch == "\\" {
                let next = text.index(after: idx)
                if next < text.endIndex, "[]\\".contains(text[next]) {
                    idx = text.index(after: next)
                    continue
                }
            }
            if ch == "]" {
                break
            }
            if ch == "[" || ch.isNewline {
                return nil
            }
            idx = text.index(after: idx)
        }
        guard idx < text.endIndex, text[idx] == "]" else { return nil }
        let labelEnd = idx
        guard labelStart < labelEnd else { return nil }

        let openParen = text.index(after: labelEnd)
        guard openParen < text.endIndex, text[openParen] == "(" else { return nil }

        let pathStart = text.index(after: openParen)
        idx = pathStart
        var parenDepth = 0
        while idx < text.endIndex {
            let ch = text[idx]
            if ch.isNewline || (ch.isWhitespace && ch != " ") {
                return nil
            }
            if ch == "(" {
                parenDepth += 1
            } else if ch == ")" {
                if parenDepth == 0 {
                    break
                }
                parenDepth -= 1
            }
            idx = text.index(after: idx)
        }
        guard idx < text.endIndex, text[idx] == ")" else { return nil }
        let pathEnd = idx
        guard pathStart < pathEnd else { return nil }

        let basename = String(text[labelStart..<labelEnd])
        let relativePath = String(text[pathStart..<pathEnd])
        guard !relativePath.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let lowerPath = relativePath.lowercased()
        for scheme in excludedURLSchemes {
            if lowerPath.hasPrefix(scheme) {
                return nil
            }
        }

        return FileLinkMatch(
            basename: basename,
            relativePath: relativePath,
            endIndex: text.index(after: pathEnd)
        )
    }

    private struct SkillMentionMatch {
        let name: String
        let endIndex: String.Index
    }

    private static func isValidSkillBoundary(in text: String, before dollarIndex: String.Index) -> Bool {
        guard dollarIndex > text.startIndex else { return true }
        let prev = text[text.index(before: dollarIndex)]
        // Reject ASCII identifier characters immediately preceding `$` (e.g. `foo$tdd`, `a1$tdd`, `a_$tdd`).
        if let ascii = prev.asciiValue {
            let isAsciiAlphaNum = (ascii >= 48 && ascii <= 57)
                || (ascii >= 65 && ascii <= 90)
                || (ascii >= 97 && ascii <= 122)
                || ascii == 95
            if isAsciiAlphaNum {
                return false
            }
        }
        return true
    }

    private static func matchSkillMention(
        in text: String,
        from dollarIndex: String.Index,
        availableSkillNames: Set<String>
    ) -> SkillMentionMatch? {
        let nameStart = text.index(after: dollarIndex)
        guard nameStart < text.endIndex else { return nil }

        // Skill name must not start with a digit (keeps `$5`, `$100` plain text).
        let firstChar = text[nameStart]
        guard !firstChar.isNumber, isSkillNameCharacter(firstChar) else { return nil }

        var idx = nameStart
        while idx < text.endIndex, isSkillNameCharacter(text[idx]) {
            idx = text.index(after: idx)
        }

        // Trim trailing `.` / `:` sentence punctuation (e.g. `$review.` or `$review:`)
        // while preserving internal `.` / `:` (e.g. `ns:review`, `v1.0`).
        while idx > nameStart {
            let prev = text.index(before: idx)
            let ch = text[prev]
            if ch == "." || ch == ":" {
                idx = prev
            } else {
                break
            }
        }

        guard idx > nameStart else { return nil }
        let candidate = String(text[nameStart..<idx])
        guard availableSkillNames.contains(candidate) else { return nil }

        return SkillMentionMatch(name: candidate, endIndex: idx)
    }

    private static func isSkillNameCharacter(_ ch: Character) -> Bool {
        guard let ascii = ch.asciiValue else { return false }
        // [A-Za-z0-9._:-]
        return (ascii >= 48 && ascii <= 57)
            || (ascii >= 65 && ascii <= 90)
            || (ascii >= 97 && ascii <= 122)
            || ascii == 45 // -
            || ascii == 46 // .
            || ascii == 58 // :
            || ascii == 95 // _
    }
}

public extension NSAttributedString.Key {
    static let kotoReferenceSource = NSAttributedString.Key("KotoReferenceSource")
}

public extension NSAttributedString {
    /// A single attribute run can contain multiple identical attachment characters.
    func kotoMarkdown(in range: NSRange) -> String {
        var result = ""
        let text = string as NSString
        enumerateAttribute(.kotoReferenceSource, in: range) { source, part, _ in
            let value = text.substring(with: part)
            if let source = source as? String {
                result += value.replacingOccurrences(of: "\u{FFFC}", with: source)
            } else {
                result += value
            }
        }
        return result
    }
}
