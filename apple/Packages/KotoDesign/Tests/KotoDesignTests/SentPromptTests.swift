import Testing
@testable import KotoDesign

@Suite struct SentPromptTests {
    @Test func desktopPasteReplaysInTextOrderWithLegacyFileLast() {
        let parts = SentPromptPart.layout(
            "[shot.png](koto-attachment://file/b)$review 说明 [shot.png](koto-attachment://file/a)尾部 $PATH",
            skills: ["review"], files: ["shot.png", "shot.png", "old.png"], attachmentIDs: ["a", "b", "c"]
        )
        #expect(parts.compactMap(\.attachmentIndex) == [1, 0, 2])
        #expect(parts.filter { $0.attachmentIndex == nil }.map(\.segment) == [
            .skill(name: "review"), .text(" 说明 "), .text("尾部 $PATH"), .text(" ")
        ])
    }

    @Test func explicitUploadBindsBeforeSameNamedWorkspaceFile() {
        let parts = SentPromptPart.layout(
            "[photo.png](dir/photo.png)看[别名](koto-attachment://file/b)再看[photo.png](koto-attachment://file/a)",
            skills: [], files: ["photo.png", "photo.png"], attachmentIDs: ["a", "b"]
        )
        #expect(parts.map(\.attachmentIndex) == [nil, nil, 1, nil, 0])
        #expect(parts[2].segment == .file(basename: "photo.png", relativePath: "photo.png", isImage: true))
    }

    @Test func draggedImageIsBoundOnceAndUnmentionedFilesStayInline() {
        let parts = SentPromptPart.layout(
            "看 [图.png](附件测试/图.png) [记录.txt](记录.txt)",
            skills: [], files: ["图.png", "记录.txt", "图.png", "note.txt"]
        )
        #expect(parts.compactMap(\.attachmentIndex) == [0, 1, 2, 3])
        #expect(parts.compactMap { part -> String? in
            if case .file(let name, _, _) = part.segment { return name }
            return nil
        } == ["图.png", "记录.txt", "图.png", "note.txt"])
    }

    @Test func attachmentOnlyPromptHasOneImageChip() {
        let parts = SentPromptPart.layout("", skills: [], files: ["photo.png"])
        #expect(parts.map(\.segment) == [.file(basename: "photo.png", relativePath: "photo.png", isImage: true)])
        #expect(parts.compactMap(\.attachmentIndex) == [0])
    }

    @Test func sameNamedReferencesKeepSeparateFilesAndDoNotCaptureDirectories() {
        let parts = SentPromptPart.layout(
            "[x.png](x.png/) [x.png](one/x.png) [x.png](two/x.png)",
            skills: [], files: ["x.png", "x.png"]
        )
        #expect(parts.filter { if case .file = $0.segment { true } else { false } }
            .map(\.attachmentIndex) == [nil, 0, 1])
    }
}
