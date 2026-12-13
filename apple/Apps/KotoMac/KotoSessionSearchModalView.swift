import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Grok-style `⌘K` command-palette modal for searching and jumping to Coding Sessions.
struct KotoSessionSearchModalView: View {
    @Bindable var model: KotoMacWorkbenchModel

    @State private var query: String = ""
    @State private var selectedIndex: Int = 0
    @State private var hoveredSessionId: String?
    @State private var keyMonitor: Any?
    @FocusState private var isSearchFieldFocused: Bool

    private var searchResult: KotoSessionSearchResult {
        model.sessionSearchResult(query: query)
    }

    var body: some View {
        GeometryReader { proxy in
            let panelWidth = min(580, max(360, proxy.size.width - 48))
            let panelHeight = min(460, max(280, proxy.size.height - 96))

            ZStack {
                KotoDesignTokens.Colors.modalScrim
                    .ignoresSafeArea()
                    .onTapGesture {
                        model.dismissSessionSearch()
                    }

                palettePanel(width: panelWidth, height: panelHeight)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .onAppear {
            selectedIndex = 0
            isSearchFieldFocused = true
            installKeyMonitor()
        }
        .onDisappear {
            removeKeyMonitor()
        }
        .onChange(of: query) { _, _ in
            selectedIndex = 0
        }
        .onChange(of: searchResult.flatItems.count) { _, newCount in
            if newCount == 0 {
                selectedIndex = 0
            } else if selectedIndex >= newCount {
                selectedIndex = newCount - 1
            }
        }
        .onExitCommand {
            model.dismissSessionSearch()
        }
    }

    // MARK: - Panel Layout

    private func palettePanel(width: CGFloat, height: CGFloat) -> some View {
        let result = searchResult
        let panelShape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.bubble, style: .continuous)

        return VStack(spacing: 0) {
            searchBar

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderTertiary)
                .frame(height: KotoDesignTokens.hairlineWidth)

            resultsArea(result: result)

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderTertiary)
                .frame(height: KotoDesignTokens.hairlineWidth)

            footerHints
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .frame(width: width, height: height, alignment: .top)
        .background(panelShape.fill(KotoDesignTokens.Colors.surfaceElevated))
        .overlay(
            panelShape.strokeBorder(
                KotoDesignTokens.Colors.borderSecondary,
                lineWidth: KotoDesignTokens.hairlineWidth
            )
        )
        .clipShape(panelShape)
        .kotoElevation(.modal, cornerRadius: KotoDesignTokens.Radius.bubble)
    }

    // MARK: - Top Search Bar

    private var searchBar: some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            KotoIcon(.search, size: KotoDesignTokens.Icon.Size.base)
                .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)

            TextField("搜索会话、项目、设备或分支…", text: $query)
                .textFieldStyle(.plain)
                .font(KotoDesignTokens.Typography.body)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .focused($isSearchFieldFocused)
                .onSubmit {
                    openSelectedSession()
                }

            if !query.isEmpty {
                KotoIconButton(
                    .circleX,
                    size: .sm,
                    variant: .ghost,
                    shape: .circle,
                    accessibilityLabel: "清空搜索"
                ) {
                    query = ""
                    isSearchFieldFocused = true
                }
                .help("清空搜索")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    // MARK: - Grouped Results List

    private func resultsArea(result: KotoSessionSearchResult) -> some View {
        Group {
            if result.isEmpty {
                emptyState
            } else {
                ScrollViewReader { scrollProxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                            ForEach(result.sections) { section in
                                sectionBlock(section)
                            }
                        }
                        .padding(KotoDesignTokens.Spacing.sm)
                    }
                    .onChange(of: selectedIndex) { _, newIndex in
                        guard result.flatItems.indices.contains(newIndex) else { return }
                        let targetId = result.flatItems[newIndex].id
                        withAnimation(.easeOut(duration: 0.12)) {
                            scrollProxy.scrollTo(targetId, anchor: .center)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func sectionBlock(_ section: KotoSessionSearchSection) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(section.group.title)
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(
                        section.group == .needsAttention
                            ? KotoDesignTokens.Colors.statusAttention
                            : KotoDesignTokens.Colors.textTertiary
                    )

                Spacer(minLength: 0)

                Text("\(section.items.count)")
                    .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .padding(.horizontal, 10)
            .padding(.top, 4)
            .padding(.bottom, 2)

            ForEach(section.items) { item in
                resultRow(item)
                    .id(item.id)
            }
        }
    }

    private func resultRow(_ item: KotoSessionSearchItem) -> some View {
        let session = item.session
        let isKeyboardSelected = item.globalIndex == selectedIndex
        let isHovered = hoveredSessionId == session.sessionId
        let projectName = model.store.projectsById[session.projectId]?.name ?? "未命名项目"
        let isLocal = model.store.isLocalMachine(session.machineId)
            || (model.store.localMachineId == nil && model.store.machine == nil && !model.store.isHubConfigured)
        let sessionMachine = model.store.machinesById[session.machineId]
        let machineName = sessionMachine?.name ?? (isLocal ? (model.store.machine?.name ?? "本机") : session.machineId)
        let isMachineOnline = model.store.isSessionWritable(session.sessionId)
        let subtitle = KotoSidebarSessionPresentation.searchSubtitleText(
            projectName: projectName,
            machineName: machineName,
            branch: session.branch,
            isRemoteOffline: !isLocal && !isMachineOnline
        )
        let rowShape = RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)

        return HStack(spacing: KotoDesignTokens.Spacing.sm) {
            VStack(alignment: .leading, spacing: 2) {
                Text(session.title.isEmpty ? "未命名会话" : session.title)
                    .font(.system(size: KotoGeneratedTokens.TypographyScale.base.size, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Text(subtitle)
                    .font(KotoDesignTokens.Typography.rowMeta)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }

            Spacer(minLength: 8)

            if let shortcut = item.shortcutNumber {
                KotoKeycap("⌘\(shortcut)")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(
            rowShape.fill(
                isKeyboardSelected
                    ? KotoDesignTokens.Colors.fillActive
                    : (isHovered ? KotoDesignTokens.Colors.fillHover : .clear)
            )
        )
        .contentShape(rowShape)
        .onTapGesture {
            openSession(session.sessionId)
        }
        .onHover { hovering in
            if hovering {
                hoveredSessionId = session.sessionId
                selectedIndex = item.globalIndex
            } else if hoveredSessionId == session.sessionId {
                hoveredSessionId = nil
            }
        }
        .kotoPointerCursor()
    }

    private var emptyState: some View {
        VStack(spacing: KotoDesignTokens.Spacing.xs) {
            Text(model.store.sessions.isEmpty ? "还没有会话" : "没有匹配的会话")
                .font(KotoDesignTokens.Typography.rowTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

            Text(
                model.store.sessions.isEmpty
                    ? "点击侧栏上方「新建会话」或按 ⌘N 开始"
                    : "尝试更换关键词或清空搜索"
            )
            .font(KotoDesignTokens.Typography.rowMeta)
            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.horizontal, 24)
    }

    // MARK: - Footer Keyboard Hints

    private var footerHints: some View {
        HStack(spacing: KotoDesignTokens.Spacing.md) {
            hintPair(key: "↑↓", label: "选择")
            hintPair(key: "⏎", label: "打开")
            hintPair(key: "⌘1–9", label: "快速跳转")
            Spacer(minLength: 0)
            hintPair(key: "Esc", label: "关闭")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }

    private func hintPair(key: String, label: String) -> some View {
        HStack(spacing: 5) {
            KotoKeycap(key)
            Text(label)
                .font(.system(size: KotoGeneratedTokens.TypographyScale.xxs.size))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        }
    }

    // MARK: - Actions & Keyboard Monitor

    private func openSession(_ sessionId: String) {
        model.dismissSessionSearch()
        model.selectSession(sessionId)
    }

    private func openSelectedSession() {
        let items = searchResult.flatItems
        guard items.indices.contains(selectedIndex) else { return }
        openSession(items[selectedIndex].session.sessionId)
    }

    private func installKeyMonitor() {
        removeKeyMonitor()
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            let keyCode = event.keyCode
            let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let characters = event.charactersIgnoringModifiers
            let consumed = MainActor.assumeIsolated {
                handleKeyDown(keyCode: keyCode, modifiers: modifiers, characters: characters)
            }
            return consumed ? nil : event
        }
    }

    private func removeKeyMonitor() {
        if let keyMonitor {
            NSEvent.removeMonitor(keyMonitor)
            self.keyMonitor = nil
        }
    }

    private func handleKeyDown(
        keyCode: UInt16,
        modifiers: NSEvent.ModifierFlags,
        characters: String?
    ) -> Bool {
        guard model.isSessionSearchPresented else { return false }

        // Escape dismisses the modal
        if keyCode == 53 {
            model.dismissSessionSearch()
            return true
        }

        let items = searchResult.flatItems

        // Up / Down arrows navigate results
        if keyCode == 125 { // Down Arrow
            if !items.isEmpty {
                selectedIndex = (selectedIndex + 1) % items.count
            }
            return true
        }
        if keyCode == 126 { // Up Arrow
            if !items.isEmpty {
                selectedIndex = (selectedIndex - 1 + items.count) % items.count
            }
            return true
        }

        // Return / Numpad Enter opens the selected session
        if (keyCode == 36 || keyCode == 76), modifiers.isEmpty {
            if !items.isEmpty {
                openSelectedSession()
            }
            return true
        }

        // ⌘1–⌘9 direct jump to visible row 1..9
        if modifiers == .command,
           let chars = characters,
           chars.count == 1,
           let digit = Int(chars),
           (1...9).contains(digit) {
            let targetIndex = digit - 1
            if items.indices.contains(targetIndex) {
                openSession(items[targetIndex].session.sessionId)
                return true
            }
        }

        return false
    }
}
