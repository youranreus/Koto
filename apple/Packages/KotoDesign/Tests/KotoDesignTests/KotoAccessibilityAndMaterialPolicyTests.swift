import CoreGraphics
import SwiftUI
import Testing
@testable import KotoDesign

@Test func surfaceAppearancePolicyRespectsReduceTransparencyAcrossAllRoles() {
    for role in KotoSurfaceRole.allCases {
        let standard = KotoSurfaceAppearancePolicy.resolve(for: role, reduceTransparency: false)
        let opaque = KotoSurfaceAppearancePolicy.resolve(for: role, reduceTransparency: true)

        #expect(opaque.usesTranslucentMaterial == false)
        #expect(opaque.usesLiquidGlass == false)
        #expect(opaque.borderLineWidth == KotoDesignTokens.hairlineWidth)
        #expect(opaque.borderLineWidth >= standard.borderLineWidth)

        switch role {
        case .floatingHeaderGlass, .floatingComposerGlass, .floatingControlGlass, .floatingOrbGlass:
            #expect(standard.usesLiquidGlass == true)
            #expect(standard.usesTranslucentMaterial == false)
            #expect(standard.borderLineWidth == 0)
            #expect(standard.borderOpacity == 0)
        case .infoPopover:
            #expect(standard.usesLiquidGlass == false)
            #expect(standard.usesTranslucentMaterial == true)
            #expect(standard.borderLineWidth == KotoDesignTokens.hairlineWidth)
        case .infoInlineCard:
            #expect(standard.usesLiquidGlass == false)
            #expect(standard.usesTranslucentMaterial == false)
            #expect(standard.borderLineWidth == KotoDesignTokens.hairlineWidth)
        }
    }
}

@Test func motionPolicyDegradesCleanlyForReduceMotion() {
    #expect(KotoMotion.spring(reduceMotion: false) != KotoMotion.spring(reduceMotion: true))
    #expect(KotoMotion.drawer(reduceMotion: false) != KotoMotion.drawer(reduceMotion: true))
    #expect(KotoMotion.quick(reduceMotion: false) != KotoMotion.quick(reduceMotion: true))
    #expect(KotoMotion.allowsContinuousPulse(reduceMotion: false) == true)
    #expect(KotoMotion.allowsContinuousPulse(reduceMotion: true) == false)
}

@Test func hairlineAndTypographyRhythmTokensAreCalibrated() {
    #expect(KotoDesignTokens.hairlineWidth == 1.0)
    #expect(KotoDesignTokens.ADE.laneMaxWidth == 780)
    #expect(KotoDesignTokens.ADE.stepPeekMaxHeight == 144)
    #expect(KotoDesignTokens.ADE.copyFeedbackDurationMs == 2000)
    #expect(KotoDesignTokens.Typography.LineSpacing.body > KotoDesignTokens.Typography.LineSpacing.compact)
    #expect(KotoDesignTokens.Typography.LineSpacing.compact > 0)
    #expect(KotoDesignTokens.Typography.LineSpacing.code > 0)
}
