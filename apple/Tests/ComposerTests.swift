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
                  models: [.init(id: "current", name: "当前", supportedThinkingLevels: [])],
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

    // Use SwiftUI's public button activation API in the hosted editor. The
    // context popover has one button, while suggestion rows use their own style.
    private struct ActivateButton: PrimitiveButtonStyle {
        let ready: (@escaping () -> Void) -> Void

        func makeBody(configuration: Configuration) -> some View {
            configuration.label.onAppear { ready { configuration.trigger() } }
        }
    }

    func testReturnOpensContextAndKeepsCaretInEditor() async throws {
        let model = try makeModel()
        let session = try XCTUnwrap(model.activeCodingSession)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let selection = ComposerSelection()
        var close: (() -> Void)?
        let editor = KotoIOSComposerEditor(
            draft: Binding(get: { model.activeCodingDraftText }, set: { model.activeCodingDraftText = $0 }),
            focus: .constant(true), selection: selection, skills: nil, mindReferences: nil,
            placeholder: "消息", uploading: [], pasteAttachments: { _ in }
        ).overlay(alignment: .top) {
            SessionCommandOverlay(model: model, machine: session.machineId, harness: session.harnessId,
                                  cwd: session.cwd, session: session, selection: selection)
        }
        .buttonStyle(ActivateButton { close = $0 })
        window.rootViewController = UIHostingController(rootView: editor)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await waitUntil { selection.editor != nil }
        let input = try XCTUnwrap(selection.editor)
        XCTAssertTrue(input.becomeFirstResponder())
        input.insertText("前 后")
        input.selectedRange = NSRange(location: 2, length: 0)
        input.insertText("/context")
        try await waitUntil { input.handlePickerKey != nil }
        input.insertText("\n")
        try await waitUntil { model.activeCodingDraftText == "前 后" }
        try await waitUntil { close != nil }
        try XCTUnwrap(close)()
        XCTAssertTrue(input.isFirstResponder)
        input.insertText("续")
        XCTAssertEqual(model.activeCodingDraftText, "前 续后")
    }
}
