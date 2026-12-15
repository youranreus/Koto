import Foundation
import KotoCore
import KotoDesign
import KotoDiffWeb
import KotoProtocol
import SwiftUI
import WebKit

struct KotoSourceReader: View {
    let store: KotoStore
    let sessionID: String
    let tab: KotoSessionFileTab
    let scrollLine: Int?
    let finding: Bool
    let failureMessage: (KotoSessionFileFailure) -> String

    @State private var query = ""
    @State private var matched = ""
    @State private var outcome: KotoSourceOutcome?
    @State private var operation: Task<Void, Never>?
    @State private var renderingFailed = false
    @State private var readerID = UUID()

    private var snapshot: KotoProjectFileReadResult { tab.snapshot }

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if finding, snapshot.revision != nil {
                HStack(spacing: KotoDesignTokens.Spacing.xs) {
                    KotoTextField("在文件中查找", text: $query) { find(backwards: false) }
                        .onChange(of: query) {
                            operation?.cancel()
                            operation = nil
                            matched = ""
                            outcome = nil
                        }
                    KotoIconButton(.chevronUp, size: .xs, accessibilityLabel: "上一个匹配行") {
                        find(backwards: true)
                    }.disabled(query.isEmpty).help("上一个匹配行")
                    KotoIconButton(.chevronDown, size: .xs, accessibilityLabel: "下一个匹配行") {
                        find(backwards: false)
                    }.disabled(query.isEmpty).help("下一个匹配行")
                }
            }
            if let outcome {
                switch outcome {
                case .missing: Text("没有更多匹配行")
                case .changed:
                    HStack {
                        Text("文件已更改")
                        Button("重新载入") { perform(.reload) }.kotoPointerCursor().help("重新载入文件")
                    }
                case .failure(let failure):
                    HStack {
                        Text(failureMessage(failure))
                        Button("重新载入") { perform(.reload) }.kotoPointerCursor().help("重新载入文件")
                    }
                default: EmptyView()
                }
            }
            if snapshot.endLine == 0 {
                Text(tab.targetLines == nil ? "文件为空" : "文件中没有指定行")
            } else {
                if snapshot.truncated && snapshot.revision == nil {
                    Text("文件内容已截断")
                }
                if renderingFailed {
                    ScrollView([.horizontal, .vertical]) {
                        Text(verbatim: snapshot.content).font(KotoDesignTokens.Typography.codeBlock)
                            .textSelection(.enabled)
                    }
                } else {
                    KotoSourceIsland(store: store, sessionID: sessionID, tab: tab,
                                     scrollLine: scrollLine ?? snapshot.startLine,
                                     renderingFailed: $renderingFailed, outcome: $outcome)
                        .id(readerID)
                        .help("点按选行，按住 ⇧ 点按可选范围")
                }
            }
        }
        .font(KotoDesignTokens.Typography.caption)
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        .onDisappear { operation?.cancel(); operation = nil }
    }

    private func find(backwards: Bool) {
        guard !query.isEmpty else { return }
        perform(.find(query, backwards: backwards, repeatSearch: matched == query))
    }

    private func perform(_ action: KotoSourceAction) {
        operation?.cancel()
        operation = Task {
            let result = await store.readSource(action, sessionID: sessionID)
            guard !Task.isCancelled else { return }
            operation = nil
            outcome = result
            guard result == .loaded else { return }
            readerID = UUID()
            switch action {
            case .find(let text, _, _):
                matched = text
            case .page, .extend, .reload:
                matched = ""
            }
        }
    }
}

private struct KotoSourceIsland: View {
    let store: KotoStore
    let sessionID: String
    let tab: KotoSessionFileTab
    let scrollLine: Int
    @Binding var renderingFailed: Bool
    @Binding var outcome: KotoSourceOutcome?
    @Environment(\.colorScheme) private var colorScheme
    @State private var page: WebPage?

    private var theme: String { colorScheme == .dark ? "dark" : "light" }
    private var selected: [Int] { tab.selection.map { [$0.lowerBound, $0.upperBound] } ?? [] }

    var body: some View {
        Group {
            if let page {
                WebView(page)
                    .onChange(of: selected) { update(page) }
                    .onChange(of: theme) { update(page) }
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task {
            guard page == nil else { return }
            guard let url = KotoDiffWebBundle.indexHTMLURL else { renderingFailed = true; return }
            var config = WebPage.Configuration()
            let controller = WKUserContentController()
            let messages = SourceMessages(store: store, sessionID: sessionID, tab: tab, outcome: $outcome)
            controller.add(messages, name: "kotoSource")
            config.userContentController = controller
            let source = WebPage(configuration: config)
            messages.page = source
            page = source
            do {
                for try await _ in source.load(url) { try Task.checkCancellation() }
                try await messages.render(tab, scrollLine: scrollLine, theme: theme)
            } catch {
                if !Task.isCancelled { renderingFailed = true }
            }
        }
    }

    private func update(_ page: WebPage) {
        Task {
            _ = try? await page.callJavaScript("window.KotoSource.updateSource(theme, selected)",
                                               arguments: ["theme": theme, "selected": selected])
        }
    }
}

@MainActor
private final class SourceMessages: NSObject, WKScriptMessageHandler {
    private weak var store: KotoStore?
    private let sessionID: String
    weak var page: WebPage?
    private var snapshot: KotoProjectFileReadResult
    private let outcome: Binding<KotoSourceOutcome?>
    private var loading = false

    init(store: KotoStore, sessionID: String, tab: KotoSessionFileTab, outcome: Binding<KotoSourceOutcome?>) {
        self.store = store
        self.sessionID = sessionID
        self.snapshot = tab.snapshot
        self.outcome = outcome
    }

    func render(_ tab: KotoSessionFileTab, scrollLine: Int, theme: String? = nil) async throws {
        snapshot = tab.snapshot
        let payload: [String: Any] = [
            "path": tab.path, "content": snapshot.content, "startLine": snapshot.startLine,
            "endLine": snapshot.endLine, "totalLines": snapshot.totalLines,
            "before": tab.previousPage != nil, "after": tab.nextPage != nil,
            "theme": theme ?? "", "scrollLine": scrollLine,
            "selected": tab.selection.map { [$0.lowerBound, $0.upperBound] } ?? [],
            "target": tab.targetLines.map { [$0.lowerBound, $0.upperBound] } ?? []
        ]
        _ = try await page?.callJavaScript("return window.KotoSource.showSource(payload)",
                                            arguments: ["payload": payload])
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let values = message.body as? [String: Any], let store,
              store.sessionFilePanes[sessionID]?.selectedTab?.snapshot == snapshot else { return }
        if let number = values["number"] as? Int {
            store.selectSessionFileLine(number, extending: values["extending"] as? Bool ?? false, sessionID: sessionID)
        } else if let scroll = values["scrollLine"] as? Int {
            store.saveWorkbenchScroll(scroll, tab: .file(snapshot.path), sessionID: sessionID)
        } else if let before = values["before"] as? Bool, !loading {
            loading = true
            Task {
                defer { loading = false }
                guard page != nil, store.sessionFilePanes[sessionID]?.selectedTab?.snapshot == snapshot else { return }
                let result = await store.readSource(.extend(before: before), sessionID: sessionID)
                guard page != nil, result != .superseded else { return }
                guard result == .loaded, let tab = store.sessionFilePanes[sessionID]?.selectedTab else {
                    outcome.wrappedValue = result
                    return
                }
                do {
                    try await render(tab, scrollLine: snapshot.startLine)
                } catch {
                    outcome.wrappedValue = .failure(.failed)
                }
            }
        }
    }
}
