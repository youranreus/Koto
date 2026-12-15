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
    @State private var searchingProject = false
    @State private var standalone: StandalonePreview?

    @State private var finding = false
    @State private var standaloneSource = false
    @Environment(\.workbenchNarrow) private var narrow

    private var activeTab: KotoSessionFileTab? {
        pane.failure == nil && pane.pendingLocation == nil ? pane.selectedTab : nil
    }

    private var canFind: Bool {
        guard let tab = activeTab, tab.snapshot.revision != nil else { return false }
        return KotoDocumentFormat(path: tab.path)?.requiresBinary != true
    }

    private var dualMode: Bool {
        guard let path = activeTab?.path, let format = KotoDocumentFormat(path: path) else { return false }
        return !format.requiresBinary
    }

    private var source: Binding<Bool> {
        Binding(get: { activeTab?.showSource ?? false }, set: {
            store.setSessionFileSource($0, sessionID: sessionID)
        })
    }

    var body: some View {
        VStack(spacing: 0) {
            toolbar
            WorkbenchDivider()
            if pane.selectedPath == nil && pane.failure == nil && pane.pendingLocation == nil {
                directory
            } else {
                WorkbenchTreeSplit(kind: .files) {
                    if let location = pane.pendingLocation {
                        status("正在读取文件…", path: location.path)
                    } else if let failure = pane.failure {
                        status(message(for: failure))
                    } else if let tab = activeTab {
                        fileContent(tab)
                    }
                } tree: { directory }
            }
        }
        .onChange(of: pane.selectedPath) { finding = false }
        .onChange(of: activeTab?.showSource) { if dualMode && !source.wrappedValue { finding = false } }
        .sheet(item: $standalone) { preview in
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                HStack {
                    Text(verbatim: preview.name).lineLimit(1)
                    Spacer()
                    Button("关闭") { standalone = nil }
                        .keyboardShortcut(.cancelAction)
                        .kotoPointerCursor()
                }
                if KotoDocumentFormat(path: preview.name)?.requiresBinary == false {
                    modePicker($standaloneSource)
                }
                DocumentBody(format: KotoDocumentFormat(path: preview.name), showSource: standaloneSource) {
                    try preview.bytes.get()
                } message: { message(for: $0) } source: {
                    ScrollView {
                        Text(verbatim: preview.text).font(KotoDesignTokens.Typography.codeBlock)
                            .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(KotoDesignTokens.Spacing.lg)
            .frame(minWidth: 520, minHeight: 360)
            .background(KotoDesignTokens.Colors.workbenchBackground)
        }
        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(KotoDesignTokens.Colors.workbenchBackground)
    }

    private var directory: some View {
        ScrollViewReader { proxy in
            ScrollView {
                SessionDirectoryRows(model: model, sessionID: sessionID, pane: pane, path: ".", depth: 0)
                    .padding(KotoDesignTokens.Spacing.xs)
            }
            .onChange(of: pane.browser.directories, initial: true) { _, _ in
                if let path = pane.browser.focusedDirectory ?? pane.selectedPath { proxy.scrollTo(path) }
            }
            .onChange(of: pane.browser.focusedDirectory ?? pane.selectedPath) { _, path in
                if let path { proxy.scrollTo(path) }
            }
        }
    }

    private func modePicker(_ selection: Binding<Bool>) -> some View {
        KotoSegmentedControl(selection: selection, options: [
            .init(value: false, label: "预览"), .init(value: true, label: "源码")
        ])
        .fixedSize()
    }

    private var toolbar: some View {
        HStack(spacing: KotoDesignTokens.Spacing.xxs) {
            KotoIconButton(.chevronLeft, size: .sm, accessibilityLabel: "后退") {
                Task { await store.navigateSessionHistory(back: true, sessionID: sessionID) }
            }.disabled(!pane.workbench.canGoBack)
            KotoIconButton(.chevronRight, size: .sm, accessibilityLabel: "前进") {
                Task { await store.navigateSessionHistory(back: false, sessionID: sessionID) }
            }.disabled(!pane.workbench.canGoForward)
            let path = pane.pendingLocation?.path ?? activeTab?.path
            Text(verbatim: path.map { ($0 as NSString).lastPathComponent } ?? "文件目录")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .lineLimit(1).truncationMode(.middle).help(path ?? "文件目录")
                .frame(maxWidth: .infinity, alignment: .leading)
            if dualMode && !narrow { modePicker(source) }
            KotoIconButton(.moreHorizontal, size: .sm, accessibilityLabel: "文件操作") {
                showingActions.toggle()
            }
            .kotoFloatingMenu(isPresented: $showingActions, edge: .bottom, alignment: .trailing) {
                KotoMenuPopoverSurface {
                    if searchingProject {
                        WorkspaceSearchView(store: store, sessionID: sessionID, presented: $showingActions)
                    } else {
                        fileActions
                    }
                }
            }
            .onChange(of: showingActions) { if !showingActions { searchingProject = false } }
            if canFind {
                KotoIconButton(.search, size: .sm, isActive: finding, accessibilityLabel: "在文件中查找") {
                    if dualMode { source.wrappedValue = true }
                    finding.toggle()
                }
            } else {
                KotoProjectSearchButton(store: store, sessionID: sessionID)
            }
            if pane.selectedPath != nil || pane.failure != nil || pane.pendingLocation != nil {
                WorkbenchTreeToggle(kind: .files)
            }
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.sm)
        .frame(height: KotoDesignTokens.Workbench.toolbarHeight)
    }

    @ViewBuilder private var fileActions: some View {
        if dualMode && narrow {
            KotoMenuPopoverRow(source.wrappedValue ? "显示预览" : "显示源码", leadingIcon: .file) {
                showingActions = false
                source.wrappedValue.toggle()
            }
        }
        if canFind {
            KotoMenuPopoverRow("搜索项目", leadingIcon: .folderSearch) { searchingProject = true }
        }
        KotoMenuPopoverRow("刷新目录", leadingIcon: .rotateCw) {
            showingActions = false
            Task {
                for path in pane.browser.expanded {
                    await store.loadSessionDirectory(path, sessionID: sessionID, refresh: true)
                }
            }
        }
        if activeTab?.canQuoteSelection == true {
            KotoMenuPopoverRow("引用选区", leadingIcon: .messageSquarePlus) {
                showingActions = false
                store.quoteSessionFileSelection(sessionID: sessionID)
            }
        }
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
                    store.setBranchComparison(false, sessionID: sessionID)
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
                    standaloneSource = false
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
            DocumentBody(format: KotoDocumentFormat(path: tab.path), showSource: tab.showSource,
                         previewY: tab.previewY, historyID: pane.workbench.documentHistoryID,
                         savePreview: { [historyID = pane.workbench.documentHistoryID] y in
                store.saveDocumentScroll(y, path: tab.path, sessionID: sessionID, historyID: historyID)
            }) {
                try await store.documentPreview(for: tab, sessionID: sessionID)
            } message: { message(for: $0) } source: {
                KotoSourceReader(store: store, sessionID: sessionID, tab: tab,
                                 scrollLine: pane.workbench.scrollPositions[.file(tab.path)],
                                 finding: finding, failureMessage: message(for:))
                    .id(pane.workbench.documentHistoryID)
            }
            .id(tab.path)
            .id(sessionID)
            .id(tab.snapshot.revision)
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
        case .unsupported: "此文件不支持预览"
        case .tooLarge: documentSizeWarning
        case .damaged: "文件已损坏，无法预览"
        case .failed: "读取文件失败"
        }
    }
}

private let documentSizeWarning = "文件超过 \(KotoDocumentFormat.maxBytes / (1024 * 1024)) MB，无法预览"

private struct DocumentBody<Source: View>: View {
    let format: KotoDocumentFormat?
    let showSource: Bool
    var previewY = 0
    var historyID: UUID? = nil
    var savePreview: (Int) -> Void = { _ in }
    let load: () async throws -> Data
    let message: (KotoSessionFileFailure) -> String
    @ViewBuilder let source: () -> Source
    @State private var preview: KotoDocumentPreview?
    @State private var failure: KotoSessionFileFailure?

    var body: some View {
        if let format {
            if showSource && !format.requiresBinary {
                source()
            } else if let preview {
                preview.restoringScroll(previewY, onScroll: savePreview)
                    .id(historyID)
            } else if let failure {
                Text(message(failure))
            } else {
                ProgressView("正在加载预览…")
                    .task {
                        do {
                            let data = try await load()
                            guard !Task.isCancelled else { return }
                            preview = KotoDocumentPreview(format: format, data: data)
                        } catch {
                            guard !Task.isCancelled else { return }
                            failure = error as? KotoSessionFileFailure ?? .failed
                        }
                    }
            }
        } else {
            source()
        }
    }
}

/// One explicitly selected file. Even the renderer only gets detached bytes.
private struct StandalonePreview: Identifiable {
    let id = UUID()
    let name: String
    let bytes: Result<Data, KotoSessionFileFailure>

    var text: String {
        switch bytes {
        case .success(let data):
            guard !data.contains(0), let text = String(data: data, encoding: .utf8) else {
                return "此文件无法作为文本预览"
            }
            return text
        case .failure(.tooLarge): return documentSizeWarning
        case .failure: return "无法读取所选文件"
        }
    }

    init(url: URL) {
        name = url.lastPathComponent
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        do {
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                bytes = .failure(.unsupported)
                return
            }
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let limit = KotoDocumentFormat.maxBytes
            let data = try handle.read(upToCount: limit + 1) ?? Data()
            bytes = data.count > limit ? .failure(.tooLarge) : .success(data)
        } catch {
            bytes = .failure(.forbidden)
        }
    }
}

private struct SessionDirectoryRows: View {
    let model: KotoMacWorkbenchModel
    var store: KotoStore { model.store }
    let sessionID: String
    let pane: KotoSessionFilePane
    let path: String
    let depth: Int
    @State private var hovered: String?
    @Environment(\.workbenchOverlay) private var overlay

    private func open(_ path: String, pinned: Bool) {
        guard let location = KotoSessionFileLocation(path: path) else { return }
        overlay.wrappedValue = nil
        Task { await store.openSessionFile(location, sessionID: sessionID, pinned: pinned) }
    }

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 0) {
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
                        if entry.directory {
                            KotoIcon(expanded ? .chevronDown : .chevronRight, size: KotoDesignTokens.Icon.Size.xs)
                            KotoIcon(expanded ? .folderOpen : .folder, size: 16)
                                .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
                        } else {
                            KotoFileIcon(path: child).frame(width: 16, height: 16)
                        }
                        Text(verbatim: entry.name).lineLimit(1).truncationMode(.middle)
                    }
                    .padding(.leading, CGFloat(depth) * KotoDesignTokens.Spacing.sm)
                    .padding(.horizontal, KotoDesignTokens.Spacing.xxs)
                    .frame(height: KotoDesignTokens.Workbench.treeRowHeight)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background((pane.browser.focusedDirectory ?? pane.selectedPath) == child
                                ? KotoDesignTokens.Colors.workbenchSelected
                                : (hovered == child ? KotoDesignTokens.Colors.workbenchHover : .clear),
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
                    .onHover { inside in hovered = inside ? child : nil }
                    .id(child)
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                    .help(child)
                    .contextMenu {
                        if entry.directory && model.canShowTerminalForSelectedSession {
                            Button {
                                guard model.selectedSession?.sessionId == sessionID else { return }
                                model.createTerminal(cwd: child)
                            } label: {
                                KotoIconLabel("在此打开终端", icon: .terminal)
                            }
                        }
                        Button {
                            store.appendWorkspaceReference(path: child, isDirectory: entry.directory, sessionID: sessionID)
                        } label: {
                            KotoIconLabel(entry.directory ? "引用目录" : "引用文件", icon: .messageSquarePlus)
                        }
                        .kotoPointerCursor()
                    }
                    if entry.directory && expanded {
                        SessionDirectoryRows(model: model, sessionID: sessionID, pane: pane, path: child, depth: depth + 1)
                    }
                }
            } else {
                Text("正在读取目录…").foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
        }
        .font(.system(size: KotoDesignTokens.Workbench.treeFontSize))
        .task(id: sessionID + "/" + path) {
            await store.loadSessionDirectory(path, sessionID: sessionID)
        }
    }
}
