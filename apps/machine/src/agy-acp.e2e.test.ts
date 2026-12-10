import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  EventFrame,
  SessionCreateResult,
  SessionPromptResult,
  SessionSnapshot,
} from "@koto/protocol";
import { LocalLoopbackAdapter, sessionChannel } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";

const runRealAgyE2E = process.env.KOTO_REAL_AGY_E2E === "1";

async function waitFor(predicate: () => boolean, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Timed out waiting for condition");
}

/**
 * Local E2E test entry point against real `agy acp` (Antigravity).
 * Run manually on a machine with `agy` installed and authenticated:
 *   KOTO_REAL_AGY_E2E=1 pnpm test apps/machine/src/agy-acp.e2e.test.ts
 */
describe.skipIf(!runRealAgyE2E)("Real agy acp end-to-end loopback smoke test", () => {
  const tempDirs: string[] = [];
  const daemons: MachineDaemon[] = [];

  afterEach(async () => {
    while (daemons.length > 0) {
      const d = daemons.pop();
      if (d) {
        await d.shutdown({ drainTimeoutMs: 5_000 });
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("creates a Coding Session with real agy acp, verifies streaming output, and replays sessionSeq across disconnect/reconnect with zero drops", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "koto-real-agy-daemon-"));
    const projectDir = mkdtempSync(join(tmpdir(), "koto-real-agy-proj-"));
    tempDirs.push(baseDir, projectDir);

    const daemon = new MachineDaemon({ baseDir, port: 0 });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const adapter1 = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn1 = await adapter1.connect();
    const mux1 = conn1.createStreamMux();

    const reg = (await mux1.request("project.register", {
      rootPath: projectDir,
      name: "RealAgyTest",
    })) as { project: { projectId: string } };

    const created = (await mux1.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        harnessId: "antigravity",
        title: "Real agy acp smoke",
      },
      { clientActionId: "real-agy-create-1" },
    )) as SessionCreateResult;

    const sessionId = created.session.sessionId;
    expect(created.session.harnessSessionId).toBeTruthy();

    const events: EventFrame[] = [];
    const ephemerals: Array<{ event: string }> = [];
    mux1.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    mux1.onEphemeral((ep) => {
      if (ep.channel === sessionChannel(sessionId)) {
        ephemerals.push({ event: ep.event });
      }
    });
    await mux1.subscribe({
      id: "sub-real-agy-1",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const promptRes = (await mux1.request(
      "session.prompt",
      {
        sessionId,
        prompt: "Reply with exactly: PONG",
      },
      { clientActionId: "real-agy-prompt-1" },
    )) as SessionPromptResult;

    await waitFor(
      () =>
        events.some(
          (e) =>
            (e.event === "session.turn.completed" || e.event === "session.turn.failed") &&
            e.payload.turnId === promptRes.turn.turnId,
        ),
      60_000,
    );

    expect(
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === promptRes.turn.turnId,
      ),
    ).toBe(true);
    expect(events.some((e) => e.event === "session.assistant_message")).toBe(true);

    // Verify streaming ephemeral deltas were emitted before turn completion
    const streamingDeltaEvents = new Set([
      "turn.text_delta",
      "turn.thinking_delta",
      "turn.tool_call_delta",
    ]);
    expect(ephemerals.some((ep) => streamingDeltaEvents.has(ep.event))).toBe(true);

    const allSeqsFromClient1 = events.map((e) => e.seq);
    const finalSeq = Math.max(...allSeqsFromClient1);
    const turnStartedEvent = events.find(
      (e) => e.event === "session.turn.started" && e.payload.turnId === promptRes.turn.turnId,
    );
    const resumeAfterSeq = turnStartedEvent?.seq ?? allSeqsFromClient1[0] ?? 0;

    // Disconnect client1 and reconnect client2 to verify contiguous sessionSeq replay with zero drops
    await conn1.close();

    const adapter2 = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn2 = await adapter2.connect();
    const mux2 = conn2.createStreamMux();

    const replayedEvents: EventFrame[] = [];
    mux2.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        replayedEvents.push(ev);
      }
    });
    await mux2.subscribe({
      id: "sub-real-agy-2",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: resumeAfterSeq,
    });

    await waitFor(() => replayedEvents.some((e) => e.seq === finalSeq), 15_000);

    const expectedTailSeqs = allSeqsFromClient1.filter((s) => s > resumeAfterSeq);
    expect(replayedEvents.map((e) => e.seq)).toEqual(expectedTailSeqs);
    expect(replayedEvents.some((e) => e.event === "session.assistant_message")).toBe(true);
    expect(
      replayedEvents.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === promptRes.turn.turnId,
      ),
    ).toBe(true);

    const snap = (await mux2.request("session.snapshot", {
      sessionId,
    })) as SessionSnapshot;
    expect(snap.sessionSeq).toBe(finalSeq);
    expect(snap.session.status).toBe("idle");

    await conn2.close();
  }, 90_000);
});
