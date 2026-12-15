import Foundation
import KotoCore
import KotoDesign
import KotoDiffWeb
import KotoProtocol
import SwiftUI
import WebKit

@MainActor
private final class DiffMessages: NSObject, WKScriptMessageHandler {
    weak var host: KotoDiffWebBridgeHost?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        host?.receive(message)
    }
}

/// Bridge controller owning a macOS 26 `WebPage` instance that hosts the offline `@koto/diff-web`
/// (`@pierre/diffs`) review island and forwards line-selection quotes back to SwiftUI.
@MainActor
final class KotoDiffWebBridgeHost: NSObject {
    let page: WebPage

    private var isBridgeReady = false
    private var pendingRenderPayload: [String: Any]?
    private var lastRenderedSignature: String?

    var onLineSelectionChanged: ((DiffLineSelectionQuote?) -> Void)?
    var onQuoteSelection: ((DiffLineSelectionQuote) -> Void)?
    var onScroll: ((Int) -> Void)?
    var onRenderError: ((String) -> Void)?

    override init() {
        var config = WebPage.Configuration()
        let contentController = WKUserContentController()
        config.userContentController = contentController
        self.page = WebPage(configuration: config)
        super.init()
        let messages = DiffMessages()
        messages.host = self
        contentController.add(messages, name: "kotoDiff")
        loadOfflineBundle()
    }

    private func loadOfflineBundle() {
        guard let indexURL = KotoDiffWebBundle.indexHTMLURL else {
            onRenderError?("找不到离线变更审阅资源包")
            return
        }
        page.load(indexURL)
    }

    func render(
        patch: String,
        scrollY: Int,
        path: String?,
        diffHash: String?,
        viewMode: KotoDiffViewMode,
        isDark: Bool,
        readOnly: Bool
    ) {
        let modeString: String = switch viewMode {
        case .split: "split"
        case .unified: "unified"
        case .unknown(let raw): raw
        }
        let themeString = isDark ? "dark" : "light"
        let signature = "\(diffHash ?? "")|\(path ?? "")|\(modeString)|\(themeString)|\(readOnly)|\(patch.count)"
        if signature == lastRenderedSignature && isBridgeReady {
            return
        }
        lastRenderedSignature = signature

        var payload: [String: Any] = [
            "patch": patch,
            "scrollY": scrollY,
            "viewMode": modeString,
            "theme": themeString,
            "readOnly": readOnly,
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

    func clearSelection() {
        guard isBridgeReady else { return }
        Task {
            _ = try? await page.callJavaScript("window.KotoDiffBridge?.clearSelection(false);")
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
            } catch {
                onRenderError?(error.localizedDescription)
            }
        }
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.name == "kotoDiff",
              let dict = message.body as? [String: Any],
              let type = dict["type"] as? String else {
            return
        }

        let rawPayload = dict["payload"]
        let payloadJSONData: Data? = {
            guard let rawPayload, !(rawPayload is NSNull),
                  JSONSerialization.isValidJSONObject(rawPayload) else {
                return nil
            }
            return try? JSONSerialization.data(withJSONObject: rawPayload)
        }()

        Task { @MainActor [weak self] in
            guard let self else { return }
            switch type {
            case "ready":
                self.isBridgeReady = true
                self.flushPendingRender()

            case "scroll":
                if let payloadJSONData,
                   let values = try? JSONDecoder().decode([String: Int].self, from: payloadJSONData),
                   let y = values["y"] { self.onScroll?(y) }

            case "line_selection":
                if let payloadJSONData,
                   let selection = try? JSONDecoder().decode(DiffLineSelectionQuote.self, from: payloadJSONData) {
                    self.onLineSelectionChanged?(selection)
                } else {
                    self.onLineSelectionChanged?(nil)
                }

            case "quote_selection":
                if let payloadJSONData,
                   let selection = try? JSONDecoder().decode(DiffLineSelectionQuote.self, from: payloadJSONData) {
                    self.onQuoteSelection?(selection)
                }

            case "render_error":
                if let payloadJSONData,
                   let obj = try? JSONSerialization.jsonObject(with: payloadJSONData) as? [String: Any],
                   let msg = obj["message"] as? String {
                    self.onRenderError?(msg)
                }

            default:
                break
            }
        }
    }
}

/// Native SwiftUI `WebView` wrapper hosting the offline `@pierre/diffs` island on a solid surface.
struct KotoDiffWebIslandView: View {
    let patch: String
    let scrollY: Int
    let onScroll: (Int) -> Void
    let path: String?
    let diffHash: String?
    let viewMode: KotoDiffViewMode
    let readOnly: Bool
    let hasActiveSelection: Bool
    let onLineSelectionChanged: (DiffLineSelectionQuote?) -> Void
    let onQuoteSelection: (DiffLineSelectionQuote) -> Void
    let onRenderError: (String) -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var host = KotoDiffWebBridgeHost()

    var body: some View {
        WebView(host.page)
            .background(KotoDesignTokens.Colors.canvasBackground)
            .onAppear {
                host.onScroll = onScroll
                host.onLineSelectionChanged = onLineSelectionChanged
                host.onQuoteSelection = onQuoteSelection
                host.onRenderError = onRenderError
                syncToWeb()
            }
            .onChange(of: patch) { _, _ in syncToWeb() }
            .onChange(of: path) { _, _ in syncToWeb() }
            .onChange(of: diffHash) { _, _ in syncToWeb() }
            .onChange(of: viewMode) { _, _ in syncToWeb() }
            .onChange(of: colorScheme) { _, _ in syncToWeb() }
            .onChange(of: readOnly) { _, _ in syncToWeb() }
            .onChange(of: hasActiveSelection) { wasActive, isActive in
                if wasActive && !isActive {
                    host.clearSelection()
                }
            }
    }

    private func syncToWeb() {
        host.render(
            patch: patch,
            scrollY: scrollY,
            path: path,
            diffHash: diffHash,
            viewMode: viewMode,
            isDark: colorScheme == .dark,
            readOnly: readOnly
        )
    }
}
