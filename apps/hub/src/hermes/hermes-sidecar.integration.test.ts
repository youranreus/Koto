import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EphemeralFrame,
  type EventFrame,
  type KanbanBoardGetResult,
  type KanbanTaskCommentAddResult,
  type KanbanTaskCreateResult,
  type KanbanTaskGetResult,
  type KanbanTaskOpenMindSessionResult,
  type KanbanTaskScheduleResult,
  type MindPromptResolveUnknownResult,
  type MindSessionCreateResult,
  type MindSessionGetResult,
  type MindSessionListResult,
  type MindSessionRenameResult,
  type MindSessionSendResult,
  type MindSettingsGetResult,
  type MindSettingsUpdateResult,
  type MindSidecarStatusResult,
  PROTOCOL_VERSION,
} from "@koto/protocol";
import {
  dialLoopbackRawWebSocket,
  EVENTS_CHANNEL,
  isKotoTransportError,
  type StreamMux,
  sessionChannel,
  WssOutboundAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { HubDaemon } from "../daemon.ts";
import { HermesControlSocketClient } from "./control-socket.ts";

const thisDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(thisDir, "../../../..");
const managedDir = resolve(repoRoot, "hermes/managed");
const fakeHermesScript = resolve(thisDir, "test-helpers/fake-hermes-bin.mjs");

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor<T>(
  predicate: () => T | null | undefined | false,
  timeoutMs = 5_000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

describe("Managed Hermes Sidecar, Mind Session & Primary Task Board integration (#46)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  async function startHubWithHermes(options?: {
    readonly baseDir?: string;
    readonly hermesEnv?: Record<string, string>;
  }): Promise<{
    readonly baseDir: string;
    readonly hermesHome: string;
    readonly socketPath: string;
    readonly hub: HubDaemon;
    readonly httpUrl: string;
    readonly wsUrl: string;
  }> {
    const baseDir = options?.baseDir ?? mkdtempSync(join(tmpdir(), "koto-hub-hermes-"));
    if (options?.baseDir === undefined) {
      cleanups.push(() => rmSync(baseDir, { recursive: true, force: true }));
    }
    const dataDir = join(baseDir, "hub-data");
    const hermesHome = join(baseDir, "hermes-home");
    const socketPath = join(baseDir, "run", "gateway.sock");

    const hub = new HubDaemon({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: true,
      hermesBin: process.execPath,
      hermesEnsureArgs: [fakeHermesScript, "gateway", "ensure", "--json"],
      hermesHome,
      hermesManagedDir: managedDir,
      hermesGatewaySocketPath: socketPath,
      hermesRestartInitialBackoffMs: 100,
      hermesRestartMaxBackoffMs: 500,
      hermesStopGraceMs: 3_000,
      ...(options?.hermesEnv !== undefined ? { hermesEnv: options.hermesEnv } : {}),
    });

    const listen = await hub.start();
    cleanups.push(async () => {
      await hub.shutdown({ drainTimeoutMs: 2_000 });
    });

    return {
      baseDir,
      hermesHome,
      socketPath,
      hub,
      httpUrl: listen.httpUrl,
      wsUrl: listen.wsUrl,
    };
  }

  async function enrollAndConnect(
    hub: HubDaemon,
    httpUrl: string,
    wsUrl: string,
    role: "client" | "machine",
    deviceName: string,
  ): Promise<{
    readonly deviceId: string;
    readonly adapter: WssOutboundAdapter;
    readonly mux: StreamMux;
  }> {
    const issued = hub.issueLocalEnrollCode({ role, label: deviceName });
    const res = await fetch(`${httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: issued.code,
        role,
        deviceName,
      }),
    });
    expect(res.status).toBe(200);
    const enrolled = (await res.json()) as { deviceId: string; credential: string };

    const adapter = new WssOutboundAdapter({
      url: wsUrl,
      token: enrolled.credential,
      allowInsecureLoopbackWs: true,
      role,
      deviceId: enrolled.deviceId,
      capabilities: ["stream-mux"],
      autoReconnect: false,
    });
    const connection = await adapter.connect();
    const mux = connection.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      mux.close();
      adapter.close();
    });

    return { deviceId: enrolled.deviceId, adapter, mux };
  }

  it("supervises Hermes lifecycle (ensure, controlled crash restart, graceful shutdown) and enforces #21 dual-ticket isolation + client role gate", async () => {
    const { hub, httpUrl, wsUrl, hermesHome, socketPath } = await startHubWithHermes();
    const client = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mac-client");
    const machine = await enrollAndConnect(hub, httpUrl, wsUrl, "machine", "dev-mac");

    // 1. Client can inspect sidecar status; gateway.sock exists at transient socket path
    const statusBefore = (await client.mux.request(
      "mind.sidecar.status",
    )) as unknown as MindSidecarStatusResult;
    expect(statusBefore.sidecar.status).toBe("ready");
    expect(statusBefore.sidecar.pid).toBeGreaterThan(0);
    expect(existsSync(socketPath)).toBe(true);
    const initialPid = statusBefore.sidecar.pid as number;
    expect(isPidAlive(initialPid)).toBe(true);

    // 2. Verify #21 dual-ticket isolation directly against the supervised Hermes endpoint
    const endpoint = hub.getHermesService()?.supervisor.getEndpoint();
    expect(endpoint).not.toBeNull();
    if (endpoint === null || endpoint === undefined) {
      throw new Error("Expected resolved Hermes endpoint");
    }
    const ctl = new HermesControlSocketClient({ hermesHome, socketPath });

    // native-http ticket rejected on /api/ws
    const wrongForWs = await ctl.mintSessionTicket({
      profileId: endpoint.profileId,
      instanceId: endpoint.instanceId,
      purpose: "native-http",
    });
    await expect(
      dialLoopbackRawWebSocket({
        url: endpoint.wsUrl,
        protocols: ["hermes-gateway-v1", `hermes-gateway-ticket.${wrongForWs.ticket}`],
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // interactive ticket rejected on /api/plugins/kanban/events
    const wrongForKanban = await ctl.mintSessionTicket({
      profileId: endpoint.profileId,
      instanceId: endpoint.instanceId,
      purpose: "interactive",
    });
    const kanbanWsUrl = `ws://${new URL(endpoint.apiOrigin).host}/api/plugins/kanban/events`;
    await expect(
      dialLoopbackRawWebSocket({
        url: kanbanWsUrl,
        headers: { "X-Hermes-Gateway-Ticket": wrongForKanban.ticket },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // forged Origin rejected on /api/plugins/kanban/events even with valid native-http ticket
    const validNative = await ctl.mintSessionTicket({
      profileId: endpoint.profileId,
      instanceId: endpoint.instanceId,
      purpose: "native-http",
    });
    await expect(
      dialLoopbackRawWebSocket({
        url: kanbanWsUrl,
        headers: {
          "X-Hermes-Gateway-Ticket": validNative.ticket,
          Origin: "https://evil.example",
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 3. Verify Hub never exposes Hermes paths directly & strictly enforces client role gate
    const directProbe = await fetch(`${httpUrl}/api/plugins/kanban/board`);
    expect(directProbe.status).toBe(404);

    for (const method of [
      "mind.sidecar.status",
      "mind.settings.get",
      "mind.session.list",
      "kanban.board.get",
    ]) {
      await expect(machine.mux.request(method, {})).rejects.toSatisfy(
        (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
      );
    }

    // 4. Simulate unexpected Hermes sidecar crash -> supervisor restarts with backoff & recovers
    process.kill(initialPid, "SIGKILL");
    const recovered = await waitFor(
      () => {
        const h = hub.getHermesService()?.supervisor.getHealth();
        return h !== undefined &&
          h.status === "ready" &&
          h.pid !== undefined &&
          h.pid !== initialPid
          ? h
          : null;
      },
      6_000,
      "Hermes sidecar restart recovery",
    );
    expect(recovered.restartCount).toBeGreaterThanOrEqual(1);
    expect(recovered.pid).not.toBe(initialPid);

    // RPC works immediately after recovery
    const listedAfterCrash = (await client.mux.request(
      "mind.session.list",
      {},
    )) as unknown as MindSessionListResult;
    expect(Array.isArray(listedAfterCrash.sessions)).toBe(true);

    // 5. Hub graceful shutdown terminates managed Hermes sidecar process
    const newPid = recovered.pid as number;
    await hub.shutdown({ drainTimeoutMs: 2_000 });
    await waitFor(() => !isPidAlive(newPid), 4_000, "Hermes PID exit on Hub shutdown");
    expect(isPidAlive(newPid)).toBe(false);
  });

  it.each(["ANSWER", "TIMEOUT"])(
    "bridges native clarify %s within the original Mind turn",
    async (mode) => {
      const { hub, httpUrl, wsUrl } = await startHubWithHermes();
      const { mux } = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mac");
      const phone = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "phone");
      const {
        session: { sessionId },
      } = (await mux.request("mind.session.create", {})) as unknown as MindSessionCreateResult;
      const events: EventFrame[] = [];
      mux.onEvent((e) => events.push(e));
      await mux.subscribe({
        id: "hub",
        channel: EVENTS_CHANNEL,
        epochId: hub.getEpochId(),
        afterSeq: 0,
      });
      const live: EphemeralFrame[] = [];
      mux.onEphemeral((e) => live.push(e));
      await mux.subscribe({ id: "live", channel: sessionChannel(sessionId) });

      await mux.request("mind.session.send", { sessionId, text: "[NATIVE_" + mode + "]" });
      await waitFor(
        () =>
          live.some((e) => e.event === "mind.tool.progress" && e.payload.toolName === "clarify"),
        2000,
        "native clarify card",
      );
      const read = async () =>
        (await phone.mux.request("mind.session.get", {
          sessionId,
        })) as unknown as MindSessionGetResult;
      const request = (await read()).activeMessages?.find(
        (m) => m.questionRequest,
      )?.questionRequest;
      if (!request) throw Error("no active question");
      expect(request.requestedSchema?.questions).toMatchObject([
        { id: "q0", multiSelect: true },
        { id: "q1" },
      ]);
      const answer = () =>
        phone.mux.request("mind.session.send", {
          sessionId,
          text: "回答",
          questionResponse: {
            requestId: request.requestId,
            decision: "accept",
            responsePayload: { q0: ["甲", "乙"], q1: "好" },
          },
        });
      if (mode === "ANSWER") await answer();
      await waitFor(() => events.some((e) => e.event === "mind.turn.completed"), 3000, "completed");
      const completed = events.find((e) => e.event === "mind.turn.completed");
      const reply = JSON.parse(String(completed?.payload.text));
      if (mode === "ANSWER")
        expect(reply).toEqual({ outcome: "submitted", answers: { q0: '["甲","乙"]', q1: "好" } });
      else expect(reply.outcome).toBe("timed_out");
      expect((await read()).messages.find((m) => m.questionRequest)?.questionRequest?.status).toBe(
        mode === "ANSWER" ? "resolved" : "cancelled",
      );
      await expect(answer()).rejects.toThrow();
      expect(events.filter((e) => e.event === "mind.turn.started")).toHaveLength(1);
    },
  );

  it("keeps an explicit Mind question after completion and accepts only one device's answer", async () => {
    const { hub, httpUrl, wsUrl } = await startHubWithHermes();
    const { mux } = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mac");
    const phone = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "phone");
    const {
      session: { sessionId },
    } = (await mux.request("mind.session.create", {})) as unknown as MindSessionCreateResult;
    const events: EventFrame[] = [];
    mux.onEvent((e) => events.push(e));
    await mux.subscribe({
      id: "hub",
      channel: EVENTS_CHANNEL,
      epochId: hub.getEpochId(),
      afterSeq: 0,
    });
    const live: EphemeralFrame[] = [];
    mux.onEphemeral((e) => live.push(e));
    await mux.subscribe({ id: "live", channel: sessionChannel(sessionId) });
    const read = async () =>
      (
        (await phone.mux.request("mind.session.get", {
          sessionId,
        })) as unknown as MindSessionGetResult
      ).messages;
    await mux.request("mind.session.send", { sessionId, text: "[QUESTION_MIND]" });
    await waitFor(() => events.some((e) => e.event === "mind.turn.completed"), 3000, "question");
    await waitFor(() => live.some((e) => e.event === "mind.message.delta"), 3000, "question delta");
    expect(JSON.stringify([live, events])).not.toContain("<koto-question>");
    expect(live.find((e) => e.event === "mind.message.delta")?.payload.delta).toBe("准备出发");
    const original = (await read()).at(-1);
    expect(original).toMatchObject({
      text: "准备出发",
      questionRequest: {
        status: "pending",
        requestedSchema: {
          async: true,
          questions: [{ id: "first" }, { id: "route" }, { id: "notes" }],
        },
      },
    });
    const requestId = original?.questionRequest?.requestId;
    if (!requestId) throw Error("missing question");
    const params = {
      sessionId,
      text: "answer",
      questionResponse: {
        requestId,
        decision: "accept",
        responsePayload: { route: ["a", "b"], notes: "早上" },
      },
    };
    const send = () => mux.request("mind.session.send", params, { clientActionId: "mac-answer" });
    for (const questionResponse of [
      { requestId, decision: "decline", responsePayload: {} },
      { requestId, decision: "accept", responsePayload: { route: ["a"] } },
      { requestId, decision: "accept", responsePayload: { route: ["c"], notes: "早上" } },
    ])
      await expect(
        phone.mux.request("mind.session.send", { ...params, questionResponse }),
      ).rejects.toThrow();
    const other = () =>
      phone.mux.request("mind.session.send", params, { clientActionId: "phone-answer" });
    const results = await Promise.allSettled([send(), other()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winning = results.find((r) => r.status === "fulfilled");
    expect(await (results[0]?.status === "fulfilled" ? send() : other())).toEqual(winning?.value);
    await expect(
      mux.request("mind.session.send", params, { clientActionId: "late-answer" }),
    ).rejects.toThrow();
    await waitFor(
      () => events.filter((e) => e.event === "mind.turn.completed").length === 2,
      3000,
      "reply",
    );
    const history = await read();
    expect(history.filter((m) => m.role === "user")).toHaveLength(2);
    expect(history[1]?.questionRequest).toMatchObject({
      status: "resolved",
      responsePayload: params.questionResponse.responsePayload,
    });
    expect(history.at(-1)?.text).toContain("第 2 题 · 返程：路线\n海边、山区");
    expect(history.at(-1)?.text).toContain("早上");
  });

  it("retains pending Mind questions outside the recent history limit without interpreting ordinary lists", async () => {
    const { hub, httpUrl, wsUrl } = await startHubWithHermes();
    const { mux } = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mac");
    const {
      session: { sessionId },
    } = (await mux.request("mind.session.create", {})) as unknown as MindSessionCreateResult;
    const events: EventFrame[] = [];
    mux.onEvent((e) => events.push(e));
    await mux.subscribe({
      id: "hub",
      channel: EVENTS_CHANNEL,
      epochId: hub.getEpochId(),
      afterSeq: 0,
    });
    for (const text of ["[QUESTION_MIND]", "去哪？\n- 海边\n- 山区"]) {
      events.length = 0;
      await mux.request("mind.session.send", { sessionId, text });
      await waitFor(
        () => events.some((e) => e.event === "mind.turn.completed"),
        3000,
        "completion",
      );
    }
    const { messages } = (await mux.request("mind.session.get", {
      sessionId,
      limit: 1,
    })) as unknown as MindSessionGetResult;
    expect(messages.at(-1)?.text).toBe("Mind reply: 去哪？\n- 海边\n- 山区");
    expect(messages.at(-1)?.questionRequest).toBeUndefined();
    expect(messages.filter((m) => m.questionRequest?.status === "pending")).toHaveLength(1);
  });

  it("restores ordered Mind segments and tools on join, completion and limited history", async () => {
    const { hub, httpUrl, wsUrl } = await startHubWithHermes();
    const { mux } = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mind");
    const { session } = (await mux.request(
      "mind.session.create",
      {},
    )) as unknown as MindSessionCreateResult;
    const sessionId = session.sessionId;
    const events: EventFrame[] = [];
    const live: EphemeralFrame[] = [];
    mux.onEvent((e) => events.push(e));
    mux.onEphemeral((e) => live.push(e));
    await mux.subscribe({
      id: "hub",
      channel: EVENTS_CHANNEL,
      epochId: hub.getEpochId(),
      afterSeq: 0,
    });
    await mux.subscribe({ id: "live", channel: sessionChannel(sessionId) });
    await mux.request("mind.session.send", { sessionId, text: "[ORDERED_MIND]" });
    await waitFor(() => live.some((e) => e.event === "mind.tool.progress"), 3000, "tool start");
    const read = async (limit: number) =>
      (await mux.request("mind.session.get", {
        sessionId,
        limit,
      })) as unknown as MindSessionGetResult;
    expect((await read(10)).activeMessages?.map((m) => m.text)).toEqual(["适配", "B"]);
    await waitFor(() => events.some((e) => e.event === "mind.turn.completed"), 3000, "completed");
    // Durable events and live updates are delivered on independent channels.
    await waitFor(
      () => live.some((e) => e.event === "mind.message.delta" && e.payload.delta === "总结"),
      3000,
      "final delta",
    );
    expect(live.findLast((e) => e.event === "mind.message.delta")?.payload.timeline).toMatchObject([
      { text: "适配器" },
      { text: "B" },
      { text: "总结" },
    ]);
    expect(events.find((e) => e.event === "mind.turn.completed")?.payload.timeline).toMatchObject([
      { text: "适配器" },
      { text: "B" },
      { text: "总结" },
    ]);
    expect((await read(2)).messages.map((m) => m.text)).toEqual(["B", "总结"]);
    expect(JSON.stringify([events, live, await read(10)])).not.toContain("secret");
    expect(hub.getStore().readMindChildTimeline(sessionId, "nested")).toMatchObject([
      { parentId: "sub", payload: { summary: "secret" } },
    ]);
  });

  it("streams Mind Session turns (coalesced deltas + flush ordering), enforces OpenRPC session.resume/session.close lifecycle, passes attachmentIds, and recovers unknown turns from both prompt.receipt and CanonicalSnapshot.pending", async () => {
    const { hub, httpUrl, wsUrl, hermesHome } = await startHubWithHermes();
    const client = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mac-client");

    const hubEvents: EventFrame[] = [];
    const ephemerals: EphemeralFrame[] = [];
    client.mux.onEvent((ev) => hubEvents.push(ev));
    client.mux.onEphemeral((ep) => ephemerals.push(ep));

    // Subscribe to global Hub events
    await client.mux.subscribe({
      id: "sub-events",
      channel: EVENTS_CHANNEL,
      epochId: hub.getEpochId(),
      afterSeq: 0,
    });

    // Create Mind Session
    const created = (await client.mux.request("mind.session.create", {
      title: "Research Session",
      model: "claude-sonnet-4-6",
      provider: "anthropic",
    })) as unknown as MindSessionCreateResult;
    expect(created.session.title).toBe("Research Session");
    const sid = created.session.sessionId;
    expect(sid.startsWith("mind-")).toBe(true);

    // Subscribe to session:<sid> ephemeral streaming channel
    await client.mux.subscribe({ id: "sub-session", channel: sessionChannel(sid) });

    // Send a normal prompt with attachmentIds and observe coalesced deltas + flush ordering
    const sent = (await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "Hello Mind",
      attachmentIds: ["att-spec-1"],
    })) as unknown as MindSessionSendResult;
    expect(sent.status).toBe("streaming");

    await waitFor(
      () =>
        hubEvents.some((e) => e.event === "mind.turn.completed" && e.payload.sessionId === sid) &&
        ephemerals.some((e) => e.event === "mind.message.delta"),
      4_000,
      "mind.turn.completed event and coalesced mind.message.delta",
    );

    const reasoningDeltas = ephemerals.filter((e) => e.event === "mind.reasoning.delta");
    const textDeltas = ephemerals.filter((e) => e.event === "mind.message.delta");
    expect(reasoningDeltas).toHaveLength(1);
    // Two rapid message.delta chunks were coalesced into 1 single batch before turn completion
    expect(textDeltas).toHaveLength(1);
    expect(String(textDeltas[0]?.payload.delta)).toContain("Mind reply: Hello Mind");
    expect(String(textDeltas[0]?.payload.delta)).toContain("[Koto Attachments]");
    expect(String(textDeltas[0]?.payload.delta)).toContain("att-spec-1");

    // Verify history detail includes attachment reference
    const detail = (await client.mux.request("mind.session.get", {
      sessionId: sid,
    })) as unknown as MindSessionGetResult;
    expect(
      detail.messages.some(
        (m) => m.role === "user" && m.text.includes("Hello Mind") && m.text.includes("att-spec-1"),
      ),
    ).toBe(true);

    // Previous turn completed -> no active turn ID tracked
    expect(hub.resolveActiveMindTurnId(sid)).toBeUndefined();

    // Test interrupt on a slow turn & verify HubDaemon tracks authoritative active turn ID
    const slowSent = (await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "[SLOW_TURN] wait forever",
    })) as unknown as MindSessionSendResult;
    expect(slowSent.turnId).toBeDefined();
    expect(hub.resolveActiveMindTurnId(sid)).toBe(slowSent.turnId);

    const interrupted = (await client.mux.request("mind.session.interrupt", {
      sessionId: sid,
    })) as { interrupted: boolean; status: string };
    expect(interrupted.interrupted).toBe(true);
    expect(hub.resolveActiveMindTurnId(sid)).toBeUndefined();

    // Test 1: unknown turn detected via `prompt.receipt` notification
    await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "[TRIGGER_UNKNOWN] simulate receipt unknown",
    });
    const unknownEvent = await waitFor(
      () => hubEvents.find((e) => e.event === "mind.turn.unknown"),
      4_000,
      "mind.turn.unknown event from prompt.receipt",
    );
    const unknownTurn = unknownEvent.payload.unknownTurn as {
      sessionId: string;
      admissionId: string;
      executionGeneration: number;
    };
    expect(unknownTurn.sessionId).toBe(sid);
    expect(unknownTurn.executionGeneration).toBe(7);

    // Session detail surfaces unknownTurn and rejects new prompts until explicitly resolved
    const crashedDetail = (await client.mux.request("mind.session.get", {
      sessionId: sid,
    })) as unknown as MindSessionGetResult;
    expect(crashedDetail.session.status).toBe("unknown_turn");
    expect(crashedDetail.unknownTurn?.admissionId).toBe(unknownTurn.admissionId);

    await expect(
      client.mux.request("mind.session.send", {
        sessionId: sid,
        text: "Should be blocked before resolve_unknown",
      }),
    ).rejects.toThrowError();

    // User explicitly confirms crash-turn recovery via mind.prompt.resolve_unknown
    const resolved = (await client.mux.request("mind.prompt.resolve_unknown", {
      sessionId: sid,
      admissionId: unknownTurn.admissionId,
      executionGeneration: unknownTurn.executionGeneration,
    })) as unknown as MindPromptResolveUnknownResult;
    expect(resolved.status).toBe("terminal");
    expect(resolved.outcome).toBe("resolved_unknown");

    // Test 2: Real mid-turn sidecar crash (SIGKILL during [SLOW_TURN]) -> restart ->
    // Hub MUST call `session.resume` and detect `status: "unknown"` from `CanonicalSnapshot.pending`!
    const pidBeforeCrash = hub.getHermesService()?.supervisor.getHealth().pid;
    expect(pidBeforeCrash).toBeGreaterThan(0);

    await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "[SLOW_TURN] crash mid turn",
    });
    process.kill(pidBeforeCrash as number, "SIGKILL");

    await waitFor(
      () => {
        const h = hub.getHermesService()?.supervisor.getHealth();
        return h !== undefined && h.status === "ready" && h.pid !== pidBeforeCrash ? h : null;
      },
      6_000,
      "Hermes sidecar recovery after mid-turn crash",
    );

    // Calling mind.session.get after restart triggers `session.resume` and detects `status: "unknown"`
    // from CanonicalSnapshot.pending!
    const afterCrashDetail = (await client.mux.request("mind.session.get", {
      sessionId: sid,
    })) as unknown as MindSessionGetResult;
    expect(afterCrashDetail.session.status).toBe("unknown_turn");
    expect(afterCrashDetail.unknownTurn).toBeDefined();

    // Resolve the crash-recovered unknown turn using the resumed live runtime session_id
    const resolvedAfterCrash = (await client.mux.request("mind.prompt.resolve_unknown", {
      sessionId: sid,
      admissionId: afterCrashDetail.unknownTurn?.admissionId ?? "",
      executionGeneration: afterCrashDetail.unknownTurn?.executionGeneration ?? 0,
    })) as unknown as MindPromptResolveUnknownResult;
    expect(resolvedAfterCrash.status).toBe("terminal");
    expect(resolvedAfterCrash.outcome).toBe("resolved_unknown");

    // Subsequent prompt succeeds cleanly on the resumed live session!
    const afterResolve = (await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "Recovered cleanly",
    })) as unknown as MindSessionSendResult;
    expect(afterResolve.status).toBe("streaming");

    // Rename (live session.title) & Delete (must call session.close before session.delete!)
    const renamed = (await client.mux.request("mind.session.rename", {
      sessionId: sid,
      title: "Renamed Mind Session",
    })) as unknown as MindSessionRenameResult;
    expect(renamed.session.title).toBe("Renamed Mind Session");

    const deleted = (await client.mux.request("mind.session.delete", {
      sessionId: sid,
    })) as { deleted: boolean };
    expect(deleted.deleted).toBe(true);
    expect(
      hubEvents.some((e) => e.event === "mind.session.deleted" && e.payload.sessionId === sid),
    ).toBe(true);

    // Verify fake-hermes observed both session.resume (after restart) and session.close (before delete)
    const fakeState = JSON.parse(
      readFileSync(join(hermesHome, "fake-gateway-state.json"), "utf8"),
    ) as {
      resumeCalls: Array<{ storedId: string; liveId: string }>;
      closeCalls: Array<{ storedId: string; liveId: string }>;
    };
    expect(fakeState.resumeCalls.some((c) => c.storedId === sid)).toBe(true);
    expect(fakeState.closeCalls.some((c) => c.storedId === sid)).toBe(true);
  });

  it("applies first-boot env seed once, isolates child process env from seed/Hub secrets, triggers reload.env on apiKey clear, and preserves user config across Hub restarts", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "koto-hub-seed-"));
    cleanups.push(() => rmSync(baseDir, { recursive: true, force: true }));

    // Boot 1 with initial env seed + Hub secrets + provider seed vars
    const boot1 = await startHubWithHermes({
      baseDir,
      hermesEnv: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        KOTO_MIND_PROVIDER: "anthropic",
        KOTO_MIND_MODEL: "claude-sonnet-4-6",
        KOTO_MIND_API_KEY: "sk-ant-first-boot-seed-1111",
        KOTO_MIND_SOUL: "# Initial Seed Soul",
        KOTO_APNS_KEY: "super-secret-apns-key",
        HUB_ADMIN_TOKEN: "super-secret-hub-admin",
        OPENAI_API_KEY: "sk-proj-seed-should-not-enter-child",
        HERMES_MODEL: "seed-model-should-not-enter-child",
      },
    });
    const client1 = await enrollAndConnect(
      boot1.hub,
      boot1.httpUrl,
      boot1.wsUrl,
      "client",
      "mac-1",
    );

    // Assert child process env does NOT contain seed LLM env vars or Hub KOTO_* secrets!
    const stateBoot1 = JSON.parse(
      readFileSync(join(boot1.hermesHome, "fake-gateway-state.json"), "utf8"),
    ) as { lastChildEnvKeys: string[] };
    for (const forbidden of [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "HERMES_MODEL",
      "HERMES_PROVIDER",
      "KOTO_MIND_API_KEY",
      "KOTO_MIND_MODEL",
      "KOTO_MIND_PROVIDER",
      "KOTO_APNS_KEY",
      "HUB_ADMIN_TOKEN",
    ]) {
      expect(stateBoot1.lastChildEnvKeys).not.toContain(forbidden);
    }
    expect(stateBoot1.lastChildEnvKeys).toContain("HERMES_HOME");
    expect(stateBoot1.lastChildEnvKeys).toContain("HERMES_MANAGED_DIR");

    const initialSettings = (await client1.mux.request(
      "mind.settings.get",
      {},
    )) as unknown as MindSettingsGetResult;
    expect(initialSettings.settings.model).toBe("claude-sonnet-4-6");
    expect(initialSettings.settings.provider).toBe("anthropic");
    expect(initialSettings.settings.apiKeyConfigured).toBe(true);
    expect(initialSettings.settings.apiKeyMasked).toBe("sk-a****1111");
    expect(initialSettings.settings.apiKeySource).toBe("env_seed");
    expect(initialSettings.settings.soulMarkdown).toBe("# Initial Seed Soul");
    expect(JSON.stringify(initialSettings)).not.toContain("first-boot-seed");

    // Updating apiKey BEFORE any live session exists must succeed immediately (no slow model.save_key)
    // and defer reload.env until the first live session is created/attached.
    const updatedNoLiveSession = (await client1.mux.request("mind.settings.update", {
      provider: "deepseek",
      model: "deepseek-chat",
      reasoningEffort: "high",
      apiKey: "sk-ds-before-session-1234",
    })) as unknown as MindSettingsUpdateResult;
    expect(updatedNoLiveSession.settings.provider).toBe("deepseek");
    expect(updatedNoLiveSession.settings.model).toBe("deepseek-chat");
    expect(updatedNoLiveSession.settings.reasoningEffort).toBe("high");
    expect(updatedNoLiveSession.settings.apiKeyMasked).toBe("sk-d****1234");

    const stateBeforeSession = JSON.parse(
      readFileSync(join(boot1.hermesHome, "fake-gateway-state.json"), "utf8"),
    ) as { configUpdates: Array<{ method: string; params: Record<string, unknown> }> };
    expect(stateBeforeSession.configUpdates.some((u) => u.method === "model.save_key")).toBe(false);
    expect(stateBeforeSession.configUpdates.some((u) => u.method === "config.set")).toBe(false);

    // Creating a Mind Session picks up the deferred reload.env with a valid live session_id.
    const createdForReload = (await client1.mux.request("mind.session.create", {
      title: "Reload Env Probe",
    })) as unknown as MindSessionCreateResult;
    expect(createdForReload.session.sessionId.length).toBeGreaterThan(0);

    const stateAfterCreate = JSON.parse(
      readFileSync(join(boot1.hermesHome, "fake-gateway-state.json"), "utf8"),
    ) as { configUpdates: Array<{ method: string; params: Record<string, unknown> }> };
    expect(
      stateAfterCreate.configUpdates.some(
        (u) => u.method === "reload.env" && typeof u.params.session_id === "string",
      ),
    ).toBe(true);

    // Clearing apiKey: "" while a live session is active triggers reload.env immediately (no model.save_key).
    const reloadCountBeforeClear = stateAfterCreate.configUpdates.filter(
      (u) => u.method === "reload.env",
    ).length;
    const cleared = (await client1.mux.request("mind.settings.update", {
      apiKey: "",
      apiKeyProvider: "deepseek",
    })) as unknown as MindSettingsUpdateResult;
    expect(cleared.settings.apiKeyConfigured).toBe(false);
    const stateAfterClear = JSON.parse(
      readFileSync(join(boot1.hermesHome, "fake-gateway-state.json"), "utf8"),
    ) as { configUpdates: Array<{ method: string; params: Record<string, unknown> }> };
    expect(
      stateAfterClear.configUpdates.filter(
        (u) => u.method === "reload.env" && typeof u.params.session_id === "string",
      ).length,
    ).toBeGreaterThan(reloadCountBeforeClear);
    expect(stateAfterClear.configUpdates.some((u) => u.method === "model.save_key")).toBe(false);

    // User edits settings via Client RPC
    const updated = (await client1.mux.request("mind.settings.update", {
      provider: "openai",
      model: "gpt-5.4",
      apiKey: "sk-proj-user-chosen-secret-9999",
      soulMarkdown: "# Custom User Soul",
    })) as unknown as MindSettingsUpdateResult;
    expect(updated.settings.model).toBe("gpt-5.4");
    expect(updated.settings.provider).toBe("openai");
    expect(updated.settings.apiKeyMasked).toBe("sk-p****9999");
    expect(updated.settings.apiKeySource).toBe("user");
    expect(JSON.stringify(updated)).not.toContain("user-chosen-secret");

    client1.mux.close();
    client1.adapter.close();
    await boot1.hub.shutdown({ drainTimeoutMs: 2_000 });

    // Boot 2 on the same persistent HERMES_HOME with conflicting env seed values
    const boot2 = await startHubWithHermes({
      baseDir,
      hermesEnv: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        KOTO_MIND_PROVIDER: "anthropic",
        KOTO_MIND_MODEL: "claude-haiku-overwrite",
        KOTO_MIND_API_KEY: "sk-ant-overwrite-attempt-2222",
        OPENAI_API_KEY: "sk-proj-overwrite-attempt-3333",
        HERMES_MODEL: "gpt-overwrite-attempt",
        KOTO_MIND_SOUL: "# Overwrite Attempt Soul",
      },
    });
    const client2 = await enrollAndConnect(
      boot2.hub,
      boot2.httpUrl,
      boot2.wsUrl,
      "client",
      "mac-2",
    );

    // Child process on restart STILL must not see OPENAI_API_KEY or HERMES_MODEL
    const stateBoot2 = JSON.parse(
      readFileSync(join(boot2.hermesHome, "fake-gateway-state.json"), "utf8"),
    ) as { lastChildEnvKeys: string[] };
    expect(stateBoot2.lastChildEnvKeys).not.toContain("OPENAI_API_KEY");
    expect(stateBoot2.lastChildEnvKeys).not.toContain("HERMES_MODEL");

    const afterRestart = (await client2.mux.request(
      "mind.settings.get",
      {},
    )) as unknown as MindSettingsGetResult;
    expect(afterRestart.settings.provider).toBe("openai");
    expect(afterRestart.settings.model).toBe("gpt-5.4");
    expect(afterRestart.settings.apiKeyMasked).toBe("sk-p****9999");
    expect(afterRestart.settings.apiKeySource).toBe("user");
    expect(afterRestart.settings.soulMarkdown).toBe("# Custom User Soul");
    expect(afterRestart.settings.managedLockedKeys).toContain("platforms.*");
    expect(PROTOCOL_VERSION).toBe(1);
  });

  it("enforces device-scoped 24h clientActionId idempotency across Mind & Kanban write RPCs without storing plaintext API keys", async () => {
    const { hub, httpUrl, wsUrl } = await startHubWithHermes();
    const client = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mac-idempotent");

    // 1. mind.session.create retry with identical clientActionId returns cached session without duplicating
    const create1 = (await client.mux.request(
      "mind.session.create",
      { title: "Idempotent Session" },
      { clientActionId: "act-mind-create-1" },
    )) as unknown as MindSessionCreateResult;
    const create2 = (await client.mux.request(
      "mind.session.create",
      { title: "Idempotent Session" },
      { clientActionId: "act-mind-create-1" },
    )) as unknown as MindSessionCreateResult;
    expect(create2.session.sessionId).toBe(create1.session.sessionId);

    const listedSessions = (await client.mux.request(
      "mind.session.list",
      {},
    )) as unknown as MindSessionListResult;
    expect(listedSessions.sessions.filter((s) => s.title === "Idempotent Session")).toHaveLength(1);

    // 2. kanban.task.create retry with identical clientActionId does not create a second task
    const task1 = (await client.mux.request(
      "kanban.task.create",
      { title: "Idempotent Task" },
      { clientActionId: "act-kanban-create-1" },
    )) as unknown as KanbanTaskCreateResult;
    const task2 = (await client.mux.request(
      "kanban.task.create",
      { title: "Idempotent Task" },
      { clientActionId: "act-kanban-create-1" },
    )) as unknown as KanbanTaskCreateResult;
    expect(task2.task.taskId).toBe(task1.task.taskId);

    const board = (await client.mux.request(
      "kanban.board.get",
      {},
    )) as unknown as KanbanBoardGetResult;
    expect(board.board.tasks.filter((t) => t.title === "Idempotent Task")).toHaveLength(1);

    // 3. mind.settings.update stores ONLY masked/redacted MindSettings (never plaintext API key)
    const secretKey = "sk-proj-never-persist-in-client-actions-8888";
    const settings1 = (await client.mux.request(
      "mind.settings.update",
      { provider: "openai", model: "gpt-5.4", apiKey: secretKey },
      { clientActionId: "act-settings-update-1" },
    )) as unknown as MindSettingsUpdateResult;
    const settings2 = (await client.mux.request(
      "mind.settings.update",
      { provider: "openai", model: "gpt-5.4", apiKey: secretKey },
      { clientActionId: "act-settings-update-1" },
    )) as unknown as MindSettingsUpdateResult;
    expect(settings2).toEqual(settings1);
    expect(JSON.stringify(settings2)).not.toContain(secretKey);

    const cachedRaw = hub
      .getStore()
      .lookupClientAction(client.deviceId, "act-settings-update-1", "mind.settings.update");
    expect(cachedRaw).not.toBeNull();
    expect(JSON.stringify(cachedRaw)).not.toContain(secretKey);
    expect(JSON.stringify(cachedRaw)).toContain("sk-p****8888");

    // 4. Reusing same clientActionId on a different method rejects with conflict
    await expect(
      client.mux.request(
        "kanban.task.create",
        { title: "Wrong method reuse" },
        { clientActionId: "act-mind-create-1" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "conflict",
    );
  });

  it("projects single primary Task board, emits kanban.board.synced on connect/reconnect, schedules with until + native auto-wakeup, and links Task <-> Mind Session without duplicating reference", async () => {
    const { hub, httpUrl, wsUrl } = await startHubWithHermes();
    const client = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "ios-client");

    const hubEvents: EventFrame[] = [];
    client.mux.onEvent((ev) => hubEvents.push(ev));
    await client.mux.subscribe({
      id: "sub-events",
      channel: EVENTS_CHANNEL,
      epochId: hub.getEpochId(),
      afterSeq: 0,
    });

    // 0. kanban.board.synced was emitted on initial connect (replayed via afterSeq: 0)
    await waitFor(
      () => hubEvents.some((e) => e.event === "kanban.board.synced"),
      4_000,
      "initial kanban.board.synced event",
    );

    // 1. Create Task + Add Comment + Inspect Board
    const created = (await client.mux.request("kanban.task.create", {
      title: "Investigate SQLite WAL checkpoint",
      description: "Check checkpoint latency under concurrent sync batches.",
      priority: "high",
      labels: ["hub", "sqlite"],
    })) as unknown as KanbanTaskCreateResult;
    const taskId = created.task.taskId;
    expect(created.task.uri).toBe(`koto://kanban/${taskId}`);

    const commented = (await client.mux.request("kanban.task.comment.add", {
      taskId,
      body: "Observed 12ms spike during 100-event backfill",
    })) as unknown as KanbanTaskCommentAddResult;
    expect(commented.task.comments).toHaveLength(1);

    await waitFor(
      () => hubEvents.some((e) => e.event === "kanban.task.commented"),
      4_000,
      "kanban.task.commented broadcast",
    );

    const board = (await client.mux.request(
      "kanban.board.get",
      {},
    )) as unknown as KanbanBoardGetResult;
    expect(board.board.boardId).toBe("primary");
    expect(board.board.tasks.some((t) => t.taskId === taskId)).toBe(true);

    // Update & status transition via kanban.task.update and kanban.task.transition
    const updatedTask = (await client.mux.request("kanban.task.update", {
      taskId,
      priority: "urgent",
      labels: ["hub", "sqlite", "perf"],
    })) as { task: { priority: string; labels: string[] } };
    expect(updatedTask.task.priority).toBe("urgent");
    expect(updatedTask.task.labels).toContain("perf");

    const transitionedTask = (await client.mux.request("kanban.task.transition", {
      taskId,
      status: "in_progress",
    })) as { task: { status: string } };
    expect(transitionedTask.task.status).toBe("in_progress");

    // 2. Schedule Task with explicit ISO-8601 `until` (~1s in future) and observe native auto-wakeup!
    const wakeAt = new Date(Math.ceil(Date.now() / 1000) * 1000 + 1_000).toISOString();
    const scheduled = (await client.mux.request("kanban.task.schedule", {
      taskId,
      until: wakeAt,
      reason: "defer until review window",
    })) as unknown as KanbanTaskScheduleResult;
    expect(scheduled.task.status).toBe("scheduled");
    expect(scheduled.task.scheduledUntil).toBeDefined();
    expect(scheduled.task.scheduleReason).toContain(`SCHEDULED_UNTIL=${wakeAt}`);

    // Hermes native dispatcher wakes the task automatically and Hub projects `kanban.task.unblocked` via hubSeq
    const unblockedEv = await waitFor(
      () =>
        hubEvents.find(
          (e) =>
            e.event === "kanban.task.unblocked" &&
            (e.payload.task as { taskId?: string } | undefined)?.taskId === taskId,
        ),
      5_000,
      "native due-time kanban.task.unblocked event",
    );
    expect(unblockedEv.payload.reason).toBe("scheduled deadline elapsed");
    expect((unblockedEv.payload.task as { status: string }).status).toBe("todo");

    // 3. One-click Task -> Mind Session link/open with initialPrompt injects reference ONCE (not twice!)
    const linked1 = (await client.mux.request("kanban.task.open_mind_session", {
      taskId,
      initialPrompt: "Summarize the WAL spike root cause",
    })) as unknown as KanbanTaskOpenMindSessionResult;
    expect(linked1.created).toBe(true);
    expect(linked1.injectedReference).toContain(`koto://kanban/${taskId}`);
    expect(linked1.injectedReference).toContain("Investigate SQLite WAL checkpoint");
    expect(linked1.injectedReference).toContain("Observed 12ms spike during 100-event backfill");
    expect(linked1.link.taskUri).toBe(`koto://kanban/${taskId}`);
    expect(linked1.task.linkedMindSessionIds).toContain(linked1.session.sessionId);
    expect(linked1.session.linkedTaskIds).toContain(taskId);

    // Wait for initialPrompt turn to settle and verify injectedReference appears ONLY ONCE
    await waitFor(
      () =>
        hubEvents.some(
          (e) =>
            e.event === "mind.turn.completed" && e.payload.sessionId === linked1.session.sessionId,
        ),
      4_000,
      "mind.turn.completed after open_mind_session initialPrompt",
    );

    const mindDetail = (await client.mux.request("mind.session.get", {
      sessionId: linked1.session.sessionId,
    })) as unknown as MindSessionGetResult;
    expect(mindDetail.session.linkedTaskIds).toContain(taskId);
    expect(mindDetail.pinnedFocus?.some((p) => p.uri === `koto://kanban/${taskId}`)).toBe(true);
    const userMsgs = mindDetail.messages.filter((m) => m.role === "user");
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0]?.text).toBe("Summarize the WAL spike root cause");
    expect(userMsgs[0]?.text).not.toContain("[Koto Focused Context References]");

    const assistantMsgs = mindDetail.messages.filter((m) => m.role === "assistant");
    expect(assistantMsgs).toHaveLength(1);
    expect(assistantMsgs[0]?.text).toContain("Summarize the WAL spike root cause");
    expect(assistantMsgs[0]?.text).toContain("[Koto Focused Context References]");
    expect(assistantMsgs[0]?.text).toContain(`koto://kanban/${taskId}`);
    expect(
      (assistantMsgs[0]?.text.match(new RegExp(`koto://kanban/${taskId}`, "g")) ?? []).length,
    ).toBe(1);

    // Verify bidirectional link persists on kanban.task.get
    const taskDetail = (await client.mux.request("kanban.task.get", {
      taskId,
    })) as unknown as KanbanTaskGetResult;
    expect(taskDetail.task.linkedMindSessionIds).toContain(linked1.session.sessionId);

    // Calling open_mind_session again switches into the existing linked Mind Session (created: false)
    // and when initialPrompt is passed into an existing session, injects reference once with the prompt
    const linked2 = (await client.mux.request("kanban.task.open_mind_session", {
      taskId,
      initialPrompt: "Follow up on checkpoint timing",
    })) as unknown as KanbanTaskOpenMindSessionResult;
    expect(linked2.created).toBe(false);
    expect(linked2.session.sessionId).toBe(linked1.session.sessionId);

    // Wait for follow-up turn to settle so assistant echo is persisted in history
    await waitFor(
      () =>
        hubEvents.filter(
          (e) =>
            e.event === "mind.turn.completed" && e.payload.sessionId === linked1.session.sessionId,
        ).length >= 2,
      4_000,
      "second mind.turn.completed after open_mind_session follow-up prompt",
    );

    const mindDetailAfterExisting = (await client.mux.request("mind.session.get", {
      sessionId: linked1.session.sessionId,
    })) as unknown as MindSessionGetResult;
    const followUpUserMsg = mindDetailAfterExisting.messages.find(
      (m) => m.role === "user" && m.text.includes("Follow up on checkpoint timing"),
    );
    expect(followUpUserMsg?.text).toBe("Follow up on checkpoint timing");
    expect(followUpUserMsg?.text).not.toContain("[Koto Focused Context References]");
    expect(followUpUserMsg?.text).not.toContain("[Koto Kanban Task Reference]");

    const followUpAssistantMsg = mindDetailAfterExisting.messages.find(
      (m) => m.role === "assistant" && m.text.includes("Follow up on checkpoint timing"),
    );
    expect(followUpAssistantMsg?.text).toContain(`koto://kanban/${taskId}`);
    expect(followUpAssistantMsg?.text).toContain("[Koto Focused Context References]");
    expect(followUpAssistantMsg?.text).not.toContain("[Koto Kanban Task Reference]");
    expect(
      (followUpAssistantMsg?.text.match(new RegExp(`koto://kanban/${taskId}`, "g")) ?? []).length,
    ).toBe(1);

    // 4. Delete Task & confirm kanban.task.deleted broadcast + link cleanup
    const del = (await client.mux.request("kanban.task.delete", {
      taskId,
    })) as { deleted: boolean };
    expect(del.deleted).toBe(true);
    await waitFor(
      () => hubEvents.some((e) => e.event === "kanban.task.deleted" && e.payload.taskId === taskId),
      4_000,
      "kanban.task.deleted event",
    );
    expect(hub.getStore().listLinkedMindSessionIds(taskId)).toHaveLength(0);
  });
});
