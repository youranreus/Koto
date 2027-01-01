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
                        original = try await KotoReaderNetwork.download(remote)
                        mime = KotoHTMLPage.mimeType(path) ?? "text/javascript"
                    } else { throw URLError(.fileDoesNotExist) }
                    bytes = mime == "text/css" || mime == "text/javascript"
                        ? Data(routeLinks(String(decoding: original, as: UTF8.self)).utf8) : original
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
    private var observation: NSKeyValueObservation?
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
          window.fetch = (value, options) => fetch(value instanceof Request ? map(value.url) : map(value),options);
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
            observation = view.scrollView.observe(\.contentSize, options: [.new]) { [weak self] _, change in
                guard let height = change.newValue?.height, height.isFinite, height > 0 else { return }
                Task { @MainActor in self?.resized?(height) }
            }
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
        observation = nil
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
