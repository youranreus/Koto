import Foundation

/// The local file identity remains stable across upload retries and target changes.
/// Only receipts attached to this message are eligible for transmission.
public struct DraftAttachmentToken: Sendable {
    public let id: UUID
    public let filename: String

    public init(id: UUID, filename: String) {
        self.id = id
        self.filename = filename
    }

    public var markdown: String {
        let label = filename.map { character in
            if character.isWhitespace && character != " " { return " " }
            return ("[]\\".contains(character) ? "\\" : "") + String(character)
        }.joined()
        return "[\(label)](koto-attachment://draft/\(id.uuidString))"
    }

    private static let token = try! NSRegularExpression(
        pattern: #"\[((?:\\.|[^\[\]\\\r\n])+)\]\(koto-attachment://draft/([A-Fa-f0-9-]{36})\)"#
    )

    public static func ids(in text: String) -> Set<UUID> {
        guard text.contains("koto-attachment://draft/") else { return [] }
        let source = text as NSString
        return Set(token.matches(in: text, range: NSRange(location: 0, length: source.length)).compactMap {
            UUID(uuidString: source.substring(with: $0.range(at: 2)))
        })
    }

    public static func resolved(_ text: String, receipts: [UUID: String]) -> String {
        guard text.contains("koto-attachment://draft/") else { return text }
        let source = NSMutableString(string: text)
        for match in token.matches(in: text, range: NSRange(location: 0, length: source.length)).reversed() {
            let name = source.substring(with: match.range(at: 1))
            let receipt = UUID(uuidString: source.substring(with: match.range(at: 2))).flatMap { receipts[$0] }
            source.replaceCharacters(in: match.range, with: receipt.map { "[\(name)](koto-attachment://file/\($0))" } ?? name)
        }
        return source as String
    }
}
