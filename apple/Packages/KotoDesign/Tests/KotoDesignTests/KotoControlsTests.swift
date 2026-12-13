import Foundation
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
