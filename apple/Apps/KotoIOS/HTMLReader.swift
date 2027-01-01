import Foundation
import KotoCore
import KotoDesign
import KotoDiffWeb
import KotoProtocol
import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// The page has no reader handlers, file grant, credentials, or direct network access.
/// Only immutable page resources and pinned public GETs can satisfy subresource requests.
@MainActor
private final class HTMLResources: NSObject, WKURLSchemeHandler {
    let page: KotoHTMLPage
    let entry: URL
    var dark: Bool
    private var active: [ObjectIdentifier: Task<Void, Never>] = [:]
    static let schemes = ["koto-page", "koto-https", "koto-http"]
    static let policy = """
    default-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'; worker-src 'none'; object-src 'none'; script-src 'unsafe-inline' koto-page: koto-https: koto-http:; style-src 'unsafe-inline' koto-page: koto-https: koto-http:; img-src koto-page: koto-https: koto-http: data: blob:; font-src koto-page: koto-https: koto-http: data:; media-src koto-page: koto-https: koto-http: data: blob:; connect-src koto-page: koto-https: koto-http:
    """
    private static let tokens: String = {
        guard let url = KotoReaderBundle.directoryURL?.appendingPathComponent("html-tokens.css") else { return "" }
        return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }()

    init(_ page: KotoHTMLPage, dark: Bool) {
        self.page = page
        self.dark = dark
        var url = URLComponents()
        url.scheme = "koto-page"
        url.host = UUID().uuidString.lowercased()
        url.path = "/" + page.entry
        entry = url.url!
    }

    private func routeLinks(_ source: String) -> String {
        source.replacingOccurrences(of: #"(?i)((?:\b(?:src|href|poster)\s*=\s*|url\(\s*|@import\s+|(?:from|import)\s*)["']?)(https?://)"#,
                                    with: "$1koto-$2", options: .regularExpression)
    }

    private func document() -> Data {
        // The policy precedes all untrusted markup, including root element attributes.
        let source = page.html.replacingOccurrences(of: #"(?i)^\s*<!doctype[^>]*>"#, with: "", options: .regularExpression)
        let theme = dark ? "dark" : "light"
        let doc = """
        <!doctype html><html data-theme="\(theme)"><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="\(Self.policy)">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <style>\(Self.tokens)
        :where(:root){--koto-preview-bg:var(--koto-bg-pane);--koto-preview-fg:var(--koto-text-primary);--koto-preview-card:var(--koto-bg-elevated);--koto-preview-border:var(--koto-border-secondary);--koto-preview-btn:var(--koto-bg-workbench-hover)}
        :where(body){background:var(--koto-preview-bg);color:var(--koto-preview-fg);font-family:var(--koto-font-sans)}
        </style>
        \(routeLinks(source))
        """
        return Data(doc.utf8)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        active[key] = Task {
            defer { active[key] = nil }
            do {
                guard let url = task.request.url, task.request.httpMethod == "GET" else { throw URLError(.badURL) }
                let bytes: Data
                let mime: String
                let path = String(url.path(percentEncoded: false).dropFirst())
                if url == entry {
                    mime = "text/html"
                    bytes = document()
                } else {
                    let original: Data
                    if url.scheme == "koto-page", url.host == entry.host, let data = page.resources[path] {
                        original = data
                        mime = KotoHTMLPage.mimeType(path) ?? "application/octet-stream"
                    } else if ["koto-http", "koto-https"].contains(url.scheme),
                              let remote = URL(string: String(url.absoluteString.dropFirst(5))) {
                        let response = try await KotoReaderNetwork.preview(
                            remote, accept: task.request.value(forHTTPHeaderField: "Accept")
                        )
                        original = response.data
                        mime = response.mimeType
                    } else { throw URLError(.fileDoesNotExist) }
                    if ["text/css", "text/javascript", "application/javascript"].contains(mime),
                       let text = String(data: original, encoding: .utf8) {
                        bytes = Data(routeLinks(text).utf8)
                    } else {
                        bytes = original
                    }
                }
                guard active[key] != nil else { return }
                let headers = ["Content-Type": mime + (mime.hasPrefix("text/") ? "; charset=utf-8" : ""),
                               "Content-Security-Policy": Self.policy, "Access-Control-Allow-Origin": "*",
                               "Cache-Control": "no-store", "X-DNS-Prefetch-Control": "off",
                               "Permissions-Policy": "camera=(), microphone=(), geolocation=()"]
                guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: headers)
                else { throw URLError(.badServerResponse) }
                task.didReceive(response)
                task.didReceive(bytes)
                task.didFinish()
            } catch {
                if active[key] != nil { task.didFailWithError(error) }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        active.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    func cancel() {
        active.values.forEach { $0.cancel() }
        active.removeAll()
    }
}

@MainActor
final class HTMLBrowser: NSObject, WKNavigationDelegate, WKUIDelegate {
    let view: WKWebView
    private let resources: HTMLResources
    var finished: ((Bool) -> Void)?
    var resized: ((CGFloat) -> Void)?
    // scrollView.contentSize is at least the viewport height and cannot
    // detect shrinkage. Measure in an isolated world inaccessible to page JS.
    private final class HeightObserver: NSObject, WKScriptMessageHandler {
        weak var browser: HTMLBrowser?
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let browser, message.webView === browser.view, message.frameInfo.isMainFrame,
                  message.frameInfo.request.url?.host == browser.resources.entry.host,
                  let height = message.body as? Double, height.isFinite, height > 0 else { return }
            browser.resized?(height)
        }
    }
    private var started = false

    init(page: KotoHTMLPage, dark: Bool, inline: Bool) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        resources = HTMLResources(page, dark: dark)
        for scheme in HTMLResources.schemes { config.setURLSchemeHandler(resources, forURLScheme: scheme) }
        let script = #"""
        (() => {
          for(const key of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport'])
            Object.defineProperty(window,key,{value:undefined,configurable:false,writable:false});
          Object.defineProperty(navigator,'geolocation',{value:undefined,configurable:false});
          const map = value => String(value).replace(/^https?:\/\//i, s=>'koto-'+s);
          const fetch = window.fetch;
          window.fetch = async (value, options) => {
            const request = new Request(value, options);
            if (request.method !== 'GET') throw new TypeError('仅支持读取公开资源。');
            const {signal, cache, integrity, mode, redirect, keepalive} = request;
            const accept = request.headers.get('accept');
            return fetch(map(request.url), {
              signal, cache, integrity, mode, redirect, keepalive,
              headers: accept === null ? {} : {accept},
              credentials: 'omit', referrerPolicy: 'no-referrer'
            });
          };
          const open = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = function(method,url,...rest){return open.call(this,method,map(url),...rest)};
        })()
        """#
        config.userContentController.addUserScript(.init(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        view.uiDelegate = self
        view.navigationDelegate = self
        view.allowsLinkPreview = false
        view.scrollView.isScrollEnabled = !inline
        view.scrollView.contentInsetAdjustmentBehavior = .never
        if inline {
            let observer = HeightObserver()
            observer.browser = self
            config.userContentController.add(observer, contentWorld: .defaultClient, name: "measure")
            let script = """
            (() => {
              let previous = 0;
              const report = () => {
                if (!document.body) return;
                const height = Math.ceil(document.body.getBoundingClientRect().bottom
                  + (parseFloat(getComputedStyle(document.body).marginBottom) || 0));
                if (height > 0 && height !== previous) {
                  previous = height;
                  window.webkit.messageHandlers.measure.postMessage(height);
                }
              };
              const observer = new ResizeObserver(report);
              if (document.body) observer.observe(document.body);
              observer.observe(document.documentElement);
              addEventListener("load",report);
              report();
            })()
            """
            config.userContentController.addUserScript(.init(source: script, injectionTime: .atDocumentEnd,
                                                            forMainFrameOnly: true, in: .defaultClient))
        }
        view.load(URLRequest(url: resources.entry))
    }

    func theme(_ dark: Bool) {
        guard resources.dark != dark else { return }
        resources.dark = dark
        view.callAsyncJavaScript("document.documentElement.dataset.theme = theme",
            arguments: ["theme": dark ? "dark" : "light"], in: nil, in: .defaultClient, completionHandler: nil)
    }

    func stop() {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "measure", contentWorld: .defaultClient)
        finished = nil
        resized = nil
        view.navigationDelegate = nil
        view.stopLoading()
        resources.cancel()
        view.loadHTMLString("", baseURL: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard !started, action.targetFrame?.isMainFrame == true, action.request.url == resources.entry else { return .cancel }
        started = true
        return .allow
    }

    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo) async -> [URL]? { nil }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finished?(true) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finished?(false) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finished?(false) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finished?(false) }
}

private struct HTMLExport: FileDocument {
    static let readableContentTypes: [UTType] = [.html]
    let data: Data
    init(html: String) { data = Data(html.utf8) }
    init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        data = bytes
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { .init(regularFileWithContents: data) }
}

private struct HTMLSurface: UIViewRepresentable {
    let browser: HTMLBrowser
    func makeCoordinator() -> HTMLBrowser { browser }
    func makeUIView(context: Context) -> WKWebView { browser.view }
    func updateUIView(_ view: WKWebView, context: Context) {
        browser.theme(context.environment.colorScheme == .dark)
    }
    static func dismantleUIView(_ view: WKWebView, coordinator: HTMLBrowser) { coordinator.stop() }
}

enum HTMLSource {
    case code(String, String)
    case snapshot(ReaderMedia, KotoHtmlSnapshotReference, assistant: Bool)
    case file(ReaderMedia, String)
    case loaded(String, KotoHTMLPage)

    var title: String {
        switch self {
        case .code(let title, _), .loaded(let title, _): title
        case .snapshot(_, let ref, _): ref.title
        case .file(_, let path): (path as NSString).lastPathComponent
        }
    }

    @MainActor func load() async throws -> KotoHTMLPage {
        switch self {
        case .code(_, let html): try KotoHTMLPage(html: html)
        case .loaded(_, let page): page
        case .file(let owner, let path): try await owner.store.htmlFile(path: path, sessionID: owner.sessionID)
        case .snapshot(let owner, let reference, let assistant):
            try await owner.store.htmlSnapshot(reference, sessionID: owner.sessionID, assistant: assistant)
        }
    }
}

struct HTMLPanel: View {
    let source: HTMLSource
    var inline = false
    var resized: ((CGFloat) -> Void)?
    @Environment(\.colorScheme) private var theme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var page: KotoHTMLPage?
    @State private var current: HTMLBrowser?
    @State private var pending: HTMLBrowser?
    @State private var issue: String?
    @State private var loading = false
    @State private var revision = 0
    @State private var stopped = false
    @State private var exporting = false
    @State private var exportFailed = false
    @State private var sourceVisible = false
    @State private var expanded = false
    @State private var height: CGFloat = 320
    @State private var changes = 0
    @State private var lastRevision: Int?

    var body: some View {
        Group {
            if inline {
                VStack(spacing: 0) {
                    HStack {
                        Text(source.title).font(.headline).lineLimit(1)
                        Spacer()
                        Button("全屏") { expanded = true }.disabled(page == nil).frame(minWidth: 44, minHeight: 44)
                        menu
                    }
                    .padding(.horizontal, 8)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { value in
                        headerHeight = value
                        resized?(height + value)
                    }
                    content.frame(height: height)
                }
                .background(KotoDesignTokens.Colors.paneBackground)
                .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base))
                .fullScreenCover(isPresented: $expanded) {
                    if let page { HTMLPanel(source: .loaded(source.title, page)) }
                }
            } else {
                NavigationStack {
                    content
                        .navigationTitle(source.title)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
                            }
                            ToolbarItem(placement: .primaryAction) { menu }
                        }
                }
            }
        }
        .fileExporter(isPresented: $exporting, document: page.map { HTMLExport(html: $0.html) },
                      contentType: .html, defaultFilename: (source.title as NSString).lastPathComponent) { result in
            if case .failure = result { exportFailed = true }
        }
        .task(id: revision) {
            guard !stopped, lastRevision != revision || current == nil else { return }
            lastRevision = revision
            if case .snapshot(_, let ref, _) = source, page == nil { measure(CGFloat(ref.height ?? 320)) }
            await load(force: true)
        }
        .task(id: phase) {
            guard case .file(let owner, _) = source, phase == .active else { return }
            while !Task.isCancelled {
                await owner.store.waitForWorkspaceChange(sessionID: owner.sessionID)
                if !Task.isCancelled && !stopped && !loading && pending == nil && !sourceVisible {
                    await load(force: false)
                }
            }
        }
    }

    @State private var headerHeight: CGFloat = 52

    private var menu: some View {
        Menu {
            Button(sourceVisible ? "返回预览" : "查看源码") { sourceVisible.toggle() }.disabled(page == nil)
            Button("刷新") { refresh() }.keyboardShortcut("r")
            Button("停止") {
                stopped = true
                revision += 1
                current?.stop()
                pending?.stop()
                current = nil
                pending = nil
                loading = false
                issue = nil
            }.disabled(stopped)
            Button("保存 HTML", action: save).disabled(page == nil)
        } label: {
            Text("更多").frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel("更多页面操作")
    }

    private var content: some View {
        ZStack {
            ForEach([current, pending].compactMap { $0 }, id: \.self) { browser in
                HTMLSurface(browser: browser)
                    .opacity(browser === current && !sourceVisible ? 1 : 0)
                    .allowsHitTesting(browser === current && !sourceVisible)
            }
            if sourceVisible, let page {
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: page.html).font(.system(.body, design: .monospaced)).textSelection(.enabled).padding()
                }
            } else if stopped {
                VStack { Text("已停止"); Button("重新运行") { refresh() } }
            } else if current == nil && issue == nil {
                ProgressView("正在加载页面")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .bottom) {
            if exportFailed {
                HStack {
                    Text("保存失败，请重新选择位置。").font(.callout)
                    Button("重试", action: save).frame(minWidth: 44, minHeight: 44)
                }.padding(.horizontal).background(.background)
            } else if let issue {
                HStack {
                    Text(issue).font(.callout)
                    Button("重试") { refresh() }.frame(minWidth: 44, minHeight: 44)
                }.padding(.horizontal).background(.background)
            }
        }
    }

    private func save() {
        exportFailed = false
        exporting = true
    }

    private func refresh() {
        stopped = false
        sourceVisible = false
        revision += 1
    }

    private func measure(_ value: CGFloat) {
        guard inline else { return }
        let next = min(820, max(120, ceil(value)))
        guard height != next, changes < 12 else { return }
        changes += 1
        height = next
        resized?(next + headerHeight)
    }

    private func load(force: Bool) async {
        let token = revision
        loading = true
        defer { if revision == token { loading = false } }
        if force {
            issue = nil
            pending?.stop()
            pending = nil
        }
        do {
            let next = try await source.load()
            guard !Task.isCancelled, token == revision, !stopped else { return }
            if !force, let page, next.html == page.html && next.resources == page.resources {
                issue = nil
                return
            }
            let browser = HTMLBrowser(page: next, dark: theme == .dark, inline: inline)
            pending = browser
            changes = 0
            browser.resized = { [weak browser] height in
                guard let browser, browser === current || browser === pending else { return }
                measure(height)
            }
            browser.finished = { [weak browser] success in
                guard let browser, browser === pending || browser === current else { return }
                if success {
                    current?.stop()
                    page = next
                    current = browser
                    issue = nil
                } else {
                    issue = "页面加载失败，请刷新后重试。"
                }
                pending = nil
            }
        } catch {
            guard !Task.isCancelled, token == revision else { return }
            if (error as? KotoSessionFileFailure) == .tooLarge {
                issue = "页面正文不能超过 2 MiB，含资源最多 50 MiB。"
            } else {
                issue = "暂时无法加载页面，请检查连接和页面资源。"
            }
        }
    }
}

@MainActor
extension ReaderPage {
    func openHTMLCode(_ fields: [String: Any], owner: ReaderRow) {
        guard let html = fields["html"] as? String, !html.isEmpty,
              ([owner.text] + owner.items.map(\.text)).compactMap({ $0 }).contains(where: {
                  $0.replacingOccurrences(of: "\r\n", with: "\n").contains(html)
              }), let parent = htmlPresenter, parent.presentedViewController == nil else { return }
        let title = String((fields["title"] as? String ?? "HTML 预览").prefix(128))
        let panel = UIHostingController(rootView: HTMLPanel(source: .code(title, html)))
        panel.modalPresentationStyle = .fullScreen
        parent.present(panel, animated: true)
    }

    var htmlPresenter: UIViewController? {
        var responder: UIResponder? = view
        while let current = responder, !(current is UIViewController) { responder = current.next }
        return responder as? UIViewController
    }
}

extension ReaderRow {
    func snapshot(_ snapshotID: String) -> KotoHtmlSnapshotReference? {
        guard !user else { return nil }
        if mode == .assistant, let htmlSnapshot, htmlSnapshot.isValid, htmlSnapshot.snapshotId == snapshotID {
            return htmlSnapshot
        }
        guard mode == .coding else { return nil }
        for item in items where item.kind == .tool {
            guard let tool = item.tool, tool.kind == "html_render", tool.status == .completed,
                  tool.toolCallId == "html:" + snapshotID,
                  case .object(let fields) = tool.rawOutput, fields["snapshotId"] == .string(snapshotID),
                  case .string(let title) = fields["title"] else { continue }
            var height: Int?
            if case .int(let value) = fields["height"] { height = value }
            let ref = KotoHtmlSnapshotReference(snapshotId: snapshotID, title: title, height: height)
            return ref.isValid ? ref : nil
        }
        return nil
    }
}

@MainActor
final class HTMLSlots: ReaderHosts<HTMLPanel> {
    func place(_ fields: [String: Any], row: ReaderRow, page: ReaderPage) {
        guard let id = fields["id"] as? String, let reference = row.snapshot(id),
              let owner = row.mode == .assistant ? page.assistantHTML : page.media,
              let x = fields["x"] as? Double, let y = fields["y"] as? Double,
              let w = fields["width"] as? Double, let h = fields["height"] as? Double,
              x.isFinite, y.isFinite, w > 0, w <= page.view.bounds.width + 1, h > 0, h <= 2048,
              let parent = page.htmlPresenter else { return }
        let frame = CGRect(x: x, y: y, width: w, height: h)
        let hidden = fields["hidden"] as? Bool ?? true
        if update(id, frame: frame, hidden: hidden) { return }
        guard !hidden else { return }
        let source = HTMLSource.snapshot(owner, reference, assistant: row.mode == .assistant)
        let panel = HTMLPanel(source: source, inline: true) { [weak page] height in
            page?.view.callAsyncJavaScript("window.resizeHTML(id, height)", arguments: ["id": id, "height": height],
                                          in: nil, in: .page, completionHandler: nil)
        }
        mount(id, content: panel, frame: frame, parent: parent, in: page.view) { host in
            host.safeAreaRegions = []
            host.view.backgroundColor = .clear
        }
    }
}
