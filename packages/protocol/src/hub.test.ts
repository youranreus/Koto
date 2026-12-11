import { describe, expect, it } from "vitest";
import {
  DEVICE_STATUSES,
  HUB_DRAIN_TIMEOUT_MS,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
  HUB_EVENT_TYPES,
  HUB_HEALTH_STATUSES,
  HUB_MACHINE_BACKFILL_MAX_BYTES,
  HUB_MACHINE_BACKFILL_MAX_EVENTS,
  HUB_PROXY_DEFAULT_TIMEOUT_MS,
  HUB_PROXY_WORKTREE_TIMEOUT_MS,
  HUB_STATUSES,
  HUB_SUBSCRIBE_MODES,
  HUB_SYNC_BATCH_PRIORITIES,
  hubDeviceEnrolledPayloadSchema,
  hubDeviceSummarySchema,
  hubDirectorySnapshotSchema,
  hubEnrollIssueMachineParamsSchema,
  hubEnrollIssueMachineResultSchema,
  hubEnrollRequestSchema,
  hubEnrollResponseSchema,
  hubEventsSubscribeParamsSchema,
  hubMachineProxyParamsSchema,
  hubMachineSyncBatchParamsSchema,
  hubMachineSyncBatchResultSchema,
  hubMachineSyncHelloParamsSchema,
  hubMachineSyncHelloResultSchema,
  hubMachinesListParamsSchema,
  hubMachinesListResultSchema,
  hubProjectsListParamsSchema,
  hubProjectsListResultSchema,
  hubResyncRequiredPayloadSchema,
  hubSearchParamsSchema,
  hubSearchResultSchema,
  hubSessionDiffSummaryParamsSchema,
  hubSessionDiffSummaryResultSchema,
  hubSessionHandoffParamsSchema,
  hubSessionHandoffPreviewParamsSchema,
  hubSessionHandoffPreviewResultSchema,
  hubSessionHandoffResultSchema,
  hubSessionsListParamsSchema,
  hubSessionsListResultSchema,
  hubSessionTranscriptParamsSchema,
  hubSessionTranscriptResultSchema,
  hubStateSchema,
  hubStatusChangedPayloadSchema,
  hubStatusResultSchema,
  hubSubscribeAckResultSchema,
  PROTOCOL_VERSION,
  sessionHandoffReceiveParamsSchema,
} from "./index.ts";

const NOW = "2026-12-11T10:00:00.000Z";

const sampleHubState = {
  hubId: "hub-1",
  status: "ok" as const,
  epochId: "hub-epoch-1",
  hubSeq: 42,
  protocolVersion: PROTOCOL_VERSION,
  connectedMachineCount: 2,
  connectedClientCount: 1,
  startedAt: NOW,
  version: "0.1.0",
};

const sampleMachineState = {
  machineId: "machine-1",
  name: "Work Mac",
  platform: "darwin",
  arch: "arm64",
  status: "online" as const,
  epochId: "machine-epoch-1",
  machineSeq: 7,
  localCeiling: "read-only" as const,
  maxRuntimeMode: "auto-accept-edits" as const,
  mindMaxRuntimeMode: "approval-required" as const,
  allowRemoteTerminal: false,
  startedAt: NOW,
};

const sampleProject = {
  projectId: "proj-1",
  machineId: "machine-1",
  rootPath: "/Users/dev/Koto",
  name: "Koto",
  repoIdentity: "github.com/youranreus/Koto",
  defaultBranch: "master",
  createdAt: NOW,
  updatedAt: NOW,
};

describe("Hub base wire protocol schemas", () => {
  it("exposes canonical Hub enums and constants", () => {
    expect(HUB_STATUSES).toEqual(["ok", "draining", "degraded", "offline"]);
    expect(HUB_HEALTH_STATUSES).toEqual(["ok", "degraded"]);
    expect(HUB_SUBSCRIBE_MODES).toEqual(["up_to_date", "incremental"]);
    expect(DEVICE_STATUSES).toEqual(["active", "revoked"]);
    expect(HUB_EVENT_TYPES).toContain("hub.status_changed");
    expect(HUB_EVENT_TYPES).toContain("device.enrolled");
    expect(HUB_EVENT_TYPES).toContain("sync.resync_required");
    expect(HUB_ENROLL_CODE_TTL_SECONDS).toBe(600);
    expect(HUB_ENROLL_CODE_MAX_TTL_SECONDS).toBe(600);
    expect(HUB_DRAIN_TIMEOUT_MS).toBe(60_000);
  });

  it("validates HubState, HubStatusResult, and HubStatusChangedPayload", () => {
    const state = hubStateSchema.parse(sampleHubState);
    expect(state.hubId).toBe("hub-1");
    expect(state.hubSeq).toBe(42);

    const statusResult = hubStatusResultSchema.parse({ hub: sampleHubState });
    expect(statusResult.hub.status).toBe("ok");

    const statusChanged = hubStatusChangedPayloadSchema.parse({
      hub: { ...sampleHubState, status: "draining" },
    });
    expect(statusChanged.hub.status).toBe("draining");
  });

  it("validates HubDirectorySnapshot, HubEventsSubscribeParams, HubSubscribeAckResult, and HubResyncRequiredPayload", () => {
    const subParams = hubEventsSubscribeParamsSchema.parse({
      afterSeq: 12,
      epochId: "hub-epoch-1",
      excludeMachineIds: ["machine-local-1"],
    });
    expect(subParams.excludeMachineIds).toEqual(["machine-local-1"]);

    const ack = hubSubscribeAckResultSchema.parse({
      status: "subscribed",
      mode: "incremental",
      epochId: "hub-epoch-1",
      hubSeq: 42,
      replayCount: 5,
      excludedMachineIds: ["machine-local-1"],
    });
    expect(ack.mode).toBe("incremental");
    expect(ack.replayCount).toBe(5);

    const snapshot = hubDirectorySnapshotSchema.parse({
      epochId: "hub-epoch-1",
      hubSeq: 42,
      hub: sampleHubState,
      machines: [sampleMachineState],
      projects: [sampleProject],
      excludedMachineIds: ["machine-local-1"],
      generatedAt: NOW,
    });
    expect(snapshot.machines).toHaveLength(1);
    expect(snapshot.projects).toHaveLength(1);

    const resync = hubResyncRequiredPayloadSchema.parse({
      reason: "lag_exceeded",
      expectedEpochId: "hub-epoch-1",
      requestedEpochId: "hub-epoch-0",
      latestHubSeq: 42,
      snapshot,
    });
    expect(resync.reason).toBe("lag_exceeded");
    expect(resync.snapshot.hubSeq).toBe(42);
  });

  it("validates device enrollment HTTP request/response and paired-Client machine enroll RPC", () => {
    const req = hubEnrollRequestSchema.parse({
      code: "one-time-code-xyz",
      role: "client",
      deviceName: "MacBook Pro",
      platform: "darwin",
      arch: "arm64",
    });
    expect(req.role).toBe("client");

    const res = hubEnrollResponseSchema.parse({
      deviceId: "dev-client-1",
      role: "client",
      credential: "koto_c_tokenid_secret",
      hubId: "hub-1",
      epochId: "hub-epoch-1",
      hubUrl: "https://hub.example.com",
      wsUrl: "wss://hub.example.com/ws",
      enrolledAt: NOW,
    });
    expect(res.deviceId).toBe("dev-client-1");

    const deviceSummary = hubDeviceSummarySchema.parse({
      deviceId: "dev-client-1",
      role: "client",
      name: "MacBook Pro",
      platform: "darwin",
      arch: "arm64",
      status: "active",
      createdAt: NOW,
      lastSeenAt: NOW,
    });
    const enrolledEvent = hubDeviceEnrolledPayloadSchema.parse({ device: deviceSummary });
    expect(enrolledEvent.device.status).toBe("active");

    const issueParams = hubEnrollIssueMachineParamsSchema.parse({
      role: "machine",
      label: "Home Linux Box",
      ttlSeconds: 300,
    });
    expect(issueParams.role).toBe("machine");

    const issueResult = hubEnrollIssueMachineResultSchema.parse({
      code: "machine-one-time-code",
      role: "machine",
      enrollUri:
        "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=machine-one-time-code&role=machine",
      hubUrl: "https://hub.example.com",
      expiresAt: "2026-12-11T10:10:00.000Z",
      ttlSeconds: 600,
      label: "Home Linux Box",
    });
    expect(issueResult.role).toBe("machine");
  });

  it("rejects invalid Hub payloads", () => {
    expect(
      hubEnrollRequestSchema.safeParse({ code: "", role: "client", deviceName: "X" }).success,
    ).toBe(false);
    expect(
      hubEnrollRequestSchema.safeParse({ code: "abc", role: "hub", deviceName: "X" }).success,
    ).toBe(false);
    expect(hubEventsSubscribeParamsSchema.safeParse({ afterSeq: -1 }).success).toBe(false);
    expect(hubEnrollIssueMachineParamsSchema.safeParse({ ttlSeconds: 0 }).success).toBe(false);
  });

  it("validates cross-machine sync, backfill, FTS5 search, transcript, diff summary, and proxy schemas", () => {
    expect(HUB_MACHINE_BACKFILL_MAX_EVENTS).toBe(100);
    expect(HUB_MACHINE_BACKFILL_MAX_BYTES).toBe(1_048_576);
    expect(HUB_PROXY_DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(HUB_PROXY_WORKTREE_TIMEOUT_MS).toBe(60_000);
    expect(HUB_SYNC_BATCH_PRIORITIES).toEqual(["live", "backfill"]);

    const helloParams = hubMachineSyncHelloParamsSchema.parse({
      machine: sampleMachineState,
      epochId: "machine-epoch-1",
      machineSeq: 7,
      projects: [sampleProject],
      sessions: [],
      diffSummaries: [
        {
          sessionId: "sess-1",
          machineId: "machine-1",
          projectId: "proj-1",
          diffHash: "sha256:abc",
          branch: "master",
          files: [{ path: "src/app.ts", status: "modified", additions: 5, deletions: 2 }],
          totalAdditions: 5,
          totalDeletions: 2,
          updatedAt: NOW,
        },
      ],
    });
    expect(helloParams.diffSummaries).toHaveLength(1);

    const helloResult = hubMachineSyncHelloResultSchema.parse({
      hubEpochId: "hub-epoch-1",
      hubSeq: 42,
      machineEpochId: "machine-epoch-1",
      ackedMachineSeq: 5,
      ackedSessionSeqs: { "sess-1": 12 },
      needsFullBackfill: false,
    });
    expect(helloResult.ackedSessionSeqs["sess-1"]).toBe(12);

    const batchParams = hubMachineSyncBatchParamsSchema.parse({
      machineId: "machine-1",
      epochId: "machine-epoch-1",
      priority: "backfill",
      batchId: "batch-1",
      events: [
        {
          type: "event",
          channel: "events",
          event: "project.registered",
          seq: 6,
          epochId: "machine-epoch-1",
          timestamp: NOW,
          payload: { project: sampleProject },
        },
      ],
    });
    expect(batchParams.events).toHaveLength(1);

    const batchResult = hubMachineSyncBatchResultSchema.parse({
      acceptedCount: 1,
      duplicateCount: 0,
      ackedMachineSeq: 6,
      ackedSessionSeqs: { "sess-1": 12 },
      hubEpochId: "hub-epoch-1",
      hubSeq: 43,
    });
    expect(batchResult.acceptedCount).toBe(1);

    expect(hubMachinesListParamsSchema.parse({ status: "online" }).status).toBe("online");
    expect(
      hubMachinesListResultSchema.parse({
        machines: [sampleMachineState],
        epochId: "hub-epoch-1",
        hubSeq: 43,
      }).machines,
    ).toHaveLength(1);

    expect(
      hubProjectsListParamsSchema.parse({ repoIdentity: "github.com/youranreus/Koto" })
        .repoIdentity,
    ).toBe("github.com/youranreus/Koto");
    expect(
      hubProjectsListResultSchema.parse({
        projects: [sampleProject],
        repoGroups: [
          {
            repoIdentity: "github.com/youranreus/Koto",
            projects: [sampleProject],
            machineIds: ["machine-1"],
          },
        ],
        epochId: "hub-epoch-1",
        hubSeq: 43,
      }).repoGroups,
    ).toHaveLength(1);

    expect(hubSessionsListParamsSchema.parse({ limit: 50, offset: 0 }).limit).toBe(50);
    expect(
      hubSessionsListResultSchema.parse({
        sessions: [],
        totalCount: 0,
        epochId: "hub-epoch-1",
        hubSeq: 43,
      }).totalCount,
    ).toBe(0);

    expect(hubSearchParamsSchema.parse({ query: "websocket", scope: "transcript" }).scope).toBe(
      "transcript",
    );
    expect(
      hubSearchResultSchema.parse({
        query: "websocket",
        hits: [
          {
            kind: "transcript",
            machineId: "machine-1",
            projectId: "proj-1",
            sessionId: "sess-1",
            uri: "koto://machine/machine-1/project/proj-1/session/sess-1",
            sessionTitle: "Fix WSS reconnect",
            repoIdentity: "github.com/youranreus/Koto",
            sessionSeq: 4,
            eventType: "session.assistant_message",
            snippet: "Fixed [websocket] reconnect",
            timestamp: NOW,
            rank: -1.2,
          },
        ],
        totalCount: 1,
        hasMore: false,
        epochId: "hub-epoch-1",
      }).hits,
    ).toHaveLength(1);

    expect(hubSessionTranscriptParamsSchema.parse({ sessionId: "sess-1", limit: 20 }).limit).toBe(
      20,
    );
    expect(
      hubSessionTranscriptResultSchema.parse({
        sessionId: "sess-1",
        machineId: "machine-1",
        entries: [
          {
            sessionId: "sess-1",
            machineId: "machine-1",
            sessionSeq: 1,
            epochId: "machine-epoch-1",
            event: "session.user_message",
            turnId: "turn-1",
            role: "user",
            text: "hello",
            payload: { sessionId: "sess-1", turnId: "turn-1", text: "hello" },
            timestamp: NOW,
          },
        ],
        totalCount: 1,
        hasMore: false,
        nextAfterSeq: 1,
      }).entries,
    ).toHaveLength(1);

    expect(hubSessionDiffSummaryParamsSchema.parse({ sessionId: "sess-1" }).sessionId).toBe(
      "sess-1",
    );
    expect(
      hubSessionDiffSummaryResultSchema.parse({
        machineStatus: "offline",
        stale: true,
      }).stale,
    ).toBe(true);

    expect(
      hubMachineProxyParamsSchema.parse({
        machineId: "machine-1",
        method: "project.file.read",
        params: { projectId: "proj-1", path: "README.md" },
      }).method,
    ).toBe("project.file.read");

    // Backfill batches exceeding 100 events are rejected at protocol level
    const oversizedEvents = Array.from({ length: 101 }, (_, idx) => ({
      type: "event" as const,
      channel: "events",
      event: "machine.status_changed",
      seq: idx + 1,
      epochId: "machine-epoch-1",
      timestamp: NOW,
      payload: {},
    }));
    expect(
      hubMachineSyncBatchParamsSchema.safeParse({
        machineId: "machine-1",
        epochId: "machine-epoch-1",
        priority: "backfill",
        batchId: "batch-over",
        events: oversizedEvents,
      }).success,
    ).toBe(false);
  });

  it("validates cross-Machine Handoff preview, execute, and receive schemas", () => {
    const previewParams = hubSessionHandoffPreviewParamsSchema.parse({
      sourceSessionId: "sess-src-1",
      sourceMachineId: "machine-1",
    });
    expect(previewParams.sourceSessionId).toBe("sess-src-1");

    const sampleSession = {
      sessionId: "sess-src-1",
      projectId: "proj-1",
      machineId: "machine-1",
      harnessId: "antigravity" as const,
      title: "Fix auth",
      cwd: "/Users/dev/koto",
      branch: "feat/auth",
      status: "idle" as const,
      runtimeMode: "approval-required" as const,
      interactionMode: "default" as const,
      origin: "user" as const,
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
      sessionSeq: 4,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: true,
      createdAt: NOW,
      updatedAt: NOW,
      lastActivityAt: NOW,
    };

    const previewResult = hubSessionHandoffPreviewResultSchema.parse({
      sourceSession: sampleSession,
      sourceMachine: sampleMachineState,
      sourceProject: sampleProject,
      sourceMachineOnline: true,
      workspaceVerified: true,
      workspace: {
        cwd: "/Users/dev/koto",
        branch: "feat/auth",
        isGitRepository: true,
        isDirty: true,
        changedFilesCount: 2,
        dirtySummary: " M src/auth.ts\n?? src/tmp.ts",
        unpushedCommitCount: 1,
        sourceMachineOnline: true,
        workspaceVerified: true,
      },
      hasUncommittedChanges: true,
      hasUnpushedCommits: true,
      warnings: ["Uncommitted changes on source Machine", "1 unpushed commit on feat/auth"],
      recommendedTargetProjects: [sampleProject],
      generatedAt: NOW,
    });
    expect(previewResult.hasUncommittedChanges).toBe(true);
    expect(previewResult.hasUnpushedCommits).toBe(true);

    const handoffParams = hubSessionHandoffParamsSchema.parse({
      sourceSessionId: "sess-src-1",
      targetMachineId: "machine-2",
      targetProjectId: "proj-2",
      targetHarnessId: "codex",
      createWorktree: {
        branch: "feat/handoff-auth",
        createBranch: true,
      },
      note: "Continue implementing auth tests",
    });
    expect(handoffParams.targetMachineId).toBe("machine-2");

    const sampleBrief = {
      sourceSessionId: "sess-src-1",
      sourceMachineId: "machine-1",
      sourceMachineName: "Home Mac",
      targetMachineId: "machine-2",
      targetMachineName: "Cloud VPS",
      sourceHarnessId: "antigravity" as const,
      sourceTitle: "Fix auth",
      sourceProjectId: "proj-1",
      sourceCwd: "/Users/dev/koto",
      sourceBranch: "feat/auth",
      workspace: previewResult.workspace,
      recentTranscript: [{ role: "user" as const, text: "Please fix auth", timestamp: NOW }],
      note: "Continue implementing auth tests",
      renderedPrompt: "# Structured Handoff Brief",
      generatedAt: NOW,
    };

    const receiveParams = sessionHandoffReceiveParamsSchema.parse({
      targetProjectId: "proj-2",
      targetHarnessId: "codex",
      handoffSource: {
        sessionId: "sess-src-1",
        machineId: "machine-1",
        machineName: "Home Mac",
        harnessId: "antigravity",
        title: "Fix auth",
        projectId: "proj-1",
        branch: "feat/auth",
      },
      brief: sampleBrief,
      autoStartTurn: true,
    });
    expect(receiveParams.handoffSource.machineId).toBe("machine-1");

    const handoffResult = hubSessionHandoffResultSchema.parse({
      session: {
        ...sampleSession,
        sessionId: "sess-target-2",
        projectId: "proj-2",
        machineId: "machine-2",
        harnessId: "codex",
        origin: "handoff",
        handoffFromSessionId: "sess-src-1",
        handoffSource: receiveParams.handoffSource,
      },
      brief: sampleBrief,
      sourceMachineOnline: true,
      workspaceVerified: true,
      warnings: previewResult.warnings,
      hubEpochId: "hub-epoch-1",
      hubSeq: 55,
    });
    expect(handoffResult.session.handoffFromSessionId).toBe("sess-src-1");
    expect(handoffResult.session.handoffSource?.machineId).toBe("machine-1");
  });
});
