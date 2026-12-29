import Foundation
import KotoCore
import KotoProtocol
import Testing
@testable import KotoDesign

private func makeConnectedInfo() -> ConnectedMachineInfo {
    ConnectedMachineInfo(
        machineId: "mach-local",
        ownerId: "owner-1",
        epochId: "epoch-1",
        protocolVersion: 1,
        peerRole: .machine,
        negotiatedCapabilities: ["sessions"]
    )
}

private func makeCatalogEntry(
    harnessId: KotoHarnessId,
    displayName: String,
    enabled: Bool = true,
    status: KotoHarnessProbeStatus = .ready,
    defaultModel: String? = nil,
    defaultThinkingLevel: String? = nil,
    models: [KotoHarnessModelInfo] = []
) -> KotoHarnessCatalogEntry {
    KotoHarnessCatalogEntry(
        harnessId: harnessId,
        displayName: displayName,
        enabled: enabled,
        status: status,
        defaultModel: defaultModel,
        defaultThinkingLevel: defaultThinkingLevel,
        models: models,
        capabilities: KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: false,
            listSessions: false,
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
    )
}

private func makeSession(
    harnessId: KotoHarnessId = .codex,
    model: String? = "gpt-5.4",
    thinkingLevel: String? = "high",
    availableThinkingLevels: [KotoHarnessThinkingOption]? = nil
) -> KotoCodingSession {
    KotoCodingSession(
        sessionId: "sess-1",
        projectId: "proj-1",
        machineId: "mach-local",
        harnessId: harnessId,
        title: "Test Session",
        cwd: "/Users/dev/Koto",
        status: .idle,
        runtimeMode: .approvalRequired,
        interactionMode: .`default`,
        model: model,
        thinkingLevel: thinkingLevel,
        availableThinkingLevels: availableThinkingLevels,
        origin: .user,
        capabilities: KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: false,
            listSessions: false,
            cancelTurn: true,
            steerTurn: true,
            requestPermission: true,
            thinkingStream: true,
            planStream: true,
            diffStream: true,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false
        ),
        sessionSeq: 1,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: 0,
        harnessLoaded: true,
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T10:00:00Z",
        lastActivityAt: "2026-12-11T10:00:00Z"
    )
}

@Test func newSessionDraftKeyIsSharedAcrossProjectSwitches() {
    let keyA = KotoComposerTarget.newSession(projectId: "proj-a").draftKey
    let keyB = KotoComposerTarget.newSession(projectId: "proj-b").draftKey
    let keyNil = KotoComposerTarget.newSession(projectId: nil).draftKey

    #expect(keyA == "__new_session__")
    #expect(keyA == keyB)
    #expect(keyA == keyNil)
    #expect(KotoComposerTarget.existingSession(sessionId: "sess-42").draftKey == "sess-42")
}

@Test func composerGateBlocksSendWhenDraftWorktreeStateIsInvalid() {
    let connected = ConnectionRouterState.connected(makeConnectedInfo())

    let invalidWorktree = KotoComposerGateState.evaluate(
        connectionState: connected,
        draftText: "Refactor composer",
        target: .newSession(projectId: "proj-1"),
        isDraftWorkspaceValid: false,
        draftWorkspaceError: "请选择要复用的受管 Worktree"
    )
    #expect(invalidWorktree.canSend == false)
    #expect(invalidWorktree.draftWorkspaceError == "请选择要复用的受管 Worktree")

    let validAutoBranchWorktree = KotoComposerGateState.evaluate(
        connectionState: connected,
        draftText: "Refactor composer",
        target: .newSession(projectId: "proj-1"),
        isDraftWorkspaceValid: true,
        draftWorkspaceError: nil
    )
    #expect(validAutoBranchWorktree.canSend == true)
    #expect(validAutoBranchWorktree.draftWorkspaceError == nil)
}

@Test func composerKeyboardPolicyRespectsEnterShiftEnterCmdEnterAndIME() {
    // Plain Enter -> send
    #expect(
        KotoComposerKeyboardPolicy.action(
            isReturnKey: true,
            hasShift: false,
            hasCommand: false,
            hasControl: false,
            hasOption: false,
            hasMarkedText: false
        ) == .send
    )

    // Shift+Enter -> newline
    #expect(
        KotoComposerKeyboardPolicy.action(
            isReturnKey: true,
            hasShift: true,
            hasCommand: false,
            hasControl: false,
            hasOption: false,
            hasMarkedText: false
        ) == .insertNewline
    )

    // Cmd+Enter -> send (compatibility)
    #expect(
        KotoComposerKeyboardPolicy.action(
            isReturnKey: true,
            hasShift: false,
            hasCommand: true,
            hasControl: false,
            hasOption: false,
            hasMarkedText: false
        ) == .send
    )

    // IME composition active (hasMarkedText == true) -> NEVER send on Enter or Cmd+Enter
    #expect(
        KotoComposerKeyboardPolicy.action(
            isReturnKey: true,
            hasShift: false,
            hasCommand: false,
            hasControl: false,
            hasOption: false,
            hasMarkedText: true
        ) == .ignore
    )
    #expect(
        KotoComposerKeyboardPolicy.action(
            isReturnKey: true,
            hasShift: false,
            hasCommand: true,
            hasControl: false,
            hasOption: false,
            hasMarkedText: true
        ) == .ignore
    )
}

@Test func modelPickerAllowsCrossHarnessInNewSessionAndDimsUnreadyItems() {
    let thinkingOptions = [
        KotoHarnessThinkingOption(value: "low", label: "Low"),
        KotoHarnessThinkingOption(value: "high", label: "High"),
    ]
    let catalog = [
        makeCatalogEntry(
            harnessId: .antigravity,
            displayName: "Antigravity",
            enabled: true,
            status: .ready,
            defaultModel: "gemini-3-pro",
            models: [
                KotoHarnessModelInfo(
                    id: "gemini-3-pro",
                    name: "Gemini 3 Pro",
                    isDefault: true,
                    supportedThinkingLevels: thinkingOptions,
                    defaultThinkingLevel: "high"
                ),
                KotoHarnessModelInfo(
                    id: "gemini-3-flash",
                    name: "Gemini 3 Flash",
                    supportedThinkingLevels: []
                ),
            ]
        ),
        makeCatalogEntry(
            harnessId: .codex,
            displayName: "Codex",
            enabled: true,
            status: .notAuthenticated,
            models: []
        ),
        makeCatalogEntry(
            harnessId: .claude,
            displayName: "Claude",
            enabled: false,
            status: .ready,
            models: []
        ),
        makeCatalogEntry(
            harnessId: .acp,
            displayName: "Custom ACP",
            enabled: true,
            status: .notInstalled,
            models: []
        ),
    ]

    let withThinking = KotoComposerModelPickerPresentation.buildForNewSession(
        catalogEntries: catalog,
        selectedHarnessId: .antigravity,
        selectedModelId: "gemini-3-pro",
        selectedThinkingLevel: "high"
    )
    #expect(withThinking.isHarnessLocked == false)
    #expect(withThinking.showsThinkingPicker == true)
    #expect(withThinking.compactTriggerTitle == "Gemini 3 Pro · High")

    let antigravityGroup = withThinking.groups.first(where: { $0.harnessId == KotoHarnessId.antigravity })
    let codexGroup = withThinking.groups.first(where: { $0.harnessId == KotoHarnessId.codex })
    let claudeGroup = withThinking.groups.first(where: { $0.harnessId == KotoHarnessId.claude })
    let acpGroup = withThinking.groups.first(where: { $0.harnessId == KotoHarnessId.acp })
    #expect(antigravityGroup?.isSelectable == true)
    #expect(antigravityGroup?.disabledReason == nil)
    #expect(codexGroup?.isSelectable == false)
    #expect(codexGroup?.disabledReason == "未登录")
    // Disabled and undetected/not-installed harnesses are hidden from the model picker
    #expect(claudeGroup == nil)
    #expect(acpGroup == nil)

    // Model without thinking levels hides thinking selector
    let withoutThinking = KotoComposerModelPickerPresentation.buildForNewSession(
        catalogEntries: catalog,
        selectedHarnessId: .antigravity,
        selectedModelId: "gemini-3-flash",
        selectedThinkingLevel: "high"
    )
    #expect(withoutThinking.showsThinkingPicker == false)
    #expect(withoutThinking.activeThinkingLevel == nil)
    #expect(withoutThinking.compactTriggerTitle == "Gemini 3 Flash")
}

@Test func modelPickerLocksHarnessInExistingSessionAndUsesSessionThinkingLevels() {
    let catalog = [
        makeCatalogEntry(
            harnessId: .antigravity,
            displayName: "Antigravity",
            enabled: true,
            status: .ready,
            models: [KotoHarnessModelInfo(id: "gemini-3-pro", name: "Gemini 3 Pro", supportedThinkingLevels: [])]
        ),
        makeCatalogEntry(
            harnessId: .codex,
            displayName: "Codex",
            enabled: true,
            status: .ready,
            models: [
                KotoHarnessModelInfo(
                    id: "gpt-5.4",
                    name: "GPT-5.4",
                    supportedThinkingLevels: [
                        KotoHarnessThinkingOption(value: "medium", label: "Medium"),
                        KotoHarnessThinkingOption(value: "high", label: "High"),
                    ],
                    defaultThinkingLevel: "medium"
                ),
            ]
        ),
    ]

    let session = makeSession(
        harnessId: .codex,
        model: "gpt-5.4",
        thinkingLevel: "high",
        availableThinkingLevels: [
            KotoHarnessThinkingOption(value: "low", label: "Low"),
            KotoHarnessThinkingOption(value: "high", label: "High"),
            KotoHarnessThinkingOption(value: "xhigh", label: "Extra High"),
        ]
    )

    let picker = KotoComposerModelPickerPresentation.buildForExistingSession(
        session: session,
        catalogEntries: catalog
    )
    #expect(picker.isHarnessLocked == true)
    #expect(picker.groups.count == 1)
    #expect(picker.groups[0].harnessId == .codex)
    #expect(picker.showsThinkingPicker == true)
    #expect(picker.availableThinkingLevels.map(\.value) == ["low", "high", "xhigh"])
    #expect(picker.compactTriggerTitle == "GPT-5.4 · High")
}

@Test func modelPickerSupportsCursorAsFirstClassHarnessWhileKeepingAcpHidden() {
    let catalog = [
        makeCatalogEntry(
            harnessId: .cursor,
            displayName: "Grok Build",
            enabled: true,
            status: .ready,
            defaultModel: "grok-build-auto",
            defaultThinkingLevel: "high",
            models: [
                KotoHarnessModelInfo(
                    id: "grok-build-auto",
                    name: "Grok Build Auto",
                    isDefault: true,
                    supportedThinkingLevels: [
                        KotoHarnessThinkingOption(value: "medium", label: "中"),
                        KotoHarnessThinkingOption(value: "high", label: "高"),
                    ],
                    defaultThinkingLevel: "high"
                ),
            ]
        ),
        makeCatalogEntry(
            harnessId: .acp,
            displayName: "ACP",
            enabled: false,
            status: .ready,
            models: []
        ),
    ]

    let picker = KotoComposerModelPickerPresentation.buildForNewSession(
        catalogEntries: catalog,
        selectedHarnessId: .cursor,
        selectedModelId: nil,
        selectedThinkingLevel: nil
    )
    #expect(picker.activeHarnessId == .cursor)
    #expect(picker.activeModelId == "grok-build-auto")
    #expect(picker.activeThinkingLevel == "high")
    #expect(picker.groups.map(\.harnessId) == [.cursor])
    #expect(picker.groups[0].isSelectable == true)
    #expect(picker.groups[0].displayName == "Grok Build")
    #expect(KotoComposerModelPickerPresentation.preferredReadyHarnessId(in: catalog) == .cursor)
}

@Test func sessionModelMenuKeepsSessionScopeAndNavigatesFromActiveModel() {
    let agents = [
        makeCatalogEntry(harnessId: .codex, displayName: "Codex", models: [
            .init(id: "gpt-5.4", name: "GPT", supportedThinkingLevels: [
                .init(value: "low", label: "Low"), .init(value: "high", label: "High")
            ], supportsFastMode: true)
        ]),
        makeCatalogEntry(harnessId: .claude, displayName: "Claude", models: [
            .init(id: "opus", name: "Opus", supportedThinkingLevels: [])
        ])
    ]
    let existing = KotoComposerModelPickerPresentation.buildForExistingSession(session: makeSession(), catalogEntries: agents)
    var menu = KotoSessionModelMenu(picker: existing, fast: false)
    #expect(menu.highlighted?.title == "GPT")
    #expect(!menu.rows.contains { $0.title == "Opus" })
    menu.move(-1)
    #expect(menu.highlighted?.title == "思考深度")
    menu.enter()
    #expect(menu.highlighted?.title == "高")
    menu.move(-1)
    #expect(menu.highlighted?.action == .thinking("low"))
    #expect(menu.back() == true)
    menu.move(-1)
    menu.enter()
    menu.move(1)
    #expect(menu.highlighted?.action == .fast(true))
    #expect(menu.back() == true)
    #expect(menu.back() == false)
    let fresh = KotoComposerModelPickerPresentation.buildForNewSession(
        catalogEntries: agents, selectedHarnessId: .codex, selectedModelId: "gpt-5.4", selectedThinkingLevel: nil)
    var search = KotoSessionModelMenu(picker: fresh, fast: true)
    search.query = "OPU"
    #expect(search.highlighted?.action == .model(.claude, "opus", fast: false))
}
