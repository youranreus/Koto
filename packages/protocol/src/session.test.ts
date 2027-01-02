import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  codingSessionSchema,
  codingSessionStatusSchema,
  diffFileStatusSchema,
  handoffBriefSchema,
  handoffSourceSummarySchema,
  handoffTranscriptRoleSchema,
  harnessCapabilitiesSchema,
  harnessIdSchema,
  interactionModeSchema,
  machineEventTypeSchema,
  planStepStatusSchema,
  runtimeRequestDecisionSchema,
  runtimeRequestKindSchema,
  runtimeRequestSchema,
  runtimeRequestStatusSchema,
  sessionCancelParamsSchema,
  sessionCancelResultSchema,
  sessionCreateParamsSchema,
  sessionCreateResultSchema,
  sessionDeletedPayloadSchema,
  sessionDeleteParamsSchema,
  sessionDeleteResultSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionEphemeralEventTypeSchema,
  sessionEventTypeSchema,
  sessionHandoffParamsSchema,
  sessionHandoffReceivedPayloadSchema,
  sessionHandoffResultSchema,
  sessionOriginSchema,
  sessionPlanUpdatedPayloadSchema,
  sessionPromptParamsSchema,
  sessionPromptResultSchema,
  sessionRenameParamsSchema,
  sessionRenameResultSchema,
  sessionReopenParamsSchema,
  sessionReopenResultSchema,
  sessionResyncRequiredPayloadSchema,
  sessionRuntimeRequestRespondParamsSchema,
  sessionRuntimeRequestRespondResultSchema,
  sessionSettleParamsSchema,
  sessionSettleResultSchema,
  sessionSnapshotSchema,
  sessionStrategyUpdateParamsSchema,
  sessionSubscribeAckResultSchema,
  sessionTelemetryUpdatedPayloadSchema,
  sessionUserMessagePayloadSchema,
  toolCallStatusSchema,
  turnDraftSnapshotPayloadSchema,
  turnStatusSchema,
} from "./index.ts";

interface SessionGoldenVectors {
  sessionSnapshots: Array<{ name: string; snapshot: unknown }>;
  sessionRichEvents: {
    planUpdated: unknown;
    telemetryUpdated: unknown;
    diffUpdated: unknown;
    steeredUserMessage: unknown;
  };
}

const fixturesPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/golden-vectors.json",
);

describe("@koto/protocol Coding Session, strategy, and streaming schemas", () => {
  it("validates orthogonal strategy enums, capabilities, and session RPC schemas", () => {
    expect(harnessIdSchema.parse("antigravity")).toBe("antigravity");
    expect(interactionModeSchema.parse("plan")).toBe("plan");
    expect(sessionOriginSchema.parse("mind")).toBe("mind");
    expect(codingSessionStatusSchema.parse("interrupted")).toBe("interrupted");
    expect(turnStatusSchema.parse("queued")).toBe("queued");
    expect(toolCallStatusSchema.parse("in_progress")).toBe("in_progress");
    expect(sessionEventTypeSchema.parse("session.turn.completed")).toBe("session.turn.completed");
    expect(sessionEphemeralEventTypeSchema.parse("turn_draft_snapshot")).toBe(
      "turn_draft_snapshot",
    );

    const caps = harnessCapabilitiesSchema.parse({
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
      rewindCheckpoint: false,
    });
    expect(caps.steerTurn).toBe(false);

    const session = codingSessionSchema.parse({
      sessionId: "sess-1",
      projectId: "proj-1",
      machineId: "mach-1",
      harnessId: "antigravity",
      title: "Test Session",
      cwd: "/tmp/repo",
      status: "idle",
      runtimeMode: "approval-required",
      interactionMode: "default",
      origin: "user",
      capabilities: caps,
      sessionSeq: 0,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: true,
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
      lastActivityAt: "2026-12-10T10:00:00.000Z",
    });

    expect(
      sessionCreateParamsSchema.parse({
        projectId: "proj-1",
        harnessId: "antigravity",
        runtimeMode: "auto-accept-edits",
        interactionMode: "plan",
      }).interactionMode,
    ).toBe("plan");

    expect(
      sessionCreateResultSchema.parse({
        session,
        epochId: "epoch-1",
        machineSeq: 3,
        sessionSeq: 0,
      }).machineSeq,
    ).toBe(3);

    expect(
      sessionPromptParamsSchema.parse({
        sessionId: "sess-1",
        prompt: "hello",
      }).prompt,
    ).toBe("hello");

    expect(
      sessionPromptResultSchema.parse({
        sessionId: "sess-1",
        turn: {
          turnId: "turn-1",
          sessionId: "sess-1",
          status: "queued",
          prompt: "hello",
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: "2026-12-10T10:00:01.000Z",
        },
        queued: true,
        epochId: "epoch-1",
        sessionSeq: 2,
      }).queued,
    ).toBe(true);

    expect(sessionCancelParamsSchema.parse({ sessionId: "sess-1" }).sessionId).toBe("sess-1");
    expect(
      sessionCancelResultSchema.parse({
        sessionId: "sess-1",
        turnId: "turn-1",
        cancelled: true,
        epochId: "epoch-1",
        sessionSeq: 3,
      }).cancelled,
    ).toBe(true);

    expect(
      sessionSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "incremental",
        epochId: "epoch-1",
        sessionId: "sess-1",
        sessionSeq: 5,
        replayCount: 3,
        hasActiveTurn: true,
      }).hasActiveTurn,
    ).toBe(true);
  });

  it("round-trips session snapshot and turn_draft_snapshot golden vectors losslessly", () => {
    const vectors = JSON.parse(readFileSync(fixturesPath, "utf8")) as SessionGoldenVectors;
    expect(vectors.sessionSnapshots.length).toBeGreaterThan(0);

    for (const entry of vectors.sessionSnapshots) {
      const parsed = sessionSnapshotSchema.parse(entry.snapshot);
      expect(JSON.parse(JSON.stringify(parsed)), entry.name).toEqual(entry.snapshot);
      if (parsed.draftSnapshot !== undefined) {
        const draft = turnDraftSnapshotPayloadSchema.parse(parsed.draftSnapshot);
        expect(draft.chunkIndex).toBe(7);
      }

      const resync = sessionResyncRequiredPayloadSchema.parse({
        reason: "lag_exceeded",
        expectedEpochId: parsed.epochId,
        requestedEpochId: parsed.epochId,
        sessionId: parsed.session.sessionId,
        latestSessionSeq: parsed.sessionSeq,
        snapshot: parsed,
      });
      expect(resync.latestSessionSeq).toBe(parsed.sessionSeq);
    }
  });

  it("validates Runtime Request entities, decisions, and respond/strategy RPC schemas", () => {
    expect(runtimeRequestKindSchema.parse("permission")).toBe("permission");
    expect(runtimeRequestKindSchema.parse("elicitation")).toBe("elicitation");
    expect(runtimeRequestStatusSchema.parse("pending")).toBe("pending");
    expect(runtimeRequestStatusSchema.parse("resolved")).toBe("resolved");
    expect(runtimeRequestStatusSchema.parse("cancelled")).toBe("cancelled");
    expect(runtimeRequestDecisionSchema.parse("accept")).toBe("accept");
    expect(runtimeRequestDecisionSchema.parse("acceptForSession")).toBe("acceptForSession");
    expect(runtimeRequestDecisionSchema.parse("acceptAlways")).toBe("acceptAlways");
    expect(runtimeRequestDecisionSchema.parse("decline")).toBe("decline");

    const req = runtimeRequestSchema.parse({
      requestId: "rr-1",
      sessionId: "sess-1",
      turnId: "turn-1",
      kind: "elicitation",
      status: "pending",
      title: "Select target environment",
      message: "Which environment should be deployed?",
      options: [
        { optionId: "staging", name: "Staging", kind: "choice" },
        { optionId: "prod", name: "Production", kind: "choice" },
      ],
      requestedSchema: {
        type: "object",
        properties: { env: { type: "string" } },
      },
      createdAt: "2026-12-10T10:02:00.000Z",
    });
    expect(req.kind).toBe("elicitation");

    const respondParams = sessionRuntimeRequestRespondParamsSchema.parse({
      sessionId: "sess-1",
      requestId: "rr-1",
      decision: "acceptForSession",
      selectedOptionId: "staging",
      responsePayload: { env: "staging" },
    });
    expect(respondParams.decision).toBe("acceptForSession");

    const respondResult = sessionRuntimeRequestRespondResultSchema.parse({
      sessionId: "sess-1",
      request: {
        ...req,
        status: "resolved",
        decision: "acceptForSession",
        selectedOptionId: "staging",
        responsePayload: { env: "staging" },
        resolvedByClientActionId: "act-rr-1",
        resolutionReason: "user_decision",
        resolvedAt: "2026-12-10T10:02:05.000Z",
      },
      epochId: "epoch-1",
      sessionSeq: 9,
    });
    expect(respondResult.request.status).toBe("resolved");

    const strategyParams = sessionStrategyUpdateParamsSchema.parse({
      sessionId: "sess-1",
      runtimeMode: "auto-accept-edits",
      interactionMode: "plan",
    });
    expect(strategyParams.runtimeMode).toBe("auto-accept-edits");
  });

  it("preserves generation speed without TTFT and distinguishes a reset from unrelated telemetry", () => {
    const event = { sessionId: "s", turnId: "t", updatedAt: "2027-01-02T00:00:00Z" };
    const speed = { turnId: "t", tps: 10, generationMs: 500, outputTokens: 5, estimated: false };
    for (const generationSpeed of [speed, null]) {
      const update = { ...event, generationSpeed };
      expect(sessionTelemetryUpdatedPayloadSchema.parse(update)).toEqual(update);
    }
    expect(sessionTelemetryUpdatedPayloadSchema.parse(event)).toEqual(event);
  });

  it("validates Todo/Plan, Context/Quota Telemetry, Diff Summary, and steered user message golden vectors", () => {
    expect(sessionEventTypeSchema.parse("session.plan.updated")).toBe("session.plan.updated");
    expect(sessionEventTypeSchema.parse("session.telemetry.updated")).toBe(
      "session.telemetry.updated",
    );
    expect(sessionEventTypeSchema.parse("session.diff.updated")).toBe("session.diff.updated");
    expect(planStepStatusSchema.parse("in_progress")).toBe("in_progress");
    expect(diffFileStatusSchema.parse("renamed")).toBe("renamed");

    const vectors = JSON.parse(readFileSync(fixturesPath, "utf8")) as SessionGoldenVectors;
    const plan = sessionPlanUpdatedPayloadSchema.parse(vectors.sessionRichEvents.planUpdated);
    expect(plan.steps).toHaveLength(3);
    expect(plan.steps[1]?.status).toBe("in_progress");

    const telemetry = sessionTelemetryUpdatedPayloadSchema.parse(
      vectors.sessionRichEvents.telemetryUpdated,
    );
    expect(telemetry.tokenUsage?.totalTokens).toBe(12450);
    expect(telemetry.quota?.primary?.usedPercent).toBe(24.5);

    const diff = sessionDiffUpdatedPayloadSchema.parse(vectors.sessionRichEvents.diffUpdated);
    expect(diff.files).toHaveLength(2);
    expect(diff.totalAdditions).toBe(194);
    expect(diff.totalDeletions).toBe(2);

    const steered = sessionUserMessagePayloadSchema.parse(
      vectors.sessionRichEvents.steeredUserMessage,
    );
    expect(steered.steered).toBe(true);
  });

  it("validates Handoff RPC params, result, brief, lineage source summary, and session.handoff.received event", () => {
    expect(sessionEventTypeSchema.parse("session.handoff.received")).toBe(
      "session.handoff.received",
    );
    expect(handoffTranscriptRoleSchema.parse("assistant")).toBe("assistant");

    const sourceSummary = handoffSourceSummarySchema.parse({
      sessionId: "sess-src-1",
      harnessId: "antigravity",
      title: "Fix auth retry",
      projectId: "proj-1",
      branch: "feat/auth-retry",
    });
    expect(sourceSummary.harnessId).toBe("antigravity");

    const params = sessionHandoffParamsSchema.parse({
      sourceSessionId: "sess-src-1",
      targetHarnessId: "codex",
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      createWorktree: {
        branch: "feat/codex-continuation",
        createBranch: true,
        baseBranch: "main",
      },
      note: "Continue implementing retry backoff and add unit tests.",
    });
    expect(params.targetHarnessId).toBe("codex");
    expect(params.createWorktree?.branch).toBe("feat/codex-continuation");

    const brief = handoffBriefSchema.parse({
      sourceSessionId: "sess-src-1",
      sourceHarnessId: "antigravity",
      sourceTitle: "Fix auth retry",
      sourceProjectId: "proj-1",
      sourceCwd: "/tmp/repo",
      sourceBranch: "feat/auth-retry",
      workspace: {
        cwd: "/tmp/repo",
        branch: "feat/auth-retry",
        isGitRepository: true,
        isDirty: true,
        changedFilesCount: 2,
        dirtySummary: " M src/auth.ts\n?? src/auth.test.ts",
        unpushedCommitCount: 1,
      },
      recentTranscript: [
        {
          role: "user",
          text: "Add exponential backoff to token refresh.",
          turnId: "turn-1",
          timestamp: "2026-12-10T10:00:00.000Z",
        },
        {
          role: "assistant",
          text: "Updated src/auth.ts with jittered backoff.",
          turnId: "turn-1",
          timestamp: "2026-12-10T10:01:00.000Z",
        },
      ],
      note: "Continue implementing retry backoff and add unit tests.",
      renderedPrompt: "# Handoff Brief\n...",
      generatedAt: "2026-12-10T10:05:00.000Z",
    });

    const receivedPayload = sessionHandoffReceivedPayloadSchema.parse({
      sessionId: "sess-dst-1",
      brief,
    });
    expect(receivedPayload.brief.sourceHarnessId).toBe("antigravity");

    const targetSession = codingSessionSchema.parse({
      sessionId: "sess-dst-1",
      projectId: "proj-1",
      machineId: "mach-1",
      harnessId: "codex",
      title: "Fix auth retry (Codex)",
      cwd: "/tmp/repo",
      branch: "feat/codex-continuation",
      status: "running",
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      origin: "handoff",
      handoffFromSessionId: "sess-src-1",
      handoffSource: sourceSummary,
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: true,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
      sessionSeq: 2,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: true,
      createdAt: "2026-12-10T10:05:00.000Z",
      updatedAt: "2026-12-10T10:05:00.000Z",
      lastActivityAt: "2026-12-10T10:05:00.000Z",
    });

    const result = sessionHandoffResultSchema.parse({
      session: targetSession,
      brief,
      epochId: "epoch-1",
      machineSeq: 12,
      sessionSeq: 2,
    });
    expect(result.session.handoffFromSessionId).toBe("sess-src-1");
    expect(result.session.handoffSource?.harnessId).toBe("antigravity");
  });

  it("validates settled status, session.deleted event, and settle/reopen/delete/rename RPC schemas", () => {
    expect(codingSessionStatusSchema.parse("settled")).toBe("settled");
    expect(codingSessionStatusSchema.parse("archived")).toBe("archived");
    expect(machineEventTypeSchema.parse("session.deleted")).toBe("session.deleted");

    const settledSession = codingSessionSchema.parse({
      sessionId: "sess-life-1",
      projectId: "proj-1",
      machineId: "mach-1",
      harnessId: "antigravity",
      title: "Fix sidebar settle flow",
      cwd: "/tmp/repo",
      branch: "feat/session-lifecycle",
      status: "settled",
      runtimeMode: "approval-required",
      interactionMode: "default",
      origin: "user",
      capabilities: {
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
        rewindCheckpoint: false,
      },
      sessionSeq: 4,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: false,
      createdAt: "2026-12-11T10:00:00.000Z",
      updatedAt: "2026-12-11T10:05:00.000Z",
      lastActivityAt: "2026-12-11T10:04:00.000Z",
    });

    expect(sessionSettleParamsSchema.parse({ sessionId: "sess-life-1" }).sessionId).toBe(
      "sess-life-1",
    );
    expect(
      sessionSettleResultSchema.parse({
        session: settledSession,
        epochId: "epoch-1",
        machineSeq: 20,
        sessionSeq: 4,
      }).session.status,
    ).toBe("settled");

    expect(sessionReopenParamsSchema.parse({ sessionId: "sess-life-1" }).sessionId).toBe(
      "sess-life-1",
    );
    expect(
      sessionReopenResultSchema.parse({
        session: { ...settledSession, status: "idle" },
        epochId: "epoch-1",
        machineSeq: 21,
        sessionSeq: 4,
      }).session.status,
    ).toBe("idle");

    expect(
      sessionRenameParamsSchema.parse({
        sessionId: "sess-life-1",
        title: "Updated session title",
      }).title,
    ).toBe("Updated session title");
    expect(
      sessionRenameResultSchema.parse({
        session: { ...settledSession, title: "Updated session title" },
        epochId: "epoch-1",
        machineSeq: 22,
        sessionSeq: 4,
      }).session.title,
    ).toBe("Updated session title");

    expect(
      sessionDeleteParamsSchema.parse({
        sessionId: "sess-life-1",
        removeWorktree: true,
        forceRemoveWorktree: false,
      }),
    ).toEqual({
      sessionId: "sess-life-1",
      removeWorktree: true,
      forceRemoveWorktree: false,
    });
    expect(
      sessionDeleteResultSchema.parse({
        sessionId: "sess-life-1",
        deleted: true,
        worktreeRemoved: true,
        removedWorktreeId: "wt-1",
        epochId: "epoch-1",
        machineSeq: 23,
      }).worktreeRemoved,
    ).toBe(true);

    expect(
      sessionDeletedPayloadSchema.parse({
        sessionId: "sess-life-1",
        projectId: "proj-1",
        machineId: "mach-1",
        worktreeId: "wt-1",
        removedWorktree: true,
      }).removedWorktree,
    ).toBe(true);
  });
});
