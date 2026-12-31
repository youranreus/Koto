import KotoProtocol
import SwiftUI
import XCTest
@testable import KotoCore
@testable import KotoIOS

@MainActor
final class ComposerTests: XCTestCase {
    private func makeModel() throws -> KotoIOSModel {
        let store = KotoStore(cache: try KotoCacheDatabase(inMemory: true))
        let model = KotoIOSModel(
            store: store, lifecycleController: MobileConnectionLifecycleController(store: store),
            apnsCoordinator: ApnsNotificationCoordinator(
                store: store, httpClient: HubApprovalsHTTPClient(credentialStore: KotoKeychainStore()),
                notificationCenter: UserNotificationCenterAdapter(),
                liveActivityController: NoOpLiveActivityController()
            )
        )
        let session = TestFixtures.makeSession()
        store.sessionsById[session.sessionId] = session
        model.activeCodingSessionId = session.sessionId
        store.machinesById[session.machineId] = TestFixtures.makeMachineState()
        store.hubConnectionState = .connected(.init(
            hubId: "hub", deviceId: "device", epochId: "epoch", protocolVersion: 1,
            peerRole: .hub, negotiatedCapabilities: [], hubUrl: "", wsUrl: ""
        ))
        store.harnessCatalogsByMachineId[session.machineId] = .init(harnesses: [
            .init(harnessId: session.harnessId, displayName: "Antigravity", enabled: true,
                  status: .ready, defaultModel: "current",
                  models: [.init(id: "current", name: "当前", supportedThinkingLevels: [], supportsFastMode: true)],
                  capabilities: session.capabilities, probedAt: session.createdAt)
        ], updatedAt: session.createdAt)
        return model
    }

    func testFailedSaveKeepsTextAndAttachmentsWithoutFailedBubble() async throws {
        let model = try makeModel()
        let id = try XCTUnwrap(model.activeCodingSessionId)
        let file = KotoAttachmentMetadata(
            attachmentId: "image", filename: "a.png", mimeType: "image/png", kind: .image,
            sizeBytes: 8, sha256: "abc", status: .available, createdAt: "", expiresAt: ""
        )
        model.activeCodingDraftText = "请看附件"
        model.activeCodingPendingAttachments = [file]
        let save = model.store.stageStrategy(sessionId: id, fastMode: true)
        XCTAssertTrue(model.activeCodingComposerGate.canSend)
        model.sendCodingPrompt()
        _ = await save.result
        try await waitUntil { !model.isCodingSubmitting }
        XCTAssertEqual(model.activeCodingDraftText, "请看附件")
        XCTAssertEqual(model.activeCodingPendingAttachments, [file])
        XCTAssertTrue(model.activeCodingSessionDetail?.transcript.isEmpty ?? true)
        XCTAssertNotNil(model.codingInlineErrorMessage)
    }

    private func waitUntil(file: StaticString = #filePath, line: UInt = #line, _ condition: @MainActor () -> Bool) async throws {
        let ready = await waitUntilMain(condition: condition)
        XCTAssertTrue(ready, file: file, line: line)
    }

    func testMindCommandsReplaceOnlyTheActiveSlashAndKeepDraft() async throws {
        let model = try makeModel()
        model.store.mindBinding = .init(status: "online", displayName: "助理", capabilities: ["commands"])
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let composer = KotoIOSMindFloatingComposer(model: model, focus: .constant(true))
        window.rootViewController = UIHostingController(rootView: composer)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await waitUntil { model.mindSelection.editor != nil }
        let input = try XCTUnwrap(model.mindSelection.editor)
        XCTAssertTrue(input.becomeFirstResponder())
        input.insertText("/")
        try await waitUntil { input.handlePickerKey != nil }
        XCTAssertEqual(input.handlePickerKey?(.keyboardDownArrow), true)
        input.insertText("\n")
        try await waitUntil { model.currentMindDraftText == "/compress " && input.handlePickerKey == nil }
        input.insertText("重点")
        XCTAssertEqual(model.currentMindDraftText, "/compress 重点")
        XCTAssertTrue(input.isFirstResponder)
        input.selectAll(nil)
        input.insertText("  /st")
        try await waitUntil { input.handlePickerKey != nil }
        input.insertText("\n")
        try await waitUntil { model.currentMindDraftText == "  /status " && input.handlePickerKey == nil }
        input.insertText("/")
        try await waitUntil { model.mindSelection.trigger?.kind == .slash }
        XCTAssertNil(input.handlePickerKey)
    }

    func testModelAndFastOpenSettingsWithoutChangingStrategy() async throws {
        for command in ["/model", "/fast"] {
            try await checkSettingsCommand(command)
        }
    }

    private func checkSettingsCommand(_ command: String) async throws {
        let model = try makeModel()
        let session = try XCTUnwrap(model.activeCodingSession)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let selection = ComposerSelection()
        let editor = KotoIOSComposerEditor(
            draft: Binding(get: { model.activeCodingDraftText }, set: { model.activeCodingDraftText = $0 }),
            focus: .constant(true), selection: selection, skills: nil, mindReferences: nil,
            placeholder: "消息", uploading: [], pasteAttachments: { _ in }
        ).overlay(alignment: .top) {
            SessionCommandOverlay(model: model, machine: session.machineId, harness: session.harnessId,
                                  cwd: session.cwd, session: session, selection: selection)
        }
        window.rootViewController = UIHostingController(rootView: editor)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await waitUntil { selection.editor != nil }
        let input = try XCTUnwrap(selection.editor)
        XCTAssertTrue(input.becomeFirstResponder())
        input.insertText("前 后")
        input.selectedRange = NSRange(location: 2, length: 0)
        input.insertText(command)
        try await waitUntil { input.handlePickerKey != nil }
        input.insertText("\n")
        try await waitUntil { model.activeCodingDraftText == "前 后" }
        try await waitUntil { model.isSessionSettingsSheetPresented }
        XCTAssertEqual(model.activeCodingSession?.fastMode, session.fastMode)
        XCTAssertEqual(input.selectedRange.location, 2)
    }
}
