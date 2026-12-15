import Foundation
import SwiftUI
import Testing
@testable import KotoDesign

@Test func iconButtonMetricsMatchGrokSpec() {
    #expect(KotoIconButtonSize.xs.dimension == 20)
    #expect(KotoIconButtonSize.sm.dimension == 24)
    #expect(KotoIconButtonSize.md.dimension == 28)
    #expect(KotoIconButtonSize.lg.dimension == 32)
    #expect(KotoIconButtonSize.xl.dimension == 36)
    #expect(KotoIconButtonSize.md.defaultIconSize == KotoDesignTokens.Icon.Size.base)
    #expect(KotoIconButtonSize.lg.defaultIconSize == KotoDesignTokens.Icon.Size.base)
    #expect(KotoIconButtonShape.square.cornerRadius == KotoDesignTokens.Radius.md)
}

@Test func segmentedControlMetricsMatchGrokSpec() {
    #expect(KotoSegmentedControlSize.sm.itemHeight == 24)
    #expect(KotoSegmentedControlSize.md.itemHeight == 28)
}

@Test func assistantAvatarConfigAndPresetsAreWellFormed() {
    #expect(KotoAssistantAvatarColorPreset.allCases.count == 6)
    #expect(KotoAssistantAvatarGlyph.initial.iconName == nil)
    for glyph in KotoAssistantAvatarGlyph.allCases where glyph != .initial {
        #expect(glyph.iconName != nil)
    }

    #expect(KotoAssistantAvatarConfig.initialLetter(for: "助理") == "助")
    #expect(KotoAssistantAvatarConfig.initialLetter(for: "  koto ") == "K")
    #expect(KotoAssistantAvatarConfig.initialLetter(for: "   ") == "助")
    #expect(KotoAssistantAvatarConfig.initialLetter(for: "") == "助")

    let emptyPathConfig = KotoAssistantAvatarConfig(colorPreset: .purple, glyph: .sparkles, imagePath: "   ")
    #expect(emptyPathConfig.imagePath == nil)
    #expect(emptyPathConfig.imageFileURL == nil)

    #expect(KotoAssistantAvatarView.StandardSize.header == 24)
    #expect(KotoAssistantAvatarView.StandardSize.sidebarTile == 44)
    #expect(KotoAssistantAvatarView.StandardSize.drawerPreview == 56)
}

@MainActor
@Test func assistantAvatarStorePersistsAndReloadsConfig() {
    let suiteName = "koto.design.tests.avatar.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suiteName)!
    defer { defaults.removePersistentDomain(forName: suiteName) }

    let store = KotoAssistantAvatarStore(userDefaults: defaults, storageKey: "avatar.test")
    #expect(store.config == .default)

    store.updateColorPreset(.purple)
    store.updateGlyph(.sparkles)
    #expect(store.config.colorPreset == .purple)
    #expect(store.config.glyph == .sparkles)
    #expect(store.config.imagePath == nil)

    let imageURL = URL(fileURLWithPath: "/tmp/koto-avatar-test.png")
    store.updateImageURL(imageURL)
    #expect(store.config.imageFileURL == imageURL)

    let reloaded = KotoAssistantAvatarStore(userDefaults: defaults, storageKey: "avatar.test")
    #expect(reloaded.config == store.config)

    // Selecting a glyph clears the local image path so the glyph takes effect immediately.
    reloaded.updateGlyph(.brain)
    #expect(reloaded.config.glyph == .brain)
    #expect(reloaded.config.imagePath == nil)

    reloaded.reset()
    #expect(reloaded.config == .default)
}

@MainActor
@Test func streamingMarkdownViewSupportsDocumentAndHuggingModes() {
    let documentView = KotoStreamingMarkdownView(markdown: "Hello **world**")
    let huggingView = KotoStreamingMarkdownView(markdown: "短回复", isStreaming: true, hugging: true)
    _ = (documentView, huggingView)
}

@MainActor
@Test func selectAndMenuPopoverControlsConstructAcrossStyles() {
    #expect(KotoSelectTriggerStyle.standard.minHeight == 32)
    #expect(KotoSelectTriggerStyle.standard.trailingIconSize == KotoDesignTokens.Icon.Size.sm)
    #expect(KotoSelectTriggerStyle.subtle.minHeight == 26)
    #expect(KotoSelectTriggerStyle.subtle.trailingIconSize == KotoDesignTokens.Icon.Size.xs)
    #expect(KotoSelectTriggerStyle.borderless.minHeight == 26)
    #expect(KotoSelectTriggerStyle.borderless.trailingIconSize == KotoDesignTokens.Icon.Size.xs)
    #expect(KotoMenuPopoverSurface<EmptyView>.defaultMinWidth == 180)

    var selected = "blue"
    let binding = Binding(get: { selected }, set: { selected = $0 })

    let standardSelect = KotoSelect(
        selection: binding,
        options: ["mono", "blue"],
        label: { $0 == "blue" ? "Koto 蓝" : "纯黑白" },
        subtitle: { $0 == "blue" ? "默认强调色" : nil },
        style: .standard
    )
    let subtleSelect = KotoSelect(
        selection: binding,
        options: ["main", "feat/ui"],
        label: { $0 },
        leadingIcon: .gitBranch,
        style: .subtle
    )
    let borderlessSelect = KotoSelect(
        selection: binding,
        options: ["claude", "codex"],
        label: { $0 },
        style: .borderless
    )
    let customPopover = KotoMenuPopoverSurface {
        KotoMenuPopoverRow("主分支", subtitle: "origin/main", leadingIcon: .gitBranch, isSelected: true) {}
        KotoMenuPopoverDivider()
        KotoMenuPopoverRow("删除", leadingIcon: .trash, isDestructive: true) {}
    }
    _ = (standardSelect, subtleSelect, borderlessSelect, customPopover)
}

@MainActor
@Test func pillTabBarAndSegmentedControlStylesConstructCleanly() {
    #expect(KotoSegmentedControlStyle.allCases == [.segmented, .pillTabs])

    var tab = "activity"
    let binding = Binding(get: { tab }, set: { tab = $0 })
    let options = [
        KotoSegmentedOption(value: "activity", label: "动态"),
        KotoSegmentedOption(value: "library", label: "资料库", icon: .bookOpen),
    ]

    let segmented = KotoSegmentedControl(selection: binding, options: options, size: .sm, style: .segmented)
    let pillTabsViaSegmented = KotoSegmentedControl(selection: binding, options: options, size: .md, style: .pillTabs)
    let pillTabBar = KotoPillTabBar(selection: binding, options: options, size: .sm)
    _ = (segmented, pillTabsViaSegmented, pillTabBar)
}

@MainActor @Test func cascadeReturnsToParentAndSkipsUnavailableBranches() {
    var selected = ""
    let menu = KotoCascadeMenu([
        .init("分支", children: [
            .init("不可用", disabled: true),
            .init("main", mark: .radio(true)) { selected = "main" },
        ]),
    ])
    #expect(menu.handle(.right) == .keepOpen)
    #expect(menu.path == [0, 1])
    #expect(menu.handle(.escape) == .keepOpen)
    #expect(menu.path == [0])
    #expect(menu.handle(.enter) == .keepOpen)
    #expect(menu.handle(.enter) == .dismiss)
    #expect(selected == "main")
}

@MainActor @Test func cascadeKeepsSelectionsAcrossVisitsAndIgnoresEmptyLists() {
    let menu = KotoCascadeMenu([
        .init("范围", children: [
            .init("main", mark: .radio(true), dismissOnSelect: false),
            .init("dev", mark: .radio(false), dismissOnSelect: false),
            .init("忽略空格", mark: .checkbox(false), dismissOnSelect: false),
        ]),
        .init("远程分支", children: []),
    ])
    for key in [KotoCascadeMenu.Key.right, .down, .enter, .down, .enter, .left, .up, .right, .enter] {
        #expect(menu.handle(key) == .keepOpen)
    }
    #expect(menu.path == [1, nil])
    for key in [KotoCascadeMenu.Key.left, .down, .right] {
        #expect(menu.handle(key) == .keepOpen)
    }
    #expect(menu.columns[1].map(\.mark) == [.radio(false), .radio(true), .checkbox(true)])
}

@MainActor @Test func cascadeFlipsAtRightEdgeAndClampsToBottomMargin() {
    let menu = KotoCascadeMenu([.init("分支", children: [.init("main"), .init("dev")])])
    _ = menu.handle(.right)
    let frames = menu.frames(root: CGPoint(x: 450, y: 250), container: CGSize(width: 720, height: 320))
    #expect(frames[1].maxX <= frames[0].minX)
    #expect(frames[1].maxY == 312)
    #expect(frames[1].height == 76)
    let narrow = menu.frames(root: CGPoint(x: 8, y: 8), container: CGSize(width: 340, height: 200))
    #expect(narrow[1].maxX <= 332)
    #expect(narrow[1].minX > narrow[0].minX)
}

@MainActor @Test func cascadeHostProtectsChildClicksAndDismissesOneLevelAtATime() {
    let host = KotoFloatingMenuHost()
    var closed = false
    host.present(id: UUID(), anchorFrame: .zero, edge: .bottom, alignment: .leading,
                 content: AnyView(EmptyView()), cascadeItems: [.init("分支", children: [.init("main")])]) {
        closed = true
    }
    host.overlayHeight = 500
    host.menuHitFrame = CGRect(x: 8, y: 8, width: 240, height: 44)
    host.submenuHitFrames = [CGRect(x: 248, y: 8, width: 240, height: 44)]
    host.handleMenuKey(.right)
    host.dismissIfPointerDownOutside(locationInWindow: CGPoint(x: 300, y: 470))
    host.handleMenuKey(.escape)
    #expect(!closed)
    host.handleMenuKey(.escape)
    #expect(closed)
}

@MainActor @Test func cascadeDiagonalCrossingPreservesParentUntilSiblingHoverSettles() async throws {
    let menu = KotoCascadeMenu([
        .init("分支", icon: .gitBranch, children: [.init("main"), .init("dev")]),
        .init("工作区", detail: "128", mark: .radio(true)),
    ])
    menu.hover(depth: 0, index: 0)
    menu.hover(depth: 0, index: 1)
    #expect(menu.path == [0, 0])
    menu.hover(depth: 1, index: 1)
    try await Task.sleep(for: .milliseconds(300))
    #expect(menu.path == [0, 1])
    #expect(menu.columns[0][1].mark == .radio(true))
    _ = Text("比较范围").kotoCascadeMenu(isPresented: .constant(false)) { menu.columns[0] }
}

@MainActor @Test func cascadeCrossingIntoEmptyPanelCancelsSiblingSwitch() async throws {
    let menu = KotoCascadeMenu([.init("远程分支", children: []), .init("工作区")])
    menu.hover(depth: 0, index: 0)
    menu.hover(depth: 0, index: 1)
    menu.enterPanel(depth: 1)
    try await Task.sleep(for: .milliseconds(300))
    #expect(menu.path == [0, nil])
}

@MainActor @Test func cascadeSkipsStaticInformationForKeyboardAndPointer() {
    let menu = KotoCascadeMenu([
        .information("变更行数", detail: "+10 −5"),
        .init("自动布局"),
        .init("单栏"),
    ])
    #expect(menu.path == [1])
    menu.hover(depth: 0, index: 0)
    #expect(menu.path == [1])
    _ = menu.handle(.up)
    #expect(menu.path == [2])
}

#if os(macOS)
@Test @MainActor func highlightedMenuRowDoesNotCastAShadowOnItsNeighbors() throws {
    let menu = KotoMenuPopoverSurface(minWidth: 180, maxWidth: 180) {
        Color.clear.frame(height: 32)
        KotoDesignTokens.Colors.workbenchSelected.frame(height: 32)
        Color.clear.frame(height: 32)
    }
    .environment(\.colorScheme, .light)
    let host = NSHostingView(rootView: menu)
    host.frame.size = host.fittingSize
    host.layoutSubtreeIfNeeded()
    let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
    host.cacheDisplay(in: host.bounds, to: bitmap)
    func brightness(_ offset: CGFloat) throws -> CGFloat {
        let y = Int((host.bounds.midY + offset) * CGFloat(bitmap.pixelsHigh) / host.bounds.height)
        let color = try #require(bitmap.colorAt(x: bitmap.pixelsWide / 2, y: y)?.usingColorSpace(.sRGB))
        return color.redComponent
    }
    let surface = try brightness(-36)
    #expect(try brightness(0) < surface)
    for offset: CGFloat in [-18, 18] {
        #expect(try abs(brightness(offset) - surface) < 0.01)
    }
}
#endif

@Test @MainActor func longBranchMenusStayInsideTheWindowAtEveryDepth() {
    let branches = (0..<80).map { KotoCascadeMenuItem("branch-\($0)") }
    let menu = KotoCascadeMenu([.init("分支", children: branches)] + branches)
    _ = menu.handle(.right)
    for depth in 0...1 {
        #expect(menu.size(at: depth, in: CGSize(width: 960, height: 1024)).height == 332)
        #expect(menu.size(at: depth, in: CGSize(width: 480, height: 240)).height == 224)
    }
}
