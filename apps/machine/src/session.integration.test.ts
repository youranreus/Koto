import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EphemeralFrame,
  type EventFrame,
  harnessCapabilitiesSchema,
  type ResFrame,
  type SessionCancelResult,
  type SessionCreateResult,
  type SessionGetResult,
  type SessionListResult,
  type SessionPromptResult,
  type SessionResyncRequiredPayload,
  type SessionSnapshot,
  type SessionSubscribeAckResult,
  type ToolCallSummary,
  type TurnDraftSnapshotPayload,
} from "@koto/protocol";
import { quoteToken } from "@koto/protocol/message-quote";
import {
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  sessionChannel,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentManager } from "./attachment-manager.ts";
import { createDefaultMachineConfig, saveMachineConfig } from "./config.ts";
import { MachineDaemon, type MachineDaemonOptions } from "./daemon.ts";
import type { HarnessAdapter, HarnessPromptCallbacks } from "./harness/adapter.ts";
import { createDefaultCodexCapabilities } from "./harness/codex-adapter.ts";
import { SessionManager } from "./session-manager.ts";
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

  it("recovers an initial create prompt by action id from read-only history after losing its reply", async () => {
    const { projectDir, discovery, daemon, baseDir } = await startFakeAcpDaemon();
    const writer = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const { project } = (await writer.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };
    const params = { projectId: project.projectId, prompt: "first prompt" };
    const action = { clientActionId: "lost-reply" };
    // Deliberately discard the result: the new connection knows no session id.
    await writer.mux.request("session.create", params, action);
    await writer.conn.close();

    await daemon.shutdown({ drainTimeoutMs: 2000 });
    const { discovery: reopened } = await startFakeAcpDaemon({ baseDir });
    const reader = await connectClient(reopened.wsUrl, reopened.loopbackToken);
    const listed = (await reader.mux.request("session.list", {
      projectId: project.projectId,
    })) as SessionListResult;
    expect(listed.sessions).toHaveLength(1);
    const sessionId = listed.sessions[0]?.sessionId;
    if (!sessionId) throw Error("Expected a created session");
    const snapshot = (await reader.mux.request("session.snapshot", {
      sessionId,
    })) as SessionSnapshot;
    expect(snapshot.epochId).toBe(listed.epochId);
    expect(snapshot.recentEvents.filter((event) => event.event === "session.user_message")).toEqual(
      [
        expect.objectContaining({
          ...action,
          payload: expect.objectContaining({ ...action, sessionId, text: params.prompt }),
        }),
      ],
    );
    const replay = (await reader.mux.request(
      "session.create",
      params,
      action,
    )) as SessionCreateResult;
    expect(replay.turn).toMatchObject({ ...action, sessionId });
    await expect(reader.mux.request("session.creation.get", action)).resolves.toMatchObject({
      firstTurnAccepted: true,
      session: { sessionId },
    });
    await expect(
      reader.mux.request("session.prompt", { sessionId, prompt: "other" }, action),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "conflict",
    );
    await reader.conn.close();
  });

  it("does not replay an initial create after the session exists but attachments failed", async () => {
    const { projectDir, discovery } = await startFakeAcpDaemon();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const { project } = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };
    const action = { clientActionId: "missing-attachment" };
    const params = {
      projectId: project.projectId,
      prompt: "must not send",
      attachmentIds: ["missing"],
    };
    const failure = await client.mux
      .request("session.create", params, action)
      .catch((e: unknown) => e);
    expect(failure).toMatchObject({
      kotoError: { code: "not_found", details: { sessionId: expect.any(String) } },
    });
    await expect(client.mux.request("session.create", params, action)).rejects.toSatisfy(
      (e: unknown) => isKotoTransportError(e) && e.kotoError.code === "conflict",
    );
    const listed = (await client.mux.request("session.list", {
      projectId: project.projectId,
    })) as SessionListResult;
    expect(listed.sessions).toHaveLength(1);
    const sessionId = listed.sessions[0]?.sessionId;
    if (!sessionId) throw Error("Expected a created session");
    expect(failure).toMatchObject({ kotoError: { details: { sessionId } } });
    const snapshot = (await client.mux.request("session.snapshot", {
      sessionId,
    })) as SessionSnapshot;
    expect(
      snapshot.recentEvents.filter((event) => event.event === "session.user_message"),
    ).toHaveLength(0);
    const retried = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "corrected" },
      { clientActionId: "explicit-retry" },
    )) as SessionPromptResult;
    expect(retried.turn.clientActionId).toBe("explicit-retry");
    const confirmed = (await client.mux.request("session.snapshot", {
      sessionId,
    })) as SessionSnapshot;
    expect(
      confirmed.recentEvents.filter((event) => event.event === "session.user_message"),
    ).toEqual([
      expect.objectContaining({
        clientActionId: "explicit-retry",
        payload: expect.objectContaining({ sessionId, text: "corrected" }),
      }),
    ]);
    await client.conn.close();
  });

  it("unloads after a rejected first attachment and keeps a resumed retry alive", async () => {
    const { projectDir, discovery } = await startFakeAcpDaemon({ sessionIdleUnloadMs: 120 });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const { project } = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };
    const error = await client.mux
      .request(
        "session.create",
        { projectId: project.projectId, prompt: "do not run", attachmentIds: ["missing"] },
        { clientActionId: "failed-create" },
      )
      .catch((err: unknown) => err);
    if (!isKotoTransportError(error)) throw Error("Expected attachment failure");
    expect(error.kotoError.code).toBe("not_found");
    const sessionId = error.details?.sessionId;
    if (typeof sessionId !== "string") throw Error("Expected a created session");

    const events: EventFrame[] = [];
    client.mux.onEvent((event) => {
      if (event.channel === sessionChannel(sessionId)) events.push(event);
    });
    await subscribeSession(client.mux, {
      id: "sub-rejected",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });
    const unloads = () => events.filter((e) => e.event === "session.harness.unloaded");
    await waitFor(() => unloads().length === 1, 2000);
    expect(unloads()[0]?.payload.reason).toBe("idle_timeout");

    // The fake ACP stream takes longer than the idle timeout.
    const { turn } = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "SLOW_STREAM" },
      { clientActionId: "resume-retry" },
    )) as SessionPromptResult;
    await waitFor(() => unloads().length === 2);
    expect(
      events
        .filter(
          (event) =>
            event.event === "session.harness.unloaded" ||
            event.event === "session.harness.resumed" ||
            (event.event === "session.turn.completed" && event.payload.turnId === turn.turnId),
        )
        .map((event) => event.event),
    ).toEqual([
      "session.harness.unloaded",
      "session.harness.resumed",
      "session.turn.completed",
      "session.harness.unloaded",
    ]);
    await client.conn.close();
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

    await expect(
      client.mux.request(
        "session.prompt",
        { sessionId, prompt: "No fallback", deliveryMode: "steer" },
        { clientActionId: "unsupported-steer" },
      ),
    ).rejects.toMatchObject({ code: "conflict" });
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

    await expect(
      client.mux.request(
        "session.cancel",
        { sessionId, turnId: turn1.turn.turnId, reason: "queued_only" },
        { clientActionId: "stale-queue-cancel" },
      ),
    ).rejects.toMatchObject({ code: "conflict" });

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

    const createRes = (await client.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        title: "Idle Unload Test",
      },
      { clientActionId: "idle-create-1" },
    )) as SessionCreateResult;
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
    const promptRes = (await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "Continue after sleep",
      },
      { clientActionId: "idle-prompt-1" },
    )) as SessionPromptResult;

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

    const createRes = (await client.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        title: "Crash Test",
      },
      { clientActionId: "crash-create-1" },
    )) as SessionCreateResult;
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

    const promptRes = (await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "CRASH_NOW",
      },
      { clientActionId: "crash-prompt-1" },
    )) as SessionPromptResult;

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
    const orphan = store.getActiveTurn(sessionId);
    store.appendSessionEvent(sessionId, "session.context_compaction", {
      sessionId,
      turnId: orphan?.turnId ?? "",
      status: "running",
      trigger: "manual",
      itemId: "aborted-compaction",
      afterSeq: store.getLatestSessionSeq(sessionId) + 1,
      updatedAt: new Date().toISOString(),
    });
    const recoveries = store.recoverInterruptedSessionsOnBoot();
    expect(
      store
        .getRecentSessionEvents(sessionId)
        .filter((e) => e.event === "session.context_compaction")
        .at(-1)?.payload,
    ).toMatchObject({ itemId: "aborted-compaction", status: "interrupted" });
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
        permissionRequests.push(req.toolCall?.toolCallId ?? "unknown");
        return { outcome: "selected", optionId: "allow_once" };
      },
    });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    const createRes = (await client.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        title: "Env & Permission Test",
      },
      { clientActionId: "env-create-1" },
    )) as SessionCreateResult;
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
    const envPrompt = (await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "ECHO_ENV:HTTPS_PROXY",
      },
      { clientActionId: "env-prompt-1" },
    )) as SessionPromptResult;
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
    const permPrompt = (await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "PERMISSION",
      },
      { clientActionId: "env-prompt-2" },
    )) as SessionPromptResult;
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
    await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "SLOW_STREAM",
      },
      { clientActionId: "env-prompt-3" },
    );
    expect(daemon.getActiveTurnCount()).toBe(1);
    const shutdownResult = await daemon.shutdown({ drainTimeoutMs: 5_000 });
    expect(shutdownResult.drained).toBe(true);
    expect(shutdownResult.timedOutTurnIds).toEqual([]);

    await client.conn.close();
  });

  it("enforces mindMaxRuntimeMode ceiling for origin='mind' sessions even when maxRuntimeMode is higher", async () => {
    const baseDir = makeTempDir("koto-mind-ceiling-daemon-");
    const projectDir = makeTempDir("koto-mind-ceiling-proj-");
    const userdataDir = join(baseDir, "userdata");
    mkdirSync(userdataDir, { recursive: true, mode: 0o700 });
    saveMachineConfig(
      join(userdataDir, "config.json"),
      createDefaultMachineConfig({
        localCeiling: "auto-dispatch",
        maxRuntimeMode: "full-access",
        mindMaxRuntimeMode: "approval-required",
      }),
    );

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SCRIPT],
      },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    daemon.getStore().setEffectiveMachinePolicy({ authorizationLevel: "auto-dispatch" });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
      allowMainWorkspaceDispatch: true,
    })) as { project: { projectId: string } };

    // User session CAN use "auto" because maxRuntimeMode is "full-access"
    const userSess = (await client.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        origin: "user",
        runtimeMode: "auto",
      },
      { clientActionId: "mind-test-user-create" },
    )) as SessionCreateResult;
    expect(userSess.session.runtimeMode).toBe("auto");

    // Mind session CANNOT exceed mindMaxRuntimeMode ("approval-required")
    await expect(
      client.mux.request(
        "session.create",
        {
          projectId: regRes.project.projectId,
          origin: "mind",
          runtimeMode: "auto",
          sourceMindSessionId: "mind-ceiling-test",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-ceiling-test",
            sourceMindTurnId: "turn-1",
          },
        },
        { clientActionId: "mind-test-mind-create-blocked" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Mind session at or below mindMaxRuntimeMode succeeds, but escalating on prompt is rejected
    const mindSess = (await client.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        origin: "mind",
        runtimeMode: "approval-required",
        sourceMindSessionId: "mind-ceiling-test",
        mindDispatch: {
          actor: "mind",
          mode: "auto_dispatch",
          sourceMindSessionId: "mind-ceiling-test",
          sourceMindTurnId: "turn-2",
        },
      },
      { clientActionId: "mind-test-mind-create-ok" },
    )) as SessionCreateResult;

    await expect(
      client.mux.request(
        "session.prompt",
        {
          sessionId: mindSess.session.sessionId,
          prompt: "Try to escalate",
          runtimeMode: "auto",
        },
        { clientActionId: "mind-test-mind-prompt-blocked" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    await client.conn.close();
  });

  it("steers active turn in place via adapter.steerTurn without launching a second concurrent prompt()", async () => {
    let promptCallCount = 0;
    const steerCalls: Array<{ sessionId: string; harnessSessionId: string; prompt: string }> = [];
    const promptGate: { release: (() => void) | null } = { release: null };
    let activeCallbacks: HarnessPromptCallbacks | null = null;

    const steerCaps = harnessCapabilitiesSchema.parse({
      resumeSession: true,
      loadSession: false,
      listSessions: false,
      cancelTurn: true,
      steerTurn: true,
      requestPermission: false,
      thinkingStream: false,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    });

    const loaded = new Set<string>();
    const stubAdapter: HarnessAdapter = {
      harnessId: "antigravity",
      getDefaultCapabilities: () => steerCaps,
      async createSession(input) {
        loaded.add(input.sessionId);
        return {
          harnessId: "antigravity",
          harnessSessionId: `steer-hs-${input.sessionId}`,
          capabilities: steerCaps,
        };
      },
      async resumeSession(input) {
        loaded.add(input.sessionId);
        return {
          harnessId: "antigravity",
          harnessSessionId: input.harnessSessionId,
          capabilities: steerCaps,
        };
      },
      async prompt(_input, callbacks) {
        expect(_input.prompt).toBe("First task\n> 第一行\n> 第二行\n");
        promptCallCount += 1;
        activeCallbacks = callbacks;
        callbacks.onTextDelta("initial-part ");
        await new Promise<void>((resolvePrompt) => {
          promptGate.release = resolvePrompt;
        });
        callbacks.onTextDelta("after-steer");
        return { stopReason: "end_turn" };
      },
      async steerTurn(sessionId, harnessSessionId, prompt) {
        steerCalls.push({ sessionId, harnessSessionId, prompt });
        activeCallbacks?.onTextDelta(`[steered:${prompt}] `);
      },
      async cancel() {},
      async unloadSession(sessionId) {
        loaded.delete(sessionId);
      },
      isSessionLoaded(sessionId) {
        return loaded.has(sessionId);
      },
      async dispose() {
        loaded.clear();
      },
    };

    const baseDir = makeTempDir("koto-steer-modes-");
    mkdirSync(join(baseDir, "userdata"), { recursive: true });
    saveMachineConfig(
      join(baseDir, "userdata", "config.json"),
      createDefaultMachineConfig({ maxRuntimeMode: "auto" }),
    );
    const { projectDir, discovery } = await startFakeAcpDaemon({
      baseDir,
      harnessAdapters: new Map([["antigravity", stubAdapter]]),
    });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    const createRes = (await client.mux.request(
      "session.create",
      { projectId: regRes.project.projectId, harnessId: "antigravity" },
      { clientActionId: "steer-create-1" },
    )) as SessionCreateResult;
    const sessionId = createRes.session.sessionId;
    expect(createRes.session.capabilities.steerTurn).toBe(true);

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await subscribeSession(client.mux, {
      id: "sub-steer",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const quote = quoteToken("source", "第一行\n第二行", { message: "origin" });
    const turn1 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "First task" + quote },
      { clientActionId: "steer-prompt-1" },
    )) as SessionPromptResult;
    expect(turn1.queued).toBe(false);
    await waitFor(() => promptCallCount === 1);

    // Send a second prompt while turn 1 is active -> should call steerTurn in place!
    const steerRes = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "Change direction" + quote },
      { clientActionId: "steer-prompt-2" },
    )) as SessionPromptResult;
    expect(steerRes.queued).toBe(false);
    expect(steerRes.turn.turnId).toBe(turn1.turn.turnId);
    expect(steerCalls).toHaveLength(1);
    expect(steerCalls[0]?.prompt).toBe("Change direction\n> 第一行\n> 第二行\n");
    expect(promptCallCount).toBe(1);

    for (const [index, change] of [
      { runtimeMode: "auto" },
      { thinkingLevel: "low" },
      { model: "other-model" },
    ].entries()) {
      const next = (await client.mux.request(
        "session.prompt",
        { sessionId, prompt: "Next", ...change },
        { clientActionId: `steer-next-${index}` },
      )) as SessionPromptResult;
      expect(next.queued).toBe(true);
      expect(next.turn).toMatchObject(change);
      expect(steerCalls).toHaveLength(1);
      await client.mux.request(
        "session.cancel",
        { sessionId, turnId: next.turn.turnId },
        { clientActionId: `cancel-next-${index}` },
      );
    }

    await expect(
      client.mux.request(
        "session.prompt",
        { sessionId, prompt: "Stale", deliveryMode: "steer", expectedTurnId: "expired" },
        { clientActionId: "steer-expired" },
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      client.mux.request(
        "session.steer",
        { sessionId, prompt: "No target" },
        { clientActionId: "missing-turn" },
      ),
    ).rejects.toMatchObject({ code: "invalid_request" });
    const guided = (await client.mux.request(
      "session.steer",
      { sessionId, prompt: "Stay here", deliveryMode: "steer", expectedTurnId: turn1.turn.turnId },
      { clientActionId: "steer-explicit" },
    )) as SessionPromptResult;
    expect(guided).toMatchObject({
      queued: false,
      steered: true,
      turn: { turnId: turn1.turn.turnId },
    });
    expect(steerCalls).toHaveLength(2);

    expect(
      await client.mux.request("session.prompt.get", {
        sessionId,
        clientActionId: "steer-explicit",
      }),
    ).toEqual({ status: "accepted" });
    // Release the single active turn and verify completion without any second turn
    promptGate.release?.();
    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn1.turn.turnId,
      ),
    );
    expect(promptCallCount).toBe(1);
    expect(events.filter((e) => e.event === "session.turn.started")).toHaveLength(1);
    const steeredMsg = events.find(
      (e) => e.event === "session.user_message" && e.payload.steered === true,
    );
    expect(steeredMsg?.payload.text).toBe("Change direction" + quote);
    expect(steeredMsg?.payload.turnId).toBe(turn1.turn.turnId);
    await expect(
      client.mux.request(
        "session.steer",
        { sessionId, prompt: "Too late", expectedTurnId: turn1.turn.turnId },
        { clientActionId: "expired-turn" },
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(steerCalls).toHaveLength(2);
    expect(promptCallCount).toBe(1);

    await client.conn.close();
  });

  it("coalesces concurrent session.create calls with the same clientActionId so only 1 session and 1 subprocess are created", async () => {
    let createCalls = 0;
    let promptCalls = 0;
    const release = Promise.withResolvers<void>();
    const caps = harnessCapabilitiesSchema.parse({
      resumeSession: true,
      loadSession: false,
      listSessions: false,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: false,
      thinkingStream: false,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    });

    const loaded = new Set<string>();
    const slowCreateAdapter: HarnessAdapter = {
      harnessId: "antigravity",
      getDefaultCapabilities: () => caps,
      async createSession(input) {
        createCalls += 1;
        await release.promise;
        loaded.add(input.sessionId);
        return {
          harnessId: "antigravity",
          harnessSessionId: `hs-${createCalls}`,
          capabilities: caps,
        };
      },
      async resumeSession(input) {
        loaded.add(input.sessionId);
        return {
          harnessId: "antigravity",
          harnessSessionId: input.harnessSessionId,
          capabilities: caps,
        };
      },
      async prompt() {
        promptCalls++;
        return { stopReason: "end_turn" };
      },
      async cancel() {},
      async unloadSession(sessionId) {
        loaded.delete(sessionId);
      },
      isSessionLoaded(sessionId) {
        return loaded.has(sessionId);
      },
      async dispose() {
        loaded.clear();
      },
    };

    const { projectDir, daemon, discovery } = await startFakeAcpDaemon({
      harnessAdapters: new Map([["antigravity", slowCreateAdapter]]),
    });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    const params = {
      projectId: regRes.project.projectId,
      title: "Concurrent Create",
      prompt: "single execution",
    };
    const action = { clientActionId: "concurrent-create-idemp" };
    // Disconnect the first caller after the session was created but before the
    // harness returns. The other requests must join the same in-flight action.
    const writer = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const discarded = expect(
      writer.mux.request("session.create", params, action),
    ).rejects.toThrow();
    await waitFor(() => createCalls > 0);
    await writer.conn.close();
    await discarded;
    const joined = Promise.all([
      client.mux.request("session.create", params, action),
      client.mux.request("session.create", params, action),
    ]);
    await client.mux.request("session.list", { projectId: params.projectId });
    release.resolve();
    const [res1, res2] = (await joined) as [SessionCreateResult, SessionCreateResult];

    await waitFor(() => promptCalls > 0);
    expect(promptCalls).toBe(1);
    expect(res1.turn?.clientActionId).toBe("concurrent-create-idemp");
    expect(res2.turn?.turnId).toBe(res1.turn?.turnId);
    expect(createCalls).toBe(1);
    expect(res1.session.sessionId).toBe(res2.session.sessionId);
    expect(daemon.getStore().listSessions(regRes.project.projectId)).toHaveLength(1);

    await client.conn.close();
  });

  it("preserves prior tool_call title, kind, and rawInput across partial tool_call_update frames", async () => {
    const { projectDir, discovery } = await startFakeAcpDaemon();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    const createRes = (await client.mux.request(
      "session.create",
      { projectId: regRes.project.projectId, title: "Partial Tool Update Test" },
      { clientActionId: "partial-tool-create-1" },
    )) as SessionCreateResult;
    const sessionId = createRes.session.sessionId;

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await subscribeSession(client.mux, {
      id: "sub-partial-tool",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const promptRes = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "PARTIAL_TOOL_UPDATE" },
      { clientActionId: "partial-tool-prompt-1" },
    )) as SessionPromptResult;

    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === promptRes.turn.turnId,
      ),
    );

    const updatedEv = events.find((e) => e.event === "session.tool_call.updated");
    expect(updatedEv).toBeDefined();
    const mergedToolCall = updatedEv?.payload.toolCall as unknown as ToolCallSummary;
    expect(mergedToolCall.toolCallId).toBe("tc-partial-1");
    expect(mergedToolCall.title).toBe("Run build");
    expect(mergedToolCall.kind).toBe("execute");
    expect(mergedToolCall.rawInput).toEqual({ cmd: "pnpm build" });
    expect(mergedToolCall.status).toBe("completed");
    expect(mergedToolCall.rawOutput).toEqual({ exitCode: 0 });

    await client.conn.close();
  });

  it("reports confirmed ACP settings when the requested thinking level is unsupported", async () => {
    const { discovery, projectDir } = await startFakeAcpDaemon();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    try {
      const { project } = (await client.mux.request("project.register", {
        rootPath: projectDir,
      })) as { project: { projectId: string } };
      const {
        session: { sessionId },
      } = (await client.mux.request(
        "session.create",
        { projectId: project.projectId },
        { clientActionId: "create" },
      )) as SessionCreateResult;
      let response = "";
      client.mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(sessionId) && ev.event === "session.assistant_message")
          response = String(ev.payload.text);
      });
      await subscribeSession(client.mux, {
        id: "sub-runtime",
        channel: sessionChannel(sessionId),
        epochId: discovery.epochId,
        afterSeq: 0,
      });
      await client.mux.request(
        "session.prompt",
        { sessionId, prompt: "ECHO_RUNTIME", model: "claude-opus-5-5", thinkingLevel: "xhigh" },
        { clientActionId: "prompt" },
      );
      await waitFor(() => response.length > 0);
      const runtime = JSON.parse(response).prompt[0].text;
      expect(runtime).toContain('"model":"claude-opus-5-5"');
      expect(runtime).toContain('"reasoning":"high"');
    } finally {
      await client.conn.close();
    }
  });

  it("rejects session.create, session.prompt, and session.cancel without clientActionId, forwards _meta.koto, and fails closed on permission fallback", async () => {
    const baseDir = makeTempDir("koto-meta-perm-daemon-");
    const projectDir = makeTempDir("koto-meta-perm-proj-");
    const userdataDir = join(baseDir, "userdata");
    mkdirSync(userdataDir, { recursive: true, mode: 0o700 });
    saveMachineConfig(
      join(userdataDir, "config.json"),
      createDefaultMachineConfig({
        maxRuntimeMode: "auto",
      }),
    );

    // No onPermissionRequest registered -> must fail closed even under runtimeMode: "auto"
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SCRIPT],
      },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };

    // Missing clientActionId on session.create -> invalid_request
    await expect(
      client.mux.request("session.create", { projectId: regRes.project.projectId }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    const createRes = (await client.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        runtimeMode: "auto",
        interactionMode: "plan",
      },
      { clientActionId: "meta-create-1" },
    )) as SessionCreateResult;
    const sessionId = createRes.session.sessionId;

    // Missing clientActionId on session.prompt and session.cancel -> invalid_request
    await expect(
      client.mux.request("session.prompt", { sessionId, prompt: "no action id" }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );
    await expect(client.mux.request("session.cancel", { sessionId })).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await subscribeSession(client.mux, {
      id: "sub-meta",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // Simulate a persisted plan session from an older Machine. Its next turn uses default.
    daemon.getStore().updateSession(sessionId, { interactionMode: "plan" });
    // Verify normalized interactionMode and runtimeMode reach ACP.
    const metaPrompt = (await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "ECHO_META",
        interactionMode: "plan",
        runtimeMode: "auto",
      },
      { clientActionId: "meta-prompt-1" },
    )) as SessionPromptResult;

    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === metaPrompt.turn.turnId,
      ),
    );
    const metaMsg = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === metaPrompt.turn.turnId,
    );
    expect(JSON.parse(String(metaMsg?.payload.text ?? "{}"))).toEqual({
      sessionMeta: { interactionMode: "default", runtimeMode: "auto" },
      promptMeta: { interactionMode: "default", runtimeMode: "auto" },
    });

    // In default mode, auto still prompts for a destructive command.
    const permPrompt = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "PERMISSION", interactionMode: "default" },
      { clientActionId: "meta-prompt-2" },
    )) as SessionPromptResult;
    await waitFor(() =>
      events.some(
        (e) =>
          e.event === "session.runtime_request.created" &&
          e.payload.turnId === permPrompt.turn.turnId,
      ),
    );
    const createdEv = events.find(
      (e) =>
        e.event === "session.runtime_request.created" &&
        e.payload.turnId === permPrompt.turn.turnId,
    );
    const reqObj = createdEv?.payload.request as { requestId: string };
    await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: reqObj.requestId,
        decision: "decline",
      },
      { clientActionId: "meta-decline-1" },
    );
    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === permPrompt.turn.turnId,
      ),
    );
    const permMsg = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === permPrompt.turn.turnId,
    );
    expect(permMsg?.payload.text).toBe("PERMISSION_OUTCOME=selected:reject_once");

    await client.conn.close();
  });

  it("supports explicit deliveryMode=queue on steer-capable harness and edits queued turn prompts before execution", async () => {
    const baseDir = makeTempDir("koto-queue-edit-daemon-");
    const steerCaps = harnessCapabilitiesSchema.parse({
      resumeSession: false,
      loadSession: false,
      listSessions: false,
      cancelTurn: true,
      steerTurn: true,
      requestPermission: false,
      thinkingStream: false,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    });

    let releaseTurn1: (() => void) | undefined;
    const promptsExecuted: string[] = [];
    const steeredPrompts: string[] = [];
    const loaded = new Set<string>();
    const steerAdapter: HarnessAdapter = {
      harnessId: "codex",
      getDefaultCapabilities: () => steerCaps,
      async createSession(input) {
        loaded.add(input.sessionId);
        return {
          harnessId: "codex",
          harnessSessionId: `steer-${input.sessionId}`,
          capabilities: steerCaps,
          model: input.model ?? "gpt-5",
        };
      },
      async resumeSession(input) {
        loaded.add(input.sessionId);
        return {
          harnessId: "codex",
          harnessSessionId: input.harnessSessionId,
          capabilities: steerCaps,
          model: input.model ?? "gpt-5",
        };
      },
      async prompt(input, callbacks) {
        promptsExecuted.push(input.prompt);
        if (input.prompt === "HOLD_TURN_1") {
          await new Promise<void>((resolve) => {
            releaseTurn1 = resolve;
          });
        }
        callbacks.onTextDelta(`ECHO:${input.prompt}`);
        return { stopReason: "end_turn" };
      },
      async steerTurn(_sessionId, _harnessSessionId, prompt) {
        steeredPrompts.push(prompt);
      },
      async cancel() {},
      async unloadSession(sessionId) {
        loaded.delete(sessionId);
      },
      isSessionLoaded(sessionId) {
        return loaded.has(sessionId);
      },
      async dispose() {
        loaded.clear();
      },
    };

    const { projectDir, discovery } = await startFakeAcpDaemon({
      baseDir,
      harnessAdapters: new Map([["codex", steerAdapter]]),
    });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const regRes = (await client.mux.request("project.register", {
      rootPath: projectDir,
    })) as { project: { projectId: string } };
    const created = (await client.mux.request(
      "session.create",
      {
        projectId: regRes.project.projectId,
        harnessId: "codex",
        runtimeMode: "full-access",
      },
      { clientActionId: "qedit-create-1" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) events.push(ev);
    });
    await subscribeSession(client.mux, {
      id: "sub-qedit",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // Turn 1 starts and holds
    const turn1 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "HOLD_TURN_1" },
      { clientActionId: "qedit-turn-1" },
    )) as SessionPromptResult;
    expect(turn1.queued).toBe(false);
    await waitFor(() => releaseTurn1 !== undefined);

    // Explicit deliveryMode: "queue" must queue instead of steering even on steer-capable Codex
    const turn2 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "ORIGINAL_QUEUED_TEXT", deliveryMode: "queue" },
      { clientActionId: "qedit-turn-2" },
    )) as SessionPromptResult;
    expect(turn2.queued).toBe(true);
    expect(steeredPrompts).toEqual([]);

    // Edit queued turn prompt atomically
    const updated = (await client.mux.request(
      "session.turn.update",
      { sessionId, turnId: turn2.turn.turnId, prompt: "EDITED_QUEUED_TEXT" },
      { clientActionId: "qedit-update-2" },
    )) as { turn: { turnId: string; prompt: string; status: string } };
    expect(updated.turn.turnId).toBe(turn2.turn.turnId);
    expect(updated.turn.prompt).toBe("EDITED_QUEUED_TEXT");
    expect(updated.turn.status).toBe("queued");

    expect(
      events.some(
        (e) =>
          e.event === "session.turn.updated" &&
          (e.payload.turn as { prompt?: string } | undefined)?.prompt === "EDITED_QUEUED_TEXT",
      ),
    ).toBe(true);

    // Release turn 1 -> turn 2 executes with edited prompt
    releaseTurn1?.();
    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn2.turn.turnId,
      ),
    );
    expect(promptsExecuted).toEqual(["HOLD_TURN_1", "EDITED_QUEUED_TEXT"]);

    // Updating a completed turn must fail
    await expect(
      client.mux.request(
        "session.turn.update",
        { sessionId, turnId: turn2.turn.turnId, prompt: "TOO_LATE" },
        { clientActionId: "qedit-update-late" },
      ),
    ).rejects.toSatisfy((err: unknown) => isKotoTransportError(err));

    await client.conn.close();
  });

  it.each(["completed", "cancelled", "failed"])(
    "restores only the latest final speed after a %s turn",
    async (status) => {
      const projectDir = makeTempDir("koto-speed-");
      const db = { dbPath: join(projectDir, "machine.sqlite"), machineId: "m-speed" };
      const gate = Promise.withResolvers<void>();
      const live = { tps: 10, generationMs: 500, outputTokens: 5, estimated: true };
      const final = { ...live, tps: 12, outputTokens: 6 };
      const adapter: HarnessAdapter = {
        harnessId: "codex",
        getDefaultCapabilities: createDefaultCodexCapabilities,
        async createSession() {
          return {
            harnessId: "codex",
            harnessSessionId: "hs",
            capabilities: createDefaultCodexCapabilities(),
          };
        },
        async resumeSession(input) {
          return {
            harnessId: "codex",
            harnessSessionId: input.harnessSessionId,
            capabilities: createDefaultCodexCapabilities(),
          };
        },
        async prompt(input, callbacks) {
          if (input.prompt === "first") {
            callbacks.onTelemetryUpdate?.({ generationSpeed: live });
            await gate.promise;
            callbacks.onTelemetryUpdate?.({ generationSpeed: final, generationSpeedFinal: true });
            if (status === "failed") throw Error("failed");
          }
          return { stopReason: "end_turn" };
        },
        isSessionLoaded: () => true,
        async cancel() {
          gate.resolve();
        },
        async unloadSession() {},
        async dispose() {},
      };
      const frames: EphemeralFrame[] = [];
      const open = () => {
        const store = new MachineStore(db);
        const manager = new SessionManager({
          store,
          adapters: new Map([["codex", adapter]]),
          getMaxRuntimeMode: () => "full-access",
          getMindMaxRuntimeMode: () => "full-access",
          trackActiveTurn: (_, promise) => promise,
          onMachineEvent() {},
          onSessionEvent() {},
          onSessionEphemeral: (_, frame) => frames.push(frame),
        });
        return { store, manager };
      };
      let { manager, store } = open();
      try {
        const { project } = store.registerProject({ name: "Speed", rootPath: projectDir });
        const {
          session: { sessionId },
          turn,
        } = await manager.createSession({
          projectId: project.projectId,
          harnessId: "codex",
          prompt: "first",
        });
        const turnId = turn?.turnId;
        await waitFor(() => frames[0], 1000);
        expect(frames[0]?.payload.generationSpeed).toEqual({ ...live, turnId });
        expect(manager.getSessionSnapshot(sessionId).draftSnapshot?.generationSpeed).toEqual({
          ...live,
          turnId,
        });
        if (status === "cancelled") await manager.cancelSession({ sessionId });
        else gate.resolve();
        await waitFor(() => !manager.hasActiveTurn(sessionId));
        const events = manager.getSessionSnapshot(sessionId).recentEvents;
        expect(events.filter((e) => e.payload.generationSpeed)).toHaveLength(1);
        expect(events.some((e) => e.event === `session.turn.${status}`)).toBe(true);
        await manager.dispose();
        store.close();
        ({ manager, store } = open());
        expect(manager.getSessionSnapshot(sessionId, 1).generationSpeed).toEqual({
          ...final,
          turnId,
        });
        await manager.promptSession({ sessionId, prompt: "next" });
        await waitFor(() => !manager.hasActiveTurn(sessionId));
        expect(manager.getSessionSnapshot(sessionId).generationSpeed).toBeUndefined();
      } finally {
        gate.resolve();
        await manager.dispose();
        store.close();
      }
    },
  );

  it("handles strictSteer with local attachments cleanly, bounds slow remote Hub fetches before Hub timeout, and skips attachment fetch when no active turn matches", async () => {
    const baseDir = makeTempDir("koto-steer-attachments-");
    const projectDir = join(baseDir, "project");
    const storageDir = join(baseDir, "attachments");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(storageDir, { recursive: true });

    const store = new MachineStore({
      dbPath: join(baseDir, "machine.sqlite"),
      machineId: "m-steer-att",
    });
    const hubFetchCalls: string[] = [];
    const slowFetchGate = Promise.withResolvers<never>();
    const attachments = new AttachmentManager({
      store,
      storageDir,
      hubBridge: {
        notifyLocalAttachmentStored() {},
        fetchAttachmentFromHub(id) {
          hubFetchCalls.push(id);
          return slowFetchGate.promise;
        },
      },
    });
    const localAtt = attachments.storeBlob({
      data: Buffer.from("local-steer-content"),
      filename: "steer-note.txt",
      mimeType: "text/plain",
    });

    const steerCaps = harnessCapabilitiesSchema.parse({
      resumeSession: true,
      loadSession: true,
      listSessions: false,
      cancelTurn: true,
      steerTurn: true,
      requestPermission: false,
      thinkingStream: false,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    });
    let releaseActiveTurn: (() => void) | undefined;
    const steerCalls: Array<{ prompt: string; attachmentCount: number }> = [];
    const adapter: HarnessAdapter = {
      harnessId: "codex",
      getDefaultCapabilities: () => steerCaps,
      async createSession(input) {
        return {
          harnessId: "codex",
          harnessSessionId: `hs-${input.sessionId}`,
          capabilities: steerCaps,
        };
      },
      async resumeSession(input) {
        return {
          harnessId: "codex",
          harnessSessionId: input.harnessSessionId,
          capabilities: steerCaps,
        };
      },
      async loadSession(input) {
        return {
          harnessId: "codex",
          harnessSessionId: input.harnessSessionId,
          capabilities: steerCaps,
        };
      },
      async prompt(_input, callbacks) {
        await new Promise<void>((resolve) => {
          releaseActiveTurn = resolve;
        });
        callbacks.onTextDelta("done");
        return { stopReason: "end_turn" };
      },
      async steerTurn(_sessionId, _harnessSessionId, prompt, files) {
        steerCalls.push({ prompt, attachmentCount: files?.length ?? 0 });
      },
      isSessionLoaded: () => true,
      async cancel() {
        releaseActiveTurn?.();
      },
      async unloadSession() {},
      async dispose() {},
    };

    const manager = new SessionManager({
      store,
      attachments,
      adapters: new Map([["codex", adapter]]),
      getMaxRuntimeMode: () => "full-access",
      getMindMaxRuntimeMode: () => "full-access",
      steerAttachmentTimeoutMs: 150,
      trackActiveTurn: (_turnId, promise) => promise,
      onMachineEvent() {},
      onSessionEvent() {},
      onSessionEphemeral() {},
    });

    try {
      const { project } = store.registerProject({ name: "SteerProj", rootPath: projectDir });
      const created = await manager.createSession(
        { projectId: project.projectId, harnessId: "codex", prompt: "initial turn" },
        "create-steer-att",
      );
      const sessionId = created.session.sessionId;
      const activeTurnId = created.turn!.turnId;
      await waitFor(() => releaseActiveTurn !== undefined);

      // 1. strictSteer with stale expectedTurnId must reject immediately WITHOUT fetching remote attachment
      await expect(
        manager.promptSession(
          {
            sessionId,
            prompt: "wrong turn",
            deliveryMode: "steer",
            expectedTurnId: "stale-turn",
            attachmentIds: ["remote-never-fetched"],
          },
          "steer-att-stale",
        ),
      ).rejects.toSatisfy((err: unknown) => isKotoTransportError(err) && err.code === "conflict");
      expect(hubFetchCalls).toEqual([]);

      // 2. strictSteer with local attachment succeeds immediately and passes resolved file to steerTurn
      const localSteerRes = await manager.promptSession(
        {
          sessionId,
          prompt: "steer with local file",
          deliveryMode: "steer",
          expectedTurnId: activeTurnId,
          attachmentIds: [localAtt.attachmentId],
        },
        "steer-att-local",
      );
      expect(localSteerRes.steered).toBe(true);
      expect(steerCalls).toEqual([{ prompt: "steer with local file", attachmentCount: 1 }]);

      // 3. strictSteer with slow remote Hub attachment rejects cleanly within steerAttachmentTimeoutMs
      let slowErr: unknown;
      try {
        await manager.promptSession(
          {
            sessionId,
            prompt: "steer with slow remote",
            deliveryMode: "steer",
            expectedTurnId: activeTurnId,
            attachmentIds: ["remote-slow-att"],
          },
          "steer-att-slow",
        );
      } catch (err) {
        slowErr = err;
      }
      expect(isKotoTransportError(slowErr)).toBe(true);
      expect((slowErr as import("@koto/transport").KotoTransportError).code).toBe("conflict");
      expect((slowErr as import("@koto/transport").KotoTransportError).details?.reason).toBe(
        "steer_attachment_timeout",
      );
      expect(hubFetchCalls).toEqual(["remote-slow-att"]);
      expect(steerCalls).toHaveLength(1);

      releaseActiveTurn?.();
    } finally {
      slowFetchGate.reject(new Error("test cleanup"));
      await slowFetchGate.promise.catch(() => {});
      await manager.dispose();
      store.close();
    }
  });
});
