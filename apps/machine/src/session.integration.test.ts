import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  EphemeralFrame,
  EventFrame,
  ResFrame,
  SessionCancelResult,
  SessionCreateResult,
  SessionGetResult,
  SessionPromptResult,
  SessionResyncRequiredPayload,
  SessionSubscribeAckResult,
  TurnDraftSnapshotPayload,
} from "@koto/protocol";
import { LocalLoopbackAdapter, type StreamMux, sessionChannel } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon, type MachineDaemonOptions } from "./daemon.ts";
import { MachineStore } from "./store.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const FAKE_ACP_SCRIPT = resolve(currentDir, "harness/fake-acp-server.mjs");

async function waitFor<T>(
  fn: () => T | undefined | false,
  timeoutMs = 5_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe("AcpHarnessAdapter & Coding Session end-to-end loopback integration", () => {
  const tempDirs: string[] = [];
  const daemons: MachineDaemon[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function startFakeAcpDaemon(overrides?: Partial<MachineDaemonOptions>) {
    const baseDir = makeTempDir("koto-acp-daemon-");
    const projectDir = makeTempDir("koto-acp-proj-");
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SCRIPT],
      },
      shellCapturer: async () => ({
        HTTPS_PROXY: "http://proxy.koto.internal:8080",
      }),
      ...overrides,
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    return { baseDir, projectDir, daemon, discovery };
  }

  async function connectClient(wsUrl: string, token: string) {
    const adapter = new LocalLoopbackAdapter({
      url: wsUrl,
      token,
    });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux();
    return { conn, mux };
  }

  async function subscribeSession(
    mux: StreamMux,
    params: { id: string; channel: string; epochId: string; afterSeq: number },
  ): Promise<ResFrame> {
    const waitRes = new Promise<ResFrame>((resolveRes, rejectRes) => {
      const timer = setTimeout(() => {
        off();
        rejectRes(new Error(`Timed out waiting for sub ack ${params.id}`));
      }, 5_000);
      const off = mux.onControlFrame((frame) => {
        if (frame.type === "res" && frame.id === params.id) {
          clearTimeout(timer);
          off();
          resolveRes(frame);
        }
      });
    });
    await mux.subscribe(params);
    return waitRes;
  }

  afterEach(async () => {
    while (daemons.length > 0) {
      const d = daemons.pop();
      if (d) {
        await d.shutdown({ drainTimeoutMs: 2_000 });
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("streams thinking, text, and tool calls, then reconnects mid-turn via sessionSeq + turn_draft_snapshot with zero lost frames", async () => {
    const { projectDir, discovery } = await startFakeAcpDaemon({
      streamThrottleIntervalMs: 15,
    });
    const c1 = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await c1.mux.request("project.register", {
      rootPath: projectDir,
      name: "DemoProj",
    })) as { project: { projectId: string } };

    const createRes = (await c1.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        harnessId: "antigravity",
        title: "Streaming Loop Test",
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
      { clientActionId: "act-create-1" },
    )) as SessionCreateResult;

    const sessionId = createRes.session.sessionId;
    expect(createRes.session.harnessId).toBe("antigravity");
    expect(createRes.session.harnessLoaded).toBe(true);
    expect(createRes.session.capabilities.resumeSession).toBe(true);
    expect(createRes.session.capabilities.steerTurn).toBe(false);

    // Subscribe client 1 to session:<sessionId>
    const c1Events: EventFrame[] = [];
    const c1Ephemerals: EphemeralFrame[] = [];
    c1.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        c1Events.push(ev);
      }
    });
    c1.mux.onEphemeral((ep) => {
      if (ep.channel === sessionChannel(sessionId)) {
        c1Ephemerals.push(ep);
      }
    });

    const subRes1 = await subscribeSession(c1.mux, {
      id: "sub-1",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });
    expect(subRes1.ok).toBe(true);
    const subAck1 = subRes1.result as unknown as SessionSubscribeAckResult;
    expect(subAck1.status).toBe("subscribed");
    expect(subAck1.mode).toBe("up_to_date");

    // Start a slow streaming turn
    const promptRes = (await c1.mux.request(
      "session.prompt",
      { sessionId, prompt: "SLOW_STREAM" },
      { clientActionId: "act-prompt-slow" },
    )) as SessionPromptResult;
    expect(promptRes.queued).toBe(false);

    // Wait until at least one text delta + tool_call arrive on client 1
    await waitFor(
      () =>
        c1Ephemerals.some((f) => f.event === "turn.text_delta") &&
        c1Events.some((e) => e.event === "session.tool_call"),
    );

    // Capture client 1's last seen sessionSeq, then abruptly disconnect client 1 mid-turn!
    const lastSeqBeforeDisconnect = c1Events[c1Events.length - 1]?.seq ?? 0;
    expect(lastSeqBeforeDisconnect).toBeGreaterThanOrEqual(2);
    await c1.conn.close();

    // Connect a second client (simulating reconnect) with afterSeq = 1 (behind!)
    const c2 = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const c2Events: EventFrame[] = [];
    const c2Ephemerals: EphemeralFrame[] = [];
    c2.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        c2Events.push(ev);
      }
    });
    c2.mux.onEphemeral((ep) => {
      if (ep.channel === sessionChannel(sessionId)) {
        c2Ephemerals.push(ep);
      }
    });

    const subRes2 = await subscribeSession(c2.mux, {
      id: "sub-2",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 1,
    });
    expect(subRes2.ok).toBe(true);
    const subAck2 = subRes2.result as unknown as SessionSubscribeAckResult;
    expect(subAck2.mode).toBe("incremental");
    expect(subAck2.hasActiveTurn).toBe(true);

    // Wait for turn completion on reconnected client
    await waitFor(() => c2Events.some((e) => e.event === "session.turn.completed"));

    // Verify first ephemeral frame delivered to c2 is turn_draft_snapshot!
    const draftFrame = c2Ephemerals.find((f) => f.event === "turn_draft_snapshot");
    expect(draftFrame).toBeDefined();
    const draftPayload = draftFrame?.payload as unknown as TurnDraftSnapshotPayload;
    expect(draftPayload.turnId).toBe(promptRes.turn.turnId);

    // Reconstruct full streamed text from draftSnapshot + subsequent turn.text_delta chunks
    const subsequentText = c2Ephemerals
      .filter(
        (f) =>
          f.event === "turn.text_delta" && (f.chunkIndex ?? 0) > (draftPayload.chunkIndex ?? 0),
      )
      .map((f) => String(f.payload.delta ?? ""))
      .join("");
    const reconstructedText = draftPayload.text + subsequentText;
    expect(reconstructedText).toBe("chunk-1 chunk-2 chunk-3 chunk-4 chunk-5");

    // Verify strict monotonic sessionSeq and authoritative persisted assistant_message & tool_call.updated
    const seqs = c2Events.map((e) => e.seq);
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]).toBe((seqs[i - 1] ?? 0) + 1);
    }
    const assistantMsg = c2Events.find((e) => e.event === "session.assistant_message");
    expect(assistantMsg?.payload.text).toBe("chunk-1 chunk-2 chunk-3 chunk-4 chunk-5");
    expect(c2Events.some((e) => e.event === "session.thinking")).toBe(true);
    expect(c2Events.some((e) => e.event === "session.tool_call.updated")).toBe(true);

    await c2.conn.close();
  });

  it("queues concurrent prompts when steerTurn is absent, supports cancellation, and enforces 24h clientActionId idempotency", async () => {
    const { projectDir, discovery } = await startFakeAcpDaemon();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    // 1. Idempotent session.create
    const create1 = (await client.mux.request(
      "session.create",
      { projectId: regRes.project.projectId, title: "Queue Test" },
      { clientActionId: "idemp-create-1" },
    )) as SessionCreateResult;
    const create2 = (await client.mux.request(
      "session.create",
      { projectId: regRes.project.projectId, title: "Queue Test" },
      { clientActionId: "idemp-create-1" },
    )) as SessionCreateResult;
    expect(create2.session.sessionId).toBe(create1.session.sessionId);

    const sessionId = create1.session.sessionId;
    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await subscribeSession(client.mux, {
      id: "sub-queue",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // 2. Start turn 1 (slow), immediately send turn 2 -> should be queued, then replay same clientActionId -> deduplicated!
    const turn1 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "SLOW_STREAM" },
      { clientActionId: "idemp-prompt-1" },
    )) as SessionPromptResult;
    expect(turn1.queued).toBe(false);

    const turn2 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "Follow-up task" },
      { clientActionId: "idemp-prompt-2" },
    )) as SessionPromptResult;
    expect(turn2.queued).toBe(true);
    expect(turn2.turn.status).toBe("queued");

    const turn2Dup = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "Follow-up task" },
      { clientActionId: "idemp-prompt-2" },
    )) as SessionPromptResult;
    expect(turn2Dup.turn.turnId).toBe(turn2.turn.turnId);

    // 3. Cancel active turn 1 -> turn 1 transitions to cancelled, and queued turn 2 runs next!
    const cancelRes = (await client.mux.request(
      "session.cancel",
      { sessionId },
      { clientActionId: "idemp-cancel-1" },
    )) as SessionCancelResult;
    expect(cancelRes.cancelled).toBe(true);
    expect(cancelRes.turnId).toBe(turn1.turn.turnId);

    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.cancelled" && e.payload.turnId === turn1.turn.turnId,
      ),
    );
    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn2.turn.turnId,
      ),
    );

    // Verify turn 2 produced its assistant reply and there are no duplicate turns
    const turn2Reply = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn2.turn.turnId,
    );
    expect(turn2Reply?.payload.text).toBe("Reply: Follow-up task");

    await client.conn.close();
  });

  it("unloads idle child process after timeout and transparently resumes on next prompt", async () => {
    const { projectDir, discovery } = await startFakeAcpDaemon({
      sessionIdleUnloadMs: 120,
    });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    const createRes = (await client.mux.request("session.create", {
      projectId: regRes.project.projectId,
      title: "Idle Unload Test",
    })) as SessionCreateResult;
    const sessionId = createRes.session.sessionId;

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await subscribeSession(client.mux, {
      id: "sub-queue",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // Wait for idle timeout to unload underlying ACP subprocess
    await waitFor(() => events.some((e) => e.event === "session.harness.unloaded"));

    const afterUnload = (await client.mux.request("session.get", {
      sessionId,
    })) as SessionGetResult;
    expect(afterUnload.session.harnessLoaded).toBe(false);

    // Send a prompt -> should transparently resume and reply with "[resumed] "
    const promptRes = (await client.mux.request("session.prompt", {
      sessionId,
      prompt: "Continue after sleep",
    })) as SessionPromptResult;

    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === promptRes.turn.turnId,
      ),
    );

    expect(events.some((e) => e.event === "session.harness.resumed")).toBe(true);
    const reply = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === promptRes.turn.turnId,
    );
    expect(reply?.payload.text).toBe("[resumed] Reply: Continue after sleep");

    await client.conn.close();
  });

  it("marks running turn as interrupted on ACP subprocess crash (never silently replaying) and recovers on boot", async () => {
    const { baseDir, projectDir, daemon, discovery } = await startFakeAcpDaemon();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    const createRes = (await client.mux.request("session.create", {
      projectId: regRes.project.projectId,
      title: "Crash Test",
    })) as SessionCreateResult;
    const sessionId = createRes.session.sessionId;

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await subscribeSession(client.mux, {
      id: "sub-queue",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const promptRes = (await client.mux.request("session.prompt", {
      sessionId,
      prompt: "CRASH_NOW",
    })) as SessionPromptResult;

    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.interrupted" && e.payload.turnId === promptRes.turn.turnId,
      ),
    );

    const afterCrash = (await client.mux.request("session.get", {
      sessionId,
    })) as SessionGetResult;
    expect(afterCrash.session.status).toBe("interrupted");
    expect(afterCrash.session.harnessLoaded).toBe(false);
    expect(afterCrash.activeTurn).toBeUndefined();

    // Ensure no silent replay happened (only 1 turn.started event)
    expect(events.filter((e) => e.event === "session.turn.started")).toHaveLength(1);

    await client.conn.close();
    await daemon.shutdown({ drainTimeoutMs: 1_000 });

    // Also test daemon boot crash recovery: simulate a persisted `running` turn left in SQLite
    const store = new MachineStore({
      dbPath: join(baseDir, "userdata", "machine.db"),
      machineId: discovery.machineId,
    });
    store.enqueueSessionTurn({
      sessionId,
      prompt: "Orphaned turn before daemon crash",
      runtimeMode: "approval-required",
      interactionMode: "default",
      queued: false,
    });
    const recoveries = store.recoverInterruptedSessionsOnBoot();
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]?.sessionId).toBe(sessionId);
    expect(store.getSession(sessionId)?.status).toBe("interrupted");
    expect(store.getActiveTurn(sessionId)).toBeUndefined();
    store.close();
  });

  it("passes merged shell env to ACP child, wires permission request seam, drains active turns on shutdown, and enforces resync_required on lag > 500", async () => {
    const permissionRequests: string[] = [];
    const { projectDir, daemon, discovery } = await startFakeAcpDaemon({
      sessionMaxCatchupLag: 2,
      onPermissionRequest: async (_sessionId, _turnId, req) => {
        permissionRequests.push(req.toolCall.toolCallId);
        return { outcome: "selected", optionId: "allow_once" };
      },
    });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    const createRes = (await client.mux.request("session.create", {
      projectId: regRes.project.projectId,
      title: "Env & Permission Test",
    })) as SessionCreateResult;
    const sessionId = createRes.session.sessionId;

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await subscribeSession(client.mux, {
      id: "sub-queue",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // 1. Verify merged shell env reaches ACP child process
    const envPrompt = (await client.mux.request("session.prompt", {
      sessionId,
      prompt: "ECHO_ENV:HTTPS_PROXY",
    })) as SessionPromptResult;
    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === envPrompt.turn.turnId,
      ),
    );
    const envReply = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === envPrompt.turn.turnId,
    );
    expect(envReply?.payload.text).toBe("ENV:HTTPS_PROXY=http://proxy.koto.internal:8080");

    // 2. Verify session/request_permission seam (for Issue #25)
    const permPrompt = (await client.mux.request("session.prompt", {
      sessionId,
      prompt: "PERMISSION",
    })) as SessionPromptResult;
    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === permPrompt.turn.turnId,
      ),
    );
    expect(permissionRequests).toEqual(["perm-tool-1"]);
    const permReply = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === permPrompt.turn.turnId,
    );
    expect(permReply?.payload.text).toBe("PERMISSION_OUTCOME=selected:allow_once");

    // 3. Verify lag > maxLag triggers resync_required with SessionSnapshot
    const c2 = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const resyncRes = await subscribeSession(c2.mux, {
      id: "sub-lag",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0, // latestSessionSeq is already > 2
    });
    expect(resyncRes.ok).toBe(false);
    expect(resyncRes.error?.code).toBe("resync_required");
    const resyncDetails = resyncRes.error?.details as unknown as SessionResyncRequiredPayload;
    expect(resyncDetails.reason).toBe("lag_exceeded");
    expect(resyncDetails.snapshot.session.sessionId).toBe(sessionId);
    await c2.conn.close();

    // 4. Verify SIGTERM graceful drain tracks active Coding Session turns
    await client.mux.request("session.prompt", {
      sessionId,
      prompt: "SLOW_STREAM",
    });
    expect(daemon.getActiveTurnCount()).toBe(1);
    const shutdownResult = await daemon.shutdown({ drainTimeoutMs: 5_000 });
    expect(shutdownResult.drained).toBe(true);
    expect(shutdownResult.timedOutTurnIds).toEqual([]);

    await client.conn.close();
  });
});
