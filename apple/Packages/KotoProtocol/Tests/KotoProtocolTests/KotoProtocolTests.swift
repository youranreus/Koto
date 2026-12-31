import Foundation
import Testing
@testable import KotoProtocol

private struct GoldenVectorsFile: Decodable {
    struct FrameVector: Decodable {
        let name: String
        let frame: KotoJSONValue
    }

    struct ErrorVector: Decodable {
        let name: String
        let error: KotoJSONValue
    }

    struct UnknownEnumVector: Decodable {
        let name: String
        let expectedUnknownRole: String?
        let expectedUnknownErrorCode: String?
        let frame: KotoJSONValue
    }

    struct MachineDirectorySnapshotVector: Decodable {
        let name: String
        let snapshot: KotoJSONValue
    }

    struct FileChunkVector: Decodable {
        let params: KotoJSONValue
        let result: KotoJSONValue
    }

    struct ResyncPayloadVector: Decodable {
        let name: String
        let payload: KotoJSONValue
    }

    struct SessionSnapshotVector: Decodable {
        let name: String
        let snapshot: KotoJSONValue
    }

    struct SessionRichEventsVectors: Decodable {
        let planUpdated: KotoJSONValue
        let telemetryUpdated: KotoJSONValue
        let diffUpdated: KotoJSONValue
        let steeredUserMessage: KotoJSONValue
    }

    struct DispatchVectors: Decodable {
        let proposal: KotoJSONValue
        let handoffProposal: KotoJSONValue
        let interruptProposal: KotoJSONValue
        let respondParams: KotoJSONValue
        let respondResult: KotoJSONValue
        let machinePolicyUpdateParams: KotoJSONValue
        let projectPolicyUpdateResult: KotoJSONValue
        let mindCodingSession: KotoJSONValue
    }

    struct PanicVectors: Decodable {
        let triggerParams: KotoJSONValue
        let triggerResult: KotoJSONValue
        let statusResult: KotoJSONValue
        let clearResult: KotoJSONValue
        let triggeredPayload: KotoJSONValue
        let clearedPayload: KotoJSONValue
    }

    struct HarnessAuthVectors: Decodable {
        let cursorCatalogEntry: KotoJSONValue
        let authStartParams: KotoJSONValue
        let authStartResult: KotoJSONValue
        let authPollParams: KotoJSONValue
        let authPollResult: KotoJSONValue
        let authCancelParams: KotoJSONValue
        let authCancelResult: KotoJSONValue
        let authLogoutParams: KotoJSONValue
        let authLogoutResult: KotoJSONValue
    }

    let frames: [FrameVector]
    let errors: [ErrorVector]
    let unknownEnumVectors: [UnknownEnumVector]
    let machineDirectorySnapshots: [MachineDirectorySnapshotVector]
    let fileChunks: [FileChunkVector]
    let resyncPayloads: [ResyncPayloadVector]
    let sessionSnapshots: [SessionSnapshotVector]
    let sessionRichEvents: SessionRichEventsVectors
    let dispatchVectors: DispatchVectors
    let panicVectors: PanicVectors
    let harnessAuthVectors: HarnessAuthVectors
}

private func findFixtureURL(startingAt filePath: String) throws -> URL {
    var dir = URL(fileURLWithPath: filePath).deletingLastPathComponent()
    let fileManager = FileManager.default
    while dir.path != "/" {
        let candidate = dir
            .appendingPathComponent("packages")
            .appendingPathComponent("protocol")
            .appendingPathComponent("fixtures")
            .appendingPathComponent("golden-vectors.json")
        if fileManager.fileExists(atPath: candidate.path) {
            return candidate
        }
        dir = dir.deletingLastPathComponent()
    }
    throw CocoaError(.fileNoSuchFile)
}

private func loadGoldenVectors() throws -> GoldenVectorsFile {
    let fixtureURL = try findFixtureURL(startingAt: #filePath)
    let data = try Data(contentsOf: fixtureURL)
    return try JSONDecoder().decode(GoldenVectorsFile.self, from: data)
}

private func reencodeAsJSONValue<T: Encodable>(_ value: T) throws -> KotoJSONValue {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let encoded = try encoder.encode(value)
    return try JSONDecoder().decode(KotoJSONValue.self, from: encoded)
}

@Test func helloFrameRoundTripsAndPreservesUnknownRole() throws {
    let original = KotoHelloFrame(
        role: .client,
        capabilities: ["stream-mux"]
    )
    let encoded = try JSONEncoder().encode(original)
    let decoded = try JSONDecoder().decode(KotoHelloFrame.self, from: encoded)
    #expect(decoded == original)
    #expect(KotoProtocolMetadata.protocolVersion == 1)

    let futurePayload = Data("""
    {"type":"hello","protocolVersion":1,"role":"future-role","capabilities":[]}
    """.utf8)
    let decodedFuture = try JSONDecoder().decode(KotoHelloFrame.self, from: futurePayload)
    #expect(decodedFuture.role == .unknown("future-role"))
}

@Test func goldenVectorFramesRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    var seenKinds = Set<String>()

    for entry in vectors.frames {
        let rawData = try encoder.encode(entry.frame)
        let decoded = try decoder.decode(KotoWireFrame.self, from: rawData)
        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(roundTripped == entry.frame, "Frame golden vector \(entry.name) drifted on round-trip")

        switch decoded {
        case .hello:
            seenKinds.insert("hello")
        case .helloAck:
            seenKinds.insert("hello_ack")
        case .req:
            seenKinds.insert("req")
        case .res:
            seenKinds.insert("res")
        case .sub:
            seenKinds.insert("sub")
        case .unsub:
            seenKinds.insert("unsub")
        case .event:
            seenKinds.insert("event")
        case .ephemeral:
            seenKinds.insert("ephemeral")
        }
    }

    #expect(seenKinds == ["hello", "hello_ack", "req", "res", "sub", "unsub", "event", "ephemeral"])
}

@Test func goldenVectorErrorsRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    for entry in vectors.errors {
        let rawData = try encoder.encode(entry.error)
        let decoded = try decoder.decode(KotoError.self, from: rawData)
        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(roundTripped == entry.error, "Error golden vector \(entry.name) drifted on round-trip")
    }
}

@Test func goldenVectorUnknownEnumsFallbackAndRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    for entry in vectors.unknownEnumVectors {
        let rawData = try encoder.encode(entry.frame)
        let decoded = try decoder.decode(KotoWireFrame.self, from: rawData)

        switch decoded {
        case .hello(let frame):
            if let expectedRole = entry.expectedUnknownRole {
                #expect(frame.role == .unknown(expectedRole))
            }
        case .helloAck(let frame):
            if let expectedRole = entry.expectedUnknownRole {
                #expect(frame.role == .unknown(expectedRole))
            }
            if let expectedCode = entry.expectedUnknownErrorCode {
                #expect(frame.error?.code == .unknown(expectedCode))
            }
        case .res(let frame):
            if let expectedCode = entry.expectedUnknownErrorCode {
                #expect(frame.error?.code == .unknown(expectedCode))
            }
        default:
            Issue.record("Unexpected frame variant for unknown enum vector \(entry.name)")
        }

        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(
            roundTripped == entry.frame,
            "Unknown enum golden vector \(entry.name) failed lossless round-trip"
        )
    }

    // Also verify KotoEnrollRole open enum fallback
    let unknownEnrollData = Data("\"future-enroll-role\"".utf8)
    let decodedEnroll = try decoder.decode(KotoEnrollRole.self, from: unknownEnrollData)
    #expect(decodedEnroll == .unknown("future-enroll-role"))
    let reencodedEnroll = try encoder.encode(decodedEnroll)
    #expect(reencodedEnroll == unknownEnrollData)
}

@Test func fileChunkGoldenVectorsRoundTripWithoutChangingPageRequests() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()
    #expect(!vectors.fileChunks.isEmpty)
    for entry in vectors.fileChunks {
        let params = try decoder.decode(KotoProjectFileChunkParams.self, from: encoder.encode(entry.params))
        let result = try decoder.decode(KotoProjectFileChunkResult.self, from: encoder.encode(entry.result))
        #expect(try reencodeAsJSONValue(params) == entry.params)
        #expect(try reencodeAsJSONValue(result) == entry.result)
    }
    let json = Data(#"{"projectId":"repo","sessionId":"one","path":"main.swift","startLine":401}"#.utf8)
    let page = try decoder.decode(KotoProjectFileReadParams.self, from: json)
    #expect(try reencodeAsJSONValue(page) == decoder.decode(KotoJSONValue.self, from: json))
}

@Test func goldenVectorMachineSnapshotsAndResyncPayloadsRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    #expect(!vectors.machineDirectorySnapshots.isEmpty)
    for entry in vectors.machineDirectorySnapshots {
        let rawData = try encoder.encode(entry.snapshot)
        let decoded = try decoder.decode(KotoMachineDirectorySnapshot.self, from: rawData)
        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(roundTripped == entry.snapshot, "Snapshot vector \(entry.name) drifted on round-trip")
    }

    #expect(!vectors.resyncPayloads.isEmpty)
    for entry in vectors.resyncPayloads {
        let rawData = try encoder.encode(entry.payload)
        let decoded = try decoder.decode(KotoResyncRequiredPayload.self, from: rawData)
        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(roundTripped == entry.payload, "Resync vector \(entry.name) drifted on round-trip")
    }

    // Verify open enum fallbacks for machine/sync enums
    let unknownStatus = try decoder.decode(KotoMachineStatus.self, from: Data("\"hibernating\"".utf8))
    #expect(unknownStatus == .unknown("hibernating"))

    let unknownCeiling = try decoder.decode(KotoAuthorizationLevel.self, from: Data("\"future-tier\"".utf8))
    #expect(unknownCeiling == .unknown("future-tier"))

    let unknownMode = try decoder.decode(KotoRuntimeMode.self, from: Data("\"sandbox-v2\"".utf8))
    #expect(unknownMode == .unknown("sandbox-v2"))

    let unknownReason = try decoder.decode(KotoResyncReason.self, from: Data("\"manual_reset\"".utf8))
    #expect(unknownReason == .unknown("manual_reset"))

    let unknownEvent = try decoder.decode(KotoMachineEventType.self, from: Data("\"project.archived\"".utf8))
    #expect(unknownEvent == .unknown("project.archived"))
}

@Test func goldenVectorSessionSnapshotsAndOpenEnumsRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    #expect(!vectors.sessionSnapshots.isEmpty)
    for entry in vectors.sessionSnapshots {
        let rawData = try encoder.encode(entry.snapshot)
        let decoded = try decoder.decode(KotoSessionSnapshot.self, from: rawData)
        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(roundTripped == entry.snapshot, "SessionSnapshot vector \(entry.name) drifted on round-trip")
        #expect(decoded.session.harnessId == .antigravity)
        #expect(decoded.draftSnapshot?.chunkIndex == 7)
        #expect(decoded.pendingRuntimeRequests.count == 1)
        #expect(decoded.pendingRuntimeRequests.first?.kind == .permission)
        #expect(decoded.pendingRuntimeRequests.first?.options[1].decision == .acceptAlways)
    }

    // Verify open enum fallbacks for Coding Session & Runtime Request enums
    #expect(try decoder.decode(KotoHarnessId.self, from: Data("\"future-harness\"".utf8)) == .unknown("future-harness"))
    #expect(try decoder.decode(KotoInteractionMode.self, from: Data("\"pair\"".utf8)) == .unknown("pair"))
    #expect(try decoder.decode(KotoCodingSessionStatus.self, from: Data("\"paused\"".utf8)) == .unknown("paused"))
    #expect(try decoder.decode(KotoTurnStatus.self, from: Data("\"retrying\"".utf8)) == .unknown("retrying"))
    #expect(try decoder.decode(KotoToolCallStatus.self, from: Data("\"skipped\"".utf8)) == .unknown("skipped"))
    #expect(try decoder.decode(KotoSessionEventType.self, from: Data("\"session.future\"".utf8)) == .unknown("session.future"))
    #expect(try decoder.decode(KotoSessionEphemeralEventType.self, from: Data("\"turn.future_delta\"".utf8)) == .unknown("turn.future_delta"))
    #expect(try decoder.decode(KotoRuntimeRequestKind.self, from: Data("\"custom_prompt\"".utf8)) == .unknown("custom_prompt"))
    #expect(try decoder.decode(KotoRuntimeRequestStatus.self, from: Data("\"expired\"".utf8)) == .unknown("expired"))
    #expect(try decoder.decode(KotoRuntimeRequestDecision.self, from: Data("\"acceptForProject\"".utf8)) == .unknown("acceptForProject"))
    #expect(try decoder.decode(KotoPlanStepStatus.self, from: Data("\"blocked\"".utf8)) == .unknown("blocked"))
    #expect(try decoder.decode(KotoDiffFileStatus.self, from: Data("\"copied\"".utf8)) == .unknown("copied"))
}

@Test func goldenVectorRichSessionEventsRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let planData = try encoder.encode(vectors.sessionRichEvents.planUpdated)
    let plan = try decoder.decode(KotoSessionPlanUpdatedPayload.self, from: planData)
    #expect(try reencodeAsJSONValue(plan) == vectors.sessionRichEvents.planUpdated)
    #expect(plan.steps.count == 3)
    #expect(plan.steps[1].status == .inProgress)

    let telemetryData = try encoder.encode(vectors.sessionRichEvents.telemetryUpdated)
    let telemetry = try decoder.decode(KotoSessionTelemetryUpdatedPayload.self, from: telemetryData)
    #expect(try reencodeAsJSONValue(telemetry) == vectors.sessionRichEvents.telemetryUpdated)
    #expect(telemetry.tokenUsage?.totalTokens == 12450)
    #expect(telemetry.quota?.primary?.usedPercent == 24.5)

    let diffData = try encoder.encode(vectors.sessionRichEvents.diffUpdated)
    let diff = try decoder.decode(KotoSessionDiffUpdatedPayload.self, from: diffData)
    #expect(try reencodeAsJSONValue(diff) == vectors.sessionRichEvents.diffUpdated)
    #expect(diff.files.count == 2)
    #expect(diff.totalAdditions == 194)
    #expect(diff.totalDeletions == 2)

    let steeredData = try encoder.encode(vectors.sessionRichEvents.steeredUserMessage)
    let steered = try decoder.decode(KotoSessionUserMessagePayload.self, from: steeredData)
    #expect(try reencodeAsJSONValue(steered) == vectors.sessionRichEvents.steeredUserMessage)
    #expect(steered.steered == true)
}

@Test func handoffSchemasRoundTripAndPreserveOpenEnums() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let brief = KotoHandoffBrief(
        sourceSessionId: "sess-src-1",
        sourceHarnessId: .antigravity,
        sourceTitle: "Antigravity Session",
        sourceProjectId: "proj-1",
        sourceCwd: "/tmp/repo",
        sourceBranch: "feat/handoff",
        sourceWorktreeId: nil,
        workspace: KotoHandoffWorkspaceSummary(
            cwd: "/tmp/repo",
            branch: "feat/handoff",
            isGitRepository: true,
            isDirty: true,
            changedFilesCount: 2,
            dirtySummary: " M src/main.ts",
            unpushedCommitCount: 1,
            diffFiles: nil
        ),
        recentTranscript: [
            KotoHandoffTranscriptEntry(
                role: .user,
                text: "Implement feature",
                turnId: "turn-1",
                timestamp: "2026-12-10T10:00:00.000Z"
            )
        ],
        note: "Finish tests",
        renderedPrompt: "# Handoff Brief",
        generatedAt: "2026-12-10T10:05:00.000Z"
    )

    let payload = KotoSessionHandoffReceivedPayload(sessionId: "sess-dst-1", brief: brief)
    let data = try encoder.encode(payload)
    let decoded = try decoder.decode(KotoSessionHandoffReceivedPayload.self, from: data)
    #expect(decoded == payload)
    #expect(decoded.brief.sourceHarnessId == .antigravity)

    let params = KotoSessionHandoffParams(
        sourceSessionId: "sess-src-1",
        targetHarnessId: .codex,
        note: "Finish tests"
    )
    let paramsDecoded = try decoder.decode(KotoSessionHandoffParams.self, from: try encoder.encode(params))
    #expect(paramsDecoded == params)

    #expect(try decoder.decode(KotoHandoffTranscriptRole.self, from: Data("\"system\"".utf8)) == .unknown("system"))
    #expect(try decoder.decode(KotoSessionEventType.self, from: Data("\"session.handoff.received\"".utf8)) == .sessionHandoffReceived)
}

@Test func diffAndGitSchemasRoundTripAndPreserveOpenEnums() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let file = KotoGitDiffFileSummary(
        path: "src/app.ts",
        status: .modified,
        staged: true,
        unstaged: false,
        untracked: false,
        additions: 3,
        deletions: 1,
        diffHash: String(repeating: "a", count: 64)
    )
    let summary = KotoSessionDiffSummaryResult(
        sessionId: "sess-1",
        cwd: "/tmp/repo",
        branch: "main",
        isGitRepository: true,
        diffHash: String(repeating: "b", count: 64),
        files: [file],
        totalAdditions: 3,
        totalDeletions: 1,
        stagedCount: 1,
        unstagedCount: 0,
        generatedAt: "2026-12-10T10:00:00.000Z"
    )
    let actionRes = KotoSessionGitFileActionResult(
        sessionId: "sess-1",
        path: "src/app.ts",
        action: .stage,
        summary: summary,
        epochId: "epoch-1",
        sessionSeq: 9
    )

    let decodedAction = try decoder.decode(KotoSessionGitFileActionResult.self, from: try encoder.encode(actionRes))
    #expect(decodedAction == actionRes)

    let patchRes = KotoSessionDiffPatchResult(
        sessionId: "sess-1",
        diffHash: String(repeating: "a", count: 64),
        path: "src/app.ts",
        scope: .all,
        patch: "diff --git a/src/app.ts b/src/app.ts\n",
        isBinary: false,
        truncated: false,
        byteLength: 35,
        generatedAt: "2026-12-10T10:00:00.000Z"
    )
    let decodedPatch = try decoder.decode(KotoSessionDiffPatchResult.self, from: try encoder.encode(patchRes))
    #expect(decodedPatch == patchRes)

    #expect(try decoder.decode(KotoGitFileScope.self, from: Data("\"worktree\"".utf8)) == .unknown("worktree"))
    #expect(try decoder.decode(KotoGitFileAction.self, from: Data("\"stash\"".utf8)) == .unknown("stash"))
    #expect(try decoder.decode(KotoDiffViewMode.self, from: Data("\"inline\"".utf8)) == .unknown("inline"))
}

@Test func ptySchemasRoundTripAndPreserveOpenEnums() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let spawnParams = KotoPtySpawnParams(
        sessionId: "sess-1",
        projectId: "proj-1",
        cwd: "/tmp/repo",
        cols: 120,
        rows: 36,
        shell: "/bin/zsh",
        term: "xterm-256color"
    )
    #expect(try decoder.decode(KotoPtySpawnParams.self, from: try encoder.encode(spawnParams)) == spawnParams)

    let spawnResult = KotoPtySpawnResult(
        ptyId: "pty_1",
        channel: "pty:pty_1",
        sessionId: "sess-1",
        projectId: "proj-1",
        cwd: "/tmp/repo",
        shell: "/bin/zsh",
        cols: 120,
        rows: 36,
        pid: 4242,
        startedAt: "2026-12-10T18:00:00.000Z"
    )
    #expect(try decoder.decode(KotoPtySpawnResult.self, from: try encoder.encode(spawnResult)) == spawnResult)

    let exited = KotoPtyExitedPayload(
        ptyId: "pty_1",
        sessionId: "sess-1",
        exitCode: 0,
        signal: nil,
        reason: .exited,
        exitedAt: "2026-12-10T18:01:00.000Z"
    )
    #expect(try decoder.decode(KotoPtyExitedPayload.self, from: try encoder.encode(exited)) == exited)

    #expect(try decoder.decode(KotoPtyCloseReason.self, from: Data("\"timeout\"".utf8)) == .unknown("timeout"))
    #expect(try decoder.decode(KotoPtyEventType.self, from: Data("\"pty.bell\"".utf8)) == .unknown("pty.bell"))
}

@Test func attachmentSchemasRoundTripAndPreserveOpenEnums() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let metadata = KotoAttachmentMetadata(
        attachmentId: "att-123",
        filename: "pasted-text.txt",
        mimeType: "text/plain",
        kind: .text,
        source: .pasteText,
        sizeBytes: 40_000,
        sha256: String(repeating: "f", count: 64),
        status: .expired,
        textPreview: "First line of pasted log",
        createdAt: "2026-12-01T10:00:00.000Z",
        expiresAt: "2026-12-08T10:00:00.000Z",
        expiredAt: "2026-12-08T10:05:00.000Z"
    )

    let uploadResp = KotoAttachmentUploadResponse(attachment: metadata)
    #expect(try decoder.decode(KotoAttachmentUploadResponse.self, from: try encoder.encode(uploadResp)) == uploadResp)

    let promptParams = KotoSessionPromptParams(
        sessionId: "sess-1",
        prompt: "",
        attachmentIds: ["att-123"]
    )
    #expect(try decoder.decode(KotoSessionPromptParams.self, from: try encoder.encode(promptParams)) == promptParams)

    let userPayload = KotoSessionUserMessagePayload(
        sessionId: "sess-1",
        turnId: "turn-1",
        text: "See attached",
        attachments: [metadata]
    )
    #expect(try decoder.decode(KotoSessionUserMessagePayload.self, from: try encoder.encode(userPayload)) == userPayload)

    #expect(try decoder.decode(KotoAttachmentKind.self, from: Data("\"audio\"".utf8)) == .unknown("audio"))
    #expect(try decoder.decode(KotoAttachmentStatus.self, from: Data("\"archived\"".utf8)) == .unknown("archived"))
    #expect(try decoder.decode(KotoAttachmentSource.self, from: Data("\"drag_drop\"".utf8)) == .unknown("drag_drop"))
}

@Test func sessionLifecycleSchemasRoundTripAndSupportSettledAndArchived() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    #expect(try decoder.decode(KotoCodingSessionStatus.self, from: Data("\"settled\"".utf8)) == .settled)
    #expect(try decoder.decode(KotoCodingSessionStatus.self, from: Data("\"archived\"".utf8)) == .archived)
    #expect(try decoder.decode(KotoMachineEventType.self, from: Data("\"session.deleted\"".utf8)) == .sessionDeleted)

    let settleParams = KotoSessionSettleParams(sessionId: "sess-1")
    #expect(try decoder.decode(KotoSessionSettleParams.self, from: try encoder.encode(settleParams)) == settleParams)

    let reopenParams = KotoSessionReopenParams(sessionId: "sess-1")
    #expect(try decoder.decode(KotoSessionReopenParams.self, from: try encoder.encode(reopenParams)) == reopenParams)

    let renameParams = KotoSessionRenameParams(sessionId: "sess-1", title: "Renamed session")
    #expect(try decoder.decode(KotoSessionRenameParams.self, from: try encoder.encode(renameParams)) == renameParams)

    let deleteParams = KotoSessionDeleteParams(sessionId: "sess-1", removeWorktree: true, forceRemoveWorktree: false)
    #expect(try decoder.decode(KotoSessionDeleteParams.self, from: try encoder.encode(deleteParams)) == deleteParams)

    let deleteResult = KotoSessionDeleteResult(
        sessionId: "sess-1",
        deleted: true,
        worktreeRemoved: true,
        removedWorktreeId: "wt-1",
        epochId: "epoch-1",
        machineSeq: 42
    )
    #expect(try decoder.decode(KotoSessionDeleteResult.self, from: try encoder.encode(deleteResult)) == deleteResult)

    let deletedPayload = KotoSessionDeletedPayload(
        sessionId: "sess-1",
        projectId: "proj-1",
        machineId: "mach-1",
        worktreeId: "wt-1",
        removedWorktree: true
    )
    #expect(try decoder.decode(KotoSessionDeletedPayload.self, from: try encoder.encode(deletedPayload)) == deletedPayload)
}

@Test func harnessCatalogAndSessionModelThinkingSchemasRoundTrip() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    #expect(try decoder.decode(KotoHarnessProbeStatus.self, from: Data("\"ready\"".utf8)) == .ready)
    #expect(try decoder.decode(KotoHarnessProbeStatus.self, from: Data("\"not_authenticated\"".utf8)) == .notAuthenticated)
    #expect(try decoder.decode(KotoHarnessProbeStatus.self, from: Data("\"warming_up\"".utf8)) == .unknown("warming_up"))
    #expect(try decoder.decode(KotoMachineEventType.self, from: Data("\"harness.catalog.updated\"".utf8)) == .harnessCatalogUpdated)

    let model = KotoHarnessModelInfo(
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        description: "Primary model",
        isDefault: true,
        supportedThinkingLevels: [
            KotoHarnessThinkingOption(value: "low", label: "Low"),
            KotoHarnessThinkingOption(value: "high", label: "High"),
        ],
        defaultThinkingLevel: "high",
        supportsAdaptiveThinking: true
    )
    let entry = KotoHarnessCatalogEntry(
        harnessId: .antigravity,
        displayName: "Antigravity",
        enabled: true,
        status: .ready,
        resolvedCliPath: "/usr/local/bin/agy",
        version: "1.5.28",
        defaultModel: "gemini-4-neon",
        defaultThinkingLevel: "high",
        detectedDefaultModel: "gemini-4-neon",
        detectedDefaultThinkingLevel: "high",
        models: [model],
        capabilities: KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: true,
            listSessions: true,
            cancelTurn: true,
            steerTurn: false,
            requestPermission: true,
            thinkingStream: true,
            planStream: true,
            diffStream: false,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false
        ),
        probedAt: "2026-12-11T08:00:00.000Z",
        fromCache: false
    )
    let catalog = KotoHarnessCatalogSnapshot(
        harnesses: [entry],
        updatedAt: "2026-12-11T08:00:00.000Z",
        fromCache: false
    )
    #expect(try decoder.decode(KotoHarnessCatalogSnapshot.self, from: try encoder.encode(catalog)) == catalog)

    let configUpdate = KotoMachineConfigUpdateParams(
        name: "Dev Mac",
        harnesses: [
            KotoHarnessConfigPatch(
                harnessId: .codex,
                enabled: true,
                cliPath: "/opt/bin/codex",
                defaultModel: "gpt-6-luna",
                defaultThinkingLevel: "high"
            )
        ]
    )
    #expect(try decoder.decode(KotoMachineConfigUpdateParams.self, from: try encoder.encode(configUpdate)) == configUpdate)

    let strategyUpdate = KotoSessionStrategyUpdateParams(
        sessionId: "sess-1",
        runtimeMode: .autoAcceptEdits,
        interactionMode: .default,
        model: "claude-opus-5-5",
        thinkingLevel: "medium"
    )
    #expect(try decoder.decode(KotoSessionStrategyUpdateParams.self, from: try encoder.encode(strategyUpdate)) == strategyUpdate)
}

@Test func hubProtocolModelsRoundTripAndOpenEnumsDegradeSafely() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let hubState = KotoHubState(
        hubId: "hub-1",
        status: .ok,
        epochId: "hub-epoch-1",
        hubSeq: 15,
        connectedMachineCount: 2,
        connectedClientCount: 1,
        startedAt: "2026-12-11T10:00:00.000Z",
        version: "0.1.0"
    )
    #expect(try decoder.decode(KotoHubState.self, from: try encoder.encode(hubState)) == hubState)

    let statusResult = KotoHubStatusResult(hub: hubState)
    #expect(try decoder.decode(KotoHubStatusResult.self, from: try encoder.encode(statusResult)) == statusResult)

    let subParams = KotoHubEventsSubscribeParams(
        afterSeq: 10,
        epochId: "hub-epoch-1",
        excludeMachineIds: ["machine-local"]
    )
    #expect(try decoder.decode(KotoHubEventsSubscribeParams.self, from: try encoder.encode(subParams)) == subParams)

    let ack = KotoHubSubscribeAckResult(
        mode: .incremental,
        epochId: "hub-epoch-1",
        hubSeq: 15,
        replayCount: 5,
        excludedMachineIds: ["machine-local"]
    )
    #expect(try decoder.decode(KotoHubSubscribeAckResult.self, from: try encoder.encode(ack)) == ack)

    let snapshot = KotoHubDirectorySnapshot(
        epochId: "hub-epoch-1",
        hubSeq: 15,
        hub: hubState,
        machines: [],
        projects: [],
        excludedMachineIds: ["machine-local"],
        generatedAt: "2026-12-11T10:00:05.000Z"
    )
    let resync = KotoHubResyncRequiredPayload(
        reason: .lagExceeded,
        expectedEpochId: "hub-epoch-1",
        requestedEpochId: "hub-epoch-0",
        latestHubSeq: 15,
        snapshot: snapshot
    )
    #expect(try decoder.decode(KotoHubResyncRequiredPayload.self, from: try encoder.encode(resync)) == resync)

    let enrollReq = KotoHubEnrollRequest(
        code: "one-time-code",
        role: .client,
        deviceName: "MacBook Pro",
        platform: "darwin",
        arch: "arm64"
    )
    #expect(try decoder.decode(KotoHubEnrollRequest.self, from: try encoder.encode(enrollReq)) == enrollReq)

    let enrollRes = KotoHubEnrollResponse(
        deviceId: "dev-1",
        role: .client,
        credential: "koto_c_token_secret",
        hubId: "hub-1",
        epochId: "hub-epoch-1",
        hubUrl: "https://hub.example.com",
        wsUrl: "wss://hub.example.com/ws",
        enrolledAt: "2026-12-11T10:01:00.000Z"
    )
    #expect(try decoder.decode(KotoHubEnrollResponse.self, from: try encoder.encode(enrollRes)) == enrollRes)

    let issueParams = KotoHubEnrollIssueMachineParams(
        role: .machine,
        label: "Office Linux",
        ttlSeconds: 300
    )
    #expect(try decoder.decode(KotoHubEnrollIssueMachineParams.self, from: try encoder.encode(issueParams)) == issueParams)

    let issueResult = KotoHubEnrollIssueMachineResult(
        code: "machine-code",
        role: .machine,
        enrollUri: "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=machine-code&role=machine",
        hubUrl: "https://hub.example.com",
        expiresAt: "2026-12-11T10:11:00.000Z",
        ttlSeconds: 600,
        label: "Office Linux"
    )
    #expect(try decoder.decode(KotoHubEnrollIssueMachineResult.self, from: try encoder.encode(issueResult)) == issueResult)

    let unknownStatus = try decoder.decode(KotoHubStatus.self, from: Data("\"maintenance\"".utf8))
    #expect(unknownStatus == .unknown("maintenance"))

    let unknownEvent = try decoder.decode(KotoHubEventType.self, from: Data("\"mind.task.created\"".utf8))
    #expect(unknownEvent == .unknown("mind.task.created"))
}

@Test func crossMachineSyncSearchAndDeepReadModelsRoundTrip() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let searchHit = KotoHubSearchHit(
        kind: .transcript,
        machineId: "machine-b",
        projectId: "proj-b",
        sessionId: "sess-b",
        uri: "koto://machine/machine-b/project/proj-b/session/sess-b",
        sessionTitle: "Fix WSS Backfill",
        repoIdentity: "github.com/youranreus/Koto",
        sessionSeq: 7,
        eventType: "session.assistant_message",
        snippet: "Chunked [backfill] under 1 MiB",
        timestamp: "2026-12-11T12:00:00.000Z",
        rank: -1.5
    )
    let searchResult = KotoHubSearchResult(
        query: "backfill",
        hits: [searchHit],
        totalCount: 1,
        hasMore: false,
        epochId: "hub-epoch-1"
    )
    #expect(try decoder.decode(KotoHubSearchResult.self, from: try encoder.encode(searchResult)) == searchResult)

    let fileRead = KotoProjectFileReadResult(
        projectId: "proj-b",
        machineId: "machine-b",
        path: "src/index.ts",
        startLine: 1,
        endLine: 10,
        totalLines: 42,
        content: "export const ok = true;",
        truncated: false,
        byteLength: 23
    )
    #expect(try decoder.decode(KotoProjectFileReadResult.self, from: try encoder.encode(fileRead)) == fileRead)

    let gitStatus = KotoProjectGitStatusResult(
        projectId: "proj-b",
        machineId: "machine-b",
        cwd: "/srv/koto",
        isGitRepository: true,
        branch: "master",
        upstream: "origin/master",
        ahead: 1,
        behind: 0,
        dirty: true,
        stagedCount: 1,
        unstagedCount: 0,
        untrackedCount: 0,
        entries: [
            KotoProjectGitStatusEntry(
                path: "src/index.ts",
                indexStatus: "M",
                worktreeStatus: " ",
                staged: true,
                unstaged: false,
                untracked: false
            )
        ],
        generatedAt: "2026-12-11T12:00:00.000Z"
    )
    #expect(try decoder.decode(KotoProjectGitStatusResult.self, from: try encoder.encode(gitStatus)) == gitStatus)

    let unknownScope = try decoder.decode(KotoHubSearchScope.self, from: Data("\"kanban\"".utf8))
    #expect(unknownScope == .unknown("kanban"))

    let unknownPriority = try decoder.decode(KotoHubSyncBatchPriority.self, from: Data("\"urgent\"".utf8))
    #expect(unknownPriority == .unknown("urgent"))
}

@Test func mindSessionSettingsAndKanbanModelsRoundTripWithOpenEnums() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let unknownTurn = KotoMindUnknownTurn(
        sessionId: "mind-sess-1",
        admissionId: "adm-42",
        executionGeneration: 2,
        sequence: 5,
        authorityEpoch: 1,
        reason: "gateway restarted mid-turn",
        detectedAt: "2026-12-11T18:00:00.000Z"
    )
    let mindSession = KotoMindSession(
        sessionId: "mind-sess-1",
        title: "Daily Research",
        status: .unknownTurn,
        messageCount: 3,
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "high",
        unknownTurn: unknownTurn,
        linkedTaskIds: ["task-100"],
        createdAt: "2026-12-11T17:00:00.000Z",
        updatedAt: "2026-12-11T18:00:00.000Z"
    )
    #expect(try decoder.decode(KotoMindSession.self, from: try encoder.encode(mindSession)) == mindSession)

    let resolveParams = KotoMindPromptResolveUnknownParams(
        sessionId: "mind-sess-1",
        admissionId: "adm-42",
        executionGeneration: 2
    )
    #expect(try decoder.decode(KotoMindPromptResolveUnknownParams.self, from: try encoder.encode(resolveParams)) == resolveParams)

    let resolveResult = KotoMindPromptResolveUnknownResult(
        sessionId: "mind-sess-1",
        admissionId: "adm-42",
        executionGeneration: 2,
        status: .terminal,
        outcome: "resolved_unknown",
        authorityEpoch: 1,
        sequence: 5
    )
    #expect(try decoder.decode(KotoMindPromptResolveUnknownResult.self, from: try encoder.encode(resolveResult)) == resolveResult)


    let task = KotoKanbanTask(
        taskId: "task-100",
        uri: "koto://kanban/task-100",
        title: "Verify native due-time wakeup",
        description: "Pass explicit until and SCHEDULED_UNTIL",
        status: .scheduled,
        priority: .high,
        labels: ["mind"],
        parentIds: [],
        assignee: "default",
        scheduledUntil: "2026-12-12T09:00:00.000Z",
        scheduleReason: "defer until morning SCHEDULED_UNTIL=2026-12-12T09:00:00.000Z",
        comments: [
            KotoKanbanTaskComment(
                commentId: "cmt-1",
                taskId: "task-100",
                author: "user",
                body: "Check tomorrow",
                createdAt: "2026-12-11T18:01:00.000Z"
            )
        ],
        linkedMindSessionIds: ["mind-sess-1"],
        createdAt: "2026-12-11T17:30:00.000Z",
        updatedAt: "2026-12-11T18:01:00.000Z"
    )
    let openResult = KotoKanbanTaskOpenMindSessionResult(
        task: task,
        session: mindSession,
        injectedReference: "koto://kanban/task-100",
        created: false,
        link: KotoMindTaskLink(
            taskId: "task-100",
            taskUri: "koto://kanban/task-100",
            mindSessionId: "mind-sess-1",
            linkedAt: "2026-12-11T18:02:00.000Z",
            taskTitle: "Verify native due-time wakeup"
        )
    )
    #expect(try decoder.decode(KotoKanbanTaskOpenMindSessionResult.self, from: try encoder.encode(openResult)) == openResult)

    #expect(try decoder.decode(KotoMindSessionStatus.self, from: Data("\"paused\"".utf8)) == .unknown("paused"))
    #expect(try decoder.decode(KotoKanbanTaskStatus.self, from: Data("\"archived_v2\"".utf8)) == .unknown("archived_v2"))
    #expect(try decoder.decode(KotoKanbanTaskPriority.self, from: Data("\"critical\"".utf8)) == .unknown("critical"))
}

@Test func mindContextReferenceAndSessionPinFocusModelsRoundTrip() throws {
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let pinItem = KotoMindPinnedFocusItem(
        uri: "koto://machine/mac-studio/project/proj-koto/session/sess-42",
        kind: .session,
        label: "Fix SQLite WAL",
        machineId: "mac-studio",
        projectId: "proj-koto",
        sessionId: "sess-42",
        pinnedAt: "2026-12-11T18:30:00.000Z"
    )
    #expect(try decoder.decode(KotoMindPinnedFocusItem.self, from: try encoder.encode(pinItem)) == pinItem)

    let session = KotoMindSession(
        sessionId: "mind-sess-focus",
        title: "Cross-Machine Review",
        status: .idle,
        messageCount: 1,
        linkedTaskIds: ["task-10"],
        pinnedFocus: [pinItem],
        createdAt: "2026-12-11T18:00:00.000Z",
        updatedAt: "2026-12-11T18:30:00.000Z"
    )
    #expect(try decoder.decode(KotoMindSession.self, from: try encoder.encode(session)) == session)

    let sendParams = KotoMindSessionSendParams(
        sessionId: "mind-sess-focus",
        text: "Compare @koto://session/sess-42 with @koto://kanban/task-10",
        references: [
            KotoMindContextReferenceInput(
                uri: "koto://machine/mac-studio/project/proj-koto/session/sess-42",
                label: "Fix SQLite WAL"
            )
        ]
    )
    #expect(try decoder.decode(KotoMindSessionSendParams.self, from: try encoder.encode(sendParams)) == sendParams)

    let sendResult = KotoMindSessionSendResult(
        sessionId: "mind-sess-focus",
        turnId: "turn-1",
        status: .streaming,
        resolvedReferences: [
            KotoMindResolvedReference(
                uri: "koto://session/sess-42",
                canonicalUri: "koto://machine/mac-studio/project/proj-koto/session/sess-42",
                kind: .session,
                resolved: true,
                source: .messageInline,
                title: "Fix SQLite WAL",
                status: "running",
                summary: "+42/-8 across 3 files"
            )
        ]
    )
    #expect(try decoder.decode(KotoMindSessionSendResult.self, from: try encoder.encode(sendResult)) == sendResult)

    let pinAddResult = KotoMindSessionPinAddResult(
        sessionId: "mind-sess-focus",
        pinned: pinItem,
        pinnedFocus: [pinItem],
        epochId: "epoch-1",
        hubSeq: 12
    )
    #expect(try decoder.decode(KotoMindSessionPinAddResult.self, from: try encoder.encode(pinAddResult)) == pinAddResult)

    let pinSetParams = KotoMindSessionPinSetParams(
        sessionId: "mind-sess-focus",
        items: [KotoMindContextReferenceInput(uri: "koto://machine/mac-studio")]
    )
    #expect(try decoder.decode(KotoMindSessionPinSetParams.self, from: try encoder.encode(pinSetParams)) == pinSetParams)

    let pinUpdated = KotoMindSessionPinsUpdatedPayload(
        sessionId: "mind-sess-focus",
        pinnedFocus: [pinItem],
        updatedAt: "2026-12-11T18:30:00.000Z"
    )
    #expect(try decoder.decode(KotoMindSessionPinsUpdatedPayload.self, from: try encoder.encode(pinUpdated)) == pinUpdated)

    #expect(try decoder.decode(KotoMindContextReferenceKind.self, from: Data("\"worktree\"".utf8)) == .unknown("worktree"))
    #expect(try decoder.decode(KotoMindReferenceSource.self, from: Data("\"auto_inferred\"".utf8)) == .unknown("auto_inferred"))
}

@Test func goldenVectorDispatchProposalsPolicyAndMindProvenanceRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let proposalData = try encoder.encode(vectors.dispatchVectors.proposal)
    let proposal = try decoder.decode(KotoDispatchProposal.self, from: proposalData)
    #expect(try reencodeAsJSONValue(proposal) == vectors.dispatchVectors.proposal)
    #expect(proposal.status == .pending)
    #expect(proposal.action == .createCodingSession)
    #expect(proposal.ttlSeconds == 900)
    #expect(proposal.sourceMindSessionId == "mind-sess-golden-01")
    #expect(proposal.workspace.target == .newWorktree)
    #expect(proposal.workspace.dirty == true)

    let handoffData = try encoder.encode(vectors.dispatchVectors.handoffProposal)
    let handoffProposal = try decoder.decode(KotoDispatchProposal.self, from: handoffData)
    #expect(try reencodeAsJSONValue(handoffProposal) == vectors.dispatchVectors.handoffProposal)
    #expect(handoffProposal.action == .handoffCodingSession)
    #expect(handoffProposal.autoStartTurn == false)

    let interruptData = try encoder.encode(vectors.dispatchVectors.interruptProposal)
    let interruptProposal = try decoder.decode(KotoDispatchProposal.self, from: interruptData)
    #expect(try reencodeAsJSONValue(interruptProposal) == vectors.dispatchVectors.interruptProposal)
    #expect(interruptProposal.action == .interruptCodingSession)
    #expect(interruptProposal.turnId == "turn-active-01")

    let respondParamsData = try encoder.encode(vectors.dispatchVectors.respondParams)
    let respondParams = try decoder.decode(KotoDispatchProposalRespondParams.self, from: respondParamsData)
    #expect(try reencodeAsJSONValue(respondParams) == vectors.dispatchVectors.respondParams)
    #expect(respondParams.decision == .approve)
    #expect(respondParams.runtimeMode == .approvalRequired)
    #expect(respondParams.interactionMode == .plan)

    let respondResultData = try encoder.encode(vectors.dispatchVectors.respondResult)
    let respondResult = try decoder.decode(KotoDispatchProposalRespondResult.self, from: respondResultData)
    #expect(try reencodeAsJSONValue(respondResult) == vectors.dispatchVectors.respondResult)
    #expect(respondResult.proposal.status == .approved)
    #expect(respondResult.dispatched == true)

    let machPolicyData = try encoder.encode(vectors.dispatchVectors.machinePolicyUpdateParams)
    let machPolicy = try decoder.decode(KotoMachinePolicyUpdateParams.self, from: machPolicyData)
    #expect(try reencodeAsJSONValue(machPolicy) == vectors.dispatchVectors.machinePolicyUpdateParams)
    #expect(machPolicy.authorizationLevel == .readOnly)

    let projPolicyData = try encoder.encode(vectors.dispatchVectors.projectPolicyUpdateResult)
    let projPolicy = try decoder.decode(KotoProjectPolicyUpdateResult.self, from: projPolicyData)
    #expect(try reencodeAsJSONValue(projPolicy) == vectors.dispatchVectors.projectPolicyUpdateResult)
    #expect(projPolicy.project.authorizationLevel == .readOnly)
    #expect(projPolicy.project.allowMainWorkspaceDispatch == false)

    let mindSessionData = try encoder.encode(vectors.dispatchVectors.mindCodingSession)
    let mindSession = try decoder.decode(KotoCodingSession.self, from: mindSessionData)
    #expect(try reencodeAsJSONValue(mindSession) == vectors.dispatchVectors.mindCodingSession)
    #expect(mindSession.origin == .mind)
    #expect(mindSession.sourceMindSessionId == "mind-sess-golden-01")
    #expect(mindSession.sourceDispatchProposalId == "prop-golden-01")

    // Verify open enum safe fallback for all new Dispatch / Audit enums
    #expect(try decoder.decode(KotoDispatchProposalStatus.self, from: Data("\"deferred\"".utf8)) == .unknown("deferred"))
    #expect(try decoder.decode(KotoDispatchProposalAction.self, from: Data("\"rebase_coding_session\"".utf8)) == .unknown("rebase_coding_session"))
    #expect(try decoder.decode(KotoDispatchProposalDecision.self, from: Data("\"escalate\"".utf8)) == .unknown("escalate"))
    #expect(try decoder.decode(KotoDispatchWorkspaceTarget.self, from: Data("\"ephemeral_clone\"".utf8)) == .unknown("ephemeral_clone"))
    #expect(try decoder.decode(KotoDispatchAuthorizationMode.self, from: Data("\"delegated\"".utf8)) == .unknown("delegated"))
    #expect(try decoder.decode(KotoDispatchEventType.self, from: Data("\"dispatch.future\"".utf8)) == .unknown("dispatch.future"))
    #expect(try decoder.decode(KotoRpcActorKind.self, from: Data("\"system\"".utf8)) == .unknown("system"))
    #expect(try decoder.decode(KotoAuditSide.self, from: Data("\"client\"".utf8)) == .unknown("client"))
    #expect(try decoder.decode(KotoAuditOutcome.self, from: Data("\"throttled\"".utf8)) == .unknown("throttled"))
    #expect(try decoder.decode(KotoAuditEventType.self, from: Data("\"panic.triggered\"".utf8)) == .panicTriggered)
    #expect(try decoder.decode(KotoAuditEventType.self, from: Data("\"panic.future_event\"".utf8)) == .unknown("panic.future_event"))
}

@Test func goldenVectorPanicStopContractsRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    let triggerParams = try decoder.decode(
        KotoPanicTriggerParams.self,
        from: try encoder.encode(vectors.panicVectors.triggerParams)
    )
    #expect(try reencodeAsJSONValue(triggerParams) == vectors.panicVectors.triggerParams)
    #expect(triggerParams.scope == .global)
    #expect(triggerParams.source == .hubRpc)

    let triggerResult = try decoder.decode(
        KotoPanicTriggerResult.self,
        from: try encoder.encode(vectors.panicVectors.triggerResult)
    )
    #expect(try reencodeAsJSONValue(triggerResult) == vectors.panicVectors.triggerResult)
    #expect(triggerResult.panic.active == true)
    #expect(triggerResult.cancelledProposalIds == ["prop-golden-01"])
    #expect(triggerResult.interruptedSessionIds == ["sess-mind-golden-01"])
    #expect(triggerResult.machineResults.first?.skippedHumanSessionIds == ["sess-human-golden-01"])

    let statusResult = try decoder.decode(
        KotoPanicStatusResult.self,
        from: try encoder.encode(vectors.panicVectors.statusResult)
    )
    #expect(try reencodeAsJSONValue(statusResult) == vectors.panicVectors.statusResult)
    #expect(statusResult.global.active == true)
    #expect(statusResult.machines.first?.source == .machineCli)

    let clearResult = try decoder.decode(
        KotoPanicClearResult.self,
        from: try encoder.encode(vectors.panicVectors.clearResult)
    )
    #expect(try reencodeAsJSONValue(clearResult) == vectors.panicVectors.clearResult)
    #expect(clearResult.panic.active == false)
    #expect(clearResult.panic.clearedBy == "client-mac-01")

    let triggeredPayload = try decoder.decode(
        KotoPanicTriggeredPayload.self,
        from: try encoder.encode(vectors.panicVectors.triggeredPayload)
    )
    #expect(try reencodeAsJSONValue(triggeredPayload) == vectors.panicVectors.triggeredPayload)

    let clearedPayload = try decoder.decode(
        KotoPanicClearedPayload.self,
        from: try encoder.encode(vectors.panicVectors.clearedPayload)
    )
    #expect(try reencodeAsJSONValue(clearedPayload) == vectors.panicVectors.clearedPayload)

    #expect(try decoder.decode(KotoPanicScope.self, from: Data("\"project\"".utf8)) == .unknown("project"))
    #expect(try decoder.decode(KotoPanicSource.self, from: Data("\"hardware_button\"".utf8)) == .unknown("hardware_button"))
}

@Test func harnessSkillsListRoundTripDecodeEncode() throws {
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()

    let params = KotoHarnessSkillsListParams(
        harnessId: .codex,
        cwd: "/Users/dev/Koto",
        forceRefresh: true
    )
    let decodedParams = try decoder.decode(
        KotoHarnessSkillsListParams.self,
        from: try encoder.encode(params)
    )
    #expect(decodedParams == params)

    let minimalParamsJSON = Data(#"{"harnessId":"claude","cwd":"/Users/dev/Koto"}"#.utf8)
    let minimalParams = try decoder.decode(KotoHarnessSkillsListParams.self, from: minimalParamsJSON)
    #expect(minimalParams.harnessId == .claude)
    #expect(minimalParams.cwd == "/Users/dev/Koto")
    #expect(minimalParams.forceRefresh == nil)

    let result = KotoHarnessSkillsListResult(
        harnessId: .codex,
        cwd: "/Users/dev/Koto",
        skills: [
            KotoHarnessSkillEntry(
                name: "code-review",
                description: "Review changes against standards and spec",
                scope: .project,
                path: "/Users/dev/Koto/.agents/skills/code-review/SKILL.md",
                userInvocationOnly: false
            ),
            KotoHarnessSkillEntry(
                name: "tdd",
                description: "",
                scope: .user,
                path: "/Users/dev/.codex/skills/tdd/SKILL.md",
                userInvocationOnly: true
            ),
        ],
        refreshedAt: "2026-12-13T17:20:00.000Z"
    )
    let decodedResult = try decoder.decode(
        KotoHarnessSkillsListResult.self,
        from: try encoder.encode(result)
    )
    #expect(decodedResult == result)
    #expect(
        try decoder.decode(KotoHarnessSkillScope.self, from: Data("\"managed\"".utf8))
            == .unknown("managed")
    )
}

@Test func projectFilesSearchRoundTripDecodeEncode() throws {
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()

    let params = KotoProjectFilesSearchParams(
        cwd: "/Users/dev/Koto",
        query: "Logo",
        limit: 50
    )
    let decodedParams = try decoder.decode(
        KotoProjectFilesSearchParams.self,
        from: try encoder.encode(params)
    )
    #expect(decodedParams == params)

    let minimalParamsJSON = Data(#"{"cwd":"/Users/dev/Koto","query":""}"#.utf8)
    let minimalParams = try decoder.decode(KotoProjectFilesSearchParams.self, from: minimalParamsJSON)
    #expect(minimalParams.cwd == "/Users/dev/Koto")
    #expect(minimalParams.query == "")
    #expect(minimalParams.limit == nil)

    let result = KotoProjectFilesSearchResult(
        cwd: "/Users/dev/Koto",
        query: "Logo",
        files: [
            KotoProjectFileSearchEntry(
                relativePath: "apps/mac/Logo.png",
                basename: "Logo.png",
                directory: "apps/mac",
                isImage: true,
                fileExtension: "png"
            ),
            KotoProjectFileSearchEntry(
                relativePath: "Makefile",
                basename: "Makefile",
                directory: "",
                isImage: false
            ),
        ],
        truncated: true
    )
    let decodedResult = try decoder.decode(
        KotoProjectFilesSearchResult.self,
        from: try encoder.encode(result)
    )
    #expect(decodedResult == result)
}

@Test func projectImageThumbnailRoundTripDecodeEncode() throws {
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()

    let params = KotoProjectImageThumbnailParams(
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        maxDimension: 128
    )
    let decodedParams = try decoder.decode(
        KotoProjectImageThumbnailParams.self,
        from: try encoder.encode(params)
    )
    #expect(decodedParams == params)

    let minimalParamsJSON = Data(#"{"cwd":"/Users/dev/Koto","relativePath":"assets/banner.png"}"#.utf8)
    let minimalParams = try decoder.decode(
        KotoProjectImageThumbnailParams.self,
        from: minimalParamsJSON
    )
    #expect(minimalParams.maxDimension == nil)

    let result = KotoProjectImageThumbnailResult(
        cwd: "/Users/dev/Koto",
        relativePath: "assets/banner.png",
        mimeType: "image/png",
        base64Data: "iVBORw0KGgo=",
        byteSize: 8
    )
    let decodedResult = try decoder.decode(
        KotoProjectImageThumbnailResult.self,
        from: try encoder.encode(result)
    )
    #expect(decodedResult == result)
}

@Test func machineDrainPreservesActionsAndUnwrappedReplies() throws {
    let lease = UUID().uuidString
    let actions: [KotoMachineDrainParams] = [
        .preflight(.init()),
        .begin(.init(lease: lease, wait: true)),
        .cancel(.init(lease: lease)),
        .commit(.init(lease: lease, confirmInterrupt: true)),
    ]
    for params in actions {
        let data = try JSONEncoder().encode(params)
        #expect(try JSONDecoder().decode(KotoMachineDrainParams.self, from: data) == params)
    }
    #expect(throws: DecodingError.self) {
        try JSONDecoder().decode(KotoMachineDrainParams.self, from: Data(#"{"action":"future"}"#.utf8))
    }
    let state = KotoMachineDrainPreflight(
        activeTurns: 0, pendingApprovals: 1, activeTerminals: 0, inFlight: 0, draining: false
    )
    let result = try JSONDecoder().decode(KotoMachineDrainResult.self, from: JSONEncoder().encode(state))
    #expect(result == .payload(state))
    #expect(try reencodeAsJSONValue(result) == reencodeAsJSONValue(state))
    for status in [KotoMachineDrainStatus.accepted, .unknown("future")] {
        let data = try JSONEncoder().encode(status)
        let reply = try JSONDecoder().decode(KotoMachineDrainResult.self, from: data)
        #expect(reply == .status(status))
        #expect(try JSONEncoder().encode(reply) == data)
    }
}

@Test func cursorHarnessAndHarnessAuthGoldenVectorsRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    #expect(try decoder.decode(KotoHarnessId.self, from: Data(#""cursor""#.utf8)) == .cursor)
    #expect(try decoder.decode(KotoHarnessAuthSource.self, from: Data(#""api_key""#.utf8)) == .apiKey)
    #expect(try decoder.decode(KotoHarnessAuthSource.self, from: Data(#""future""#.utf8)) == .unknown("future"))
    #expect(try decoder.decode(KotoHarnessAuthStatus.self, from: Data(#""pending""#.utf8)) == .pending)
    #expect(try decoder.decode(KotoHarnessAuthStatus.self, from: Data(#""future""#.utf8)) == .unknown("future"))

    let entry = try decoder.decode(
        KotoHarnessCatalogEntry.self,
        from: try encoder.encode(vectors.harnessAuthVectors.cursorCatalogEntry)
    )
    #expect(try reencodeAsJSONValue(entry) == vectors.harnessAuthVectors.cursorCatalogEntry)
    #expect(entry.harnessId == .cursor)
    #expect(entry.authSource == .oauth)
    #expect(entry.capabilities.supportedRuntimeModes == [.auto, .fullAccess])
    #expect(entry.capabilities.canSwitchRuntimeMode == false)
    #expect(entry.capabilities.requiresCliPath == false)

    let startParams = try decoder.decode(
        KotoHarnessAuthStartParams.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authStartParams)
    )
    #expect(try reencodeAsJSONValue(startParams) == vectors.harnessAuthVectors.authStartParams)

    let startResult = try decoder.decode(
        KotoHarnessAuthStartResult.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authStartResult)
    )
    #expect(try reencodeAsJSONValue(startResult) == vectors.harnessAuthVectors.authStartResult)

    let pollParams = try decoder.decode(
        KotoHarnessAuthPollParams.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authPollParams)
    )
    #expect(try reencodeAsJSONValue(pollParams) == vectors.harnessAuthVectors.authPollParams)

    let pollResult = try decoder.decode(
        KotoHarnessAuthPollResult.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authPollResult)
    )
    #expect(try reencodeAsJSONValue(pollResult) == vectors.harnessAuthVectors.authPollResult)

    let cancelParams = try decoder.decode(
        KotoHarnessAuthCancelParams.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authCancelParams)
    )
    #expect(try reencodeAsJSONValue(cancelParams) == vectors.harnessAuthVectors.authCancelParams)

    let cancelResult = try decoder.decode(
        KotoHarnessAuthCancelResult.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authCancelResult)
    )
    #expect(try reencodeAsJSONValue(cancelResult) == vectors.harnessAuthVectors.authCancelResult)

    let logoutParams = try decoder.decode(
        KotoHarnessAuthLogoutParams.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authLogoutParams)
    )
    #expect(try reencodeAsJSONValue(logoutParams) == vectors.harnessAuthVectors.authLogoutParams)

    let logoutResult = try decoder.decode(
        KotoHarnessAuthLogoutResult.self,
        from: try encoder.encode(vectors.harnessAuthVectors.authLogoutResult)
    )
    #expect(try reencodeAsJSONValue(logoutResult) == vectors.harnessAuthVectors.authLogoutResult)
}

@Test func mindAvatarPatchDistinguishesResetFromUnchanged() throws {
    let encoder = JSONEncoder()
    func patch(_ input: KotoMindBindingUpdateParams) throws -> [String: KotoJSONValue] {
        try JSONDecoder().decode([String: KotoJSONValue].self, from: encoder.encode(input))
    }

    let image = KotoJSONValue.string("data:image/jpeg;base64,/9j/2Q==")
    #expect(try patch(.init(avatar: image, bindingId: "b")) == ["avatar": image, "bindingId": .string("b")])
    #expect(try patch(.init(avatar: .null, bindingId: "b")) == ["avatar": .null, "bindingId": .string("b")])
    #expect(try patch(.init(displayName: "小满")) == ["displayName": .string("小满")])
}

@Test func mindChatRetainsApprovalIdentityAndExistingSendCompatibility() throws {
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()
    let wire = Data("""
    {
      "messageId":"m", "sessionId":"s", "turnId":"t", "role":"assistant", "text":"",
      "createdAt":"2026-12-31T00:00:00Z",
      "approval":{
        "messageId":"m", "bindingId":"b", "sessionId":"s", "turnId":"t", "requestId":"r",
        "title":"Read", "target":"file", "impact":"Read only", "command":"cat file",
        "choices":["deny","once","future_scope"], "status":"pending",
        "createdAt":"2026-12-31T00:00:00Z", "actionable":true
      }
    }
    """.utf8)
    let message = try decoder.decode(KotoMindMessage.self, from: wire)
    let approval = try #require(message.approval)
    #expect(approval.choices == [.deny, .once, .unknown("future_scope")])
    #expect(try decoder.decode(KotoMindMessage.self, from: encoder.encode(message)) == message)
    let response = KotoMindApprovalRespondParams(
        bindingId: approval.bindingId, sessionId: approval.sessionId,
        turnId: approval.turnId, requestId: approval.requestId, decision: .once
    )
    let fields = try decoder.decode([String: String].self, from: encoder.encode(response))
    #expect(fields == ["bindingId":"b", "sessionId":"s", "turnId":"t", "requestId":"r", "decision":"once"])
    let legacy = Data(#"{"sessionId":"s","text":"hello"}"#.utf8)
    let send = try decoder.decode(KotoMindSessionSendParams.self, from: legacy)
    #expect(send.mode == nil && send.targetTurnId == nil)
    let steer = KotoMindSessionSendParams(mode: .steer, targetTurnId: "t", sessionId: "s", text: "hello")
    #expect(try decoder.decode(KotoMindSessionSendParams.self, from: encoder.encode(steer)) == steer)
    #expect(try encoder.encode(KotoMindApprovalListParams()) == Data("{}".utf8))
}
