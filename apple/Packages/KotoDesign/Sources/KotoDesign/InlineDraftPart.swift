public struct InlineDraftPart {
    public let source: String
    public let reference: String?
    public let file: KotoComposerInlineSegment?

    public static func parse(_ text: String, skills: Set<String>?, mind: Bool) -> [Self] {
        var result: [Self] = []
        func appendText(_ text: String) {
            guard !text.isEmpty else { return }
            result.append(Self(source: text, reference: nil, file: nil))
        }
        for segment in KotoComposerInlineParser.parse(text, availableSkillNames: skills ?? []) {
            switch segment {
            case .text(let value) where mind:
                var start = value.startIndex
                for (range, uri) in KotoMindReferenceParser.referenceMatches(in: value) {
                    appendText(String(value[start..<range.lowerBound]))
                    result.append(Self(source: String(value[range]), reference: uri, file: nil))
                    start = range.upperBound
                }
                appendText(String(value[start...]))
            case .text(let value):
                appendText(value)
            case .file(_, let path, _) where skills == nil && !path.hasPrefix("koto-attachment://"):
                appendText(segment.plainText)
            default:
                result.append(Self(source: segment.plainText, reference: nil, file: segment))
            }
        }
        return result
    }
}
