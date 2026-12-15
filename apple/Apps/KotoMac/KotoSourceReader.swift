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
    let failureMessage: (KotoSessionFileFailure) -> String

    @State private var query = ""
    @State private var matched = ""
    @State private var previous: [KotoSourcePosition] = []
    @State private var outcome: KotoSourceOutcome?
    @State private var operation: Task<Void, Never>?
    @State private var renderingFailed = false

    private var snapshot: KotoProjectFileReadResult { tab.snapshot }

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if snapshot.revision != nil {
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
                        Button("重新载入") { perform(.reload) }.kotoPointerCursor()
                    }
                case .failure(let failure): Text(failureMessage(failure))
                default: EmptyView()
                }
            }
            if snapshot.endLine == 0 {
                Text(tab.targetLines == nil ? "文件为空" : "文件中没有指定行")
            } else {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    if tab.previousPage == nil && !snapshot.truncated && snapshot.startLine == 1 {
                        Text("已完整载入")
                    } else {
                        Text("第 \(snapshot.startLine)–\(snapshot.endLine) 行，共 \(snapshot.totalLines) 行").monospacedDigit()
                    }
                    if operation != nil { ProgressView().controlSize(.small) }
                    Spacer()
                    if let position = previous.last ?? tab.previousPage {
                        Button("上一段") { perform(.page(position), returning: true) }.kotoPointerCursor()
                    }
                    if let position = tab.nextPage {
                        Button("下一段") { perform(.page(position)) }.kotoPointerCursor()
                    }
                }
                if snapshot.firstLinePartial == true || snapshot.lastLinePartial == true {
                    Text("长行仅显示部分内容，引用时请选择完整行")
                } else if snapshot.truncated && snapshot.revision == nil {
                    Text("文件内容已截断")
                } else if let lines = tab.targetLines, lines.upperBound > snapshot.endLine {
                    Text("部分指定行未载入")
                }
                if renderingFailed {
                    ScrollView([.horizontal, .vertical]) {
                        Text(verbatim: snapshot.content).font(KotoDesignTokens.Typography.codeBlock)
                            .textSelection(.enabled)
                    }
                } else {
                    KotoSourceIsland(store: store, sessionID: sessionID, tab: tab,
                                     scrollLine: scrollLine ?? snapshot.startLine,
                                     renderingFailed: $renderingFailed)
                        .id(SourceIdentity(snapshot: snapshot, target: tab.targetLines))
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

    private func perform(_ action: KotoSourceAction, returning: Bool = false) {
        operation?.cancel()
        operation = Task {
            let result = await store.readSource(action, sessionID: sessionID)
            guard !Task.isCancelled else { return }
            operation = nil
            outcome = result
            guard result == .loaded else { return }
            switch action {
            case .find(let text, _, _):
                matched = text
                previous = []
            case .page:
                matched = ""
                if returning { _ = previous.popLast() } else { previous.append(tab.pageStart) }
            case .reload:
                matched = ""
                previous = []
            }
        }
    }
}

private struct SourceIdentity: Hashable {
    let revision: String
    let start: Int
    let offset: Int
    let target: ClosedRange<Int>?

    init(snapshot: KotoProjectFileReadResult, target: ClosedRange<Int>?) {
        revision = snapshot.revision ?? snapshot.content
        start = snapshot.startLine
        offset = snapshot.lineByteOffset ?? 0
        self.target = target
    }
}

private struct KotoSourceIsland: View {
    let store: KotoStore
    let sessionID: String
    let tab: KotoSessionFileTab
    let scrollLine: Int
    @Binding var renderingFailed: Bool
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
            controller.add(SourceMessages(store: store, sessionID: sessionID, snapshot: tab.snapshot), name: "kotoSource")
            config.userContentController = controller
            let source = WebPage(configuration: config)
            page = source
            do {
                for try await _ in source.load(url) { try Task.checkCancellation() }
                let payload: [String: Any] = [
                    "path": tab.path, "content": tab.snapshot.content, "startLine": tab.snapshot.startLine,
                    "theme": theme, "scrollLine": scrollLine, "selected": selected,
                    "target": tab.targetLines.map { [$0.lowerBound, $0.upperBound] } ?? []
                ]
                _ = try await source.callJavaScript("return window.KotoSource.showSource(payload)",
                                                    arguments: ["payload": payload])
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
    private let snapshot: KotoProjectFileReadResult

    init(store: KotoStore, sessionID: String, snapshot: KotoProjectFileReadResult) {
        self.store = store
        self.sessionID = sessionID
        self.snapshot = snapshot
    }

    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let values = message.body as? [String: Any] else { return }
        let number = values["number"] as? Int
        let extending = values["extending"] as? Bool ?? false
        let scroll = values["scrollLine"] as? Int
        Task { @MainActor [weak self] in
            guard let self, let store, store.sessionFilePanes[sessionID]?.selectedTab?.snapshot == snapshot else { return }
            if let number {
                store.selectSessionFileLine(number, extending: extending, sessionID: sessionID)
            } else if let scroll {
                store.saveWorkbenchScroll(scroll, tab: .file(snapshot.path), sessionID: sessionID)
            }
        }
    }
}
