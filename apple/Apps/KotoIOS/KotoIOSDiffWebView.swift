import Foundation
import KotoCore
import KotoDesign
import KotoDiffWeb
import KotoProtocol
import SwiftUI
import WebKit

/// Native iOS 26 `WebPage` bridge controller hosting the offline `@koto/diff-web` (`@pierre/diffs`)
/// bundle strictly in **read-only Unified** mode (`viewMode: "unified"`, `readOnly: true`, ADR-0004/0006).
///
/// The only selection action appends a quote to the editable draft.
@MainActor
final class KotoIOSReadOnlyDiffWebHost: NSObject, WKScriptMessageHandler {
    let page: WebPage

    private var isBridgeReady = false
    private var pendingRenderPayload: [String: Any]?
    private var lastRenderedSignature: String?

    var onQuote: ((DiffLineSelectionQuote) -> Void)?
    var onMeasuredHeight: ((CGFloat) -> Void)?
    var onRenderError: ((String) -> Void)?

    override init() {
        var config = WebPage.Configuration()
        let contentController = WKUserContentController()
        config.userContentController = contentController
        self.page = WebPage(configuration: config)
        super.init()
        contentController.add(self, name: "kotoDiff")
        loadOfflineBundle()
    }

    private func loadOfflineBundle() {
        guard let indexURL = KotoDiffWebBundle.indexHTMLURL else {
            onRenderError?("找不到离线变更审阅资源包")
            return
        }
        page.load(indexURL)
    }

    func renderReadOnlyUnified(
        patch: String,
        path: String?,
        diffHash: String?,
        isDark: Bool
    ) {
        let themeString = isDark ? "dark" : "light"
        let signature = "\(diffHash ?? "")|\(path ?? "")|unified|\(themeString)|readonly|\(patch.count)"
        if signature == lastRenderedSignature && isBridgeReady {
            return
        }
        lastRenderedSignature = signature

        var payload: [String: Any] = [
            "patch": patch,
            "viewMode": "unified",
            "theme": themeString,
            "readOnly": true,
            "allowLineQuote": true,
        ]
        if let path {
            payload["path"] = path
        }
        if let diffHash {
            payload["diffHash"] = diffHash
        }

        pendingRenderPayload = payload
        if isBridgeReady {
            flushPendingRender()
        }
    }

    private func flushPendingRender() {
        guard let payload = pendingRenderPayload else { return }
        Task {
            do {
                _ = try await page.callJavaScript(
                    "window.KotoDiffBridge?.render(payload);",
                    arguments: ["payload": payload]
                )
                try? await Task.sleep(for: .milliseconds(60))
                if let measured = try? await page.callJavaScript(
                    "return Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);"
                ) as? NSNumber {
                    let height = CGFloat(measured.doubleValue)
                    if height > 0 {
                        onMeasuredHeight?(height)
                    }
                }
            } catch {
                onRenderError?(error.localizedDescription)
            }
        }
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == "kotoDiff",
              let dict = message.body as? [String: Any],
              let type = dict["type"] as? String else {
            return
        }

        let rawPayload = dict["payload"]
        let errorMsg: String? = (rawPayload as? [String: Any])?["message"] as? String

        switch type {
        case "ready":
            isBridgeReady = true
            flushPendingRender()
        case "quote_selection":
            guard let body = rawPayload as? [String: Any], let data = try? JSONSerialization.data(withJSONObject: body),
                  let quote = try? JSONDecoder().decode(DiffLineSelectionQuote.self, from: data),
                  quote.startLine > 0, quote.endLine >= quote.startLine else { return }
            onQuote?(quote)
        case "render_error":
            if let errorMsg {
                onRenderError?(errorMsg)
            }
        default:
            break
        }
    }
}

/// Compact read-only Unified Diff WebView island embedded inside each expanded file row on iOS 26.
/// Strictly solid-surface (§5.3), zero write controls, and bounded vertical height for smooth scrolling.
struct KotoIOSReadOnlyDiffWebView: View {
    let patch: String
    let path: String?
    let diffHash: String?
    let onQuote: (DiffLineSelectionQuote) -> Void
    let onRenderError: ((String) -> Void)?

    @Environment(\.colorScheme) private var colorScheme
    @State private var host = KotoIOSReadOnlyDiffWebHost()
    @State private var measuredHeight: CGFloat = 220

    private var clampedHeight: CGFloat {
        min(max(measuredHeight, 120), 460)
    }

    var body: some View {
        WebView(host.page)
            .frame(height: clampedHeight)
            .background(KotoDesignTokens.Colors.canvasBackground)
            .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous))
            .onAppear {
                host.onMeasuredHeight = { newHeight in
                    measuredHeight = newHeight + 16
                }
                host.onRenderError = onRenderError
                syncToWeb()
            }
            .onChange(of: patch) { _, _ in syncToWeb() }
            .onChange(of: path) { _, _ in syncToWeb() }
            .onChange(of: diffHash) { _, _ in syncToWeb() }
            .onChange(of: colorScheme) { _, _ in syncToWeb() }
    }

    private func syncToWeb() {
        host.onQuote = { [onQuote, diffHash] selection in
            guard selection.diffHash == diffHash else { return }
            onQuote(selection)
        }
        host.renderReadOnlyUnified(
            patch: patch,
            path: path,
            diffHash: diffHash,
            isDark: colorScheme == .dark
        )
    }
}
