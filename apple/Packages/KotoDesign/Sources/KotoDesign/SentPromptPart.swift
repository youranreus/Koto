import Foundation

struct SentPromptPart {
    let segment: KotoComposerInlineSegment
    let attachmentIndex: Int?
    var opensAttachment = false

    static func layout(_ text: String, skills: Set<String>, files: [String], attachmentIDs: [String] = []) -> [Self] {
        // Desktop emits path references in attachment order. Consume one file
        // per matching chip so equal basenames don't swallow other attachments.
        let segments = KotoComposerInlineParser.parse(text, availableSkillNames: skills)
        var uploads: [String: Int] = [:]
        for (index, id) in attachmentIDs.enumerated() where files.indices.contains(index) {
            uploads["koto-attachment://file/\(id)"] = index
        }
        let reserved = Set(segments.compactMap { segment -> Int? in
            guard case .file(_, let path, _) = segment else { return nil }
            return uploads[path]
        })
        var remaining = Dictionary(grouping: files.indices.reversed().filter { !reserved.contains($0) }, by: { files[$0] })
        func attachment(_ index: Int) -> Self {
            let chip = KotoComposerInlineSegment.file(
                basename: files[index], relativePath: files[index], isImage: isImageFile(path: files[index])
            )
            return Self(segment: chip, attachmentIndex: index, opensAttachment: true)
        }
        var bound = Set<Int>()
        var parts = segments.compactMap { segment -> Self? in
            if case .file(let name, let path, _) = segment.displaySegment, path.hasPrefix("koto-attachment:") {
                guard let index = uploads[path] else { return Self(segment: .text(name), attachmentIndex: nil) }
                return bound.insert(index).inserted ? attachment(index) : nil
            }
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
            parts.append(attachment(index))
        }
        return parts
    }
}
