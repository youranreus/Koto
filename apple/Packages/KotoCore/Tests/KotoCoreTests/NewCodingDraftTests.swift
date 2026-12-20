import Foundation
import Testing
import KotoProtocol
import KotoCore

@MainActor
struct NewCodingDraftTests {
    @Test func discardedPhotoDoesNotJoinTheNextDraftEvenOnTheSameDevice() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        let target = NewCodingDraft.Target(machine: "a", project: "p", harness: .codex)
        draft.target = target
        let photo = try #require(draft.beginPhotoImport())
        #expect(draft.hasContent)
        draft.discard()
        draft.target = target
        #expect(!draft.endPhotoImport(photo))
        #expect(!draft.hasContent)
    }

    @Test func switchingMachinesScopesChoicesAndNeverSubstitutesAnInvalidDraft() {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        #expect(draft.suggestion(for: "a", projects: ["p"], agents: [.codex]).project == "p")
        #expect(draft.suggestion(for: "b", projects: ["q", "r"], agents: [.codex]).project == nil)
        draft.target = .init(machine: "a", project: "p", harness: .codex)
        draft.text = "keep"
        let invalid = draft.suggestion(for: "a", projects: ["q"], agents: [.antigravity])
        #expect(invalid.project == nil)
        #expect(invalid.harness == nil)
        let switched = draft.suggestion(for: "b", projects: ["r"], agents: [.antigravity])
        #expect(switched.project == "r")
        #expect(switched.harness == .antigravity)
        #expect(draft.target?.project == "p")
    }

    @Test func relaunchKeepsInputAndOriginalDestinationUntilExplicitChange() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "a", project: "p", harness: .codex)
        draft.text = "continue"
        draft.mode = .autoAcceptEdits
        try draft.add(Data([42]), filename: "a.png", mime: "image/png", source: .upload)
        let restored = NewCodingDraft(directory: directory)
        #expect(restored.target == draft.target)
        #expect(restored.text == "continue")
        #expect(restored.mode == .autoAcceptEdits)
        let file = try #require(restored.files.first)
        #expect(try restored.bytes(file) == Data([42]))
        #expect(restored.prompt == "continue")
        restored.text = ""
        #expect(restored.prompt == "请查看附件。")
        restored.discard()
        #expect(!NewCodingDraft(directory: directory).hasContent)
        #expect(throws: (any Error).self) { try restored.bytes(file) }
    }
}
