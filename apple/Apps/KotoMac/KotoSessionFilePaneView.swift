import AppKit
import KotoCore
import KotoDesign
import SwiftUI
import KotoProtocol

struct KotoSessionFilePaneView: View {
    let model: KotoMacWorkbenchModel
    var store: KotoStore { model.store }
    let sessionID: String
    let pane: KotoSessionFilePane

    @State private var showingActions = false
    @State private var standalone: StandalonePreview?

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack {
                KotoIconButton(.chevronLeft, size: .xs, accessibilityLabel: "后退") {
                    Task { await store.navigateSessionHistory(back: true, sessionID: sessionID) }
                }.disabled(!pane.browser.canGoBack)
                KotoIconButton(.chevronRight, size: .xs, accessibilityLabel: "前进") {
                    Task { await store.navigateSessionHistory(back: false, sessionID: sessionID) }
                }.disabled(!pane.browser.canGoForward)
                KotoIconButton(.rotateCw, size: .xs, accessibilityLabel: "刷新目录") {
                    Task {
                        for path in pane.browser.expanded {
                            await store.loadSessionDirectory(path, sessionID: sessionID, refresh: true)
                        }
                    }
                }
                KotoProjectSearchButton(store: store, sessionID: sessionID)
                KotoIconButton(.moreHorizontal, size: .xs, accessibilityLabel: "文件操作") {
                    showingActions.toggle()
                }
                .kotoFloatingMenu(isPresented: $showingActions, edge: .bottom, alignment: .leading) {
                    KotoMenuPopoverSurface { fileActions }
                }
                Spacer()
                if pane.pendingLocation == nil, pane.failure == nil, let tab = pane.selectedTab {
                    Button("引用选区") { store.quoteSessionFileSelection(sessionID: sessionID) }
                        .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                        .disabled(!tab.canQuoteSelection)
                        .kotoPointerCursor()
                }
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.md)
            .padding(.top, KotoDesignTokens.Spacing.sm)

            HStack(alignment: .top, spacing: KotoDesignTokens.Spacing.xs) {
                ScrollViewReader { proxy in
                    ScrollView {
                        SessionDirectoryRows(store: store, sessionID: sessionID, pane: pane, path: ".", depth: 0)
                            .padding(.horizontal, KotoDesignTokens.Spacing.xs)
                    }
                    .onChange(of: pane.browser.directories, initial: true) { _, _ in
                        if let path = pane.browser.focusedDirectory ?? pane.selectedPath { proxy.scrollTo(path) }
                    }
                    .onChange(of: pane.browser.focusedDirectory ?? pane.selectedPath) { _, path in
                        if let path { proxy.scrollTo(path) }
                    }
                }
                .frame(maxWidth: pane.selectedPath == nil && pane.failure == nil && pane.pendingLocation == nil ? .infinity : 148)
                .background(KotoDesignTokens.Colors.sidebarBackground)
                if let location = pane.pendingLocation {
                    status("正在读取文件…", path: location.path)
                } else if let failure = pane.failure {
                    status(message(for: failure))
                } else if let tab = pane.selectedTab {
                    fileContent(tab)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
        }
        .sheet(item: $standalone) { preview in
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                HStack {
                    Text(verbatim: preview.name).lineLimit(1)
                    Spacer()
                    Button("关闭") { standalone = nil }
                        .keyboardShortcut(.cancelAction)
                        .kotoPointerCursor()
                }
                ScrollView {
                    Text(verbatim: preview.text).font(KotoDesignTokens.Typography.codeBlock)
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(KotoDesignTokens.Spacing.lg)
            .frame(minWidth: 520, minHeight: 360)
            .background(KotoDesignTokens.Colors.canvasBackground)
        }
        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(KotoDesignTokens.Colors.paneBackground)
    }

    @ViewBuilder private var fileActions: some View {
        if let session = store.sessionsById[sessionID] {
            if let path = pane.selectedPath, pane.failure == nil, pane.pendingLocation == nil {
                if let selection = pane.selectedTab?.codeSelection {
                    KotoMenuPopoverRow("复制选中代码", leadingIcon: .copy) { copy(selection.snippet) }
                    KotoMenuPopoverRow("复制带行号的路径", leadingIcon: .link) { copy(selection.pathWithLines) }
                }
                KotoMenuPopoverRow("引用文件", leadingIcon: .messageSquarePlus) {
                    showingActions = false
                    store.appendWorkspaceReference(path: path, sessionID: sessionID)
                }
                KotoMenuPopoverRow("复制文件名", leadingIcon: .copy) { copy((path as NSString).lastPathComponent) }
                KotoMenuPopoverRow("复制路径", leadingIcon: .copy) { copy(path) }
                KotoMenuPopoverRow("查看变更", leadingIcon: .layers) {
                    showingActions = false
                    model.openDiffSidebar()
                    model.selectDiffFile(path)
                }
                if store.isLocalMachine(session.machineId) {
                    KotoMenuPopoverRow("用外部编辑器打开", leadingIcon: .arrowUpRight) {
                        showingActions = false
                        model.openWorkspaceFile(path, session: session, reveal: false)
                    }
                    KotoMenuPopoverRow("在 Finder 中显示", leadingIcon: .folder) {
                        showingActions = false
                        model.openWorkspaceFile(path, session: session, reveal: true)
                    }
                }
            }
            if store.isLocalMachine(session.machineId) {
                KotoMenuPopoverRow("打开本机单个文件", leadingIcon: .file) {
                    showingActions = false
                    let panel = NSOpenPanel()
                    panel.canChooseDirectories = false
                    panel.allowsMultipleSelection = false
                    guard panel.runModal() == .OK, let url = panel.url else { return }
                    standalone = StandalonePreview(url: url)
                }
            }
        }
    }

    private func copy(_ text: String) {
        showingActions = false
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    private func fileContent(_ tab: KotoSessionFileTab) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            Text(verbatim: tab.path)
                .lineLimit(1)
                .truncationMode(.middle)
                .help(tab.path)
            KotoSourceReader(store: store, sessionID: sessionID, tab: tab,
                             scrollLine: pane.workbench.scrollPositions[.file(tab.path)],
                             failureMessage: message(for:))
                .id(tab.path)
                .id(sessionID)
        }
        .font(KotoDesignTokens.Typography.caption)
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
    }

    private func status(_ text: String, path: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            if let path { Text(verbatim: path).lineLimit(1).truncationMode(.middle) }
            Text(text)
        }
        .font(KotoDesignTokens.Typography.bodyCompact)
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        .padding(KotoDesignTokens.Spacing.md)
    }

    private func message(for failure: KotoSessionFileFailure) -> String {
        switch failure {
        case .offline: "目标设备离线，无法读取文件"
        case .forbidden: "没有权限读取此文件"
        case .notFound: "找不到此文件"
        case .unsupported: "此文件无法作为文本预览"
        case .failed: "读取文件失败"
        }
    }
}

/// A one-time selection is a detached text snapshot. No base URL or workspace operation is available.
private struct StandalonePreview: Identifiable {
    let id = UUID()
    let name: String
    let text: String

    init(url: URL) {
        name = url.lastPathComponent
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        do {
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                text = "请选择单个文件"
                return
            }
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let limit = 2 * 1024 * 1024
            let data = try handle.read(upToCount: limit + 1) ?? Data()
            if data.count > limit {
                text = "此文件超过 2 MB，无法单独预览"
            } else if !data.contains(0), let content = String(data: data, encoding: .utf8) {
                text = content
            } else {
                text = "此文件无法作为文本预览"
            }
        } catch {
            text = "无法读取所选文件"
        }
    }
}

private struct SessionDirectoryRows: View {
    let store: KotoStore
    let sessionID: String
    let pane: KotoSessionFilePane
    let path: String
    let depth: Int

    private func open(_ path: String, pinned: Bool) {
        guard let location = KotoSessionFileLocation(path: path) else { return }
        Task { await store.openSessionFile(location, sessionID: sessionID, pinned: pinned) }
    }

    var body: some View {
        LazyVStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xxs) {
            if pane.browser.failures[path] != nil {
                Button("无法读取目录，重试") {
                    Task { await store.loadSessionDirectory(path, sessionID: sessionID, refresh: true) }
                }.buttonStyle(.plain).kotoPointerCursor()
            } else if let entries = pane.browser.directories[path] {
                if entries.isEmpty { Text("空目录").foregroundStyle(KotoDesignTokens.Colors.textTertiary) }
                ForEach(entries, id: \.name) { entry in
                    let child = path == "." ? entry.name : path + "/" + entry.name
                    let expanded = pane.browser.expanded.contains(child)
                    let row = HStack(spacing: KotoDesignTokens.Spacing.xs) {
                        KotoIcon(entry.directory ? (expanded ? .chevronDown : .chevronRight) : .file, size: KotoDesignTokens.Icon.Size.xs)
                        Text(verbatim: entry.name).lineLimit(1).truncationMode(.middle)
                    }
                    .padding(.leading, CGFloat(depth) * KotoDesignTokens.Spacing.sm)
                    .padding(KotoDesignTokens.Spacing.xxs)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background((pane.browser.focusedDirectory ?? pane.selectedPath) == child ? KotoDesignTokens.Colors.fillHover : .clear,
                                in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
                    .contentShape(Rectangle())
                    Group {
                        if entry.directory {
                            Button { store.toggleSessionDirectory(child, sessionID: sessionID) } label: { row }
                        } else {
                            // Resolve the click count before opening the preview shrinks the full-width tree.
                            row.gesture(
                                TapGesture().modifiers(.command)
                                    .exclusively(before: TapGesture(count: 2).exclusively(before: TapGesture()))
                                    .onEnded { click in
                                        switch click {
                                        case .first, .second(.first): open(child, pinned: true)
                                        case .second(.second): open(child, pinned: false)
                                        }
                                    }
                            )
                            .focusable(interactions: .activate)
                            .onKeyPress(keys: [.space, .return], phases: .down) { press in
                                open(child, pinned: press.modifiers.contains(.command))
                                return .handled
                            }
                            .accessibilityAddTraits(.isButton)
                            .accessibilityAction { open(child, pinned: false) }
                        }
                    }
                    .id(child)
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                    .help(child)
                    .contextMenu {
                        Button {
                            store.appendWorkspaceReference(path: child, sessionID: sessionID)
                        } label: {
                            KotoIconLabel(entry.directory ? "引用目录" : "引用文件", icon: .messageSquarePlus)
                        }
                        .kotoPointerCursor()
                    }
                    if entry.directory && expanded {
                        SessionDirectoryRows(store: store, sessionID: sessionID, pane: pane, path: child, depth: depth + 1)
                    }
                }
            } else {
                Text("正在读取目录…").foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
        }
        .font(KotoDesignTokens.Typography.caption)
        .task(id: sessionID + "/" + path) {
            await store.loadSessionDirectory(path, sessionID: sessionID)
        }
    }
}
