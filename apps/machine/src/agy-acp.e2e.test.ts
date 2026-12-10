import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventFrame, SessionCreateResult, SessionPromptResult } from "@koto/protocol";
import { LocalLoopbackAdapter, sessionChannel } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";

const runRealAgyE2E = process.env.KOTO_REAL_AGY_E2E === "1";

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

  it("creates a Coding Session with real agy acp, streams a reply, and persists sessionSeq events", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "koto-real-agy-daemon-"));
    const projectDir = mkdtempSync(join(tmpdir(), "koto-real-agy-proj-"));
    tempDirs.push(baseDir, projectDir);

    const daemon = new MachineDaemon({ baseDir, port: 0 });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux();

    const reg = (await mux.request("project.register", {
      rootPath: projectDir,
      name: "RealAgyTest",
    })) as { project: { projectId: string } };

    const created = (await mux.request(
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
    mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await mux.subscribe({
      id: "sub-real-agy",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const promptRes = (await mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "Reply with exactly: PONG",
      },
      { clientActionId: "real-agy-prompt-1" },
    )) as SessionPromptResult;

    const deadline = Date.now() + 60_000;
    while (
      Date.now() < deadline &&
      !events.some(
        (e) =>
          (e.event === "session.turn.completed" || e.event === "session.turn.failed") &&
          e.payload.turnId === promptRes.turn.turnId,
      )
    ) {
      await new Promise((r) => setTimeout(r, 100));
    }

    expect(
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === promptRes.turn.turnId,
      ),
    ).toBe(true);
    expect(events.some((e) => e.event === "session.assistant_message")).toBe(true);

    await conn.close();
  }, 90_000);
});
