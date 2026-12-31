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
import { connectHub, type HubCredentials } from "./hub.ts";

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
          error: createKotoError("resync_required", "Initial snapshot", true, jsonObjectSchema.parse({
            reason: "initial_sync",
            expectedEpochId: epochId,
            latestHubSeq: hubSeq,
            snapshot: snapshot(),
          })),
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
});
