import Testing
@testable import KotoDesign

@Test func designTokensMatchBaseline() {
    #expect(KotoDesignTokens.accentHex == "#1680F3")
    #expect(KotoDesignTokens.cornerRadii == [2, 4, 6, 8, 12, 14, 16, 20])
    #expect(KotoDesignTokens.defaultClientBootstrap().helloFrame.role == .client)
}
