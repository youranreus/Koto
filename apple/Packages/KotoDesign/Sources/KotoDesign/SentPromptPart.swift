import Foundation

struct SentPromptPart {
    let segment: KotoComposerInlineSegment
    let attachmentIndex: Int?
    var appended = false

    static func layout(_ text: String, skills: Set<String>, files: [String]) -> [Self] {
        // Desktop emits path references in attachment order. Consume one file
        // per matching chip so equal basenames don't swallow other attachments.
        var remaining = Dictionary(grouping: files.indices.reversed(), by: { files[$0] })
        var bound = Set<Int>()
        var parts = KotoComposerInlineParser.parse(text, availableSkillNames: skills).map { segment in
            if case .file(let name, let path, _) = segment.displaySegment,
               !path.hasSuffix("/"), (path as NSString).lastPathComponent == name,
               let index = remaining[name]?.popLast() {
                bound.insert(index)
                return Self(segment: segment, attachmentIndex: index)
            }
            return Self(segment: segment, attachmentIndex: nil)
        }
        for index in files.indices where !bound.contains(index) {
            if !parts.isEmpty { parts.append(Self(segment: .text(" "), attachmentIndex: nil)) }
            let chip = KotoComposerInlineSegment.file(
                basename: files[index], relativePath: files[index], isImage: isImageFile(path: files[index])
            )
            parts.append(Self(segment: chip, attachmentIndex: index, appended: true))
        }
        return parts
    }
}
