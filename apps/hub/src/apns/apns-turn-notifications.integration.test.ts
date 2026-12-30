import { execFileSync } from "node:child_process";
import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createSecureServer, type Http2SecureServer, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APNS_CATEGORY_TURN_NOTIFICATION,
  type ApnsActivitySnapshotResult,
  type ApnsDeviceRegisterResult,
  type ApnsLiveActivityRegisterResult,
  type ApnsLiveActivityUnregisterResult,
  type CodingSession,
  type JsonObject,
  type MachineState,
  type Project,
} from "@koto/protocol";
import {
  type StreamMux,
  sessionChannel,
  type TransportConnection,
  WssOutboundAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { deliver } from "../../../pa/src/delivery.ts";
import { HubDaemon } from "../daemon.ts";

interface CapturedApnsPush {
  readonly deviceToken: string;
  readonly authorization: string;
  readonly apnsTopic: string;
  readonly apnsPushType: string;
  readonly apnsPriority: string;
  readonly apnsCollapseId: string;
  readonly body: {
    readonly aps: Record<string, unknown>;
    readonly koto: Record<string, unknown>;
  };
}

interface MockApnsHarness {
  readonly endpoint: string;
  readonly ca: Buffer;
  readonly privateKeyPem: string;
  readonly publicKey: KeyObject;
  readonly pushes: CapturedApnsPush[];
  setTokenResponse(token: string, response: { status: number; reason?: string }): void;
  clearTokenResponses(): void;
  close(): Promise<void>;
}

async function startMockApnsServer(tempDir: string): Promise<MockApnsHarness> {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const keyPath = join(tempDir, "mock-apns-key.pem");
  const certPath = join(tempDir, "mock-apns-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );
  const key = readFileSync(keyPath);
  const cert = readFileSync(certPath);

  const pushes: CapturedApnsPush[] = [];
  const tokenResponses = new Map<string, { status: number; reason?: string }>();

  const server: Http2SecureServer = createSecureServer({ key, cert });
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      const path = String(headers[":path"] ?? "");
      const deviceToken = decodeURIComponent(path.replace(/^\/3\/device\//, ""));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        aps: Record<string, unknown>;
        koto: Record<string, unknown>;
      };
      pushes.push({
        deviceToken,
        authorization: String(headers.authorization ?? ""),
        apnsTopic: String(headers["apns-topic"] ?? ""),
        apnsPushType: String(headers["apns-push-type"] ?? ""),
        apnsPriority: String(headers["apns-priority"] ?? ""),
        apnsCollapseId: String(headers["apns-collapse-id"] ?? ""),
        body,
      });

      const override = tokenResponses.get(deviceToken);
      if (override !== undefined && override.status !== 200) {
        stream.respond({ ":status": override.status, "content-type": "application/json" });
        stream.end(JSON.stringify({ reason: override.reason ?? "Error" }));
        return;
      }
      stream.respond({ ":status": 200, "apns-id": `mock-id-${pushes.length}` });
      stream.end();
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });

  return {
    endpoint: `https://127.0.0.1:${port}`,
    ca: cert,
    privateKeyPem,
    publicKey,
    pushes,
    setTokenResponse: (token, response) => tokenResponses.set(token.toLowerCase(), response),
    clearTokenResponses: () => tokenResponses.clear(),
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function assertValidEs256AuthHeader(authHeader: string, publicKey: KeyObject): void {
  expect(authHeader.startsWith("bearer ")).toBe(true);
  const jwt = authHeader.slice("bearer ".length);
  const [h, p, s] = jwt.split(".") as [string, string, string];
  const sig = Buffer.from(s, "base64url");
  expect(sig.byteLength).toBe(64);
  expect(
    verify(
      "sha256",
      Buffer.from(`${h}.${p}`, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      sig,
    ),
  ).toBe(true);
}

async function enrollDevice(
  hubUrl: string,
  daemon: HubDaemon,
  role: "client" | "machine",
  deviceName: string,
): Promise<{ readonly deviceId: string; readonly credential: string }> {
  const issued = daemon.issueLocalEnrollCode({ role, label: deviceName });
  const res = await fetch(`${hubUrl}/api/v1/enroll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: issued.code,
      role,
      deviceName,
      platform: role === "client" ? "ios" : "darwin",
      arch: "arm64",
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { deviceId: string; credential: string };
  return { deviceId: body.deviceId, credential: body.credential };
}

async function connectWsPeer(options: {
  readonly wsUrl: string;
  readonly role: "client" | "machine";
  readonly deviceId: string;
  readonly credential: string;
}): Promise<{
  readonly adapter: WssOutboundAdapter;
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
}> {
  const adapter = new WssOutboundAdapter({
    url: options.wsUrl,
    allowInsecureLoopbackWs: true,
    role: options.role,
    token: options.credential,
    deviceId: options.deviceId,
    capabilities: ["stream-mux"],
  });
  const connection = await adapter.connect();
  const mux = connection.createStreamMux();
  return { adapter, connection, mux };
}

function makeFixtures(
  machineId: string,
  nowIso: string,
  overrides?: {
    readonly sessionId?: string;
    readonly title?: string;
    readonly status?: CodingSession["status"];
  },
): {
  readonly machine: MachineState;
  readonly project: Project;
  readonly session: CodingSession;
} {
  const machine: MachineState = {
    machineId,
    name: "Mac Studio M4",
    platform: "darwin",
    arch: "arm64",
    status: "online",
    epochId: "machine-epoch-1",
    machineSeq: 1,
    localCeiling: "approve-required",
    effectiveAuthorizationLevel: "approve-required",
    maxRuntimeMode: "auto",
    mindMaxRuntimeMode: "auto",
    effectiveMindMaxRuntimeMode: "auto",
    allowRemoteTerminal: false,
    startedAt: nowIso,
  };
  const project: Project = {
    projectId: "proj-koto",
    machineId,
    name: "Koto",
    rootPath: "/Users/dev/Koto",
    repoIdentity: "github.com/youranreus/Koto",
    defaultBranch: "master",
    authorizationLevel: "approve-required",
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const session: CodingSession = {
    sessionId: overrides?.sessionId ?? "sess-1",
    projectId: project.projectId,
    machineId,
    harnessId: "codex",
    title: overrides?.title ?? "实现推送通知",
    cwd: project.rootPath,
    status: overrides?.status ?? "running",
    runtimeMode: "approval-required",
    interactionMode: "default",
    origin: "user",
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
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: true,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastActivityAt: nowIso,
  };
  return { machine, project, session };
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

describe("APNs preferences, Live Activity tokens, activity snapshot, and turn notifications (#180)", () => {
  it("supports client-only WS RPC & REST for preferences, pushToStartToken, Live Activity tokens, and activity snapshot", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-apns-turn-prefs-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T08:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      now: () => clockMs,
      apns: {
        enabled: true,
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mock.privateKeyPem,
        endpoint: mock.endpoint,
        ca: mock.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(async () => {
      await daemon.shutdown({ drainTimeoutMs: 500 });
    });

    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone 17");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    const clientWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: client.deviceId,
      credential: client.credential,
    });
    cleanups.push(async () => clientWs.adapter.close());

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(async () => machineWs.adapter.close());

    const deviceToken = "a1".repeat(32);
    const pushToStartToken = "b2".repeat(32);
    const activityPushToken = "c3".repeat(32);

    // 1. Extended apns.device.register via WS RPC
    const wsDeviceReg = (await clientWs.mux.request("apns.device.register", {
      deviceToken,
      pushToStartToken,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: true,
        liveActivitiesEnabled: true,
      },
    })) as unknown as ApnsDeviceRegisterResult;
    expect(wsDeviceReg.registered).toBe(true);
    expect(wsDeviceReg.registration.pushToStartToken).toBe(pushToStartToken);
    expect(wsDeviceReg.registration.preferences).toEqual({
      notificationsEnabled: true,
      onlyWhenNeeded: true,
      liveActivitiesEnabled: true,
    });

    // 2. apns.live_activity.register via WS RPC + clientActionId idempotency
    const laReg1 = (await clientWs.mux.request(
      "apns.live_activity.register",
      {
        activityPushToken,
        activityId: "live-act-1",
      },
      { clientActionId: "act-la-reg-1" },
    )) as unknown as ApnsLiveActivityRegisterResult;
    expect(laReg1.registered).toBe(true);
    expect(laReg1.activityPushToken).toBe(activityPushToken);
    expect(laReg1.activityId).toBe("live-act-1");

    clockMs += 1_000;
    const laRegReplay = (await clientWs.mux.request(
      "apns.live_activity.register",
      {
        activityPushToken,
        activityId: "live-act-1",
      },
      { clientActionId: "act-la-reg-1" },
    )) as unknown as ApnsLiveActivityRegisterResult;
    expect(laRegReplay.updatedAt).toBe(laReg1.updatedAt);

    // 3. REST POST /api/v1/apns/live-activity & DELETE /api/v1/apns/live-activity
    const activityPushToken2 = "d4".repeat(32);
    const restLaRegRes = await fetch(`${listen.httpUrl}/api/v1/apns/live-activity`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        activityPushToken: activityPushToken2,
        activityId: "live-act-2",
      }),
    });
    expect(restLaRegRes.status).toBe(200);
    const restLaReg = (await restLaRegRes.json()) as ApnsLiveActivityRegisterResult;
    expect(restLaReg.activityPushToken).toBe(activityPushToken2);

    const restLaDelRes = await fetch(`${listen.httpUrl}/api/v1/apns/live-activity`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ activityPushToken: activityPushToken2 }),
    });
    expect(restLaDelRes.status).toBe(200);
    const restLaDel = (await restLaDelRes.json()) as ApnsLiveActivityUnregisterResult;
    expect(restLaDel.unregistered).toBe(true);
    expect(restLaDel.removedCount).toBe(1);

    // 4. Seed active session on machine and query apns.activity.snapshot via WS RPC and REST
    const fixtures = makeFixtures(machine.deviceId, new Date(clockMs).toISOString());
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject],
    });

    const wsSnap = (await clientWs.mux.request(
      "apns.activity.snapshot",
      {},
    )) as unknown as ApnsActivitySnapshotResult;
    expect(wsSnap.apnsEnabled).toBe(true);
    expect(wsSnap.aggregate.activeCount).toBe(1);
    expect(wsSnap.aggregate.activities[0]).toMatchObject({
      kind: "coding_session",
      sessionId: "sess-1",
      phase: "running",
      statusLabel: "运行中",
      deepLink: "koto://session/sess-1",
    });

    const restSnapRes = await fetch(`${listen.httpUrl}/api/v1/apns/activity`, {
      method: "GET",
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(restSnapRes.status).toBe(200);
    const restSnap = (await restSnapRes.json()) as ApnsActivitySnapshotResult;
    expect(restSnap.aggregate.activeCount).toBe(1);
    expect(restSnap.aggregate.activities).toEqual(wsSnap.aggregate.activities);

    // 5. Strict client-only RBAC: machine credential MUST be rejected on WS RPC & REST
    await expect(
      machineWs.mux.request("apns.live_activity.register", {
        activityPushToken,
      }),
    ).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
    await expect(machineWs.mux.request("apns.activity.snapshot", {})).rejects.toMatchObject({
      kotoError: { code: "forbidden" },
    });

    const machineRestSnap = await fetch(`${listen.httpUrl}/api/v1/apns/activity`, {
      method: "GET",
      headers: { Authorization: `Bearer ${machine.credential}` },
    });
    expect(machineRestSnap.status).toBe(403);

    const machineRestLa = await fetch(`${listen.httpUrl}/api/v1/apns/live-activity`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ activityPushToken }),
    });
    expect(machineRestLa.status).toBe(403);

    // Unused imports check guard for upcoming slices
    expect(APNS_CATEGORY_TURN_NOTIFICATION).toBe("KOTO_TURN_NOTIFICATION");
    expect(typeof assertValidEs256AuthHeader).toBe("function");
    expect(typeof sessionChannel).toBe("function");
  });

  it("delivers privacy-safe Coding Session turn_completed & turn_failed pushes while enforcing all filters, 2m freshness gate, and device preferences", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-apns-coding-turns-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T09:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      now: () => clockMs,
      apns: {
        enabled: true,
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mock.privateKeyPem,
        endpoint: mock.endpoint,
        ca: mock.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(async () => {
      await daemon.shutdown({ drainTimeoutMs: 500 });
    });

    // Enroll 3 iOS clients with distinct preferences
    const clientAll = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone All");
    const clientNeeded = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone NeededOnly");
    const clientMuted = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Muted");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    const tokenAll = "11".repeat(32);
    const tokenNeeded = "22".repeat(32);
    const tokenMuted = "33".repeat(32);

    const registerClient = async (
      cred: string,
      deviceToken: string,
      preferences: {
        notificationsEnabled: boolean;
        onlyWhenNeeded: boolean;
        liveActivitiesEnabled: boolean;
      },
    ) => {
      const res = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cred}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ deviceToken, preferences }),
      });
      expect(res.status).toBe(200);
    };

    await registerClient(clientAll.credential, tokenAll, {
      notificationsEnabled: true,
      onlyWhenNeeded: false,
      liveActivitiesEnabled: true,
    });
    await registerClient(clientNeeded.credential, tokenNeeded, {
      notificationsEnabled: true,
      onlyWhenNeeded: true,
      liveActivitiesEnabled: true,
    });
    await registerClient(clientMuted.credential, tokenMuted, {
      notificationsEnabled: false,
      onlyWhenNeeded: false,
      liveActivitiesEnabled: true,
    });

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(async () => machineWs.adapter.close());

    const baseIso = new Date(clockMs).toISOString();
    const {
      machine: machineState,
      project,
      session: activeSession,
    } = makeFixtures(machine.deviceId, baseIso, {
      sessionId: "sess-live",
      title: "修复灵动岛通知",
      status: "running",
    });
    const { session: settledSession } = makeFixtures(machine.deviceId, baseIso, {
      sessionId: "sess-settled",
      title: "已完成归档会话",
      status: "settled",
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: machineState as unknown as JsonObject,
      epochId: machineState.epochId,
      machineSeq: 1,
      projects: [project as unknown as JsonObject],
      sessions: [activeSession as unknown as JsonObject, settledSession as unknown as JsonObject],
    });

    let seq = 1;
    const pushSessionEvents = async (
      sessionId: string,
      priority: "live" | "backfill",
      events: Array<{ event: string; payload: JsonObject; timestamp?: string }>,
    ) => {
      await machineWs.mux.request("hub.machine.sync.push", {
        machineId: machine.deviceId,
        epochId: machineState.epochId,
        priority,
        batchId: `batch-${seq}-${priority}`,
        events: events.map((ev) => ({
          type: "event",
          channel: sessionChannel(sessionId),
          event: ev.event,
          seq: ++seq,
          epochId: machineState.epochId,
          timestamp: ev.timestamp ?? new Date(clockMs).toISOString(),
          payload: ev.payload,
        })),
      });
      await daemon.getApnsService()?.flushPending();
    };

    // --- Filtered cases that MUST produce ZERO pushes ---
    // 1. Empty reply (no assistant_message)
    await pushSessionEvents("sess-live", "live", [
      {
        event: "session.turn.completed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-empty",
          status: "completed",
          stopReason: "end_turn",
          completedAt: new Date(clockMs).toISOString(),
        },
      },
    ]);

    // 2. Whitespace-only assistant reply
    await pushSessionEvents("sess-live", "live", [
      {
        event: "session.assistant_message",
        payload: { sessionId: "sess-live", turnId: "turn-ws", text: "   \n\t  " },
      },
      {
        event: "session.turn.completed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-ws",
          status: "completed",
          stopReason: "end_turn",
          completedAt: new Date(clockMs).toISOString(),
        },
      },
    ]);

    // 3. Manual stop (stopReason: cancelled)
    await pushSessionEvents("sess-live", "live", [
      {
        event: "session.assistant_message",
        payload: { sessionId: "sess-live", turnId: "turn-cancel", text: "部分输出" },
      },
      {
        event: "session.turn.completed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-cancel",
          status: "completed",
          stopReason: "cancelled",
          completedAt: new Date(clockMs).toISOString(),
        },
      },
    ]);

    // 4. Subagent sub-turn completion & failure
    await pushSessionEvents("sess-live", "live", [
      {
        event: "session.assistant_message",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-subagent",
          text: "子任务输出",
          parentToolCallId: "tc-sub-1",
        },
      },
      {
        event: "session.turn.completed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-subagent",
          status: "completed",
          stopReason: "end_turn",
          completedAt: new Date(clockMs).toISOString(),
          isSubagent: true,
        },
      },
      {
        event: "session.turn.failed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-subagent-fail",
          status: "failed",
          errorMessage: "subagent error",
          completedAt: new Date(clockMs).toISOString(),
          parentToolCallId: "tc-sub-2",
        },
      },
    ]);

    // 5. Backfill batch (even with valid non-empty reply and failure)
    await pushSessionEvents("sess-live", "backfill", [
      {
        event: "session.assistant_message",
        payload: { sessionId: "sess-live", turnId: "turn-backfill", text: "历史补同步回复" },
      },
      {
        event: "session.turn.completed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-backfill",
          status: "completed",
          stopReason: "end_turn",
          completedAt: new Date(clockMs).toISOString(),
        },
      },
      {
        event: "session.turn.failed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-backfill-fail",
          status: "failed",
          errorMessage: "old error",
          completedAt: new Date(clockMs).toISOString(),
        },
      },
    ]);

    // 6. Settled session
    await pushSessionEvents("sess-settled", "live", [
      {
        event: "session.assistant_message",
        payload: { sessionId: "sess-settled", turnId: "turn-settled", text: "归档回复" },
      },
      {
        event: "session.turn.completed",
        payload: {
          sessionId: "sess-settled",
          turnId: "turn-settled",
          status: "completed",
          stopReason: "end_turn",
          completedAt: new Date(clockMs).toISOString(),
        },
      },
    ]);

    // 7. Terminal timestamp older than 2 minutes (121s ago)
    const staleIso = new Date(clockMs - 121_000).toISOString();
    await pushSessionEvents("sess-live", "live", [
      {
        event: "session.assistant_message",
        payload: { sessionId: "sess-live", turnId: "turn-stale", text: "超时旧回复" },
      },
      {
        event: "session.turn.completed",
        timestamp: staleIso,
        payload: {
          sessionId: "sess-live",
          turnId: "turn-stale",
          status: "completed",
          stopReason: "end_turn",
          completedAt: staleIso,
        },
      },
    ]);

    expect(mock.pushes).toHaveLength(0);

    // --- Valid live turn_completed ---
    clockMs += 5_000;
    const completedAtIso = new Date(clockMs).toISOString();
    await pushSessionEvents("sess-live", "live", [
      {
        event: "session.assistant_message",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-ok-1",
          text: "SECRET_REPLY_BODY_DO_NOT_LEAK",
        },
      },
      {
        event: "session.turn.completed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-ok-1",
          status: "completed",
          stopReason: "end_turn",
          completedAt: completedAtIso,
        },
      },
    ]);

    // ONLY tokenAll receives turn_completed (tokenNeeded has onlyWhenNeeded=true; tokenMuted has notificationsEnabled=false)
    expect(mock.pushes).toHaveLength(1);
    const completedPush = mock.pushes[0];
    if (completedPush === undefined) {
      throw new Error("Expected completedPush to be defined");
    }
    expect(completedPush.deviceToken).toBe(tokenAll);
    assertValidEs256AuthHeader(completedPush.authorization, mock.publicKey);
    expect(completedPush.apnsTopic).toBe("dev.koto.ios");
    expect(completedPush.apnsPushType).toBe("alert");
    expect(completedPush.apnsPriority).toBe("10");
    expect(completedPush.body.aps).toMatchObject({
      alert: {
        title: "修复灵动岛通知",
        body: "已完成 · Koto",
      },
      sound: "default",
      category: APNS_CATEGORY_TURN_NOTIFICATION,
      "thread-id": "koto-session-sess-live",
    });
    expect(JSON.stringify(completedPush.body)).not.toContain("SECRET_REPLY_BODY_DO_NOT_LEAK");
    expect(completedPush.body.koto).toMatchObject({
      action: "notify",
      eventKind: "turn_completed",
      sessionKind: "coding",
      machineId: machine.deviceId,
      machineName: "Mac Studio M4",
      projectId: "proj-koto",
      projectName: "Koto",
      sessionId: "sess-live",
      turnId: "turn-ok-1",
      title: "修复灵动岛通知",
      body: "已完成 · Koto",
      deepLink: "koto://session/sess-live",
      updatedAt: completedAtIso,
    });

    // --- Valid live turn_failed ---
    clockMs += 5_000;
    const failedAtIso = new Date(clockMs).toISOString();
    await pushSessionEvents("sess-live", "live", [
      {
        event: "session.turn.failed",
        payload: {
          sessionId: "sess-live",
          turnId: "turn-fail-1",
          status: "failed",
          errorMessage: "SECRET_STACK_TRACE_DO_NOT_LEAK",
          completedAt: failedAtIso,
        },
      },
    ]);

    // BOTH tokenAll AND tokenNeeded receive turn_failed; tokenMuted remains silent
    const failPushes = mock.pushes.slice(1);
    expect(failPushes).toHaveLength(2);
    expect(failPushes.map((p) => p.deviceToken).sort()).toEqual([tokenAll, tokenNeeded]);
    for (const push of failPushes) {
      expect(push.body.aps).toMatchObject({
        alert: {
          title: "修复灵动岛通知",
          body: "执行失败 · Koto",
        },
        "thread-id": "koto-session-sess-live",
      });
      expect(JSON.stringify(push.body)).not.toContain("SECRET_STACK_TRACE_DO_NOT_LEAK");
      expect(push.body.koto).toMatchObject({
        action: "notify",
        eventKind: "turn_failed",
        sessionKind: "coding",
        sessionId: "sess-live",
        turnId: "turn-fail-1",
        body: "执行失败 · Koto",
        deepLink: "koto://session/sess-live",
      });
    }
  });

  it("delivers Mind Session complete & error pushes with dynamic assistant name, excludes Mind from activity snapshot, and cleans up 410 invalid tokens", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-apns-mind-turns-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T10:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      now: () => clockMs,
      apns: {
        enabled: true,
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mock.privateKeyPem,
        endpoint: mock.endpoint,
        ca: mock.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(async () => {
      await daemon.shutdown({ drainTimeoutMs: 500 });
    });

    const clientAll = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone All");
    const clientNeeded = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone NeededOnly");

    const tokenAll = "44".repeat(32);
    const tokenNeeded = "55".repeat(32);

    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientAll.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deviceToken: tokenAll,
        preferences: {
          notificationsEnabled: true,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: true,
        },
      }),
    });
    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientNeeded.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deviceToken: tokenNeeded,
        preferences: {
          notificationsEnabled: true,
          onlyWhenNeeded: true,
          liveActivitiesEnabled: true,
        },
      }),
    });

    // Interrupted, empty, and stale Mind turns MUST NOT trigger pushes
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-s1",
      turnId: "mt-interrupted",
      status: "interrupted",
      text: "被中断的内容",
    });
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-s1",
      turnId: "mt-empty",
      status: "complete",
      text: "   ",
    });
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-s1",
      turnId: "mt-stale",
      status: "complete",
      text: "两分钟前的旧回复",
      message: {
        messageId: "msg-stale",
        sessionId: "mind-s1",
        role: "assistant",
        text: "两分钟前的旧回复",
        status: "complete",
        turnId: "mt-stale",
        createdAt: new Date(clockMs - 125_000).toISOString(),
      },
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes).toHaveLength(0);

    // 1. Mind session with default generic "Mind Session" title -> falls back to default "助理" (never exposes "Mind")
    daemon.publishEvent("mind.session.created", {
      session: {
        sessionId: "mind-s1",
        title: "Mind Session",
        status: "running",
        messageCount: 1,
        createdAt: new Date(clockMs).toISOString(),
        updatedAt: new Date(clockMs).toISOString(),
      },
    });
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-s1",
      turnId: "mt-ok-1",
      status: "complete",
      text: "PRIVATE_MIND_ANSWER_NEVER_LEAK",
      message: {
        messageId: "msg-1",
        sessionId: "mind-s1",
        role: "assistant",
        text: "PRIVATE_MIND_ANSWER_NEVER_LEAK",
        status: "complete",
        turnId: "mt-ok-1",
        createdAt: new Date(clockMs).toISOString(),
      },
    });
    await daemon.getApnsService()?.flushPending();

    expect(mock.pushes).toHaveLength(1);
    expect(mock.pushes[0]?.deviceToken).toBe(tokenAll);
    expect(mock.pushes[0]?.body.aps).toMatchObject({
      alert: {
        title: "助理",
        body: "已完成",
      },
      sound: "default",
      category: APNS_CATEGORY_TURN_NOTIFICATION,
      "thread-id": "koto-mind-mind-s1",
    });
    expect(JSON.stringify(mock.pushes[0]?.body)).not.toContain("PRIVATE_MIND_ANSWER_NEVER_LEAK");
    expect(JSON.stringify(mock.pushes[0]?.body)).not.toContain("Mind Session");
    expect(mock.pushes[0]?.body.koto).toMatchObject({
      action: "notify",
      eventKind: "turn_completed",
      sessionKind: "mind",
      sessionId: "mind-s1",
      turnId: "mt-ok-1",
      title: "助理",
      body: "已完成",
      deepLink: "koto://mind/mind-s1",
    });
    expect(mock.pushes[0]?.body.koto.machineId).toBeUndefined();

    // 2. Custom assistant displayName + Mind turn error -> sent to BOTH tokenAll and tokenNeeded;
    //    simulate 410 Unregistered on tokenNeeded and verify automatic cleanup!
    mock.setTokenResponse(tokenNeeded, { status: 410, reason: "Unregistered" });
    daemon.publishEvent("mind.settings.updated", {
      settings: {
        displayName: "小K",
      },
    });
    clockMs += 5_000;
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-s1",
      turnId: "mt-err-1",
      status: "error",
      text: "",
      error: "SECRET_UPSTREAM_API_ERROR",
    });
    await daemon.getApnsService()?.flushPending();

    const errPushes = mock.pushes.slice(1);
    expect(errPushes).toHaveLength(2);
    expect(errPushes.map((p) => p.deviceToken).sort()).toEqual([tokenAll, tokenNeeded]);
    for (const push of errPushes) {
      expect(push.body.aps).toMatchObject({
        alert: {
          title: "小K",
          body: "执行失败",
        },
        "thread-id": "koto-mind-mind-s1",
      });
      expect(JSON.stringify(push.body)).not.toContain("SECRET_UPSTREAM_API_ERROR");
      expect(push.body.koto).toMatchObject({
        action: "notify",
        eventKind: "turn_failed",
        sessionKind: "mind",
        sessionId: "mind-s1",
        turnId: "mt-err-1",
        title: "小K",
        body: "执行失败",
        deepLink: "koto://mind/mind-s1",
      });
    }

    // Verify 410 token was automatically purged so a subsequent error only hits tokenAll
    clockMs += 5_000;
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-s1",
      turnId: "mt-err-2",
      status: "error",
      text: "",
      error: "second error",
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes.slice(3)).toHaveLength(1);
    expect(mock.pushes[3]?.deviceToken).toBe(tokenAll);

    // A paired proactive delivery follows the same privacy and deep-link path.
    // biome-ignore lint/complexity/useLiteralKeys: access the private test fixture without exposing a pairing API
    const relay = daemon["requireMindService"]();
    const url = `${listen.httpUrl.replace("http:", "ws:")}/mind`;
    const worker = new WebSocket(url);
    await once(worker, "open");
    worker.send(
      JSON.stringify({
        type: "pair",
        code: relay.issue().code,
        adapter: "hermes",
        capabilities: ["context"],
      }),
    );
    const { bindingId, sessionId, token } = JSON.parse(String((await once(worker, "message"))[0]));
    const delivery = {
      type: "deliver" as const,
      bindingId,
      sessionId,
      token,
      key: "research",
      text: "PRIVATE_RESEARCH",
    };
    expect(await deliver(url, delivery)).toMatchObject({ status: "accepted" });
    expect(await deliver(url, delivery)).toMatchObject({ status: "duplicate" });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes).toHaveLength(5);
    expect(mock.pushes[4]?.body.koto).toMatchObject({
      sessionId,
      deepLink: `koto://mind/${sessionId}`,
      eventKind: "turn_completed",
    });
    expect(JSON.stringify(mock.pushes[4]?.body)).not.toContain(delivery.text);
    const prompt = once(worker, "message");
    const { turnId } = relay.sendMindMessage({ sessionId, text: "继续" });
    await prompt;
    worker.send(
      JSON.stringify({
        type: "tool",
        requestId: "context",
        source: { kind: "koto", turnId, sessionId },
        name: "situation",
        arguments: {},
      }),
    );
    expect(
      JSON.parse(String((await once(worker, "message"))[0])).result.recentAssistantNotices,
    ).toMatchObject([{ text: delivery.text }]);
    worker.close();

    // Verify Mind sessions NEVER appear in apns.activity.snapshot
    const snapRes = await fetch(`${listen.httpUrl}/api/v1/apns/activity`, {
      method: "GET",
      headers: { Authorization: `Bearer ${clientAll.credential}` },
    });
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as ApnsActivitySnapshotResult;
    expect(snap.aggregate.activeCount).toBe(0);
    expect(snap.aggregate.activities).toHaveLength(0);
  });

  it("coalesces multiple turn_completed events in the same sync batch into one regular Push alert while keeping turn_failed alerts intact", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-apns-turn-coalesce-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T11:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      now: () => clockMs,
      apns: {
        enabled: true,
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mock.privateKeyPem,
        endpoint: mock.endpoint,
        ca: mock.ca,
        rejectUnauthorized: true,
      },
    });
    const listen = await daemon.start();
    cleanups.push(async () => {
      await daemon.shutdown({ drainTimeoutMs: 500 });
    });

    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");
    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Regular Push");

    // Register regular deviceToken with NO active Live Activity
    const deviceToken = "71".repeat(32);
    const regRes = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deviceToken,
        preferences: {
          notificationsEnabled: true,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: false,
        },
      }),
    });
    expect(regRes.status).toBe(200);

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    const t0Iso = new Date(clockMs).toISOString();
    const f1 = makeFixtures(machine.deviceId, t0Iso, {
      sessionId: "sess-multi-1",
      title: "优化增量同步",
      status: "running",
    });
    const f2 = makeFixtures(machine.deviceId, t0Iso, {
      sessionId: "sess-multi-2",
      title: "构建发布脚本",
      status: "running",
    });
    const f3 = makeFixtures(machine.deviceId, t0Iso, {
      sessionId: "sess-multi-fail",
      title: "修复类型检查",
      status: "running",
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: f1.machine as unknown as JsonObject,
      epochId: f1.machine.epochId,
      machineSeq: 1,
      projects: [f1.project as unknown as JsonObject],
      sessions: [
        f1.session as unknown as JsonObject,
        f2.session as unknown as JsonObject,
        f3.session as unknown as JsonObject,
      ],
    });
    await daemon.getApnsService()?.flushPending();

    // Two sessions complete AND one fails in the SAME live sync batch without any Live Activity
    clockMs += 5_000;
    const endIso = new Date(clockMs).toISOString();
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: f1.machine.epochId,
      priority: "live",
      batchId: "b-multi-regular",
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-multi-1"),
          event: "session.assistant_message",
          seq: 1,
          epochId: f1.machine.epochId,
          timestamp: endIso,
          payload: { sessionId: "sess-multi-1", turnId: "t-m1", text: "完成1" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-multi-1"),
          event: "session.turn.completed",
          seq: 2,
          epochId: f1.machine.epochId,
          timestamp: endIso,
          payload: {
            sessionId: "sess-multi-1",
            turnId: "t-m1",
            status: "completed",
            stopReason: "end_turn",
            completedAt: endIso,
          },
        },
        {
          type: "event",
          channel: sessionChannel("sess-multi-2"),
          event: "session.assistant_message",
          seq: 1,
          epochId: f1.machine.epochId,
          timestamp: endIso,
          payload: { sessionId: "sess-multi-2", turnId: "t-m2", text: "完成2" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-multi-2"),
          event: "session.turn.completed",
          seq: 2,
          epochId: f1.machine.epochId,
          timestamp: endIso,
          payload: {
            sessionId: "sess-multi-2",
            turnId: "t-m2",
            status: "completed",
            stopReason: "end_turn",
            completedAt: endIso,
          },
        },
        {
          type: "event",
          channel: sessionChannel("sess-multi-fail"),
          event: "session.turn.failed",
          seq: 1,
          epochId: f1.machine.epochId,
          timestamp: endIso,
          payload: {
            sessionId: "sess-multi-fail",
            turnId: "t-mf",
            status: "failed",
            completedAt: endIso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    // Expect EXACTLY 2 pushes total: 1 coalesced completion push + 1 clear failure push
    expect(mock.pushes).toHaveLength(2);
    const coalesced = mock.pushes.find((p) => p.body.koto.eventKind === "turn_completed");
    const failed = mock.pushes.find((p) => p.body.koto.eventKind === "turn_failed");
    expect(coalesced?.body.aps).toMatchObject({
      alert: {
        title: "2 个会话已完成",
        body: "优化增量同步，构建发布脚本",
      },
      category: APNS_CATEGORY_TURN_NOTIFICATION,
    });
    expect(coalesced?.body.koto).toMatchObject({
      eventKind: "turn_completed",
      deepLink: "koto://sessions",
    });

    expect(failed?.body.aps).toMatchObject({
      alert: {
        title: "修复类型检查",
        body: "执行失败 · Koto",
      },
      category: APNS_CATEGORY_TURN_NOTIFICATION,
    });
    expect(failed?.body.koto).toMatchObject({
      eventKind: "turn_failed",
      sessionId: "sess-multi-fail",
      deepLink: "koto://session/sess-multi-fail",
    });
  });
});
