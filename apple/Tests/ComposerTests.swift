import WebKit
import AVKit
import PDFKit
import KotoDesign
import KotoProtocol
import SwiftUI
import XCTest
@testable import KotoCore
@testable import KotoIOS

@MainActor
final class ComposerTests: XCTestCase {

    func testReceiptActionsDistinguishMessages() throws {
        struct Message: Identifiable, Equatable { let id: String }
        let scroll = ConversationScrollView<Message>(frame: .zero)
        defer { scroll.detach() }
        let timeline = ConversationTimeline(
            insets: EdgeInsets(), horizontalInset: 19, spacing: 14,
            entries: [Message(id: "one"), Message(id: "two")], bottomToken: 0,
            controls: ConversationScrollControls(), header: AnyView(EmptyView()), footer: AnyView(EmptyView()),
            receiptActions: { _ in ReceiptActions(check: {}, requestEdit: {}) },
            webRow: { .init(id: $0.id, mode: .coding, text: "同样的文字", user: true) },
            row: { _, _ in AnyView(EmptyView()) }
        )
        scroll.update(timeline, size: .large)
        let names = try XCTUnwrap(scroll.accessibilityCustomActions).map(\.name)
        XCTAssertEqual(Set(names).count, 4)
        XCTAssertEqual(names.filter { $0.contains("核对发送结果") }.count, 2)
        XCTAssertEqual(names.filter { $0.contains("退回编辑") }.count, 2)
    }

    func testRetryReplaysOnlyTheNewAttempt() async throws {
        struct Message: Identifiable, Equatable {
            let id: String
            let row: ReaderRow
            init(_ row: ReaderRow) { self.id = row.id; self.row = row }
        }
        let controls = ConversationScrollControls()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        let scroll = ConversationScrollView<Message>(frame: CGRect(x: 0, y: 90, width: 360, height: 500))
        host.view.addSubview(scroll)
        defer { scroll.detach(); window.isHidden = true }
        var messages = (0..<12).map { Message(ReaderRow(id: "history-\($0)", mode: .assistant, text: "第 \($0) 条历史消息")) }
        let flights = ConversationFlights()
        var rejected = true
        var attempt = UUID()
        messages.append(Message(.init(id: "sent", mode: .coding, text: "重试", user: true)))
        func display(bottom: CGFloat) {
            let timeline = ConversationTimeline(
                insets: EdgeInsets(top: 0, leading: 0, bottom: bottom, trailing: 0),
                horizontalInset: 19, spacing: 14, entries: messages, bottomToken: 0, controls: controls,
                localSendID: "sent", sendAttempt: attempt, flights: flights, isRejected: { _ in rejected },
                header: AnyView(EmptyView()), footer: AnyView(EmptyView()), pagedHistory: true,
                webRow: { $0.row }, row: { _, _ in AnyView(EmptyView()) }
            )
            scroll.update(timeline, size: .large)
            scroll.layoutIfNeeded()
        }
        display(bottom: 130)
        let page = try XCTUnwrap(scroll.subviews.compactMap { $0 as? WKWebView }.first)
        try await waitUntil { !page.isLoading && page.alpha == 1 && scroll.contentOffset.y > 0 }
        let y = scroll.contentOffset.y
        rejected = false
        attempt = UUID()
        messages.append(Message(.init(id: "wait", mode: .coding, running: true)))
        display(bottom: 60)
        try await waitUntil { !flights.active.isEmpty }
        XCTAssertEqual(scroll.contentOffset.y, y, accuracy: 0.5)
        scroll.contentOffset.y -= 40
        scroll.layoutIfNeeded()
        XCTAssertTrue(flights.active.isEmpty, "Revealing the real message must dismiss its preview")
    }

    func testSendingKeepsHistoryUntilVisibleReply() async throws {
        struct Message: Identifiable, Equatable {
            let id: String
            let row: ReaderRow
            init(_ row: ReaderRow) { self.id = row.id; self.row = row }
        }
        let controls = ConversationScrollControls()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        let scroll = ConversationScrollView<Message>(frame: CGRect(x: 0, y: 90, width: 360, height: 500))
        host.view.addSubview(scroll)
        defer { scroll.detach(); window.isHidden = true }
        var messages = (0..<12).map { Message(ReaderRow(id: "history-\($0)", mode: .assistant, text: "第 \($0) 条历史消息")) }
        func display(bottom: CGFloat) {
            let timeline = ConversationTimeline(
                insets: EdgeInsets(top: 0, leading: 0, bottom: bottom, trailing: 0),
                horizontalInset: 19, spacing: 14, entries: messages, bottomToken: 0, controls: controls,
                localSendID: messages.count > 12 ? "sent" : nil,
                header: AnyView(EmptyView()), footer: AnyView(EmptyView()), pagedHistory: true,
                webRow: { $0.row }, row: { _, _ in AnyView(EmptyView()) }
            )
            scroll.update(timeline, size: .large)
            scroll.layoutIfNeeded()
        }
        display(bottom: 130)
        let page = try XCTUnwrap(scroll.subviews.compactMap { $0 as? WKWebView }.first)
        try await waitUntil { !page.isLoading && page.alpha == 1 && scroll.contentOffset.y > 0 }
        let y = scroll.contentOffset.y
        messages.append(Message(.init(id: "sent", mode: .assistant, text: "新的消息", user: true)))
        messages.append(Message(.init(id: "wait", mode: .assistant, waiting: .working)))
        display(bottom: 60)
        try await waitUntil { controls.showsWaitingDots }
        let hiddenPreviewSource = try await page.evaluateJavaScript("""
            getComputedStyle(document.querySelector('.userBubble')).visibility === 'hidden'
            """)
        XCTAssertEqual(hiddenPreviewSource as? Bool, true, "Do not show both the full row and its flying preview")
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(scroll.contentOffset.y, y, accuracy: 0.5)
        let covered = try await page.evaluateJavaScript("""
            getComputedStyle(document.querySelector('.userBubble')).visibility === 'hidden'
            """)
        XCTAssertEqual(covered as? Bool, true, "A partially visible row must not reappear under the button")
        XCTAssertTrue(controls.showsBottomButton)
        XCTAssertTrue(controls.showsWaitingDots)
        let hidden = try await page.evaluateJavaScript("""
            getComputedStyle(document.querySelector('.assistantWaitingBubble')).visibility === 'hidden'
            """)
        XCTAssertEqual(hidden as? Bool, true, "The waiting dots belong only in the offscreen button")
        messages[messages.count - 1] = Message(.init(id: "answer", mode: .assistant, text: "这是本轮的第一段回复。"))
        display(bottom: 60)
        try await waitUntil { scroll.contentOffset.y > y && !controls.showsBottomButton }
    }

    func testLocalSendAndReplyEnterOnceDespiteReplacements() async throws {
        struct Message: Identifiable, Equatable {
            let id: String
            let row: ReaderRow
            init(_ row: ReaderRow) { self.id = row.id; self.row = row }
        }
        let controls = ConversationScrollControls()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        func timeline(_ messages: [Message]) -> ConversationTimeline<Message> {
            ConversationTimeline(
                insets: EdgeInsets(), horizontalInset: 19, spacing: 14, entries: messages, bottomToken: 0,
                controls: controls, localSendID: messages.first?.id, header: AnyView(EmptyView()),
                footer: AnyView(EmptyView()), pagedHistory: true,
                webRow: { $0.row }, row: { _, _ in AnyView(EmptyView()) }
            )
        }
        let host = UIHostingController(rootView: timeline([]))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func page(in view: UIView) -> WKWebView? {
            if let web = view as? WKWebView { return web }
            for child in view.subviews {
                if let web = page(in: child) { return web }
            }
            return nil
        }
        try await waitUntil { page(in: host.view)?.isLoading == false }
        let web = try XCTUnwrap(page(in: host.view))
        _ = try await web.evaluateJavaScript("""
            window.arrivals = [];
            document.addEventListener("animationstart", event => {
                if (event.target.matches(".userBubble")) arrivals.push("user");
                if (event.target.matches(".assistantBubble")) arrivals.push("reply");
            });
            """)
        var user = ReaderRow(id: "local", mode: .assistant, text: "周末去哪儿？", user: true)
        host.rootView = timeline([Message(user), Message(.init(id: "working", mode: .assistant, waiting: .working))])
        try await Task.sleep(for: .milliseconds(450))
        user.timestamp = 1
        var reply = ReaderRow(id: "response", mode: .assistant, text: "去海边", running: true)
        host.rootView = timeline([Message(user), Message(reply)])
        try await Task.sleep(for: .milliseconds(350))
        reply.running = false
        reply.text = "去海边吧。"
        host.rootView = timeline([Message(user), Message(reply)])
        try await Task.sleep(for: .milliseconds(250))
        let arrivals = try await web.evaluateJavaScript("arrivals")
        XCTAssertEqual(arrivals as? [String], ["user", "reply"])
    }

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

    func testSessionFirstPaintAndListPosition() async throws {
        let model = try makeModel()
        let id = try XCTUnwrap(model.activeCodingSessionId)
        for name in ["recent", "middle"] {
            model.store.sessionsById[name] = TestFixtures.makeSession(
                sessionId: name, title: name, lastActivityAt: "2027-01-02T10:00:00Z")
        }
        XCTAssertEqual(model.sessionsListPresentation.sections.flatMap(\.rows).last?.id, id)
        model.activeCodingSessionId = nil
        model.selectedTab = .sessions
        var detail = SessionDetailState(sessionId: id)
        for i in 0..<90 {
            detail.transcript.append(.init(id: "r\(i)", seq: i, turnId: "t\(i)",
                timestamp: "2027-01-01T12:00:00.000Z",
                kind: .assistantMessage(text: String(repeating: "第 \(i) 条消息的正文。", count: 12))))
        }
        model.store.sessionDetailsById[id] = detail
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: KotoIOSRootView(model: model))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func find<T: UIView>(_ type: T.Type, in root: UIView) -> T? {
            if let view = root as? T { return view }
            for child in root.subviews {
                if let view = find(type, in: child) { return view }
            }
            return nil
        }
        try await waitUntil { model.sessionTransition.listHost?.navigationController != nil }
        let nav = try XCTUnwrap(model.sessionTransition.listHost?.navigationController)
        let root = try XCTUnwrap(nav.viewControllers.first?.view)
        try await Task.sleep(for: .milliseconds(600))
        func top() -> CGFloat? {
            guard let list = find(UICollectionView.self, in: root) else { return nil }
            return list.visibleCells.map { $0.convert($0.bounds, to: window).minY }.min()
        }
        let initial = try XCTUnwrap(top())
        var priorHeight: CGFloat?
        for _ in 0..<3 {
            model.openSessionFromList(id)
            XCTAssertNotNil(model.sessionTransition.opening)
            try await waitUntil { model.sessionTransition.opening == nil }
            let page = try XCTUnwrap(nav.topViewController?.view)
            let scroll = try XCTUnwrap(find(ConversationScrollView<KotoADETimelineSegment>.self, in: page))
            let web = try XCTUnwrap(find(WKWebView.self, in: scroll))
            let y = scroll.contentOffset.y
            XCTAssertEqual(web.alpha, 1)
            XCTAssertGreaterThan(y, 0)
            if let priorHeight { XCTAssertEqual(priorHeight, scroll.contentSize.height, accuracy: 1) }
            priorHeight = scroll.contentSize.height
            for _ in 0..<12 {
                try await Task.sleep(for: .milliseconds(16))
                XCTAssertEqual(scroll.contentOffset.y, y, accuracy: 1)
                XCTAssertEqual(scroll.contentSize.height, priorHeight ?? 0, accuracy: 1)
            }
            XCTAssertFalse(nav.isNavigationBarHidden)
            XCTAssertNotNil(nav.navigationBar.backItem)
            let item = try XCTUnwrap(nav.topViewController?.navigationItem)
            XCTAssertFalse(item.hidesBackButton)
            let title = try XCTUnwrap(item.titleView)
            let content = try XCTUnwrap(title.layer.sublayers?.first)
            func titleCenter() -> CGFloat {
                content.convert(content.bounds, to: nav.navigationBar.layer).midX
            }
            let initialCenter = titleCenter()
            XCTAssertEqual(initialCenter, nav.navigationBar.bounds.midX, accuracy: 1)
            nav.popViewController(animated: true)
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertEqual(titleCenter(), initialCenter, accuracy: 1)
            XCTAssertEqual(model.activeCodingSessionId, id)
            XCTAssertEqual(try XCTUnwrap(top()), initial, accuracy: 1)
            try await waitUntil { nav.transitionCoordinator == nil && model.activeCodingSessionId == nil }
            XCTAssertEqual(try XCTUnwrap(top()), initial, accuracy: 1)
        }
    }

    func testRapidSessionNavigation() async throws {
        let model = try makeModel()
        let id = try XCTUnwrap(model.activeCodingSessionId)
        model.activeCodingSessionId = nil
        model.selectedTab = .sessions
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: KotoIOSRootView(model: model))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func find(_ vc: UIViewController) -> UINavigationController? {
            if let nav = vc as? UINavigationController { return nav }
            for child in vc.children { if let nav = find(child) { return nav } }
            return nil
        }
        try await waitUntil { find(host) != nil }
        let nav = try XCTUnwrap(find(host))
        try await Task.sleep(for: .milliseconds(600))
        for delay in [100, 180, 280] {
            model.openSessionFromList(id)
            try await Task.sleep(for: .milliseconds(delay))
            XCTAssertEqual(nav.viewControllers.count, 2)
            XCTAssertNil(nav.transitionCoordinator)
            XCTAssertFalse(nav.isNavigationBarHidden)
            XCTAssertTrue(nav.interactivePopGestureRecognizer?.isEnabled == true)
            XCTAssertTrue(nav.interactiveContentPopGestureRecognizer?.isEnabled == true)

            // Reopen the same session while the system pop animation is still settling.
            XCTAssertNotNil(nav.popViewController(animated: true))
            try await Task.sleep(for: .milliseconds(delay))
            model.openSessionFromList(id)
            try await waitUntil { nav.viewControllers.count == 2 && nav.transitionCoordinator == nil }
            XCTAssertEqual(model.codingPath, [id])
            XCTAssertEqual(model.activeCodingSessionId, id)
            // SwiftUI applies toolbar preferences on the next layout pass.
            let ready = await waitUntilMain(timeout: .milliseconds(150)) {
                !nav.isNavigationBarHidden &&
                nav.interactivePopGestureRecognizer?.isEnabled == true &&
                nav.interactiveContentPopGestureRecognizer?.isEnabled == true
            }
            XCTAssertTrue(ready, "快速重进会话后，导航栏或返回手势未恢复")
            model.codingPath = []
            try await waitUntil {
                nav.viewControllers.count == 1 && nav.transitionCoordinator == nil && model.activeCodingSessionId == nil
            }
        }
    }

    func testLongHistoryLoadsLastPageAndRetainsAnchor() async throws {
        let model = try makeModel()
        let id = try XCTUnwrap(model.activeCodingSessionId)
        var detail = SessionDetailState(sessionId: id)
        for i in 0..<200 {
            let kind: TranscriptEntryKind = i.isMultiple(of: 2)
                ? .userMessage(text: "检查消息 \(i)", clientActionId: nil, deliveryState: .confirmed(seq: i))
                : .assistantMessage(text: "回复 \(i)")
            detail.transcript.append(.init(id: "r\(i)", seq: i, turnId: "t\(i/2)",
                                           timestamp: "2027-01-01T12:00:00.000Z", kind: kind))
        }
        model.store.sessionDetailsById[id] = detail
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: NavigationStack {
            KotoIOSCodingSessionDetailView(model: model, routeId: id)
        })
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await waitUntil { model.codingHistory[id]?.firstID == "r180" }
        for i in 200..<210 {
            detail.transcript.append(.init(id: "r\(i)", seq: i, turnId: "t\(i)",
                timestamp: "2027-01-01T12:00:01.000Z", kind: .assistantMessage(text: "回复 \(i)")))
            model.store.sessionDetailsById[id] = detail
            await Task.yield()
        }
        func page(in view: UIView) -> WKWebView? {
            if let web = view as? WKWebView { return web }
            for child in view.subviews {
                if let web = page(in: child) { return web }
            }
            return nil
        }
        let reader = try XCTUnwrap(page(in: host.view))
        for _ in 0..<100 {
            if try await reader.evaluateJavaScript("document.body?.innerText.includes('回复 209') ?? false") as? Bool == true {
                XCTAssertEqual(model.codingHistory[id]?.firstID, "r180")
                return
            }
            try await Task.sleep(for: .milliseconds(50))
        }
        let last = try await reader.evaluateJavaScript("document.body?.innerText.slice(-90)") as? String
        XCTFail("未显示最新回复，末尾内容为 \(last ?? "空")")
    }

    func testComposerMarkedTextAndDeletingLastReference() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let selection = ComposerSelection()
        let model = try makeModel()
        let editor = KotoIOSComposerEditor(
            draft: Binding(get: { model.activeCodingDraftText }, set: { model.activeCodingDraftText = $0 }), focus: .constant(true),
            selection: selection, skills: [], mindReferences: nil, placeholder: "发送消息",
            uploading: [], pasteAttachments: { _ in }, viewportHeight: 40
        )
        let nav = UINavigationController(rootViewController: UIViewController())
        window.rootViewController = nav
        window.makeKeyAndVisible()
        nav.pushViewController(UIHostingController(rootView: editor), animated: false)
        defer { window.isHidden = true }
        try await waitUntil { selection.editor?.window != nil }
        let input = try XCTUnwrap(selection.editor)
        input.layoutIfNeeded()
        let hint = try XCTUnwrap(input.subviews.compactMap { $0 as? UILabel }.first { $0.text == "发送消息" })
        XCTAssertEqual(hint.frame.midY, input.bounds.midY, accuracy: 1)
        let pop = try XCTUnwrap(nav.interactivePopGestureRecognizer)
        let contentPop = try XCTUnwrap(nav.interactiveContentPopGestureRecognizer)
        let saved = [pop.isEnabled, contentPop.isEnabled]
        XCTAssertTrue(input.becomeFirstResponder())
        XCTAssertFalse(pop.isEnabled)
        XCTAssertFalse(contentPop.isEnabled)
        input.setMarkedText("d", selectedRange: NSRange(location: 1, length: 0))
        input.layoutIfNeeded()
        XCTAssertTrue(hint.isHidden)
        XCTAssertEqual(model.activeCodingDraftText, "")
        input.unmarkText()
        input.selectAll(nil)
        input.deleteBackward()
        let token = DraftAttachmentToken(id: UUID(), filename: "demo.png")
        input.insertText(token.markdown)
        try await waitUntil { input.textStorage.length == 1 && input.textStorage.attribute(.attachment, at: 0, effectiveRange: nil) != nil }
        input.deleteBackward()
        input.layoutIfNeeded()
        XCTAssertFalse(hint.isHidden)
        input.insertText("sss")
        XCTAssertEqual(input.text, "sss")
        XCTAssertEqual(input.textStorage.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor, .label)
        XCTAssertEqual(input.textStorage.attribute(.font, at: 0, effectiveRange: nil) as? UIFont, UIFont.preferredFont(forTextStyle: .body))
        XCTAssertTrue(input.resignFirstResponder())
        XCTAssertEqual([pop.isEnabled, contentPop.isEnabled], saved)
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

@MainActor
final class HTMLReaderTests: XCTestCase {
    func testPageRunsScriptsAndLocalResourcesWithoutReaderBridge() async throws {
        let page = try KotoHTMLPage(html: """
            <link rel="stylesheet" href="../themes/base.css">
            <button onclick="document.title='clicked'">点击</button>
            <script src="app.js"></script>
            """, entry: "demo/index.html", resources: [
                "themes/base.css": Data("body{padding:13px}".utf8),
                "demo/app.js": Data("document.title='ready'".utf8)
            ])
        let reader = HTMLBrowser(page: page, dark: true, inline: true)
        defer { reader.stop() }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        host.view.addSubview(reader.view)
        reader.view.frame = CGRect(x: 0, y: 0, width: 350, height: 280)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let ready = await waitUntilMain(timeout: .seconds(10)) { reader.view.title == "ready" }
        XCTAssertTrue(ready)
        let result = try await reader.view.evaluateJavaScript("""
            (()=>{document.querySelector('button').click();
            return [document.title, getComputedStyle(document.body).padding,
            document.documentElement.dataset.theme,
            typeof window.webkit?.messageHandlers?.reader,typeof RTCPeerConnection]})()
            """) as? [String]
        XCTAssertEqual(result, ["clicked", "13px", "dark", "undefined", "undefined"])
    }
}

extension HTMLReaderTests {
    func testCompletedSnapshotAlwaysVisibleAndStableAcrossStreamingAndReplay() async throws {
        let reader = ReaderPage()
        defer { reader.detach() }
        reader.view.frame = CGRect(x: 0, y: 0, width: 340, height: 900)
        let ref = KotoHtmlSnapshotReference(snapshotId: String(repeating: "b", count: 64), title: "页面", height: 200)
        let tool = KotoToolCallSummary(toolCallId: "html:" + ref.snapshotId, title: ref.title,
                                      kind: "html_render", status: .completed,
                                      rawOutput: .object(["snapshotId": .string(ref.snapshotId), "title": .string(ref.title)]))
        var row = ReaderRow(id: "r", mode: .coding, items: [.init(id: "one", kind: .tool, tool: tool),
            .init(id: "two", kind: .tool, tool: tool), .init(id: "last", kind: .markdown, text: "后续文字")])
        reader.update([.init(row: row, top: 0)], dark: false, scale: 1)
        let ready = await waitUntilMain(timeout: .seconds(6)) { !reader.view.isLoading && reader.view.url != nil }
        XCTAssertTrue(ready)
        try await Task.sleep(for: .milliseconds(300))
        let count = try await reader.view.evaluateJavaScript("window.slot=document.querySelector('[data-html-slot]'); document.querySelectorAll('[data-html-slot]').length")
        XCTAssertEqual(count as? Int, 1)
        row.running = true
        row.items[2].text = "后续文字更新"
        reader.update([.init(row: row, top: 10)], dark: true, scale: 1.5)
        try await Task.sleep(for: .milliseconds(300))
        let same = try await reader.view.evaluateJavaScript("!!window.slot?.isConnected && document.body.innerText.includes('更新')")
        XCTAssertEqual(same as? Bool, true)
    }
}

extension HTMLReaderTests {
    func testCodeRequiresManualPreviewAndCanReturnWithoutExecutingInReader() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        let reader = ReaderPage()
        host.view.addSubview(reader.view)
        reader.view.frame = CGRect(x: 0, y: 0, width: 350, height: 600)
        window.makeKeyAndVisible()
        defer { reader.detach(); window.isHidden = true }
        let code = "<script>document.title='manual'</script>"
        var row = ReaderRow(id: "pa", mode: .assistant, text: "```html\n" + code + "\n```")
        row.running = true
        reader.update([.init(row: row, top: 0)], dark: false, scale: 1)
        let ready = await waitUntilMain(timeout: .seconds(6)) { !reader.view.isLoading && reader.view.url != nil }
        XCTAssertTrue(ready)
        try await Task.sleep(for: .milliseconds(350))
        XCTAssertNil(host.presentedViewController)
        XCTAssertNotEqual(reader.view.title, "manual")
        row.running = false
        reader.update([.init(row: row, top: 0)], dark: false, scale: 1)
        let deadline = ContinuousClock.now + .seconds(10)
        while ContinuousClock.now < deadline {
            let clicked = try await reader.view.evaluateJavaScript("""
                (() => {
                    const button = document.querySelector('.codePillPreviewBtn');
                    if (!button || button.disabled) return false;
                    button.click();
                    return true;
                })()
                """)
            if clicked as? Bool == true { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        let opened = await waitUntilMain { host.presentedViewController != nil }
        XCTAssertTrue(opened)
        host.dismiss(animated: false)
        XCTAssertNotEqual(reader.view.title, "manual")
    }
}

extension ComposerTests {
    func testMobileMediaMountsInlineAndReleasesOnRemoval() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let root = UIViewController()
        window.rootViewController = root
        window.makeKeyAndVisible()
        let page = ReaderPage()
        page.view.frame = root.view.bounds
        root.view.addSubview(page.view)
        defer { page.detach(); window.isHidden = true }
        let row = ReaderRow(id: "media", mode: .preview, text: "![试听](voice.mp3)")
        page.update([.init(row: row, top: 0)], dark: false, scale: 1)
        var activated = false
        for _ in 0..<100 {
            if (try? await page.view.evaluateJavaScript("""
                (() => {
                  const button = document.querySelector('button[aria-label="播放音频，试听"]');
                  if (!button) return false;
                  button.click();
                  return true;
                })()
                """)) as? Bool == true {
                activated = true
                break
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertTrue(activated)
        try await waitUntil { !root.children.isEmpty }
        let player = try XCTUnwrap(root.children.first)
        XCTAssertGreaterThan(player.view.frame.height, 44)
        page.update([], dark: false, scale: 1)
        try await waitUntil { root.children.isEmpty }
    }
}

extension ComposerTests {
    private func present(_ reader: ReaderBinary) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: reader)
        window.makeKeyAndVisible()
        return window
    }

    func testAudioAttachmentOpensPaused() async throws {
        let header = Data("RIFF".utf8) + Data([0xa4, 0x3e, 0, 0]) + Data("WAVEfmt ".utf8)
        let format = Data([16,0,0,0, 1,0,1,0, 0x40,0x1f,0,0, 0x80,0x3e,0,0, 2,0,16,0])
        let samples = Data("data".utf8) + Data([0x80,0x3e,0,0]) + Data(count: 16000)
        let data = header + format + samples
        let window = try present(ReaderBinary(source: "test.wav", kind: .audio, owner: nil,
                                              attachment: { .available(data: data, contentType: "audio/wav") }))
        defer { window.isHidden = true }
        func currentPlayer() -> AVPlayer? {
            window.rootViewController?.children.compactMap { ($0 as? AVPlayerViewController)?.player }.first
        }
        let ready = await waitUntilMain(timeout: .seconds(10)) { currentPlayer()?.currentItem?.status == .readyToPlay }
        XCTAssertTrue(ready)
        let player = try XCTUnwrap(currentPlayer())
        XCTAssertEqual(player.rate, 0)
        let sought = await player.seek(to: CMTime(seconds: 0.5, preferredTimescale: 8000),
                                       toleranceBefore: .zero, toleranceAfter: .zero)
        XCTAssertTrue(sought)
        XCTAssertEqual(player.currentTime().seconds, 0.5, accuracy: 0.05)
    }

    func testDocumentAttachmentPresentsZoomablePage() async throws {
        let data = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 300, height: 400)).pdfData { context in
            context.beginPage()
            context.fill(CGRect(x: 0, y: 0, width: 100, height: 100))
            context.beginPage()
        }
        let window = try present(ReaderBinary(source: "test.pdf", kind: .pdf, owner: nil,
                                              attachment: { .available(data: data, contentType: "application/pdf") }))
        defer { window.isHidden = true }
        func document(in view: UIView) -> PDFView? {
            if let pdf = view as? PDFView { return pdf }
            for child in view.subviews {
                if let pdf = document(in: child) { return pdf }
            }
            return nil
        }
        try await waitUntil { document(in: window)?.currentPage != nil }
        let pdf = try XCTUnwrap(document(in: window))
        let initial = pdf.scaleFactor
        pdf.zoomIn(nil)
        XCTAssertGreaterThan(pdf.scaleFactor, initial)
    }
}

extension HTMLReaderTests {
    func testOnlyCompletedPublishingToolCanAuthorizeASnapshot() throws {
        let id = String(repeating: "a", count: 64)
        func row(_ kind: String, _ status: KotoToolCallStatus) -> ReaderRow {
            let tool = KotoToolCallSummary(toolCallId: "html:" + id, title: "页面", kind: kind, status: status,
                rawOutput: .object(["snapshotId": .string(id), "title": .string("页面")]))
            return ReaderRow(id: "turn", mode: .coding, items: [.init(id: "one", kind: .tool, tool: tool)])
        }
        XCTAssertNil(row("read", .completed).snapshot(id))
        XCTAssertNil(row("html_render", .inProgress).snapshot(id))
        XCTAssertNil(row("html_render", .completed).snapshot("other"))
        XCTAssertEqual(row("html_render", .completed).snapshot(id)?.snapshotId, id)
    }
}

extension HTMLReaderTests {
    func testPreviewTracksContentShrinkingAndBlocksUnpublishedResources() async throws {
        let page = try KotoHTMLPage(html: """
        <div id="body" style="height:500px"></div>
        <script>
        const controller = new AbortController();
        controller.abort();
        Promise.all(['./secret.js','http://127.0.0.1:1/','file:///etc/hosts',
          new Request(location.href,{method:'POST',body:'unsupported'}),
          new Request(location.href,{signal:controller.signal})].map(u=>
          fetch(u).then(()=>false,()=>true))).then(results=>{
            document.title=results.every(Boolean)?'blocked':'leaked'
          })
        </script>
        """)
        let browser = HTMLBrowser(page: page, dark: false, inline: true)
        defer { browser.stop() }
        var measured: CGFloat = 0
        browser.resized = { measured = $0 }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        host.view.addSubview(browser.view)
        browser.view.frame = CGRect(x: 0, y: 0, width: 350, height: 320)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let ready = await waitUntilMain(timeout: .seconds(6)) { browser.view.title == "blocked" && measured >= 500 }
        XCTAssertTrue(ready)
        _ = try await browser.view.evaluateJavaScript("document.getElementById('body').style.height='100px'")
        let shrank = await waitUntilMain { measured > 0 && measured < 200 }
        XCTAssertTrue(shrank, "Measured height: \(measured)")
    }
}

@MainActor
final class ChildSessionTests: XCTestCase {
    private func summary(_ id: String, parent: String = "", status: String = "running") throws -> KotoSubagentSummary {
        let data = Data("""
        {"sessionId":"s","threadId":"\(id)","parentThreadId":"\(parent)","title":"任务","turnId":"t",
        "startedAt":"2027-01-01T00:00:00Z","afterSeq":0,"firstChunk":0,"status":"\(status)"}
        """.utf8)
        return try JSONDecoder().decode(KotoSubagentSummary.self, from: data)
    }

    func testExpansionOnlyListsImmediateChildren() throws {
        let root = try summary("a")
        let children = ChildBranch(parent: root, summaries: [
            root, try summary("b", parent: "a"), try summary("c", parent: "b"),
            try summary("d", parent: "a", status: "completed")
        ])
        XCTAssertEqual(children.direct.map(\.id), ["b", "d"])
        XCTAssertEqual(children.running, 1)
    }
}

extension ChildSessionTests {
    private func records() throws -> [KotoSubagentItem] {
        try JSONDecoder().decode([KotoSubagentItem].self, from: Data("""
        [{"id":"a","kind":"thinking","text":"准备","append":false},
         {"id":"b","kind":"tool","title":"读取文件","text":"内容","append":false},
         {"id":"c","kind":"tool","title":"检查","text":"成功","append":false},
         {"id":"d","kind":"text","text":"**正文**","append":false},
         {"id":"e","kind":"child","threadId":"next","text":"","append":false},
         {"id":"f","kind":"text","text":"更新","append":false}]
        """.utf8))
    }

    func testCardDoesNotEndAnAssistantReply() throws {
        let child = try JSONDecoder().decode(KotoSubagentSummary.self, from: Data("""
        {"sessionId":"s","threadId":"a","turnId":"t","afterSeq":1,"firstChunk":2,
         "startedAt":"","title":"A","status":"completed"}
        """.utf8))
        let entries = [1, 2].map { i in
            TranscriptEntry(id: String(i), seq: i, turnId: "t", timestamp: "", kind: .assistantMessage(text: String(i)))
        }
        let parts = KotoADETimelineBuilder.build(entries: entries, subagents: [child])
        let live = ReplyFooter.project(parts, activeID: "t")
        XCTAssertEqual(live["ade-turn-t"]?.markdown, "")
        XCTAssertEqual(live["ade-entry-2"]?.markdown, "")
        let finished = ReplyFooter.project(parts, activeID: nil)
        XCTAssertEqual(finished["ade-turn-t"]?.markdown, "")
        XCTAssertEqual(finished["ade-entry-2"]?.markdown, "1\n\n2")
        let rows = ChildEntry.timeline(description: nil, items: try records(), running: false,
                                       children: [try summary("next", parent: "a")])
        XCTAssertEqual(rows.first?.webRow?.footerMarkdown, "")
        XCTAssertEqual(rows.last?.webRow?.footerMarkdown, "**正文**\n\n更新")
    }

    func testWebKitRendersChildWorkAndPreservesLaunchOrder() async throws {
        let rows = ChildEntry.timeline(description: nil, items: try records(), running: true,
                                       children: [try summary("next", parent: "a")])
        XCTAssertEqual(rows.map(\.id), ["body:a", "child:next", "body:f"])
        XCTAssertEqual(rows.last?.webRow?.running, true)
        let first = try XCTUnwrap(rows.first?.webRow)
        XCTAssertFalse(first.running)
        let reader = ReaderPage()
        defer { reader.detach() }
        reader.view.frame = CGRect(x: 0, y: 0, width: 340, height: 900)
        reader.update([.init(row: first, top: 0)], dark: false, scale: 1)
        let ready = await waitUntilMain(timeout: .seconds(6)) { !reader.view.isLoading && reader.view.url != nil }
        XCTAssertTrue(ready)
        try await Task.sleep(for: .milliseconds(400))
        let result = try await reader.view.evaluateJavaScript("""
            !document.querySelector('.turnFooter') &&
            !!document.querySelector('[data-activity-group] > button') &&
            document.querySelector('strong')?.textContent === '正文'
            """)
        XCTAssertEqual(result as? Bool, true)
    }
}

extension ChildSessionTests {
    func testLateCompletionAfterSwitchAndReconnectCannotReplaceVisibleDetail() async throws {
        let cache = ChildSessionCache()
        let first = try summary("a")
        let second = try summary("b")
        let obsolete = cache.select(first)
        let switched = cache.select(second)
        XCTAssertFalse(cache.accept(.init(summary: first), for: obsolete))
        XCTAssertTrue(cache.accept(.init(summary: second), for: switched))
        cache.pause()
        XCTAssertFalse(cache.accept(.init(summary: second), for: switched))
        let reconnected = cache.select(first)
        XCTAssertFalse(cache.accept(.init(summary: first), for: obsolete))
        XCTAssertTrue(cache.accept(.init(summary: first), for: reconnected))
        XCTAssertEqual(cache.detail(for: second)?.summary.id, "b")
    }
}

extension ChildSessionTests {
    func testReturningToChildRestoresReadingLineAndExpandedSteps() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true }
        let cache = ChildSessionCache()
        let target = try summary("a")
        let entries = ChildEntry.timeline(description: nil, items: try records(), running: true,
                                          children: [try summary("next", parent: "a")])
        func show() async throws -> (ConversationScrollView<ChildEntry>, WKWebView) {
            func findScroll(in view: UIView) -> ConversationScrollView<ChildEntry>? {
                if let scroll = view as? ConversationScrollView<ChildEntry> { return scroll }
                for subview in view.subviews {
                    if let found = findScroll(in: subview) { return found }
                }
                return nil
            }
            let timeline = ConversationTimeline(
                insets: EdgeInsets(), horizontalInset: 16, spacing: 14, entries: entries,
                bottomToken: 0, controls: ConversationScrollControls(),
                header: AnyView(EmptyView()), footer: AnyView(Color.clear.frame(height: 400)),
                reading: cache.reading(for: target), webRow: { $0.webRow }, row: { _, _ in AnyView(EmptyView()) }
            )
            let host = UIHostingController(rootView: timeline.frame(width: 340, height: 100))
            window.rootViewController = host
            window.makeKeyAndVisible()
            host.view.layoutIfNeeded()
            let scroll = try XCTUnwrap(findScroll(in: host.view))
            let page = try XCTUnwrap(scroll.subviews.compactMap { $0 as? WKWebView }.first)
            let ready = await waitUntilMain(timeout: .seconds(6)) { !page.isLoading && page.url != nil && scroll.contentSize.height > 400 }
            XCTAssertTrue(ready)
            try await Task.sleep(for: .milliseconds(400))
            return (scroll, page)
        }

        _ = cache.select(target)
        let (first, page) = try await show()
        XCTAssertEqual(first.contentOffset.y, first.contentSize.height - 100, accuracy: 1)
        first.contentOffset.y = 20
        first.layoutIfNeeded()
        for _ in 0..<100 {
            if try await page.evaluateJavaScript("!!document.querySelector('[data-activity-group] > button')") as? Bool == true { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let opened = try await page.evaluateJavaScript("""
            (() => {
              const button = document.querySelector('[data-activity-group] > button');
              button?.click();
              return !!button;
            })()
            """)
        XCTAssertEqual(opened as? Bool, true)
        try await Task.sleep(for: .milliseconds(300))
        // Offscreen headers may finish measuring during the upward scroll.
        first.contentOffset.y = 52
        first.layoutIfNeeded()
        XCTAssertGreaterThan(first.contentSize.height - first.bounds.height, 52)
        window.rootViewController = nil
        var ancestors = [target]
        for depth in 1...10 {
            let nested = try summary("child-\(depth)")
            _ = cache.select(nested, ancestors: ancestors)
            ancestors.append(nested)
            _ = cache.reading(for: nested)
        }
        _ = cache.select(target)
        let (restored, web) = try await show()
        XCTAssertEqual(restored.contentOffset.y, 52, accuracy: 1)
        let count = try await web.evaluateJavaScript("document.querySelectorAll('[data-step-kind]').length")
        XCTAssertGreaterThanOrEqual(count as? Int ?? 0, 2)
        _ = try await web.evaluateJavaScript("""
            document.querySelectorAll('[data-step-kind] > button').forEach(b => b.click()); true
            """)
        try await Task.sleep(for: .milliseconds(250))
        let text = try await web.evaluateJavaScript("document.body.innerText")
        XCTAssertTrue((text as? String)?.contains("成功") == true)
    }
}
