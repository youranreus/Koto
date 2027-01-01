import KotoCore
import SwiftUI
import WebKit

@MainActor
struct DevelopmentPage: Identifiable {
    let id = UUID()
    let url: URL
    let owner: ReaderMedia?
    let machine: String?

    init(_ url: URL, owner: ReaderMedia?) {
        self.url = url
        self.owner = owner
        machine = owner.flatMap { $0.store.sessionsById[$0.sessionID]?.machineId }
    }
}

struct DevServicePreview: View {
    let page: DevelopmentPage
    @Environment(\.dismiss) private var dismiss
    @State private var browser = DevelopmentBrowser()
    @State private var attempt = 0
    @State private var confirmExternal = false

    static func present(_ url: URL, owner: ReaderMedia?, from view: UIView) {
        var responder: UIResponder? = view
        while let current = responder, !(current is UIViewController) { responder = current.next }
        guard view.window != nil, let presenter = responder as? UIViewController,
              presenter.presentedViewController == nil else { return }
        let controller = UIHostingController(rootView: DevServicePreview(page: DevelopmentPage(url, owner: owner)))
        controller.modalPresentationStyle = .fullScreen
        presenter.present(controller, animated: true)
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BrowserView(web: browser.web)
                if browser.failed || page.machine == nil {
                    ContentUnavailableView {
                        Text("无法打开开发服务")
                    } description: {
                        Text(page.machine == nil ? "请在运行此服务的设备所对应的会话中打开链接。" : "请检查设备连接，并确认开发服务正在运行。")
                    } actions: {
                        if page.machine != nil { Button("重试") { attempt += 1 } }
                    }
                    .background(.background)
                } else if browser.loading {
                    ProgressView("正在打开开发服务")
                }
            }
            .navigationTitle(page.url.host() ?? "开发服务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("在浏览器中打开") { confirmExternal = true }
                        .disabled(browser.loading || browser.failed || page.machine == nil)
                        .confirmationDialog("切换到浏览器后，系统可能暂停转发。关闭预览后，链接将失效。",
                                            isPresented: $confirmExternal, titleVisibility: .visible) {
                            Button("在浏览器中打开") { browser.openExternal() }
                        }
                }
                ToolbarItemGroup(placement: .bottomBar) {
                    Button("后退") { browser.web.goBack() }.disabled(!browser.back)
                    Spacer()
                    Button("前进") { browser.web.goForward() }.disabled(!browser.forward)
                    Spacer()
                    Button("刷新") {
                        if browser.failed { attempt += 1 } else { browser.web.reload() }
                    }
                    .keyboardShortcut("r")
                    .disabled(page.machine == nil || browser.loading)
                }
            }
        }
        .task(id: attempt) { await browser.start(page) }
        .onDisappear { browser.stop() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            browser.endExternal()
        }
    }
}

private struct BrowserView: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

@MainActor @Observable
private final class DevelopmentBrowser: NSObject, WKNavigationDelegate, WKUIDelegate {
    let web: WKWebView
    var failed = false
    var loading = true
    var back = false
    var forward = false
    private var lastPage: URL?
    private var proxy: KotoDevService?
    private var background = UIBackgroundTaskIdentifier.invalid
    private var observations: [NSKeyValueObservation] = []

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.allowsLinkPreview = false
        observations = [\WKWebView.canGoBack, \.canGoForward].map { property in
            web.observe(property) { [weak self] _, _ in
                Task { @MainActor in
                    guard let self else { return }
                    self.back = self.web.canGoBack
                    self.forward = self.web.canGoForward
                }
            }
        }
    }

    func start(_ page: DevelopmentPage) async {
        guard let owner = page.owner, let machine = page.machine else { return }
        if failed { stop() }
        failed = false
        loading = true
        do {
            if proxy == nil {
                let next = try await owner.store.devService(page.url, sessionID: owner.sessionID, machineID: machine)
                if Task.isCancelled { next.close(); return }
                next.onDisconnect = { [weak self] in
                    self?.failed = true
                    self?.loading = false
                }
                proxy = next
            }
            guard let proxy else { throw URLError(.cannotConnectToHost) }
            web.load(URLRequest(url: try proxy.launch(lastPage)))
        } catch {
            stop()
            failed = true
            loading = false
        }
    }

    func stop() {
        endExternal()
        web.stopLoading()
        proxy?.close()
        proxy = nil
    }

    func openExternal() {
        guard let url = try? proxy?.launch(web.url) else { failed = true; return }
        endExternal()
        background = UIApplication.shared.beginBackgroundTask { [weak self] in self?.endExternal() }
        UIApplication.shared.open(url) { [weak self] success in
            if !success {
                self?.endExternal()
                self?.failed = true
            }
        }
    }

    func endExternal() {
        if background != .invalid {
            UIApplication.shared.endBackgroundTask(background)
            background = .invalid
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame != nil, let url = action.request.url, proxy?.allows(url) == true else { return .cancel }
        return .allow
    }

    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        if response.isForMainFrame, (response.response as? HTTPURLResponse)?.statusCode == 403 {
            loading = false
            failed = true
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        lastPage = webView.url
        loading = false
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        failed = true
        loading = false
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFail: navigation, withError: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        failed = true
        loading = false
    }
}
