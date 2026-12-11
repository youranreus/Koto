import Foundation
import KotoProtocol
import Testing
@testable import KotoDesign

private func makeSampleCapabilities() -> KotoHarnessCapabilities {
    KotoHarnessCapabilities(
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: true,
        planStream: false,
        diffStream: false,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false
    )
}

private func makeCatalogEntry(
    harnessId: KotoHarnessId,
    enabled: Bool = true,
    status: KotoHarnessProbeStatus = .ready,
    statusMessage: String? = nil,
    installHint: String? = nil,
    defaultModel: String? = nil,
    defaultThinkingLevel: String? = nil,
    detectedDefaultModel: String? = nil,
    detectedDefaultThinkingLevel: String? = nil,
    models: [KotoHarnessModelInfo] = []
) -> KotoHarnessCatalogEntry {
    KotoHarnessCatalogEntry(
        harnessId: harnessId,
        displayName: KotoHarnessDescriptor.descriptor(for: harnessId).displayName,
        enabled: enabled,
        status: status,
        statusMessage: statusMessage,
        installHint: installHint,
        defaultModel: defaultModel,
        defaultThinkingLevel: defaultThinkingLevel,
        detectedDefaultModel: detectedDefaultModel,
        detectedDefaultThinkingLevel: detectedDefaultThinkingLevel,
        models: models,
        capabilities: makeSampleCapabilities()
    )
}

@Test func harnessSettingsOrdersCanonicalFourTracksAndFillsMissingFallbacks() {
    let codex = makeCatalogEntry(harnessId: .codex, status: .ready)
    let claude = makeCatalogEntry(harnessId: .claude, status: .notAuthenticated)

    let ordered = KotoHarnessSettingsPresentation.orderedEntries(from: [claude, codex])

    #expect(ordered.map(\.harnessId) == [.antigravity, .codex, .claude, .acp])
    #expect(ordered[0].status == .notInstalled)
    #expect(ordered[1].status == .ready)
    #expect(ordered[2].status == .notAuthenticated)
    #expect(ordered[3].status == .notInstalled)
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .antigravity) == "agy acp")
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .codex) == "codex app-server")
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .claude) == "Agent SDK")
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .acp) == "通用 ACP CLI")
}

@Test func harnessProbePresentationMapsStatusesAndFallbackCommands() {
    let probing = KotoHarnessProbePresentation.make(
        harnessId: .antigravity,
        status: .notInstalled,
        installHint: nil,
        isProbing: true
    )
    #expect(probing.label == "探测中")
    #expect(probing.showsCommandHelper == false)

    let ready = KotoHarnessProbePresentation.make(
        harnessId: .codex,
        status: .ready,
        installHint: "codex login",
        isProbing: false
    )
    #expect(ready.label == "就绪")
    #expect(ready.showsCommandHelper == false)

    let notAuth = KotoHarnessProbePresentation.make(
        harnessId: .claude,
        status: .notAuthenticated,
        installHint: nil,
        isProbing: false
    )
    #expect(notAuth.label == "未登录")
    #expect(notAuth.showsCommandHelper == true)
    #expect(notAuth.helperActionTitle == "复制登录命令")
    #expect(notAuth.recommendedCommand == "claude login")

    let notInstalled = KotoHarnessProbePresentation.make(
        harnessId: .codex,
        status: .notInstalled,
        installHint: "npm install -g @openai/codex",
        isProbing: false
    )
    #expect(notInstalled.label == "未安装")
    #expect(notInstalled.showsCommandHelper == true)
    #expect(notInstalled.helperActionTitle == "复制安装命令")
    #expect(notInstalled.recommendedCommand == "npm install -g @openai/codex")

    let failed = KotoHarnessProbePresentation.make(
        harnessId: .antigravity,
        status: .error,
        installHint: nil,
        isProbing: false
    )
    #expect(failed.label == "探测失败")
    #expect(failed.showsCommandHelper == true)
    #expect(failed.recommendedCommand == "agy --version")
}

@Test func harnessModelSelectionPolicyResolvesDefaultsAndClampsThinkingOnModelSwitch() {
    let neon = KotoHarnessModelInfo(
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        isDefault: true,
        supportedThinkingLevels: [
            KotoHarnessThinkingOption(value: "low", label: "Low"),
            KotoHarnessThinkingOption(value: "high", label: "High"),
        ],
        defaultThinkingLevel: "high"
    )
    let flash = KotoHarnessModelInfo(
        id: "gemini-3-flash",
        name: "Gemini 3 Flash",
        isDefault: false,
        supportedThinkingLevels: []
    )
    let opus = KotoHarnessModelInfo(
        id: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        isDefault: false,
        supportedThinkingLevels: [
            KotoHarnessThinkingOption(value: "medium", label: "Medium"),
            KotoHarnessThinkingOption(value: "max", label: "Max"),
        ],
        defaultThinkingLevel: "medium"
    )

    let entry = makeCatalogEntry(
        harnessId: .antigravity,
        defaultModel: nil,
        defaultThinkingLevel: nil,
        detectedDefaultModel: "gemini-4-neon",
        detectedDefaultThinkingLevel: "high",
        models: [neon, flash, opus]
    )

    #expect(KotoHarnessModelSelectionPolicy.effectiveModelId(for: entry) == "gemini-4-neon")
    #expect(KotoHarnessModelSelectionPolicy.effectiveThinkingLevel(for: entry) == "high")

    // Switching to flash (no thinking levels) MUST clear defaultThinkingLevel with ""
    let toFlash = KotoHarnessModelSelectionPolicy.patchForModelSelection(
        entry: entry,
        selectedModelId: "gemini-3-flash"
    )
    #expect(toFlash.harnessId == .antigravity)
    #expect(toFlash.defaultModel == "gemini-3-flash")
    #expect(toFlash.defaultThinkingLevel == "")

    // Switching to opus (supports medium/max, not high) MUST pick opus's default ("medium")
    let toOpus = KotoHarnessModelSelectionPolicy.patchForModelSelection(
        entry: entry,
        selectedModelId: "claude-opus-4-6"
    )
    #expect(toOpus.defaultModel == "claude-opus-4-6")
    #expect(toOpus.defaultThinkingLevel == "medium")

    // Switching when previous thinking level IS supported preserves it
    let opusEntry = makeCatalogEntry(
        harnessId: .antigravity,
        defaultModel: "claude-opus-4-6",
        defaultThinkingLevel: "max",
        models: [neon, opus]
    )
    let stayMax = KotoHarnessModelSelectionPolicy.patchForModelSelection(
        entry: opusEntry,
        selectedModelId: "claude-opus-4-6"
    )
    #expect(stayMax.defaultThinkingLevel == "max")
}

@Test func onboardingPolicyGatesAutomaticPresentationCompletionAndAutoEnable() {
    let readyEnabled = makeCatalogEntry(harnessId: .antigravity, enabled: true, status: .ready)
    let readyDisabled = makeCatalogEntry(harnessId: .codex, enabled: false, status: .ready)
    let notInstalled = makeCatalogEntry(harnessId: .claude, enabled: true, status: .notInstalled)

    // Before connection / catalog arrival -> never auto-flash onboarding
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: false,
            hasSkippedThisLaunch: false,
            isConnected: false,
            hasReceivedCatalog: false,
            entries: []
        ) == false
    )

    // First launch (not completed), connected + catalog hydrated -> present even if ready harness exists
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: false,
            hasSkippedThisLaunch: false,
            isConnected: true,
            hasReceivedCatalog: true,
            entries: [readyEnabled]
        ) == true
    )

    // Already completed + at least 1 ready & enabled harness -> do NOT present
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: true,
            hasSkippedThisLaunch: false,
            isConnected: true,
            hasReceivedCatalog: true,
            entries: [readyEnabled, notInstalled]
        ) == false
    )

    // Already completed, BUT 0 ready & enabled harnesses -> present automatically
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: true,
            hasSkippedThisLaunch: false,
            isConnected: true,
            hasReceivedCatalog: true,
            entries: [readyDisabled, notInstalled]
        ) == true
    )

    // Skipped this launch -> suppressed until reopened manually
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: false,
            hasSkippedThisLaunch: true,
            isConnected: true,
            hasReceivedCatalog: true,
            entries: [notInstalled]
        ) == false
    )

    // Already evaluated at startup -> later Settings edits (disabling last ready Harness / changing CLI path) MUST NOT hijack screen
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: true,
            hasSkippedThisLaunch: false,
            hasEvaluatedStartup: true,
            isSettingsPresented: false,
            isConnected: true,
            hasReceivedCatalog: true,
            entries: [readyDisabled, notInstalled]
        ) == false
    )

    // Settings modal open -> never auto-stack Onboarding on top
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: true,
            hasSkippedThisLaunch: false,
            hasEvaluatedStartup: false,
            isSettingsPresented: true,
            isConnected: true,
            hasReceivedCatalog: true,
            entries: [notInstalled]
        ) == false
    )

    // Completion gate requires >= 1 enabled & ready harness
    #expect(KotoOnboardingPolicy.canCompleteOnboarding(entries: [readyDisabled, notInstalled]) == false)
    #expect(KotoOnboardingPolicy.canCompleteOnboarding(entries: [readyEnabled, notInstalled]) == true)

    // Auto-enable ready harnesses during onboarding probe, respecting user manual overrides
    let autoEnableAll = KotoOnboardingPolicy.harnessesToAutoEnable(
        entries: [readyEnabled, readyDisabled, notInstalled],
        manuallyToggledHarnessIds: []
    )
    #expect(autoEnableAll == [.codex])

    let autoEnableRespectingManualToggle = KotoOnboardingPolicy.harnessesToAutoEnable(
        entries: [readyEnabled, readyDisabled, notInstalled],
        manuallyToggledHarnessIds: [.codex]
    )
    #expect(autoEnableRespectingManualToggle.isEmpty)
}

@Test func securityCeilingPresentationFormatsReadOnlyFieldsAndResolvesConfigPath() {
    let config = KotoMachineConfigView(
        name: "MacBook Pro",
        localCeiling: .readOnly,
        maxRuntimeMode: .autoAcceptEdits,
        mindMaxRuntimeMode: .approvalRequired,
        allowRemoteTerminal: false
    )

    let rows = KotoSecurityCeilingPresentation.rows(for: config)
    #expect(rows.count == 4)
    #expect(rows[0].key == "localCeiling")
    #expect(rows[0].rawValue == "read-only")
    #expect(rows[1].key == "maxRuntimeMode")
    #expect(rows[1].rawValue == "auto-accept-edits")
    #expect(rows[2].key == "mindMaxRuntimeMode")
    #expect(rows[2].rawValue == "approval-required")
    #expect(rows[3].key == "allowRemoteTerminal")
    #expect(rows[3].rawValue == "false")

    let customHome = KotoSecurityCeilingPresentation.configFileURL(
        kotoHomeOverride: "/tmp/koto-test-home",
        homeDirectory: URL(fileURLWithPath: "/Users/example")
    )
    #expect(customHome.path == "/tmp/koto-test-home/userdata/config.json")

    let defaultHome = KotoSecurityCeilingPresentation.configFileURL(
        kotoHomeOverride: nil,
        homeDirectory: URL(fileURLWithPath: "/Users/example")
    )
    #expect(defaultHome.path == "/Users/example/.koto/userdata/config.json")
}
