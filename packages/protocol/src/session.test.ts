import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  codingSessionSchema,
  codingSessionStatusSchema,
  harnessCapabilitiesSchema,
  harnessIdSchema,
  interactionModeSchema,
  sessionCancelParamsSchema,
  sessionCancelResultSchema,
  sessionCreateParamsSchema,
  sessionCreateResultSchema,
  sessionEphemeralEventTypeSchema,
  sessionEventTypeSchema,
  sessionOriginSchema,
  sessionPromptParamsSchema,
  sessionPromptResultSchema,
  sessionResyncRequiredPayloadSchema,
  sessionSnapshotSchema,
  sessionSubscribeAckResultSchema,
  toolCallStatusSchema,
  turnDraftSnapshotPayloadSchema,
  turnStatusSchema,
} from "./index.ts";

interface SessionGoldenVectors {
  sessionSnapshots: Array<{ name: string; snapshot: unknown }>;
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
});
