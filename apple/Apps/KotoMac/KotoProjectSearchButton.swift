import KotoCore
import KotoDesign
import SwiftUI

struct KotoProjectSearchButton: View {
    let store: KotoStore
    let sessionID: String
    @State private var presented = false

    var body: some View {
        KotoIconButton(.search, size: .xs, isActive: presented, accessibilityLabel: "搜索项目") {
            presented.toggle()
        }
        .help("搜索项目")
        .kotoFloatingMenu(isPresented: $presented, edge: .bottom, alignment: .trailing) {
            KotoMenuPopoverSurface {
                WorkspaceSearchView(store: store, sessionID: sessionID, presented: $presented)
                    .id(sessionID)
            }
        }
        .onChange(of: sessionID) { presented = false }
        .onDisappear { presented = false }
    }
}

private struct WorkspaceSearchView: View {
    private struct Input: Equatable {
        var query = ""
        var mode: KotoProjectSearchMode = .name
    }

    let store: KotoStore
    let sessionID: String
    @Binding var presented: Bool
    @FocusState private var focused: Bool
    @State private var input = Input()
    @State private var groups: [KotoProjectSearchGroup] = []
    @State private var message = ""
    @State private var quoted: Set<Int> = []

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            KotoSegmentedControl(selection: $input.mode, options: [
                .init(value: .name, label: "文件名"), .init(value: .text, label: "文件内容")
            ])
            TextField(input.mode == .name ? "搜索文件名或路径" : "搜索文件内容，区分大小写", text: $input.query)
                .focused($focused)
                .kotoInputFieldStyle(isFocused: focused)
                .task {
                    await Task.yield()
                    focused = true
                }
            if !message.isEmpty {
                Text(message).foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                    ForEach(groups) { group in
                        if input.mode == .text {
                            HStack(spacing: KotoDesignTokens.Spacing.xs) {
                                KotoFileIcon(path: group.path)
                                Text(verbatim: group.path)
                                    .fontWeight(.semibold)
                                    .lineLimit(1).truncationMode(.middle).help(group.path)
                            }
                        }
                        ForEach(group.hits) { hit in
                            row(hit)
                        }
                    }
                }
            }
        }
        .font(KotoDesignTokens.Typography.bodyCompact)
        .padding(KotoDesignTokens.Spacing.sm)
        .frame(width: 390, height: 340)
        .task(id: input) { [input] in await search(input) }
    }

    private func row(_ hit: KotoProjectSearchHit) -> some View {
        HStack {
            Button {
                presented = false
                Task { await store.openSessionFile(hit.location, sessionID: sessionID, lineByteOffset: hit.previewOffset) }
            } label: {
                HStack {
                    if input.mode == .name { KotoFileIcon(path: hit.location.path) }
                    if let line = hit.location.lines?.lowerBound {
                        Text(verbatim: String(line)).monospacedDigit().foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    Text(verbatim: hit.text ?? hit.location.path)
                        .lineLimit(1).truncationMode(hit.text == nil ? .middle : .tail)
                        .help(hit.text ?? hit.location.path)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).kotoPointerCursor()
            KotoIconButton(quoted.contains(hit.id) ? .check : .messageSquarePlus, size: .xs, accessibilityLabel: "加入草稿") {
                if store.quoteSearchHit(hit, sessionID: sessionID) { quoted.insert(hit.id) }
            }
            .help("加入草稿")
        }
    }

    private func search(_ request: Input) async {
        guard !Task.isCancelled else { return }
        groups = []
        quoted = []
        message = ""
        guard !request.query.isEmpty else { return }
        message = "正在搜索…"
        do {
            try await Task.sleep(for: .milliseconds(200))
            let result = try await store.searchWorkspace(query: request.query, mode: request.mode, sessionID: sessionID)
            guard !Task.isCancelled, request == input else { return }
            groups = result.groups
            message = result.truncated ? "仅显示部分结果" : (groups.isEmpty ? "没有找到匹配项" : "")
        } catch {
            guard !Task.isCancelled, request == input else { return }
            message = "搜索失败，请检查设备连接后重试"
        }
    }
}
