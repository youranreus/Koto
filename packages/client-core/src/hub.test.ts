import {
  type CodingSession,
  type HubDirectorySnapshot,
  type JsonObject,
  type JsonValue,
  jsonObjectSchema,
  type MachineState,
  PROTOCOL_VERSION,
  type Project,
} from "@koto/protocol";
import {
  createKotoError,
  EVENTS_CHANNEL,
  KotoTransportError,
  type StreamMux,
  WssServerAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DualClient } from "./dual.ts";
import { connectHub, type HubCredentials } from "./hub.ts";
import { LocalClient, type LocalRecord } from "./index.ts";

const NOW = "2026-01-01T00:00:00.000Z";

function makeMachine(
  machineId: string,
  status: MachineState["status"] = "online",
  overrides: Partial<MachineState> = {},
): MachineState {
  return {
    machineId,
    name: machineId,
    platform: "darwin",
    arch: "arm64",
    formFactor: "mini",
    status,
    epochId: `epoch-${machineId}`,
    machineSeq: 1,
    localCeiling: "auto-dispatch",
    maxRuntimeMode: "approval-required",
    mindMaxRuntimeMode: "approval-required",
    allowRemoteTerminal: true,
    panicLocked: false,
    startedAt: NOW,
    ...overrides,
  };
}

function makeProject(machineId: string, projectId: string): Project {
  return {
    machineId,
    projectId,
    name: `${machineId}-${projectId}`,
    rootPath: `/repo/${projectId}`,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeSession(machineId: string, projectId: string, sessionId: string): CodingSession {
  return {
    sessionId,
    projectId,
    machineId,
    harnessId: "codex",
    title: "Session",
    cwd: `/repo/${projectId}`,
    status: "idle",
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
      thinkingStream: false,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    },
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: false,
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
  };
}

async function startFakeHub(options?: {
  machines?: MachineState[];
  projects?: Project[];
  sessions?: CodingSession[];
  onRequest?: (
    method: string,
    params: JsonObject,
    clientActionId?: string,
  ) => Promise<JsonValue | undefined> | JsonValue | undefined;
}) {
  const hubId = "hub-test-1";
  const epochId = "hub-epoch-1";
  let hubSeq = 1;
  const machines = options?.machines ?? [makeMachine("local-mac"), makeMachine("remote-mini")];
  const projects = options?.projects ?? [
    makeProject("local-mac", "p-local"),
    makeProject("remote-mini", "p-remote"),
  ];
  const sessions = options?.sessions ?? [
    makeSession("local-mac", "p-local", "s-local"),
    makeSession("remote-mini", "p-remote", "s-remote"),
  ];
  const subFrames: Array<Record<string, unknown>> = [];
  const requests: Array<{
    method: string;
    params: JsonObject;
    clientActionId?: string;
  }> = [];
  let clientMux: StreamMux | undefined;

  const snapshot = (): HubDirectorySnapshot => ({
    epochId,
    hubSeq,
    hub: {
      hubId,
      status: "ok",
      protocolVersion: PROTOCOL_VERSION,
      epochId,
      hubSeq,
      connectedMachineCount: machines.filter((m) => m.status === "online").length,
      connectedClientCount: 1,
      startedAt: NOW,
    },
    machines: structuredClone(machines),
    projects: structuredClone(projects),
    ...(sessions.length ? { sessions: structuredClone(sessions) } : {}),
    generatedAt: NOW,
  });

  const server = new WssServerAdapter({
    host: "127.0.0.1",
    port: 0,
    path: "/ws",
    auth: { token: "client-secret" },
    handshake: {
      role: "hub",
      epochId,
      allowedPeerRoles: ["client"],
      capabilities: ["sessionResumeV2", "readProgressV1"],
    },
  });

  server.onConnection((conn) => {
    const mux = conn.createStreamMux();
    clientMux = mux;
    mux.onSubscribe((frame) => {
      if (frame.channel === EVENTS_CHANNEL) {
        subFrames.push({ ...frame });
        void mux.sendControlFrame({
          type: "res",
          id: frame.id,
          ok: false,
          error: createKotoError(
            "resync_required",
            "Initial snapshot",
            true,
            jsonObjectSchema.parse({
              reason: "initial_sync",
              expectedEpochId: epochId,
              latestHubSeq: hubSeq,
              snapshot: snapshot(),
            }),
          ),
        });
        return;
      }
      if (frame.channel.startsWith("session:")) {
        const sessionId = frame.channel.slice("session:".length);
        const targetEpoch = frame.epochId ?? "epoch-remote-mini";
        const throughSeq = frame.afterSeq ?? 0;
        void (async () => {
          await mux.sendControlFrame({
            type: "res",
            id: frame.id,
            ok: true,
            result: {
              status: "subscribed",
              sessionId,
              mode: "up_to_date",
              epochId: targetEpoch,
              sessionSeq: throughSeq,
              hasActiveTurn: false,
              replayCount: 0,
            },
          });
          await mux.sendEphemeral({
            type: "ephemeral",
            channel: frame.channel,
            subscriptionId: frame.id,
            event: "session.caught_up",
            payload: {
              subscriptionId: frame.id,
              sessionId,
              epochId: targetEpoch,
              throughSeq,
            },
          });
        })();
      }
    });
    mux.onRequest(async (req): Promise<JsonValue> => {
      const params = req.params ?? {};
      requests.push({
        method: req.method,
        params,
        ...(req.clientActionId ? { clientActionId: req.clientActionId } : {}),
      });
      if (options?.onRequest) {
        const handled = await options.onRequest(req.method, params, req.clientActionId);
        if (handled !== undefined) return handled;
      }
      if (req.method === "hub.directory.snapshot") {
        return jsonObjectSchema.parse(snapshot());
      }
      if (req.method === "hub.machines.list") {
        return jsonObjectSchema.parse({ machines: structuredClone(machines), epochId, hubSeq });
      }
      throw new KotoTransportError(
        createKotoError("invalid_request", `Unhandled method: ${req.method}`, false),
      );
    });
  });

  const { port } = await server.listen();
  const creds: HubCredentials = {
    hubId,
    epochId,
    hubUrl: `http://127.0.0.1:${port}/`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    deviceId: "desktop-client-1",
    credential: "client-secret",
    role: "client",
    enrolledAt: NOW,
  };

  return {
    creds,
    subFrames,
    requests,
    snapshot,
    async emitHubEvent(event: string, payload: Record<string, unknown>, seqOverride?: number) {
      hubSeq = seqOverride ?? hubSeq + 1;
      await clientMux?.sendEvent({
        type: "event",
        channel: EVENTS_CHANNEL,
        epochId,
        seq: hubSeq,
        event,
        timestamp: NOW,
        payload: jsonObjectSchema.parse(payload),
      });
      return hubSeq;
    },
    close: () => server.close(),
  };
}

describe("connectHub Hub-direct remote model and full events stream", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("subscribes to full Hub events without excludeMachineIds, handles continuous local events without snapshot resync, and creates remoteConnection synchronously without machine.status handshake", async () => {
    const fake = await startFakeHub();
    cleanups.push(() => fake.close());

    const hub = await connectHub(fake.creds, { allowInsecureLoopback: true });
    cleanups.push(() => hub.close());

    // 1. Subscribed to full events without excludeMachineIds
    expect(fake.subFrames).toHaveLength(1);
    expect(fake.subFrames[0]).not.toHaveProperty("excludeMachineIds");
    expect(hub.directory().machines.map((m) => m.machineId)).toEqual(["local-mac", "remote-mini"]);

    // 2. Continuous local machine events advance hubSeq contiguously without triggering hub.directory.snapshot or hub.machines.list
    const updates: HubDirectorySnapshot[] = [];
    hub.onDirectory((snap) => updates.push(snap));

    const localSession2 = makeSession("local-mac", "p-local", "s-local-2");
    await fake.emitHubEvent("session.created", { session: localSession2 });
    await fake.emitHubEvent("machine.status_changed", {
      machine: makeMachine("local-mac", "offline"),
    });

    await vi.waitFor(() => {
      expect(updates).toHaveLength(2);
    });
    expect(hub.directory().hubSeq).toBe(3);
    expect(hub.directory().machines.find((m) => m.machineId === "local-mac")?.status).toBe(
      "offline",
    );
    expect(fake.requests.filter((r) => r.method === "hub.directory.snapshot")).toHaveLength(0);
    expect(fake.requests.filter((r) => r.method === "hub.machines.list")).toHaveLength(0);

    // 3. Synchronously creates remoteConnection without any machine.status RPC handshake
    const remoteConn = hub.remoteConnection("remote-mini");
    expect(remoteConn.connected).toBe(true);
    expect(remoteConn.machineId).toBe("remote-mini");
    expect(remoteConn.epochId).toBe("epoch-remote-mini");
    expect(remoteConn.formFactor).toBe("mini");
    expect(
      fake.requests.filter(
        (r) => r.method === "hub.machine.proxy" && r.params.method === "machine.status",
      ),
    ).toHaveLength(0);

    // 4. Legacy openMachine & onLocalPresence APIs are removed
    expect("openMachine" in hub).toBe(false);
    expect("onLocalPresence" in hub).toBe(false);
  });

  it("does not block write RPCs during directory refresh and does not tear down Hub on transient directory snapshot failure", async () => {
    const refreshGate = Promise.withResolvers<void>();
    let snapshotAttempts = 0;
    let hubClosed = false;

    const fake = await startFakeHub({
      onRequest: async (method, params) => {
        if (method === "hub.directory.snapshot") {
          snapshotAttempts++;
          if (snapshotAttempts === 1) {
            await refreshGate.promise;
            throw new KotoTransportError(
              createKotoError("timeout", "Transient snapshot timeout", true),
            );
          }
          return jsonObjectSchema.parse(fake.snapshot());
        }
        if (method === "hub.machine.proxy" && params.method === "session.prompt") {
          return { ok: true };
        }
        return undefined;
      },
    });
    cleanups.push(() => fake.close());

    const hub = await connectHub(fake.creds, { allowInsecureLoopback: true });
    cleanups.push(() => hub.close());
    hub.onClose(() => {
      hubClosed = true;
    });

    const remoteConn = hub.remoteConnection("remote-mini");

    // Trigger an unknown event so reload() starts an async hub.directory.snapshot refresh (loading = true)
    await fake.emitHubEvent("custom.unknown_event", {});
    await vi.waitFor(() => {
      expect(snapshotAttempts).toBe(1);
    });

    // While directory refresh is in-flight, a write RPC with clientActionId MUST succeed (no !synchronized gate)
    const writeResult = await remoteConn.request(
      "session.prompt",
      { sessionId: "s-remote", prompt: "hello" },
      "action-during-refresh",
    );
    expect(writeResult).toEqual({ ok: true });

    // Now fail the in-flight snapshot transiently: Hub connection and remoteConnection MUST stay open
    refreshGate.resolve();
    await vi.waitFor(
      () => {
        expect(hub.directory().hubSeq).toBe(2);
      },
      { timeout: 3000 },
    );
    expect(hubClosed).toBe(false);
    expect(remoteConn.connected).toBe(true);
  });

  it("never tears down remoteConnection or Hub on transient session.snapshot or proxied RPC failures", async () => {
    let hubClosed = false;
    let remoteClosed = false;
    let snapshotCalls = 0;
    const remoteSession = makeSession("remote-mini", "p-remote", "s-remote");

    const fake = await startFakeHub({
      onRequest: async (method, params) => {
        if (method !== "hub.machine.proxy") return undefined;
        if (params.method === "session.prompt") {
          throw new KotoTransportError(
            createKotoError("machine_disconnected", "Transient relay glitch", true),
          );
        }
        if (params.method === "session.snapshot") {
          snapshotCalls++;
          if (snapshotCalls === 1) {
            throw new KotoTransportError(
              createKotoError("timeout", "Initial snapshot timeout", true),
            );
          }
          if (snapshotCalls === 3) {
            throw new KotoTransportError(
              createKotoError("timeout", "Background snapshot timeout", true),
            );
          }
          return jsonObjectSchema.parse({
            session: { ...remoteSession, sessionSeq: snapshotCalls },
            epochId: "epoch-remote-mini",
            sessionSeq: snapshotCalls,
            recentEvents: [],
            pendingRuntimeRequests: [],
            queuedTurns: [],
            generatedAt: NOW,
          });
        }
        return undefined;
      },
    });
    cleanups.push(() => fake.close());

    const hub = await connectHub(fake.creds, { allowInsecureLoopback: true, refreshMs: 20 });
    cleanups.push(() => hub.close());
    hub.onClose(() => {
      hubClosed = true;
    });

    const remoteConn = hub.remoteConnection("remote-mini");
    remoteConn.onClose(() => {
      remoteClosed = true;
    });

    // 1. Proxied RPC returning machine_disconnected must NOT tear down remoteConn or Hub
    await expect(
      remoteConn.request("session.prompt", { sessionId: "s-remote" }, "act-1"),
    ).rejects.toThrow(/Transient relay glitch/);
    expect(remoteConn.connected).toBe(true);
    expect(remoteClosed).toBe(false);
    expect(hubClosed).toBe(false);

    // 2. Initial session.snapshot failure rejects subscribe() locally without closing remoteConn
    await expect(
      remoteConn.subscribe(
        "s-remote",
        () => {},
        () => {},
      ),
    ).rejects.toThrow(/Initial snapshot timeout/);
    expect(remoteConn.connected).toBe(true);
    expect(remoteClosed).toBe(false);
    expect(hubClosed).toBe(false);

    // 3. Subsequent subscribe succeeds; a background scheduled refresh failure recovers via backoff without closing remoteConn
    const snapshots: number[] = [];
    const stop = await remoteConn.subscribe(
      "s-remote",
      () => {},
      (snap) => snapshots.push(snap.sessionSeq),
    );
    cleanups.push(stop);
    expect(snapshots).toEqual([2]);

    // Trigger background refresh (attempt #3 fails transiently, retry #4 succeeds)
    await fake.emitHubEvent("session.updated", {
      session: { ...remoteSession, sessionSeq: 4 },
    });
    await vi.waitFor(
      () => {
        expect(snapshotCalls).toBeGreaterThanOrEqual(4);
      },
      { timeout: 3000 },
    );
    expect(remoteConn.connected).toBe(true);
    expect(remoteClosed).toBe(false);
    expect(hubClosed).toBe(false);
    expect(snapshots).toContain(4);
  });

  it("tags pre-wire remote request failures with preWire=true while keeping post-wire disconnects ambiguous", async () => {
    const postWireGate = Promise.withResolvers<void>();
    const fake = await startFakeHub({
      onRequest: async (method) => {
        if (method === "hub.machine.proxy") {
          await postWireGate.promise;
          return { ok: true };
        }
        return undefined;
      },
    });
    cleanups.push(() => fake.close());

    const hub = await connectHub(fake.creds, { allowInsecureLoopback: true, refreshMs: 20 });
    cleanups.push(() => hub.close());

    const remoteConn = hub.remoteConnection("remote-mini");

    // 1. Pre-wire forbidden machineId param -> protocol_error with preWire: true
    let paramErr: unknown;
    try {
      await remoteConn.request("session.prompt", { machineId: "spoof", sessionId: "s-remote" });
    } catch (err) {
      paramErr = err;
    }
    expect(paramErr).toBeInstanceOf(KotoTransportError);
    expect((paramErr as KotoTransportError).code).toBe("protocol_error");
    expect((paramErr as KotoTransportError).details?.preWire).toBe(true);

    // 1b. Pre-wire non-JSON params failing jsonObjectSchema.parse -> protocol_error with preWire: true
    let schemaErr: unknown;
    try {
      await remoteConn.request("session.prompt", {
        sessionId: "s-remote",
        bad: Number.NaN,
      });
    } catch (err) {
      schemaErr = err;
    }
    expect(schemaErr).toBeInstanceOf(KotoTransportError);
    expect((schemaErr as KotoTransportError).code).toBe("protocol_error");
    expect((schemaErr as KotoTransportError).details?.preWire).toBe(true);
    expect(fake.requests.filter((r) => r.method === "hub.machine.proxy")).toHaveLength(0);

    // 2. Post-wire disconnect after request already went to Hub -> machine_disconnected WITHOUT preWire
    const inflight = remoteConn.request("session.prompt", { sessionId: "s-remote" }, "act-in");
    await vi.waitFor(() => {
      expect(fake.requests.some((r) => r.method === "hub.machine.proxy")).toBe(true);
    });
    remoteConn.close();
    postWireGate.resolve();
    let postErr: unknown;
    try {
      await inflight;
    } catch (err) {
      postErr = err;
    }
    expect(postErr).toBeInstanceOf(KotoTransportError);
    expect((postErr as KotoTransportError).code).toBe("machine_disconnected");
    expect((postErr as KotoTransportError).details?.preWire).not.toBe(true);

    // 3. Pre-wire offline call on already-closed remoteConn -> machine_disconnected WITH preWire: true
    let offlineErr: unknown;
    try {
      await remoteConn.request("session.prompt", { sessionId: "s-remote" }, "act-pre");
    } catch (err) {
      offlineErr = err;
    }
    expect(offlineErr).toBeInstanceOf(KotoTransportError);
    expect((offlineErr as KotoTransportError).code).toBe("machine_disconnected");
    expect((offlineErr as KotoTransportError).details?.preWire).toBe(true);
  });

  it("end-to-end over Hub + DualClient + LocalClient: immediate prompt confirm, pre-wire failure, non-freezing pending timeline, and long-session prompt.get reconcile", async () => {
    const nowMs = Date.parse("2026-12-31T10:00:00.000Z");
    const remoteProject = makeProject("remote-mini", "p-remote");
    const remoteSession: CodingSession = {
      ...makeSession("remote-mini", "p-remote", "s-remote"),
      sessionSeq: 500,
    };
    const snapshotGate = Promise.withResolvers<void>();
    let delaySnapshot = false;
    let promptCount = 0;
    const liveEvents: Array<Record<string, unknown>> = [
      {
        type: "event",
        epochId: "epoch-remote-mini",
        channel: "session:s-remote",
        seq: 500,
        event: "session.assistant_message",
        timestamp: "2026-12-31T09:50:00.000Z",
        payload: { sessionId: "s-remote", turnId: "t-500", text: "第 500 条历史消息" },
      },
    ];
    let currentSeq = 500;

    const fake = await startFakeHub({
      machines: [makeMachine("remote-mini")],
      projects: [remoteProject],
      sessions: [remoteSession],
      onRequest: async (method, params, clientActionId) => {
        if (method !== "hub.machine.proxy") return undefined;
        const inner = params.method;
        if (inner === "session.prompt.get") {
          return { status: "unknown" };
        }
        if (inner === "session.snapshot") {
          if (delaySnapshot) await snapshotGate.promise;
          return jsonObjectSchema.parse({
            session: { ...remoteSession, sessionSeq: currentSeq },
            epochId: "epoch-remote-mini",
            sessionSeq: currentSeq,
            recentEvents: liveEvents,
            pendingRuntimeRequests: [],
            queuedTurns: [],
            generatedAt: NOW,
          });
        }
        if (inner === "session.prompt") {
          promptCount++;
          currentSeq++;
          const promptSeq = currentSeq;
          liveEvents.push({
            type: "event",
            epochId: "epoch-remote-mini",
            channel: "session:s-remote",
            seq: promptSeq,
            event: "session.user_message",
            timestamp: "2026-12-31T10:00:00.000Z",
            clientActionId,
            payload: {
              sessionId: "s-remote",
              turnId: `t-${promptSeq}`,
              text: "秒回远端追问",
              clientActionId,
            },
          });
          return jsonObjectSchema.parse({
            sessionId: "s-remote",
            epochId: "epoch-remote-mini",
            sessionSeq: promptSeq,
            queued: false,
            turn: {
              turnId: `t-${promptSeq}`,
              sessionId: "s-remote",
              status: "running",
              prompt: "秒回远端追问",
              runtimeMode: "approval-required",
              interactionMode: "default",
              createdAt: "2026-12-31T10:00:00.000Z",
            },
          });
        }
        return undefined;
      },
    });
    cleanups.push(() => fake.close());

    // Pre-seed remote LocalClient with an unresolved pending follow-up on a truncated long session (seq=500).
    let savedRecord: LocalRecord | undefined = {
      version: 1,
      project: remoteProject,
      epochId: "epoch-remote-mini",
      session: remoteSession,
      sessions: [remoteSession],
      pending: {
        clientActionId: "lost-follow-up",
        sessionId: "s-remote",
        createdAt: "2026-12-31T09:55:00.000Z",
        input: { prompt: "上次断网未确认", harnessId: "codex" },
      },
    };
    const remoteStorage = {
      load: () => savedRecord,
      save: (next: LocalRecord) => {
        savedRecord = structuredClone(next);
      },
    };

    const dual = new DualClient({
      mode: "remote",
      local: new LocalClient({ storage: { load: () => undefined, save: () => {} } }),
      remote: () => new LocalClient({ storage: remoteStorage, now: () => nowMs }),
    });
    cleanups.push(() => dual.disconnect());

    await dual.connectHub(fake.creds.hubId, () =>
      connectHub(fake.creds, { allowInsecureLoopback: true, refreshMs: 15 }),
    );
    const remote = dual.select("remote-mini");
    expect(remote).toBeDefined();

    // 1. Long-session session.prompt.get -> unknown within 24h unlocks returnableId AND keeps live timeline subscribed!
    await vi.waitFor(() => {
      expect(remote!.snapshot().returnableId).toBe("lost-follow-up");
      expect(remote!.snapshot().detail).toBe("ready");
    });

    // 2. While pending banner is active, an update from another Client (e.g. iOS) renders live without freezing!
    currentSeq = 500;
    liveEvents.push({
      type: "event",
      epochId: "epoch-remote-mini",
      channel: "session:s-remote",
      seq: 501,
      event: "session.user_message",
      timestamp: "2026-12-31T09:59:00.000Z",
      clientActionId: "ios-live-1",
      payload: {
        sessionId: "s-remote",
        turnId: "t-ios",
        text: "来自 iOS 的实时进度",
        clientActionId: "ios-live-1",
      },
    });
    currentSeq = 501;
    await fake.emitHubEvent("session.updated", {
      session: { ...remoteSession, sessionSeq: 501 },
    });
    await vi.waitFor(() => {
      expect(remote!.snapshot().events.some((e) => e.payload.text === "来自 iOS 的实时进度")).toBe(
        true,
      );
    });

    // 3. Return to draft succeeds on the truncated long session
    await remote!.returnToDraft("p-remote", "lost-follow-up");
    expect(remote!.snapshot().pending).toBeUndefined();
    expect(remote!.snapshot().composer?.prompt).toBe("上次断网未确认");

    // 4. Pre-wire oversized frame (>4 MiB) rejected by StreamMux -> explicit failed, NOT pending
    await expect(
      remote!.promptSession({ sessionId: "s-remote", prompt: "x".repeat(4 * 1024 * 1024 + 1024) }),
    ).rejects.toThrow(/exceeds max size/);
    expect(remote!.snapshot().pending).toBeUndefined();
    expect(remote!.snapshot().failed?.errorCode).toBe("protocol_error");
    remote!.discardFailed(remote!.snapshot().failed!.clientActionId);

    // 5. Immediate post-ack confirm while remote session.snapshot is delayed on snapshotGate
    delaySnapshot = true;
    await remote!.promptSession({ sessionId: "s-remote", prompt: "秒回远端追问" });
    expect(promptCount).toBe(1);
    expect(remote!.snapshot().pending).toBeUndefined();
    expect(remote!.snapshot().pendingSending).toBe(false);
    expect(remote!.snapshot().detail).toBe("ready");
    expect(remote!.snapshot().confirmedPrompts).toHaveLength(1);

    // Release delayed background snapshot -> durable user_message arrives and prunes confirmedPrompts
    snapshotGate.resolve();
    await vi.waitFor(() => {
      expect(remote!.snapshot().events.some((e) => e.payload.text === "秒回远端追问")).toBe(true);
    });
    expect(remote!.snapshot().confirmedPrompts).toEqual([]);
  });
});
