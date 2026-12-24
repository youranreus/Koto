import Foundation
import KotoCore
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

@Test func settingsTabsOrderIconsAndCopyComplianceMatchFiveTabIA() {
    let tabs = KotoSettingsTab.allCases
    #expect(tabs == [.general, .assistant, .harness, .project, .hub])
    #expect(KotoSettingsTab.harnesses == .harness)
    #expect(KotoSettingsTab.projects == .project)

    #expect(tabs.map(\.title) == ["通用", "助理", "智能体", "项目", "Hub 与多机"])
    #expect(tabs.map(\.icon) == [.sliders, .sparkles, .zap, .folder, .network])

    let forbiddenTerms = ["Mind", "Harness", "Machine", "Client", "Project", "ADE", "ADR-", "RuntimeMode"]
    for tab in tabs {
        #expect(!tab.subtitle.isEmpty)
        #expect(!tab.subtitle.hasSuffix("。"))
        for term in forbiddenTerms {
            #expect(!tab.title.contains(term))
            #expect(!tab.subtitle.contains(term))
        }
    }

    #expect(KotoSecurityCeilingPresentation.displayName(for: .contextOnly) == "仅上下文")
    #expect(KotoSecurityCeilingPresentation.displayName(for: .readOnly) == "只读")
    #expect(KotoSecurityCeilingPresentation.displayName(for: .approveRequired) == "需审批")
    #expect(KotoSecurityCeilingPresentation.displayName(for: .autoDispatch) == "自动派发")
}

@Test func harnessSettingsOrdersCanonicalTracksAndFillsMissingFallbacks() {
    let codex = makeCatalogEntry(harnessId: .codex, status: .ready)
    let claude = makeCatalogEntry(harnessId: .claude, status: .notAuthenticated)

    let ordered = KotoHarnessSettingsPresentation.orderedEntries(from: [claude, codex])

    #expect(ordered.map(\.harnessId) == [.antigravity, .codex, .claude, .cursor, .acp])
    #expect(ordered[0].status == .notInstalled)
    #expect(ordered[1].status == .ready)
    #expect(ordered[2].status == .notAuthenticated)
    #expect(ordered[3].status == .notInstalled)
    #expect(ordered[3].enabled == true)
    #expect(ordered[3].capabilities.supportedRuntimeModes == [.auto, .fullAccess])
    #expect(ordered[3].capabilities.canSwitchRuntimeMode == false)
    #expect(ordered[3].capabilities.requiresCliPath == false)
    #expect(ordered[4].status == .notInstalled)
    #expect(ordered[4].enabled == false)
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .antigravity) == "agy acp")
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .codex) == "codex app-server")
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .claude) == "Agent SDK")
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .cursor) == "Grok Build SDK")
    #expect(KotoHarnessSettingsPresentation.transportSubtitle(for: .acp) == "通用 ACP CLI")
    #expect(KotoHarnessSettingsPresentation.defaultCommandHint(for: .cursor, status: .notAuthenticated).isEmpty)
}

@Test func cursorSettingsPresentationProvidesReadOnlyAuthCopyAndRuntimeModeConstraints() {
    let probeUnauth = KotoHarnessProbePresentation.make(
        harnessId: .cursor,
        status: .notAuthenticated,
        installHint: nil,
        isProbing: false
    )
    #expect(probeUnauth.label == "未登录")
    #expect(probeUnauth.showsCommandHelper == false)
    #expect(probeUnauth.recommendedCommand == nil)

    let unauthEntry = KotoHarnessCatalogEntry(
        harnessId: .cursor,
        displayName: "Grok Build",
        enabled: true,
        status: .notAuthenticated,
        models: [],
        capabilities: makeSampleCapabilities()
    )
    #expect(KotoHarnessSettingsPresentation.authStatusText(for: unauthEntry) == "未登录")
    let genericGuidance = KotoHarnessSettingsPresentation.readOnlyAuthGuidance(for: unauthEntry)
    #expect(genericGuidance == "请在对应设备的桌面端完成 Grok Build 登录，或在智能体环境变量中配置 CURSOR_API_KEY")
    let deviceGuidance = KotoHarnessSettingsPresentation.readOnlyAuthGuidance(for: unauthEntry, machineName: "Mac Studio")
    #expect(deviceGuidance?.contains("Mac Studio") == true)
    #expect(deviceGuidance?.contains("CURSOR_API_KEY") == true)

    let apiKeyEntry = KotoHarnessCatalogEntry(
        harnessId: .cursor,
        displayName: "Grok Build",
        enabled: true,
        status: .ready,
        authSource: .apiKey,
        models: [],
        capabilities: makeSampleCapabilities()
    )
    #expect(KotoHarnessSettingsPresentation.authStatusText(for: apiKeyEntry) == "已通过 CURSOR_API_KEY 认证")
    #expect(KotoHarnessSettingsPresentation.readOnlyAuthGuidance(for: apiKeyEntry) == nil)

    let oauthEntry = KotoHarnessCatalogEntry(
        harnessId: .cursor,
        displayName: "Grok Build",
        enabled: true,
        status: .ready,
        authSource: .oauth,
        account: KotoHarnessAccountInfo(email: "dev@example.com"),
        models: [],
        capabilities: makeSampleCapabilities()
    )
    #expect(KotoHarnessSettingsPresentation.authStatusText(for: oauthEntry) == "已登录（dev@example.com）")
    #expect(KotoHarnessSettingsPresentation.readOnlyAuthGuidance(for: oauthEntry) == nil)

    #expect(
        KotoHarnessSettingsPresentation.runtimeModeLockedReason(for: .cursor)
            == "Grok Build 暂不支持中途切换执行权限，请交接或新建会话"
    )
    #expect(
        KotoHarnessSettingsPresentation.ceilingTooLowMessage(for: .cursor)
            == "当前设备或项目权限上限低于「自动执行」，无法使用 Grok Build"
    )
}

@Test func harnessProbePresentationMapsStatusesAndFallbackCommands() {
    let probing = KotoHarnessProbePresentation.make(
        harnessId: .antigravity,
        status: .notInstalled,
        installHint: nil,
        isProbing: true
    )
    #expect(probing.label == "检查中")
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
    #expect(failed.label == "不可用")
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

@Test func onboardingPolicyGatesAutomaticPresentationStepSequenceAndAutoEnable() {
    let readyEnabled = makeCatalogEntry(harnessId: .antigravity, enabled: true, status: .ready)
    let readyDisabled = makeCatalogEntry(harnessId: .codex, enabled: false, status: .ready)
    let notInstalled = makeCatalogEntry(harnessId: .claude, enabled: true, status: .notInstalled)

    // Cold-start first launch presents immediately without waiting for daemon/catalog
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: false,
            hasSkippedThisLaunch: false
        ) == true
    )

    // Already completed (or persisted skip) -> never auto-interrupt future launches even with 0 ready harnesses
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: true,
            hasSkippedThisLaunch: false
        ) == false
    )

    // Skipped this launch -> suppressed until reopened manually
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: false,
            hasSkippedThisLaunch: true
        ) == false
    )

    // Already evaluated at startup -> later state updates MUST NOT hijack screen
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: false,
            hasSkippedThisLaunch: false,
            hasEvaluatedStartup: true,
            isSettingsPresented: false
        ) == false
    )

    // Settings modal open -> never auto-stack Onboarding on top
    #expect(
        KotoOnboardingPolicy.shouldPresentAutomatically(
            hasCompletedOnboarding: false,
            hasSkippedThisLaunch: false,
            hasEvaluatedStartup: false,
            isSettingsPresented: true
        ) == false
    )

    // Step sequence branches cleanly between local workbench (5 steps) and remote-only (2 steps)
    #expect(
        KotoOnboardingPolicy.steps(for: .localWorkbench)
            == [.welcome, .permissions, .keychain, .harnesses, .ready]
    )
    #expect(
        KotoOnboardingPolicy.steps(for: .remoteOnly)
            == [.welcome, .remoteHub]
    )
    #expect(KotoOnboardingPolicy.nextStep(after: .welcome, in: .localWorkbench) == .permissions)
    #expect(KotoOnboardingPolicy.nextStep(after: .welcome, in: .remoteOnly) == .remoteHub)
    #expect(KotoOnboardingPolicy.previousStep(before: .remoteHub, in: .remoteOnly) == .welcome)
    #expect(KotoOnboardingPolicy.nextStep(after: .ready, in: .localWorkbench) == nil)

    // Zero-dead-end completion policy allows entering workbench even with 0 ready harnesses
    #expect(KotoOnboardingPolicy.readyEnabledCount(in: [readyDisabled, notInstalled]) == 0)
    #expect(KotoOnboardingPolicy.readyEnabledCount(in: [readyEnabled, notInstalled]) == 1)
    #expect(KotoOnboardingPolicy.canCompleteOnboarding(entries: [readyDisabled, notInstalled]) == true)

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

@Test func onboardingVisualAssetsAreBundledInKotoDesign() {
    #expect(KotoOnboardingAssets.mascotURL != nil)
    #expect(KotoOnboardingAssets.keychainPromptURL != nil)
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

@Test func hubPairingPresentationQRCodeAndCommandFormatterWorkCrossPlatform() {
    #expect(KotoSettingsTab.allCases.contains(.hub))
    #expect(KotoHubConnectionPresentation.summary(for: .unconfigured).label == "未配对")
    #expect(
        KotoHubConnectionPresentation.summary(
            for: .unauthorized(KotoError(code: .unauthorized, message: "revoked", retryable: false))
        ).label == "凭证已失效"
    )
    #expect(KotoHubConnectionPresentation.machineStatusBadge(for: .online).label == "在线")
    #expect(KotoHubConnectionPresentation.machineStatusBadge(for: .degraded).label == "降级")
    #expect(KotoHubConnectionPresentation.machineStatusBadge(for: .draining).label == "排空中")
    #expect(KotoHubConnectionPresentation.machineStatusBadge(for: .offline).label == "离线")

    let uri = "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=abc123&role=machine"
    let cmd = KotoMachineEnrollCommandFormatter.command(for: uri)
    #expect(cmd == "koto-machine enroll \"\(uri)\"")

    let qr = KotoQRCodeRenderer.renderCGImage(from: uri, scale: 4.0)
    #expect(qr != nil)
    #expect((qr?.width ?? 0) > 64)
    #expect((qr?.height ?? 0) > 64)

    let qrCached = KotoQRCodeRenderer.renderCGImage(from: uri, scale: 4.0)
    #expect(qrCached === qr)

    let qrDifferent = KotoQRCodeRenderer.renderCGImage(from: uri + "&v=2", scale: 4.0)
    #expect(qrDifferent != nil)
    #expect(qrDifferent !== qr)
}

@Test func multiMachineSidebarSearchAndComposerGateHandleRemoteOfflineCleanly() {
    let remoteMachine = KotoMachineState(
        machineId: "machine-vps",
        name: "Tokyo Cloud VPS",
        platform: "linux",
        arch: "amd64",
        status: .offline,
        epochId: "e1",
        machineSeq: 1,
        localCeiling: .readOnly,
        maxRuntimeMode: .approvalRequired,
        mindMaxRuntimeMode: .approvalRequired,
        allowRemoteTerminal: false,
        startedAt: "2026-12-10T09:00:00.000Z"
    )
    let remoteProject = KotoProject(
        projectId: "proj-vps",
        machineId: "machine-vps",
        rootPath: "/srv/api",
        name: "Backend API",
        createdAt: "2026-12-10T09:00:00.000Z",
        updatedAt: "2026-12-10T09:00:00.000Z"
    )
    let remoteSession = KotoCodingSession(
        sessionId: "sess-vps-1",
        projectId: "proj-vps",
        machineId: "machine-vps",
        harnessId: .codex,
        title: "Investigate memory leak",
        cwd: "/srv/api",
        branch: "main",
        status: .idle,
        runtimeMode: .approvalRequired,
        interactionMode: .`default`,
        origin: .user,
        capabilities: makeSampleCapabilities(),
        sessionSeq: 2,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: 0,
        harnessLoaded: false,
        createdAt: "2026-12-10T10:00:00.000Z",
        updatedAt: "2026-12-10T10:00:00.000Z",
        lastActivityAt: "2026-12-10T10:00:00.000Z"
    )

    // Sidebar search matches remote Machine name
    let sections = KotoSessionSidebarGrouper.sections(
        sessions: [remoteSession],
        projectsById: ["proj-vps": remoteProject],
        machinesById: ["machine-vps": remoteMachine],
        searchQuery: "tokyo"
    )
    #expect(sections.count == 1)
    #expect(sections[0].sessions.map(\.sessionId) == ["sess-vps-1"])

    // Remote Machine offline -> composer enters read-only with clear offline notice even if Hub is connected
    let connectedHub = HubConnectionState.connected(
        HubConnectedInfo(
            hubId: "hub-1",
            deviceId: "client-1",
            epochId: "hub-e1",
            protocolVersion: 1,
            peerRole: .hub,
            negotiatedCapabilities: [],
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws"
        )
    )
    let offlineGate = KotoComposerGateState.evaluateForTargetMachine(
        isTargetLocalMachine: false,
        localConnectionState: .disconnected,
        hubConnectionState: connectedHub,
        targetMachineName: "Tokyo Cloud VPS",
        targetMachineStatus: .offline,
        draftText: "hello",
        target: .existingSession(sessionId: "sess-vps-1")
    )
    #expect(offlineGate.isReadOnly == true)
    #expect(offlineGate.canSend == false)
    #expect(offlineGate.offlineNotice?.contains("Tokyo Cloud VPS") == true)
    #expect(offlineGate.offlineNotice?.contains("离线") == true)

    // Remote Machine online -> composer writable even if local Machine loopback is disconnected
    let onlineGate = KotoComposerGateState.evaluateForTargetMachine(
        isTargetLocalMachine: false,
        localConnectionState: .disconnected,
        hubConnectionState: connectedHub,
        targetMachineName: "Tokyo Cloud VPS",
        targetMachineStatus: .online,
        draftText: "hello",
        target: .existingSession(sessionId: "sess-vps-1")
    )
    #expect(onlineGate.isReadOnly == false)
    #expect(onlineGate.canSend == true)
    #expect(onlineGate.offlineNotice == nil)
}
