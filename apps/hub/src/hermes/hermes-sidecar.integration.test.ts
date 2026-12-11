import { existsSync, mkdtempSync, rmSync } from "node:fs";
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

  it("streams Mind Session turns (ephemeral + persisted), handles interrupt, rename, delete, and prompt.resolve_unknown crash recovery", async () => {
    const { hub, httpUrl, wsUrl } = await startHubWithHermes();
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

    // Subscribe to session:<sid> ephemeral streaming channel
    await client.mux.subscribe({ id: "sub-session", channel: sessionChannel(sid) });

    // Send a normal prompt and observe streaming ephemeral deltas + persisted turn completion
    const sent = (await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "Hello Mind",
    })) as unknown as MindSessionSendResult;
    expect(sent.status).toBe("streaming");

    await waitFor(
      () => hubEvents.some((e) => e.event === "mind.turn.completed" && e.payload.sessionId === sid),
      4_000,
      "mind.turn.completed event",
    );

    const reasoningDeltas = ephemerals.filter((e) => e.event === "mind.reasoning.delta");
    const textDeltas = ephemerals.filter((e) => e.event === "mind.message.delta");
    expect(reasoningDeltas.length).toBeGreaterThanOrEqual(1);
    expect(textDeltas.map((d) => String(d.payload.delta)).join("")).toBe("Mind reply: Hello Mind");

    // Verify history detail
    const detail = (await client.mux.request("mind.session.get", {
      sessionId: sid,
    })) as unknown as MindSessionGetResult;
    expect(
      detail.messages.some((m) => m.role === "assistant" && m.text === "Mind reply: Hello Mind"),
    ).toBe(true);

    // Test interrupt on a slow turn
    await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "[SLOW_TURN] wait forever",
    });
    const interrupted = (await client.mux.request("mind.session.interrupt", {
      sessionId: sid,
    })) as { interrupted: boolean; status: string };
    expect(interrupted.interrupted).toBe(true);

    // Test crash-turn unknown outcome + explicit prompt.resolve_unknown recovery
    await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "[TRIGGER_UNKNOWN] simulate crash",
    });
    const unknownEvent = await waitFor(
      () => hubEvents.find((e) => e.event === "mind.turn.unknown"),
      4_000,
      "mind.turn.unknown event",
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

    // Subsequent prompt succeeds cleanly!
    const afterResolve = (await client.mux.request("mind.session.send", {
      sessionId: sid,
      text: "Recovered cleanly",
    })) as unknown as MindSessionSendResult;
    expect(afterResolve.status).toBe("streaming");

    // Rename & Delete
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
  });

  it("applies first-boot env seed once, masks API keys on read, and preserves user config across Hub restarts", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "koto-hub-seed-"));
    cleanups.push(() => rmSync(baseDir, { recursive: true, force: true }));

    // Boot 1 with initial env seed
    const boot1 = await startHubWithHermes({
      baseDir,
      hermesEnv: {
        KOTO_MIND_PROVIDER: "anthropic",
        KOTO_MIND_MODEL: "claude-sonnet-4-6",
        KOTO_MIND_API_KEY: "sk-ant-first-boot-seed-1111",
        KOTO_MIND_SOUL: "# Initial Seed Soul",
      },
    });
    const client1 = await enrollAndConnect(
      boot1.hub,
      boot1.httpUrl,
      boot1.wsUrl,
      "client",
      "mac-1",
    );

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
        KOTO_MIND_PROVIDER: "anthropic",
        KOTO_MIND_MODEL: "claude-haiku-overwrite",
        KOTO_MIND_API_KEY: "sk-ant-overwrite-attempt-2222",
        OPENAI_API_KEY: "sk-proj-overwrite-attempt-3333",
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

  it("projects single primary Task board, schedules with until + native auto-wakeup broadcast, and links Task <-> Mind Session with koto://kanban/<taskId>", async () => {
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

    // 3. One-click Task -> Mind Session handoff with structured koto://kanban/<taskId> injection & bidirectional link
    const handoff1 = (await client.mux.request("kanban.task.open_mind_session", {
      taskId,
    })) as unknown as KanbanTaskOpenMindSessionResult;
    expect(handoff1.created).toBe(true);
    expect(handoff1.injectedReference).toContain(`koto://kanban/${taskId}`);
    expect(handoff1.injectedReference).toContain("Investigate SQLite WAL checkpoint");
    expect(handoff1.injectedReference).toContain("Observed 12ms spike during 100-event backfill");
    expect(handoff1.link.taskUri).toBe(`koto://kanban/${taskId}`);
    expect(handoff1.task.linkedMindSessionIds).toContain(handoff1.session.sessionId);
    expect(handoff1.session.linkedTaskIds).toContain(taskId);

    // Verify seed reference was injected into the interactive Mind Session history
    const mindDetail = (await client.mux.request("mind.session.get", {
      sessionId: handoff1.session.sessionId,
    })) as unknown as MindSessionGetResult;
    expect(mindDetail.session.linkedTaskIds).toContain(taskId);
    expect(mindDetail.messages.some((m) => m.text.includes(`koto://kanban/${taskId}`))).toBe(true);

    // Verify bidirectional link persists on kanban.task.get
    const taskDetail = (await client.mux.request("kanban.task.get", {
      taskId,
    })) as unknown as KanbanTaskGetResult;
    expect(taskDetail.task.linkedMindSessionIds).toContain(handoff1.session.sessionId);

    // Calling open_mind_session again switches into the existing linked Mind Session (created: false)
    const handoff2 = (await client.mux.request("kanban.task.open_mind_session", {
      taskId,
    })) as unknown as KanbanTaskOpenMindSessionResult;
    expect(handoff2.created).toBe(false);
    expect(handoff2.session.sessionId).toBe(handoff1.session.sessionId);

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
