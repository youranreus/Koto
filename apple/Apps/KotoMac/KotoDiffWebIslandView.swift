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

/// Each document owns one immutable scope and an independent set of verified files.
@MainActor
final class KotoDiffWebBridgeHost {
    let page: WebPage
    private weak var model: KotoMacWorkbenchModel?
    private var ready = false
    private var generation = UUID()
    private var targetID: UUID?
    private var summary: KotoSessionDiffSummaryResult?
    private var files: [String: KotoGitDiffFileSummary] = [:]
    private var verified: Set<String> = []
    private var pending: [String: Any]?
    private var requests: [String: Task<Void, Never>] = [:]

    init() {
        var config = WebPage.Configuration()
        let controller = WKUserContentController()
        config.userContentController = controller
        page = WebPage(configuration: config)
        let messages = DiffMessages()
        messages.host = self
        controller.add(messages, name: "kotoDiff")
        if let url = KotoDiffWebBundle.indexHTMLURL { page.load(url) }
    }

    func stop() {
        generation = UUID()
        for task in requests.values { task.cancel() }
        requests.removeAll()
        verified.removeAll()
        pending = nil
    }

    func show(_ model: KotoMacWorkbenchModel, split: Bool, dark: Bool) {
        guard let target = model.currentPane?.workbench.diff, let summary = model.activeDiffSummary,
              let progress = model.reviewProgress else { return }
        stop()
        self.model = model
        self.summary = summary
        targetID = target.id
        let entries = model.onlyUnreviewed ? progress.remaining : progress.files
        files = Dictionary(entries.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
        let writable = !model.comparingBranches && !model.isActiveTargetReadOnly
        let rows: [[String: Any]] = entries.map { file in
            var row: [String: Any] = [
                "icon": KotoFileIcon.token(path: file.path),
                "path": file.path, "version": file.version(for: target.scope) ?? "",
                "staged": file.staged, "unstaged": file.unstaged || file.untracked,
                "reviewed": progress.reviewed.contains(file.path), "writable": writable && file.actionVersion != nil,
            ]
            row["previousPath"] = file.previousPath
            if target.scope == .all {
                row["additions"] = file.additions
                row["deletions"] = file.deletions
            }
            return row
        }
        pending = [
            "id": generation.uuidString, "files": rows, "theme": dark ? "dark" : "light",
            "viewMode": split ? "split" : "unified", "path": target.path ?? "",
            "y": target.path.flatMap { files[$0] } == nil ? 0 : target.scrollY,
        ]
        flush()
    }

    private func flush() {
        guard ready, let pending else { return }
        self.pending = nil
        send("window.KotoReview.show(value)", pending)
    }

    func send(_ script: String, _ value: Any) {
        guard ready else { return }
        let id = generation
        Task {
            guard generation == id else { return }
            do {
                _ = try await page.callJavaScript(script, arguments: ["value": value])
            } catch {
                if generation == id, current { model?.diffErrorMessage = "无法显示变更，请刷新后重试" }
            }
        }
    }

    private var current: Bool {
        guard let model, let summary else { return false }
        return model.isDiffSidebarOpen && model.selectedSession?.sessionId == summary.sessionId
            && model.currentPane?.workbench.diff.id == targetID && model.activeDiffSummary == summary
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.name == "kotoDiff", message.frameInfo.isMainFrame,
              let dict = message.body as? [String: Any], let type = dict["type"] as? String else { return }
        if type == "ready" {
            ready = true
            flush()
            return
        }
        guard let data = dict["payload"] as? [String: Any], data["id"] as? String == generation.uuidString,
              current, let model, let summary, let target = model.currentPane?.workbench.diff,
              let path = data["path"] as? String, let file = files[path],
              data["version"] as? String == (file.version(for: target.scope) ?? "") else { return }
        switch type {
        case "position":
            if let y = data["y"] as? Int {
                model.store.saveDiffPosition(path: path, y: y, targetID: target.id, sessionID: summary.sessionId)
            }
        case "load":
            guard requests[path] == nil else { return }
            let id = generation
            requests[path] = Task { [weak self] in
                let version = file.version(for: target.scope)
                var result: [String: Any] = ["id": id.uuidString, "path": path, "version": version ?? ""]
                do {
                    let patch = try await model.store.fetchSessionDiffPatch(
                        sessionId: summary.sessionId, diffHash: version, path: path,
                        scope: target.scope, baseRef: summary.baseRef, includeContext: true
                    )
                    result["patch"] = patch.reviewPatch
                    result["contextPatch"] = patch.contextPatch
                    result["binary"] = patch.isBinary
                    result["truncated"] = patch.truncated
                } catch {
                    // Failure carries only the error. An empty patch is a successful empty diff.
                    result["error"] = "读取失败，请刷新或重试"
                }
                guard let self, generation == id, current, !Task.isCancelled else { return }
                requests[path] = nil
                if result["error"] == nil, version != nil { verified.insert(path) }
                send("window.KotoReview.receive(value)", result)
            }
        case "open":
            guard let location = KotoSessionFileLocation(path: path) else { return }
            Task { await model.store.openSessionFile(location, sessionID: summary.sessionId, pinned: false) }
        case "review" where verified.contains(path):
            model.toggleReview(file, summary: summary, targetID: target.id)
        case "quote" where verified.contains(path):
            guard let selection = data["selection"] as? [String: Any],
                  let json = try? JSONSerialization.data(withJSONObject: selection),
                  let quote = try? JSONDecoder().decode(DiffLineSelectionQuote.self, from: json),
                  quote.diffHash == file.version(for: target.scope), quote.startLine > 0, quote.endLine >= quote.startLine,
                  quote.path == path || (quote.side == .deletions && quote.path == file.previousPath) else { return }
            _ = model.store.appendDiffSelection(quote, sessionID: summary.sessionId)
        default:
            guard verified.contains(path), !model.comparingBranches, !model.isActiveTargetReadOnly else { return }
            switch type {
            case "stage" where file.unstaged || file.untracked: model.performGitAction(.stage, path: path)
            case "unstage" where file.staged: model.performGitAction(.unstage, path: path)
            case "discard": model.performGitAction(.discard, path: path)
            default: break
            }
        }
    }
}

struct KotoDiffWebIslandView: View {
    let model: KotoMacWorkbenchModel
    let split: Bool
    let fold: DiffFoldCommand
    @Environment(\.colorScheme) private var colorScheme
    @State private var host = KotoDiffWebBridgeHost()

    private struct Document: Equatable {
        let target: UUID?
        let summary: KotoSessionDiffSummaryResult?
        let filter: Set<String>?
        let split: Bool
        let dark: Bool
        let readOnly: Bool
    }

    var body: some View {
        let reviewed = model.reviewProgress?.reviewed ?? []
        let document = Document(
            target: model.currentPane?.workbench.diff.id, summary: model.activeDiffSummary,
            filter: model.onlyUnreviewed ? reviewed : nil, split: split, dark: colorScheme == .dark,
            readOnly: model.isActiveTargetReadOnly
        )
        WebView(host.page)
            .onAppear { host.show(model, split: split, dark: document.dark) }
            .onDisappear { host.stop() }
            .onChange(of: document) { _, next in host.show(model, split: split, dark: next.dark) }
            .onChange(of: reviewed) { old, new in
                for path in old.symmetricDifference(new) {
                    host.send("window.KotoReview.mark(value.path,value.reviewed)", ["path": path, "reviewed": new.contains(path)])
                }
            }
            .onChange(of: model.diffJump) { _, _ in
                if let path = model.selectedDiffFilePath { host.send("window.KotoReview.jump(value)", path) }
            }
            .onChange(of: fold) { _, command in host.send("window.KotoReview.fold(value)", command.collapsed) }
    }
}

struct DiffFoldCommand: Equatable {
    let id = UUID()
    let collapsed: Bool
}
