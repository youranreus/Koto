import { execFileSync } from "node:child_process";
import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createSecureServer, type Http2SecureServer, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APNS_CATEGORY_DISPATCH_PROPOSAL,
  APNS_CATEGORY_RUNTIME_REQUEST,
  APNS_CATEGORY_TURN_NOTIFICATION,
  type ApnsActivityAggregateState,
  apnsActivityAggregateStateSchema,
  type CodingSession,
  type JsonObject,
  type MachineState,
  type Project,
  type RuntimeRequest,
} from "@koto/protocol";
import {
  type StreamMux,
  sessionChannel,
  type TransportConnection,
  WssOutboundAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { HubDaemon } from "../daemon.ts";
import { buildApnsCollapseId } from "./collapse-id.ts";

interface CapturedApnsPush {
  readonly deviceToken: string;
  readonly authorization: string;
  readonly apnsTopic: string;
  readonly apnsPushType: string;
  readonly apnsPriority: string;
  readonly apnsCollapseId: string;
  readonly rawBodyBytes: number;
  readonly body: {
    readonly aps: Record<string, unknown>;
    readonly koto?: Record<string, unknown>;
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
      const rawBuffer = Buffer.concat(chunks);
      const body = JSON.parse(rawBuffer.toString("utf8")) as {
        aps: Record<string, unknown>;
        koto?: Record<string, unknown>;
      };
      pushes.push({
        deviceToken,
        authorization: String(headers.authorization ?? ""),
        apnsTopic: String(headers["apns-topic"] ?? ""),
        apnsPushType: String(headers["apns-push-type"] ?? ""),
        apnsPriority: String(headers["apns-priority"] ?? ""),
        apnsCollapseId: String(headers["apns-collapse-id"] ?? ""),
        rawBodyBytes: rawBuffer.byteLength,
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

function requireDefined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function parseLiveActivityProps(push: CapturedApnsPush): ApnsActivityAggregateState {
  const contentState = push.body.aps["content-state"] as { props?: unknown } | undefined;
  expect(typeof contentState?.props).toBe("string");
  return apnsActivityAggregateStateSchema.parse(JSON.parse(contentState?.props as string));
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

function makeMachine(machineId: string, name: string, nowIso: string): MachineState {
  return {
    machineId,
    name,
    platform: "darwin",
    arch: "arm64",
    status: "online",
    epochId: `epoch-${machineId}`,
    machineSeq: 1,
    localCeiling: "approve-required",
    effectiveAuthorizationLevel: "approve-required",
    maxRuntimeMode: "auto",
    mindMaxRuntimeMode: "auto",
    effectiveMindMaxRuntimeMode: "auto",
    allowRemoteTerminal: false,
    startedAt: nowIso,
  };
}

function makeProject(machineId: string, projectId: string, name: string, nowIso: string): Project {
  return {
    projectId,
    machineId,
    name,
    rootPath: `/Users/dev/${name}`,
    repoIdentity: `github.com/youranreus/${name}`,
    defaultBranch: "master",
    authorizationLevel: "approve-required",
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function makeSession(options: {
  readonly machineId: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly title: string;
  readonly status: CodingSession["status"];
  readonly nowIso: string;
  readonly harnessLoaded?: boolean;
}): CodingSession {
  return {
    sessionId: options.sessionId,
    projectId: options.projectId,
    machineId: options.machineId,
    harnessId: "codex",
    title: options.title,
    cwd: `/Users/dev/${options.projectId}`,
    status: options.status,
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
    harnessLoaded: options.harnessLoaded ?? true,
    createdAt: options.nowIso,
    updatedAt: options.nowIso,
    lastActivityAt: options.nowIso,
  };
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

describe("Hub Live Activity APNs Push Engine (#181)", () => {
  it("triggers Push-to-Start with exact wire contract, deduplicates within 60s, performs silent replay on activityPushToken registration, and honors 2m freshly-armed grace window", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-pts-"));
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
      hermesEnabled: false,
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

    const client1 = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Primary");
    const client2 = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone EmptyArmed");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    const client1Ws = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: client1.deviceId,
      credential: client1.credential,
    });
    cleanups.push(async () => client1Ws.adapter.close());

    const client2Ws = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: client2.deviceId,
      credential: client2.credential,
    });
    cleanups.push(async () => client2Ws.adapter.close());

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(async () => machineWs.adapter.close());

    const deviceToken1 = "11".repeat(32);
    const pushToStartToken1 = "aa".repeat(32);
    const activityPushToken1 = "bb".repeat(32);
    const activityPushToken2 = "cc".repeat(32);

    // Register client1 with pushToStartToken while no work is active -> ZERO pushes
    await client1Ws.mux.request("apns.device.register", {
      deviceToken: deviceToken1,
      pushToStartToken: pushToStartToken1,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes).toHaveLength(0);

    // Register client2 activityPushToken while aggregate is EMPTY -> immediate silent replay update (NOT end!)
    await client2Ws.mux.request("apns.live_activity.register", {
      activityPushToken: activityPushToken2,
      activityId: "act-empty-1",
    });
    await daemon.getApnsService()?.flushPending();

    expect(mock.pushes).toHaveLength(1);
    const emptyReplay = mock.pushes[0];
    if (emptyReplay === undefined) {
      throw new Error("Expected silent replay for newly armed client2");
    }
    expect(emptyReplay.deviceToken).toBe(activityPushToken2);
    expect(emptyReplay.apnsPushType).toBe("liveactivity");
    expect(emptyReplay.apnsTopic).toBe("dev.koto.ios.push-type.liveactivity");
    expect(emptyReplay.apnsPriority).toBe("5");
    expect(emptyReplay.body.aps.event).toBe("update");
    expect(emptyReplay.body.aps.alert).toBeUndefined();
    expect(parseLiveActivityProps(emptyReplay)).toMatchObject({
      activeCount: 0,
      activities: [],
    });

    // Sweep 30s after arming client2 -> still inside 2-minute freshly-armed grace window -> MUST NOT end!
    clockMs += 30_000;
    await daemon.getApnsService()?.sweepIdleLiveActivities();
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes).toHaveLength(1);

    // Advance past 2-minute grace window and sweep -> client2 sends contentless event: "end" (dismissal-date = now + 15s)
    clockMs += 100_000; // total 130s since arming
    await daemon.getApnsService()?.sweepIdleLiveActivities();
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes).toHaveLength(2);
    const emptyEnd = mock.pushes[1];
    if (emptyEnd === undefined) {
      throw new Error("Expected contentless end after grace window");
    }
    const endNowSec = Math.floor(clockMs / 1000);
    expect(emptyEnd.deviceToken).toBe(activityPushToken2);
    expect(emptyEnd.apnsPushType).toBe("liveactivity");
    expect(emptyEnd.apnsTopic).toBe("dev.koto.ios.push-type.liveactivity");
    expect(emptyEnd.apnsPriority).toBe("10");
    expect(emptyEnd.body.aps).toEqual({
      timestamp: endNowSec,
      event: "end",
      "dismissal-date": endNowSec + 15,
    });

    // Now start a live Coding Session on machine -> client1 MUST receive Push-to-Start event: "start"
    clockMs += 5_000;
    const startIso = new Date(clockMs).toISOString();
    const startSec = Math.floor(clockMs / 1000);
    const mState = makeMachine(machine.deviceId, "Mac Studio M4", startIso);
    const proj = makeProject(machine.deviceId, "proj-koto", "Koto", startIso);
    const sess1 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-1",
      title: "重构推送引擎",
      status: "running",
      nowIso: startIso,
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: mState as unknown as JsonObject,
      epochId: mState.epochId,
      machineSeq: 1,
      projects: [proj as unknown as JsonObject],
      sessions: [sess1 as unknown as JsonObject],
    });
    await daemon.getApnsService()?.flushPending();

    expect(mock.pushes).toHaveLength(3);
    const ptsPush = mock.pushes[2];
    if (ptsPush === undefined) {
      throw new Error("Expected Push-to-Start frame");
    }
    assertValidEs256AuthHeader(ptsPush.authorization, mock.publicKey);
    expect(ptsPush.deviceToken).toBe(pushToStartToken1);
    expect(ptsPush.apnsPushType).toBe("liveactivity");
    expect(ptsPush.apnsTopic).toBe("dev.koto.ios.push-type.liveactivity");
    expect(ptsPush.apnsPriority).toBe("10");
    expect(ptsPush.rawBodyBytes).toBeLessThanOrEqual(4096);
    expect(ptsPush.body.aps).toMatchObject({
      timestamp: startSec,
      event: "start",
      "attributes-type": "KotoAgentActivityAttributes",
      attributes: { url: "koto://sessions" },
      "stale-date": startSec + 10 * 60,
    });
    expect(ptsPush.body.aps.alert).toBeUndefined();
    const ptsAggregate = parseLiveActivityProps(ptsPush);
    expect(ptsAggregate.activeCount).toBe(1);
    expect(ptsAggregate.activities).toHaveLength(1);
    expect(ptsAggregate.activities[0]).toMatchObject({
      rowKey: "session:sess-1",
      title: "重构推送引擎",
      phase: "running",
      statusLabel: "运行中",
      deepLink: "koto://session/sess-1",
    });

    // 10s later, start a second session while client1 hasn't reported activityPushToken yet ->
    // 60s Push-to-Start dedup window prevents a duplicate start frame!
    clockMs += 10_000;
    const sess2Iso = new Date(clockMs).toISOString();
    const sess2 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-2",
      title: "补充集成测试",
      // The turn event can reach Hub before the running session snapshot.
      status: "idle",
      nowIso: sess2Iso,
    });
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "batch-s2",
      sessions: [sess2 as unknown as JsonObject],
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-2"),
          event: "session.turn.started",
          seq: 1,
          epochId: mState.epochId,
          timestamp: sess2Iso,
          payload: { sessionId: "sess-2", turnId: "t-2", startedAt: sess2Iso },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes).toHaveLength(3);

    // Client1 now reports its activityPushToken -> immediate SILENT replay aligns card with BOTH sessions!
    clockMs += 2_000;
    const replaySec = Math.floor(clockMs / 1000);
    await client1Ws.mux.request("apns.live_activity.register", {
      activityPushToken: activityPushToken1,
      activityId: "act-pts-1",
    });
    await daemon.getApnsService()?.flushPending();

    expect(mock.pushes).toHaveLength(4);
    const alignPush = mock.pushes[3];
    if (alignPush === undefined) {
      throw new Error("Expected silent replay update after activityPushToken registration");
    }
    expect(alignPush.deviceToken).toBe(activityPushToken1);
    expect(alignPush.apnsPushType).toBe("liveactivity");
    expect(alignPush.apnsTopic).toBe("dev.koto.ios.push-type.liveactivity");
    expect(alignPush.apnsPriority).toBe("5");
    expect(alignPush.body.aps).toMatchObject({
      timestamp: replaySec,
      event: "update",
      "stale-date": replaySec + 10 * 60,
    });
    expect(alignPush.body.aps.alert).toBeUndefined();
    const alignedAggregate = parseLiveActivityProps(alignPush);
    expect(alignedAggregate.activeCount).toBe(2);
    expect(alignedAggregate.activities.map((a) => a.sessionId)).toEqual(["sess-2", "sess-1"]);
  });

  it("projects multi-machine activity with 7-phase priority, 5-row cap, pure Chinese labels, TTLs, dynamic stale-date, Mind exclusion, and immediate Settled removal without re-alert on unsettle", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-projector-"));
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
      hermesEnabled: false,
      now: () => clockMs,
      dispatchProposalTtlMs: 30 * 60 * 1000, // 30m so we can assert non-running stale-date > 10m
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

    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Pro");
    const machine1 = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");
    const machine2 = await enrollDevice(listen.httpUrl, daemon, "machine", "MacBook Pro");

    const clientWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: client.deviceId,
      credential: client.credential,
    });
    cleanups.push(async () => clientWs.adapter.close());

    const m1Ws = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine1.deviceId,
      credential: machine1.credential,
    });
    cleanups.push(async () => m1Ws.adapter.close());

    const m2Ws = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine2.deviceId,
      credential: machine2.credential,
    });
    cleanups.push(async () => m2Ws.adapter.close());

    const deviceToken = "21".repeat(32);
    const activityPushToken = "22".repeat(32);
    await clientWs.mux.request("apns.device.register", {
      deviceToken,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    await clientWs.mux.request("apns.live_activity.register", {
      activityPushToken,
      activityId: "act-proj-1",
    });
    await daemon.getApnsService()?.flushPending();

    const t0Iso = new Date(clockMs).toISOString();
    const m1 = makeMachine(machine1.deviceId, "Mac Studio", t0Iso);
    const p1 = makeProject(machine1.deviceId, "proj-alpha", "Alpha", t0Iso);
    const m2 = makeMachine(machine2.deviceId, "MacBook Pro", t0Iso);
    const p2 = makeProject(machine2.deviceId, "proj-beta", "Beta", t0Iso);

    // Seed sessions across 2 machines:
    // - s-running (running)
    // - s-starting (starting via harnessLoaded=false)
    // - s-failed (failed)
    // - s-settled (settled -> MUST be excluded)
    // - s-elicit (waiting_for_input via elicitation runtime request)
    // - s-completed (will complete with visible reply)
    // - s-running-2 (extra running to exceed 5-row cap)
    const sRunning = makeSession({
      machineId: machine1.deviceId,
      projectId: p1.projectId,
      sessionId: "s-running",
      title: "运行中任务",
      status: "running",
      nowIso: new Date(clockMs + 1_000).toISOString(),
    });
    const sStarting = makeSession({
      machineId: machine1.deviceId,
      projectId: p1.projectId,
      sessionId: "s-starting",
      title: "连接中任务",
      status: "running",
      harnessLoaded: false,
      nowIso: new Date(clockMs + 2_000).toISOString(),
    });
    const sFailed = makeSession({
      machineId: machine1.deviceId,
      projectId: p1.projectId,
      sessionId: "s-failed",
      title: "失败任务",
      status: "failed",
      nowIso: new Date(clockMs + 3_000).toISOString(),
    });
    const sSettled = makeSession({
      machineId: machine1.deviceId,
      projectId: p1.projectId,
      sessionId: "s-settled",
      title: "已标记完成会话",
      status: "settled",
      nowIso: new Date(clockMs + 4_000).toISOString(),
    });
    const sElicit = makeSession({
      machineId: machine2.deviceId,
      projectId: p2.projectId,
      sessionId: "s-elicit",
      title: "补充提问会话",
      status: "running",
      nowIso: new Date(clockMs + 5_000).toISOString(),
    });
    const sCompleted = makeSession({
      machineId: machine2.deviceId,
      projectId: p2.projectId,
      sessionId: "s-completed",
      title: "刚完成会话",
      status: "running",
      nowIso: new Date(clockMs + 6_000).toISOString(),
    });
    const sRunning2 = makeSession({
      machineId: machine2.deviceId,
      projectId: p2.projectId,
      sessionId: "s-running-2",
      title: "第二运行任务",
      status: "running",
      nowIso: new Date(clockMs + 500).toISOString(),
    });

    await m1Ws.mux.request("hub.machine.sync.hello", {
      machine: m1 as unknown as JsonObject,
      epochId: m1.epochId,
      machineSeq: 1,
      projects: [p1 as unknown as JsonObject],
      sessions: [sRunning, sStarting, sFailed, sSettled] as unknown as JsonObject[],
    });
    await m2Ws.mux.request("hub.machine.sync.hello", {
      machine: m2 as unknown as JsonObject,
      epochId: m2.epochId,
      machineSeq: 1,
      projects: [p2 as unknown as JsonObject],
      sessions: [sElicit, sCompleted, sRunning2] as unknown as JsonObject[],
    });

    // Publish Mind session -> MUST NEVER enter Live Activity rows
    daemon.publishEvent("mind.session.created", {
      session: {
        sessionId: "mind-excluded",
        title: "助理日常讨论",
        status: "running",
        messageCount: 1,
        createdAt: t0Iso,
        updatedAt: t0Iso,
      },
    });

    // Add elicitation Runtime Request on s-elicit (waiting_for_input) & complete s-completed
    clockMs += 10_000;
    const t1Iso = new Date(clockMs).toISOString();
    const elicitReq: RuntimeRequest = {
      requestId: "rr-elicit-1",
      sessionId: "s-elicit",
      turnId: "turn-e1",
      kind: "elicitation",
      title: "确认发布环境",
      message: "请选择目标环境",
      status: "pending",
      options: [
        { optionId: "prod", name: "生产", kind: "allow_once" },
        { optionId: "staging", name: "预发", kind: "allow_once" },
      ],
      createdAt: t1Iso,
    };
    await m2Ws.mux.request("hub.machine.sync.push", {
      machineId: machine2.deviceId,
      epochId: m2.epochId,
      priority: "live",
      batchId: "m2-b1",
      events: [
        {
          type: "event",
          channel: sessionChannel("s-elicit"),
          event: "session.runtime_request.created",
          seq: 1,
          epochId: m2.epochId,
          timestamp: t1Iso,
          payload: { sessionId: "s-elicit", request: elicitReq as unknown as JsonObject },
        },
        {
          type: "event",
          channel: sessionChannel("s-completed"),
          event: "session.assistant_message",
          seq: 1,
          epochId: m2.epochId,
          timestamp: t1Iso,
          payload: { sessionId: "s-completed", turnId: "t-comp-1", text: "已完成改动" },
        },
        {
          type: "event",
          channel: sessionChannel("s-completed"),
          event: "session.turn.completed",
          seq: 2,
          epochId: m2.epochId,
          timestamp: t1Iso,
          payload: {
            sessionId: "s-completed",
            turnId: "t-comp-1",
            status: "completed",
            stopReason: "end_turn",
            completedAt: t1Iso,
          },
        },
      ],
    });

    // Add pending Dispatch Proposal (waiting_for_approval, created after elicitReq so it ranks #1)
    clockMs += 2_000;
    const dp = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-excluded",
          machineId: machine1.deviceId,
          projectId: p1.projectId,
          harnessId: "codex",
          title: "跨设备修复构建",
          prompt: "修复构建错误",
        })
      ).proposal,
      "dp",
    );
    await daemon.getApnsService()?.flushPending();

    const laUpdates = mock.pushes.filter(
      (p) => p.apnsPushType === "liveactivity" && p.body.aps.event === "update",
    );
    const latestLa = laUpdates.at(-1);
    if (latestLa === undefined) {
      throw new Error("Expected Live Activity update");
    }
    const latestSec = Math.floor(clockMs / 1000);
    // Because running/starting rows exist, stale-date MUST be exactly now + 10 * 60
    expect(latestLa.body.aps["stale-date"]).toBe(latestSec + 10 * 60);

    const agg = parseLiveActivityProps(latestLa);
    // Global active items: dp (waiting_for_approval) + s-elicit (waiting_for_input) + s-starting + s-running + s-running-2 = 5 active
    expect(agg.activeCount).toBe(5);
    // Capped at 5 rows sorted strictly by priority:
    // 0: waiting_for_approval (dp, newer) -> waiting_for_input (s-elicit)
    // 1: failed (s-failed)
    // 2: starting (s-starting, t0+2s) -> running (s-running, t0+1s)
    // (s-running-2 and s-completed are trimmed by 5-row cap; s-settled and mind-excluded are excluded!)
    expect(agg.activities).toHaveLength(5);
    expect(agg.activities.map((r) => [r.rowKey, r.phase, r.statusLabel])).toEqual([
      [`dispatch:${dp.proposalId}`, "waiting_for_approval", "等待审批"],
      ["session:s-elicit", "waiting_for_input", "等待回复"],
      ["session:s-failed", "failed", "失败"],
      ["session:s-starting", "starting", "连接中"],
      ["session:s-running", "running", "运行中"],
    ]);

    // Now test Settled immediate removal + unsettle does NOT re-add or re-alert,
    // and verify non-running stale-date = max(now + 10m, aggregateExpiresAtSeconds)!
    // Advance > 2h so running/starting sessions expire by 2h TTL, while waiting_for_input (24h TTL) remains!
    clockMs += 2 * 60 * 60 * 1000 + 30_000;
    const after2hSec = Math.floor(clockMs / 1000);
    // Trigger a live reconcile via marking s-failed settled
    await m1Ws.mux.request("hub.machine.sync.push", {
      machineId: machine1.deviceId,
      epochId: m1.epochId,
      priority: "live",
      batchId: "m1-settle",
      sessions: [
        {
          ...sFailed,
          status: "settled",
          updatedAt: new Date(clockMs).toISOString(),
        } as unknown as JsonObject,
      ],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();

    const after2hLa = mock.pushes
      .filter((p) => p.apnsPushType === "liveactivity" && p.body.aps.event === "update")
      .at(-1);
    if (after2hLa === undefined) {
      throw new Error("Expected Live Activity update after 2h TTL");
    }
    const after2hAgg = parseLiveActivityProps(after2hLa);
    // Only s-elicit (waiting_for_input, 24h TTL) remains (dp expired after 30m, running/starting after 2h, completed after 15m, failed settled)
    expect(after2hAgg.activeCount).toBe(1);
    expect(after2hAgg.activities.map((r) => [r.rowKey, r.phase])).toEqual([
      ["session:s-elicit", "waiting_for_input"],
    ]);
    // Because NO running/starting rows remain, stale-date MUST extend to s-elicit's 24h waiting TTL (> now + 10m)!
    const expectedWaitExpireSec = Math.floor((Date.parse(t1Iso) + 24 * 60 * 60 * 1000) / 1000);
    expect(after2hLa.body.aps["stale-date"]).toBe(expectedWaitExpireSec);
    expect(expectedWaitExpireSec).toBeGreaterThan(after2hSec + 10 * 60);

    // Complete a fresh session, then immediately settle it -> removed immediately; unsettle -> NO re-add & NO re-alert!
    clockMs += 5_000;
    const comp2Iso = new Date(clockMs).toISOString();
    const sComp2 = makeSession({
      machineId: machine1.deviceId,
      projectId: p1.projectId,
      sessionId: "s-settle-test",
      title: "待归档会话",
      status: "running",
      nowIso: comp2Iso,
    });
    await m1Ws.mux.request("hub.machine.sync.push", {
      machineId: machine1.deviceId,
      epochId: m1.epochId,
      priority: "live",
      batchId: "m1-comp2",
      sessions: [sComp2 as unknown as JsonObject],
      events: [
        {
          type: "event",
          channel: sessionChannel("s-settle-test"),
          event: "session.assistant_message",
          seq: 1,
          epochId: m1.epochId,
          timestamp: comp2Iso,
          payload: { sessionId: "s-settle-test", turnId: "t-st-1", text: "完成内容" },
        },
        {
          type: "event",
          channel: sessionChannel("s-settle-test"),
          event: "session.turn.completed",
          seq: 2,
          epochId: m1.epochId,
          timestamp: comp2Iso,
          payload: {
            sessionId: "s-settle-test",
            turnId: "t-st-1",
            status: "completed",
            stopReason: "end_turn",
            completedAt: comp2Iso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const withComp2 = requireDefined(
      mock.pushes.filter((p) => p.apnsPushType === "liveactivity").at(-1),
      "withComp2",
    );
    expect(
      parseLiveActivityProps(withComp2).activities.some(
        (r) => r.sessionId === "s-settle-test" && r.phase === "completed",
      ),
    ).toBe(true);

    // Mark s-settle-test as settled -> immediately removed from Live Activity
    clockMs += 2_000;
    const settleIso = new Date(clockMs).toISOString();
    await m1Ws.mux.request("hub.machine.sync.push", {
      machineId: machine1.deviceId,
      epochId: m1.epochId,
      priority: "live",
      batchId: "m1-settle-2",
      sessions: [{ ...sComp2, status: "settled", updatedAt: settleIso } as unknown as JsonObject],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();

    const afterSettle = requireDefined(
      mock.pushes.filter((p) => p.apnsPushType === "liveactivity").at(-1),
      "afterSettle",
    );
    expect(
      parseLiveActivityProps(afterSettle).activities.some((r) => r.sessionId === "s-settle-test"),
    ).toBe(false);

    // Unsettle (reopen as idle) -> MUST NOT re-add to Live Activity and MUST NOT re-alert!
    const pushCountBeforeUnsettle = mock.pushes.length;
    clockMs += 2_000;
    await m1Ws.mux.request("hub.machine.sync.push", {
      machineId: machine1.deviceId,
      epochId: m1.epochId,
      priority: "live",
      batchId: "m1-unsettle-2",
      sessions: [
        {
          ...sComp2,
          status: "idle",
          updatedAt: new Date(clockMs).toISOString(),
        } as unknown as JsonObject,
      ],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes.length).toBe(pushCountBeforeUnsettle);
  });

  it("fits oversized Live Activity payloads within 4096 UTF-8 bytes by shrinking text to >=8 chars and dropping lowest-priority trailing rows", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-4kb-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T12:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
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

    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone 4KB");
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

    await clientWs.mux.request("apns.device.register", {
      deviceToken: "31".repeat(32),
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    await clientWs.mux.request("apns.live_activity.register", {
      activityPushToken: "32".repeat(32),
      activityId: "act-4kb",
    });
    await daemon.getApnsService()?.flushPending();

    const nowIso = new Date(clockMs).toISOString();
    const mState = makeMachine(machine.deviceId, "超长设备名称".repeat(40), nowIso);
    // Phase 1 test: Huge Chinese titles & project names (>4KB) that fit after shrinking while keeping all 5 rows
    const hugeProj = makeProject(
      machine.deviceId,
      "proj-huge",
      "超长项目名称测试中文多字节字符".repeat(25),
      nowIso,
    );
    const fiveLongSessions = Array.from({ length: 5 }, (_, idx) =>
      makeSession({
        machineId: machine.deviceId,
        projectId: hugeProj.projectId,
        sessionId: `sess-long-${idx}`,
        title: `第${idx}个超长中文会话标题用于验证四千字节上限裁剪逻辑`.repeat(20),
        status: idx === 0 ? "failed" : "running",
        nowIso: new Date(clockMs + idx * 1000).toISOString(),
      }),
    );

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: mState as unknown as JsonObject,
      epochId: mState.epochId,
      machineSeq: 1,
      projects: [hugeProj as unknown as JsonObject],
      sessions: fiveLongSessions as unknown as JsonObject[],
    });
    await daemon.getApnsService()?.flushPending();

    const shrunkPush = requireDefined(mock.pushes.at(-1), "shrunkPush");
    expect(shrunkPush.apnsPushType).toBe("liveactivity");
    expect(shrunkPush.rawBodyBytes).toBeLessThanOrEqual(4096);
    const shrunkAgg = parseLiveActivityProps(shrunkPush);
    expect(shrunkAgg.activities).toHaveLength(5);
    expect(shrunkAgg.activities[0]?.sessionId).toBe("sess-long-0"); // failed stays #1
    for (const row of shrunkAgg.activities) {
      expect(Array.from(row.title).length).toBeGreaterThanOrEqual(8);
      if (row.projectName !== undefined) {
        expect(Array.from(row.projectName).length).toBeGreaterThanOrEqual(8);
      }
    }

    // Phase 2 test: Extreme sessionIds (making deepLink/rowKey/sessionId huge even after text shrinks to 8 chars)
    // forces dropping trailing lowest-priority rows while keeping highest-priority rows!
    clockMs += 20_000;
    const hugeIdSessions = Array.from({ length: 5 }, (_, idx) =>
      makeSession({
        machineId: machine.deviceId,
        projectId: hugeProj.projectId,
        sessionId: `sess-drop-${idx}-${"x".repeat(420)}`,
        title: `高优会话${idx}标题超长文本`.repeat(15),
        status: idx === 0 ? "awaiting_approval" : idx === 1 ? "failed" : "running",
        nowIso: new Date(clockMs + (5 - idx) * 1000).toISOString(),
      }),
    );
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "batch-drop",
      sessions: hugeIdSessions as unknown as JsonObject[],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();

    const droppedPush = requireDefined(mock.pushes.at(-1), "droppedPush");
    expect(droppedPush.apnsPushType).toBe("liveactivity");
    expect(droppedPush.rawBodyBytes).toBeLessThanOrEqual(4096);
    const droppedAgg = parseLiveActivityProps(droppedPush);
    expect(droppedAgg.activities.length).toBeGreaterThan(0);
    expect(droppedAgg.activities.length).toBeLessThan(5);
    // Highest-priority rows (awaiting_approval, failed) MUST survive at the front!
    expect(droppedAgg.activities[0]?.phase).toBe("waiting_for_approval");
    expect(droppedAgg.activities[1]?.phase).toBe("failed");
  });

  it("enforces 15s update throttle for routine updates and bypasses immediately on activeCount change, phase change, or attention needed", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-throttle-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T13:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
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

    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Throttle");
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

    await clientWs.mux.request("apns.device.register", {
      deviceToken: "41".repeat(32),
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    await clientWs.mux.request("apns.live_activity.register", {
      activityPushToken: "42".repeat(32),
      activityId: "act-throttle",
    });
    await daemon.getApnsService()?.flushPending();

    const t0Iso = new Date(clockMs).toISOString();
    const mState = makeMachine(machine.deviceId, "Mac Studio", t0Iso);
    const proj = makeProject(machine.deviceId, "proj-1", "Koto", t0Iso);
    const sess1 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-t1",
      title: "初始标题",
      status: "running",
      nowIso: t0Iso,
    });

    // T=0: activeCount 0 -> 1 bypasses throttle immediately
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: mState as unknown as JsonObject,
      epochId: mState.epochId,
      machineSeq: 1,
      projects: [proj as unknown as JsonObject],
      sessions: [sess1 as unknown as JsonObject],
    });
    await daemon.getApnsService()?.flushPending();
    const countAfterStart = mock.pushes.length;
    expect(countAfterStart).toBe(2); // 1 replay + 1 activeCount change

    const started = requireDefined(mock.pushes.at(-1), "started");
    expect(started.apnsPriority).toBe("10");
    expect(started.body.aps.alert).toBeUndefined();

    // T=+5s: routine title update while still running (same activeCount, same phase) -> THROTTLED!
    clockMs += 5_000;
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-routine-5s",
      sessions: [
        {
          ...sess1,
          title: "5秒常规更新",
          updatedAt: new Date(clockMs).toISOString(),
        } as unknown as JsonObject,
      ],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes.length).toBe(countAfterStart);

    // T=+16s: routine title update after >= 15s -> DELIVERED (silent, priority 5)!
    clockMs += 11_000; // total 16s since last delivery
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-routine-16s",
      sessions: [
        {
          ...sess1,
          title: "16秒常规更新",
          updatedAt: new Date(clockMs).toISOString(),
        } as unknown as JsonObject,
      ],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes.length).toBe(countAfterStart + 1);
    const routinePush = requireDefined(mock.pushes.at(-1), "routinePush");
    expect(routinePush.apnsPriority).toBe("5");
    expect(parseLiveActivityProps(routinePush).activities[0]?.title).toBe("16秒常规更新");

    // T=+18s (only 2s later!): activeCount changes 1 -> 2 -> BYPASSES 15s throttle immediately!
    clockMs += 2_000;
    const sess2 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-t2",
      title: "第二个并发会话",
      status: "running",
      nowIso: new Date(clockMs).toISOString(),
    });
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-active-change",
      sessions: [sess2 as unknown as JsonObject],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes.length).toBe(countAfterStart + 2);
    expect(
      parseLiveActivityProps(requireDefined(mock.pushes.at(-1), "activeChangePush")).activeCount,
    ).toBe(2);

    // T=+20s (only 2s later!): phase change running -> waiting_for_approval -> BYPASSES 15s throttle immediately!
    clockMs += 2_000;
    const rr: RuntimeRequest = {
      requestId: "rr-throttle-1",
      sessionId: "sess-t1",
      turnId: "turn-1",
      kind: "permission",
      title: "允许执行测试命令",
      status: "pending",
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
      createdAt: new Date(clockMs).toISOString(),
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-phase-change",
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-t1"),
          event: "session.runtime_request.created",
          seq: 1,
          epochId: mState.epochId,
          timestamp: new Date(clockMs).toISOString(),
          payload: { sessionId: "sess-t1", turnId: "turn-1", request: rr as unknown as JsonObject },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const laAfterApproval = requireDefined(
      mock.pushes.filter((p) => p.apnsPushType === "liveactivity").at(-1),
      "laAfterApproval",
    );
    expect(laAfterApproval.apnsPriority).toBe("5");
    expect(laAfterApproval.body.aps.alert).toBeUndefined();
    expect(parseLiveActivityProps(laAfterApproval).activities[0]).toMatchObject({
      sessionId: "sess-t1",
      phase: "waiting_for_approval",
      statusLabel: "等待审批",
    });
  });

  it("enforces anti-double-ring coordination across approvals, single/multi completion, failure, onlyWhenNeeded, end transition, and Mind sessions", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-antidouble-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T14:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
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

    // 4 devices:
    // - devAll: active LA + notificationsEnabled=true + onlyWhenNeeded=false
    // - devNeeded: active LA + notificationsEnabled=true + onlyWhenNeeded=true
    // - devMuted: active LA + notificationsEnabled=false
    // - devNoLa: NO active LA + notificationsEnabled=true + onlyWhenNeeded=false
    const devAll = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone All");
    const devNeeded = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Needed");
    const devMuted = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Muted");
    const devNoLa = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone NoLA");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    const dtAll = "51".repeat(32);
    const laAll = "61".repeat(32);
    const dtNeeded = "52".repeat(32);
    const laNeeded = "62".repeat(32);
    const dtMuted = "53".repeat(32);
    const laMuted = "63".repeat(32);
    const dtNoLa = "54".repeat(32);

    const registerDevice = async (
      cred: string,
      deviceToken: string,
      preferences: {
        notificationsEnabled: boolean;
        onlyWhenNeeded: boolean;
        liveActivitiesEnabled: boolean;
      },
      activityPushToken?: string,
    ) => {
      await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cred}`, "Content-Type": "application/json" },
        body: JSON.stringify({ deviceToken, preferences }),
      });
      if (activityPushToken !== undefined) {
        await fetch(`${listen.httpUrl}/api/v1/apns/live-activity`, {
          method: "POST",
          headers: { Authorization: `Bearer ${cred}`, "Content-Type": "application/json" },
          body: JSON.stringify({ activityPushToken }),
        });
      }
    };

    await registerDevice(
      devAll.credential,
      dtAll,
      { notificationsEnabled: true, onlyWhenNeeded: false, liveActivitiesEnabled: true },
      laAll,
    );
    await registerDevice(
      devNeeded.credential,
      dtNeeded,
      { notificationsEnabled: true, onlyWhenNeeded: true, liveActivitiesEnabled: true },
      laNeeded,
    );
    await registerDevice(
      devMuted.credential,
      dtMuted,
      { notificationsEnabled: false, onlyWhenNeeded: false, liveActivitiesEnabled: true },
      laMuted,
    );
    await registerDevice(devNoLa.credential, dtNoLa, {
      notificationsEnabled: true,
      onlyWhenNeeded: false,
      liveActivitiesEnabled: true,
    });
    await daemon.getApnsService()?.flushPending();

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(async () => machineWs.adapter.close());

    const t0Iso = new Date(clockMs).toISOString();
    const mState = makeMachine(machine.deviceId, "Mac Studio", t0Iso);
    const proj = makeProject(machine.deviceId, "proj-koto", "Koto", t0Iso);
    const s1 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-c1",
      title: "修复登录态",
      status: "running",
      nowIso: t0Iso,
    });
    const s2 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-c2",
      title: "优化增量同步",
      status: "running",
      nowIso: t0Iso,
    });
    const s3 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-c3",
      title: "构建发布脚本",
      status: "running",
      nowIso: t0Iso,
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: mState as unknown as JsonObject,
      epochId: mState.epochId,
      machineSeq: 1,
      projects: [proj as unknown as JsonObject],
      sessions: [s1, s2, s3] as unknown as JsonObject[],
    });
    await daemon.getApnsService()?.flushPending();

    // --- 1. Approvals (Dispatch Proposal): regular Alert with quick-decline category & collapse-id + SILENT Live Activity update ---
    let cursor = mock.pushes.length;
    clockMs += 5_000;
    const dp = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-1",
          machineId: machine.deviceId,
          projectId: proj.projectId,
          harnessId: "codex",
          title: "审批跨机任务",
          prompt: "请执行构建",
        })
      ).proposal,
      "dp",
    );
    await daemon.getApnsService()?.flushPending();

    const dpPushes = mock.pushes.slice(cursor);
    const dpAlerts = dpPushes.filter((p) => p.apnsPushType === "alert");
    const dpLaUpdates = dpPushes.filter((p) => p.apnsPushType === "liveactivity");
    // Regular approval alert goes to devAll, devNeeded, devNoLa (not devMuted)
    expect(dpAlerts.map((p) => p.deviceToken).sort()).toEqual([dtAll, dtNeeded, dtNoLa]);
    for (const alert of dpAlerts) {
      expect(alert.apnsCollapseId).toBe(buildApnsCollapseId("dispatch_proposal", dp.proposalId));
      expect(alert.body.aps.category).toBe(APNS_CATEGORY_DISPATCH_PROPOSAL);
    }
    // Live Activity receives SILENT update (priority 5, NO alert) on all 3 LA devices!
    expect(dpLaUpdates.map((p) => p.deviceToken).sort()).toEqual([laAll, laNeeded, laMuted]);
    for (const la of dpLaUpdates) {
      expect(la.apnsPriority).toBe("5");
      expect(la.body.aps.alert).toBeUndefined();
      expect(parseLiveActivityProps(la).activities[0]?.approvalId).toBe(dp.proposalId);
    }

    // Resolve proposal -> background withdrawal with identical collapse-id + silent LA update removing proposal
    cursor = mock.pushes.length;
    clockMs += 2_000;
    await daemon
      .getDispatchEngine()
      .respondProposal(
        { proposalId: dp.proposalId, decision: "reject", reason: "拒绝" },
        devAll.deviceId,
        "act-reject-dp",
      );
    await daemon.getApnsService()?.flushPending();
    const dpWithdrawPushes = mock.pushes.slice(cursor);
    expect(
      dpWithdrawPushes.some(
        (p) =>
          p.apnsPushType === "background" &&
          p.apnsCollapseId === buildApnsCollapseId("dispatch_proposal", dp.proposalId),
      ),
    ).toBe(true);
    const dpWithdrawLa = dpWithdrawPushes.filter((p) => p.apnsPushType === "liveactivity");
    expect(dpWithdrawLa).toHaveLength(3);
    for (const la of dpWithdrawLa) {
      expect(la.body.aps.alert).toBeUndefined();
      expect(
        parseLiveActivityProps(la).activities.some((r) => r.approvalId === dp.proposalId),
      ).toBe(false);
    }

    // --- 1b. Approvals (Runtime Request): regular Alert with quick-decline category & collapse-id + SILENT LA update ---
    cursor = mock.pushes.length;
    clockMs += 2_000;
    const rrCreatedIso = new Date(clockMs).toISOString();
    const rrApproval: RuntimeRequest = {
      requestId: "rr-antidouble-1",
      sessionId: "sess-c1",
      turnId: "t-rr-1",
      kind: "permission",
      title: "允许写入文件",
      status: "pending",
      options: [{ optionId: "allow", name: "允许", kind: "allow_once" }],
      createdAt: rrCreatedIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-rr-create",
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-c1"),
          event: "session.runtime_request.created",
          seq: 1,
          epochId: mState.epochId,
          timestamp: rrCreatedIso,
          payload: {
            sessionId: "sess-c1",
            turnId: "t-rr-1",
            request: rrApproval as unknown as JsonObject,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const rrPushes = mock.pushes.slice(cursor);
    const rrAlerts = rrPushes.filter((p) => p.apnsPushType === "alert");
    const rrLaUpdates = rrPushes.filter((p) => p.apnsPushType === "liveactivity");
    expect(rrAlerts.map((p) => p.deviceToken).sort()).toEqual([dtAll, dtNeeded, dtNoLa]);
    for (const alert of rrAlerts) {
      expect(alert.apnsCollapseId).toBe(
        buildApnsCollapseId("runtime_request", rrApproval.requestId),
      );
      expect(alert.body.aps.category).toBe(APNS_CATEGORY_RUNTIME_REQUEST);
    }
    expect(rrLaUpdates.map((p) => p.deviceToken).sort()).toEqual([laAll, laNeeded, laMuted]);
    for (const la of rrLaUpdates) {
      expect(la.apnsPriority).toBe("5");
      expect(la.body.aps.alert).toBeUndefined();
      expect(parseLiveActivityProps(la).activities[0]).toMatchObject({
        sessionId: "sess-c1",
        approvalId: rrApproval.requestId,
        phase: "waiting_for_approval",
        statusLabel: "等待审批",
      });
    }

    // Resolve Runtime Request -> background withdrawal with same collapse-id + silent LA update returning to running
    cursor = mock.pushes.length;
    clockMs += 2_000;
    const rrResolvedIso = new Date(clockMs).toISOString();
    const rrResolved: RuntimeRequest = {
      ...rrApproval,
      status: "resolved",
      decision: "accept",
      resolvedAt: rrResolvedIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-rr-resolve",
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-c1"),
          event: "session.runtime_request.resolved",
          seq: 2,
          epochId: mState.epochId,
          timestamp: rrResolvedIso,
          payload: {
            sessionId: "sess-c1",
            turnId: "t-rr-1",
            request: rrResolved as unknown as JsonObject,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const rrWithdrawPushes = mock.pushes.slice(cursor);
    expect(
      rrWithdrawPushes.some(
        (p) =>
          p.apnsPushType === "background" &&
          p.apnsCollapseId === buildApnsCollapseId("runtime_request", rrApproval.requestId),
      ),
    ).toBe(true);
    const rrWithdrawLa = rrWithdrawPushes.filter((p) => p.apnsPushType === "liveactivity");
    expect(rrWithdrawLa).toHaveLength(3);
    for (const la of rrWithdrawLa) {
      expect(la.body.aps.alert).toBeUndefined();
      expect(
        parseLiveActivityProps(la).activities.some((r) => r.approvalId === rrApproval.requestId),
      ).toBe(false);
    }

    // --- 2. Single Coding Session Completion -> single ring via LA alert (devAll), silent LA (devNeeded & devMuted), regular push (devNoLa) ---
    cursor = mock.pushes.length;
    clockMs += 5_000;
    const comp1Iso = new Date(clockMs).toISOString();
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-comp-1",
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-c1"),
          event: "session.assistant_message",
          seq: 3,
          epochId: mState.epochId,
          timestamp: comp1Iso,
          payload: { sessionId: "sess-c1", turnId: "tc-1", text: "登录态已修复" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-c1"),
          event: "session.turn.completed",
          seq: 4,
          epochId: mState.epochId,
          timestamp: comp1Iso,
          payload: {
            sessionId: "sess-c1",
            turnId: "tc-1",
            status: "completed",
            stopReason: "end_turn",
            completedAt: comp1Iso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const comp1Pushes = mock.pushes.slice(cursor);
    // devAll: LA update WITH alert (priority 10), ZERO regular push!
    expect(comp1Pushes.filter((p) => p.deviceToken === dtAll)).toHaveLength(0);
    const laAllComp1 = requireDefined(
      comp1Pushes.find((p) => p.deviceToken === laAll),
      "laAllComp1",
    );
    expect(laAllComp1.apnsPriority).toBe("10");
    expect(laAllComp1.body.aps["content-state"]).toMatchObject({
      alertURL: "koto://session/sess-c1",
    });
    expect(laAllComp1.body.aps.alert).toEqual({
      title: "修复登录态",
      body: "已完成 · Koto",
      sound: "default",
    });

    // devNeeded (onlyWhenNeeded=true): silent LA update (priority 5, NO alert), ZERO regular push!
    expect(comp1Pushes.filter((p) => p.deviceToken === dtNeeded)).toHaveLength(0);
    const laNeededComp1 = requireDefined(
      comp1Pushes.find((p) => p.deviceToken === laNeeded),
      "laNeededComp1",
    );
    expect(laNeededComp1.apnsPriority).toBe("5");
    expect(laNeededComp1.body.aps.alert).toBeUndefined();

    // devMuted (notificationsEnabled=false): silent LA update (priority 5, NO alert), ZERO regular push!
    expect(comp1Pushes.filter((p) => p.deviceToken === dtMuted)).toHaveLength(0);
    const laMutedComp1 = requireDefined(
      comp1Pushes.find((p) => p.deviceToken === laMuted),
      "laMutedComp1",
    );
    expect(laMutedComp1.apnsPriority).toBe("5");
    expect(laMutedComp1.body.aps.alert).toBeUndefined();

    // devNoLa (no active LA): regular APNs Alert Push!
    const regNoLaComp1 = comp1Pushes.filter((p) => p.deviceToken === dtNoLa);
    expect(regNoLaComp1).toHaveLength(1);
    expect(regNoLaComp1[0]?.apnsPushType).toBe("alert");
    expect(regNoLaComp1[0]?.body.aps.category).toBe(APNS_CATEGORY_TURN_NOTIFICATION);

    // --- 3. Multi-completion in same live batch (s2 & s3) -> LA alert "2 个会话已完成" + comma-separated titles ---
    cursor = mock.pushes.length;
    clockMs += 5_000;
    const compMultiIso = new Date(clockMs).toISOString();
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-comp-multi",
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-c2"),
          event: "session.assistant_message",
          seq: 1,
          epochId: mState.epochId,
          timestamp: compMultiIso,
          payload: { sessionId: "sess-c2", turnId: "tc-2", text: "完成2" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-c2"),
          event: "session.turn.completed",
          seq: 2,
          epochId: mState.epochId,
          timestamp: compMultiIso,
          payload: {
            sessionId: "sess-c2",
            turnId: "tc-2",
            status: "completed",
            stopReason: "end_turn",
            completedAt: compMultiIso,
          },
        },
        {
          type: "event",
          channel: sessionChannel("sess-c3"),
          event: "session.assistant_message",
          seq: 1,
          epochId: mState.epochId,
          timestamp: compMultiIso,
          payload: { sessionId: "sess-c3", turnId: "tc-3", text: "完成3" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-c3"),
          event: "session.turn.completed",
          seq: 2,
          epochId: mState.epochId,
          timestamp: compMultiIso,
          payload: {
            sessionId: "sess-c3",
            turnId: "tc-3",
            status: "completed",
            stopReason: "end_turn",
            completedAt: compMultiIso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const multiPushes = mock.pushes.slice(cursor);
    expect(multiPushes.filter((p) => p.deviceToken === dtAll)).toHaveLength(0);
    const laAllMulti = requireDefined(
      multiPushes.find((p) => p.deviceToken === laAll),
      "laAllMulti",
    );
    expect(laAllMulti.apnsPriority).toBe("10");
    expect(laAllMulti.body.aps["content-state"]).toMatchObject({ alertURL: "koto://sessions" });
    expect(laAllMulti.body.aps.alert).toEqual({
      title: "2 个会话已完成",
      body: "优化增量同步，构建发布脚本",
      sound: "default",
    });

    // --- 4. Coding Session Failure -> BOTH devAll AND devNeeded ring via LA alert (no duplicate regular push) ---
    cursor = mock.pushes.length;
    clockMs += 5_000;
    const failIso = new Date(clockMs).toISOString();
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-fail-1",
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-c1"),
          event: "session.turn.failed",
          seq: 5,
          epochId: mState.epochId,
          timestamp: failIso,
          payload: {
            sessionId: "sess-c1",
            turnId: "tf-1",
            status: "failed",
            errorMessage: "boom",
            completedAt: failIso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const failPushes = mock.pushes.slice(cursor);
    expect(
      failPushes.filter((p) => p.deviceToken === dtAll || p.deviceToken === dtNeeded),
    ).toHaveLength(0);
    for (const token of [laAll, laNeeded]) {
      const laFail = requireDefined(
        failPushes.find((p) => p.deviceToken === token),
        `laFail-${token}`,
      );
      expect(laFail.apnsPriority).toBe("10");
      expect(laFail.body.aps["content-state"]).toMatchObject({
        alertURL: "koto://session/sess-c1",
      });
      expect(laFail.body.aps.alert).toEqual({
        title: "修复登录态",
        body: "执行失败 · Koto",
        sound: "default",
      });
    }
    expect(failPushes.find((p) => p.deviceToken === laMuted)?.body.aps.alert).toBeUndefined();
    expect(failPushes.filter((p) => p.deviceToken === dtNoLa)).toHaveLength(1);

    // --- 5. Mind Session completion -> regular Push ONLY, ZERO Live Activity frames ---
    cursor = mock.pushes.length;
    clockMs += 5_000;
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-1",
      turnId: "mt-1",
      status: "complete",
      text: "助理回复完成",
    });
    await daemon.getApnsService()?.flushPending();

    const mindPushes = mock.pushes.slice(cursor);
    expect(mindPushes.filter((p) => p.apnsPushType === "liveactivity")).toHaveLength(0);
    expect(mindPushes.map((p) => p.deviceToken).sort()).toEqual([dtAll, dtNoLa]);

    // --- 6. Live Activity `end` transition with fresh terminal event: ---
    // Device with regular push enabled -> regular Push + SILENT `end` (no end alert)
    // Device WITHOUT regular push enabled -> fallback `alert` attached to `end`!
    const endTempDir = mkdtempSync(join(tmpdir(), "koto-la-end-coord-"));
    cleanups.push(async () => {
      rmSync(endTempDir, { recursive: true, force: true });
    });
    let endClockMs = Date.parse("2026-12-25T15:00:00.000Z");
    const endDaemon = new HubDaemon({
      dataDir: join(endTempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
      now: () => endClockMs,
      activityTerminalTtlMs: 0, // immediate transition to `end` when last session completes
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
    const endListen = await endDaemon.start();
    cleanups.push(async () => {
      await endDaemon.shutdown({ drainTimeoutMs: 500 });
    });

    const endDevWithPush = await enrollDevice(
      endListen.httpUrl,
      endDaemon,
      "client",
      "iPhone Push+LA",
    );
    const endDevLaOnly = await enrollDevice(
      endListen.httpUrl,
      endDaemon,
      "client",
      "iPhone LA-Only",
    );
    const endMachine = await enrollDevice(endListen.httpUrl, endDaemon, "machine", "Mac End");

    const endDtPush = "71".repeat(32);
    const endLaPush = "81".repeat(32);
    const endLaOnly = "82".repeat(32);

    await fetch(`${endListen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${endDevWithPush.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deviceToken: endDtPush,
        preferences: {
          notificationsEnabled: true,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: true,
        },
      }),
    });
    await fetch(`${endListen.httpUrl}/api/v1/apns/live-activity`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${endDevWithPush.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ activityPushToken: endLaPush }),
    });
    // endDevLaOnly has NO deviceToken (regular push not enabled), ONLY activityPushToken
    await fetch(`${endListen.httpUrl}/api/v1/apns/live-activity`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${endDevLaOnly.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ activityPushToken: endLaOnly }),
    });
    await endDaemon.getApnsService()?.flushPending();

    const endMachineWs = await connectWsPeer({
      wsUrl: endListen.wsUrl,
      role: "machine",
      deviceId: endMachine.deviceId,
      credential: endMachine.credential,
    });
    cleanups.push(async () => endMachineWs.adapter.close());

    const endT0Iso = new Date(endClockMs).toISOString();
    const endM = makeMachine(endMachine.deviceId, "Mac End", endT0Iso);
    const endP = makeProject(endMachine.deviceId, "proj-end", "Koto", endT0Iso);
    const endSess = makeSession({
      machineId: endMachine.deviceId,
      projectId: endP.projectId,
      sessionId: "sess-end-1",
      title: "收尾协调验证",
      status: "running",
      nowIso: endT0Iso,
    });
    await endMachineWs.mux.request("hub.machine.sync.hello", {
      machine: endM as unknown as JsonObject,
      epochId: endM.epochId,
      machineSeq: 1,
      projects: [endP as unknown as JsonObject],
      sessions: [endSess as unknown as JsonObject],
    });
    await endDaemon.getApnsService()?.flushPending();

    // Advance past 2m freshly-armed grace window, then complete the only session so LA transitions directly to `end`!
    endClockMs += 3 * 60 * 1000;
    const endCompIso = new Date(endClockMs).toISOString();
    const endCompSec = Math.floor(endClockMs / 1000);
    cursor = mock.pushes.length;
    await endMachineWs.mux.request("hub.machine.sync.push", {
      machineId: endMachine.deviceId,
      epochId: endM.epochId,
      priority: "live",
      batchId: "b-end-comp",
      sessions: [{ ...endSess, status: "idle", updatedAt: endCompIso } as unknown as JsonObject],
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-end-1"),
          event: "session.assistant_message",
          seq: 1,
          epochId: endM.epochId,
          timestamp: endCompIso,
          payload: { sessionId: "sess-end-1", turnId: "t-end-1", text: "收尾完成" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-end-1"),
          event: "session.turn.completed",
          seq: 2,
          epochId: endM.epochId,
          timestamp: endCompIso,
          payload: {
            sessionId: "sess-end-1",
            turnId: "t-end-1",
            status: "completed",
            stopReason: "end_turn",
            completedAt: endCompIso,
          },
        },
      ],
    });
    await endDaemon.getApnsService()?.flushPending();

    const endCoordPushes = mock.pushes.slice(cursor);
    // endDevWithPush: regular APNs Alert Push + SILENT Live Activity `end` (no `end` alert!)
    const regPushForEnd = endCoordPushes.filter((p) => p.deviceToken === endDtPush);
    expect(regPushForEnd).toHaveLength(1);
    expect(regPushForEnd[0]?.apnsPushType).toBe("alert");

    const laEndSilent = requireDefined(
      endCoordPushes.find((p) => p.deviceToken === endLaPush),
      "laEndSilent",
    );
    expect(laEndSilent.apnsPushType).toBe("liveactivity");
    expect(laEndSilent.apnsPriority).toBe("10");
    expect(laEndSilent.body.aps.event).toBe("end");
    expect(laEndSilent.body.aps.alert).toBeUndefined();
    expect(laEndSilent.body.aps["dismissal-date"]).toBe(endCompSec + 5 * 60);

    // endDevLaOnly (no regular push): fallback `alert` attached to Live Activity `end`!
    const laEndWithFallback = requireDefined(
      endCoordPushes.find((p) => p.deviceToken === endLaOnly),
      "laEndWithFallback",
    );
    expect(laEndWithFallback.apnsPushType).toBe("liveactivity");
    expect(laEndWithFallback.apnsPriority).toBe("10");
    expect(laEndWithFallback.body.aps.event).toBe("end");
    expect(laEndWithFallback.body.aps["content-state"]).toMatchObject({
      alertURL: "koto://session/sess-end-1",
    });
    expect(laEndWithFallback.body.aps.alert).toEqual({
      title: "收尾协调验证",
      body: "已完成 · Koto",
      sound: "default",
    });
    expect(laEndWithFallback.body.aps["dismissal-date"]).toBe(endCompSec + 5 * 60);
  });

  it("sweeps idle Live Activities after 15m with pre-end recheck guard, retains 60m ended baseline, ends on liveActivitiesEnabled=false, and isolates invalid-token cleanup per token type", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-sweep-cleanup-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T16:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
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

    const clientA = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Sweep");
    const clientB = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Toggle");
    const clientC = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone TokenIsolation");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(async () => machineWs.adapter.close());

    const dtA = "91".repeat(32);
    const laA = "a1".repeat(32);
    const dtB = "92".repeat(32);
    const laB = "a2".repeat(32);
    const dtC = "93".repeat(32);
    const ptsC = "b3".repeat(32);
    const laC = "c3".repeat(32);

    const postDevice = async (cred: string, body: Record<string, unknown>) => {
      const res = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cred}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
    };
    const postLa = async (cred: string, activityPushToken: string) => {
      const res = await fetch(`${listen.httpUrl}/api/v1/apns/live-activity`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cred}`, "Content-Type": "application/json" },
        body: JSON.stringify({ activityPushToken }),
      });
      expect(res.status).toBe(200);
    };

    await postDevice(clientA.credential, {
      deviceToken: dtA,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    await postLa(clientA.credential, laA);

    await postDevice(clientB.credential, {
      deviceToken: dtB,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    await postLa(clientB.credential, laB);
    await daemon.getApnsService()?.flushPending();

    // --- 1. Toggling liveActivitiesEnabled -> false sends contentless `end` (dismissal +15s) ---
    let cursor = mock.pushes.length;
    clockMs += 5_000;
    const toggleSec = Math.floor(clockMs / 1000);
    await postDevice(clientB.credential, {
      deviceToken: dtB,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: false,
      },
    });
    await daemon.getApnsService()?.flushPending();

    const togglePushes = mock.pushes.slice(cursor);
    const toggleEnd = requireDefined(
      togglePushes.find((p) => p.deviceToken === laB),
      "toggleEnd",
    );
    expect(toggleEnd.apnsPushType).toBe("liveactivity");
    expect(toggleEnd.apnsPriority).toBe("10");
    expect(toggleEnd.body.aps).toEqual({
      timestamp: toggleSec,
      event: "end",
      "dismissal-date": toggleSec + 15,
    });

    // --- 2. Start & complete a session, verify 15m retention + double-check recheck guard before `end` + 60m baseline retention & prune ---
    const t0Iso = new Date(clockMs).toISOString();
    const mState = makeMachine(machine.deviceId, "Mac Studio", t0Iso);
    const proj = makeProject(machine.deviceId, "proj-sweep", "Koto", t0Iso);
    const sess1 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-sw-1",
      title: "闲置巡检测试",
      status: "running",
      nowIso: t0Iso,
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: mState as unknown as JsonObject,
      epochId: mState.epochId,
      machineSeq: 1,
      projects: [proj as unknown as JsonObject],
      sessions: [sess1 as unknown as JsonObject],
    });
    await daemon.getApnsService()?.flushPending();

    clockMs += 10_000;
    const compIso = new Date(clockMs).toISOString();
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-sw-comp",
      sessions: [{ ...sess1, status: "idle", updatedAt: compIso } as unknown as JsonObject],
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-sw-1"),
          event: "session.assistant_message",
          seq: 1,
          epochId: mState.epochId,
          timestamp: compIso,
          payload: { sessionId: "sess-sw-1", turnId: "t-sw-1", text: "完成" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-sw-1"),
          event: "session.turn.completed",
          seq: 2,
          epochId: mState.epochId,
          timestamp: compIso,
          payload: {
            sessionId: "sess-sw-1",
            turnId: "t-sw-1",
            status: "completed",
            stopReason: "end_turn",
            completedAt: compIso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    // At +14m (within 15m terminal TTL): idle sweep MUST NOT end!
    clockMs += 14 * 60 * 1000;
    cursor = mock.pushes.length;
    await daemon.getApnsService()?.sweepIdleLiveActivities();
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes.slice(cursor)).toHaveLength(0);

    // At +15m + 5s: simulate newly started work arriving right before pre-end recheck -> MUST ABORT `end` and send `update` instead!
    clockMs += 65_000;
    const newWorkIso = new Date(clockMs).toISOString();
    const sess2 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-sw-new",
      title: "新启动任务防误关",
      status: "running",
      nowIso: newWorkIso,
    });
    daemon.getApnsService()?.setBeforeIdleEndRecheckHook(async () => {
      daemon.getApnsService()?.setBeforeIdleEndRecheckHook(null);
      await machineWs.mux.request("hub.machine.sync.push", {
        machineId: machine.deviceId,
        epochId: mState.epochId,
        priority: "live",
        batchId: "b-sw-recheck-race",
        sessions: [sess2 as unknown as JsonObject],
        events: [],
      });
    });

    cursor = mock.pushes.length;
    await daemon.getApnsService()?.sweepIdleLiveActivities();
    await daemon.getApnsService()?.flushPending();

    const recheckPushes = mock.pushes.slice(cursor).filter((p) => p.deviceToken === laA);
    expect(recheckPushes.some((p) => p.body.aps.event === "end")).toBe(false);
    expect(
      recheckPushes.some(
        (p) =>
          p.body.aps.event === "update" &&
          parseLiveActivityProps(p).activities.some((r) => r.sessionId === "sess-sw-new"),
      ),
    ).toBe(true);

    // Now complete sess-sw-new and advance past 15m -> idle sweep sends `event: "end"` with terminal content (dismissal +5m)
    clockMs += 5_000;
    const comp2Iso = new Date(clockMs).toISOString();
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-sw-comp2",
      sessions: [{ ...sess2, status: "idle", updatedAt: comp2Iso } as unknown as JsonObject],
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-sw-new"),
          event: "session.assistant_message",
          seq: 1,
          epochId: mState.epochId,
          timestamp: comp2Iso,
          payload: { sessionId: "sess-sw-new", turnId: "t-sw-2", text: "完成2" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-sw-new"),
          event: "session.turn.completed",
          seq: 2,
          epochId: mState.epochId,
          timestamp: comp2Iso,
          payload: {
            sessionId: "sess-sw-new",
            turnId: "t-sw-2",
            status: "completed",
            stopReason: "end_turn",
            completedAt: comp2Iso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    clockMs += 15 * 60 * 1000 + 5_000;
    const sweepEndSec = Math.floor(clockMs / 1000);
    cursor = mock.pushes.length;
    await daemon.getApnsService()?.sweepIdleLiveActivities();
    await daemon.getApnsService()?.flushPending();

    const endPush = requireDefined(
      mock.pushes.slice(cursor).find((p) => p.deviceToken === laA),
      "endPush",
    );
    expect(endPush.apnsPushType).toBe("liveactivity");
    expect(endPush.apnsPriority).toBe("10");
    expect(endPush.body.aps.event).toBe("end");
    expect(endPush.body.aps.alert).toBeUndefined();
    expect(endPush.body.aps["dismissal-date"]).toBe(sweepEndSec + 5 * 60);
    expect(parseLiveActivityProps(endPush).activities[0]?.sessionId).toBe("sess-sw-new");

    // Verify 60m ended baseline retained during 60m window and pruned after 60m
    expect(daemon.getStore().getApnsLiveActivity(clientA.deviceId)?.endedBaselineJson).toBeTruthy();
    clockMs += 30 * 60 * 1000;
    await daemon.getApnsService()?.sweepIdleLiveActivities();
    expect(daemon.getStore().getApnsLiveActivity(clientA.deviceId)?.endedBaselineJson).toBeTruthy();
    clockMs += 31 * 60 * 1000; // total 61m since end
    await daemon.getApnsService()?.sweepIdleLiveActivities();
    expect(
      daemon.getStore().getApnsLiveActivity(clientA.deviceId)?.endedBaselineJson,
    ).toBeUndefined();

    // --- 3. Isolated invalid-token cleanup across deviceToken, pushToStartToken, and activityPushToken ---
    // Register clientC with ALL THREE tokens: deviceToken (dtC), pushToStartToken (ptsC), activityPushToken (laC)
    await postDevice(clientC.credential, {
      deviceToken: dtC,
      pushToStartToken: ptsC,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });
    await postLa(clientC.credential, laC);
    await daemon.getApnsService()?.flushPending();

    // 3a. Fail ONLY deviceToken with 410 Unregistered (via Mind notification) ->
    //     dtC deleted, while pushToStartToken (ptsC) AND activityPushToken (laC) remain INTACT!
    mock.setTokenResponse(dtC, { status: 410, reason: "Unregistered" });
    daemon.publishEvent("mind.turn.completed", {
      sessionId: "mind-iso",
      turnId: "mt-iso-1",
      status: "complete",
      text: "触发410清理普通设备令牌",
    });
    await daemon.getApnsService()?.flushPending();

    const store = daemon.getStore();
    expect(store.listActiveApnsDeviceTokens(clientC.deviceId)).toHaveLength(0);
    expect(store.getApnsDevicePushProfile(clientC.deviceId)?.pushToStartToken).toBe(ptsC);
    expect(store.getApnsLiveActivity(clientC.deviceId)?.activityPushToken).toBe(laC);

    // Re-register dtC cleanly so we can verify activityPushToken & pushToStartToken failures don't touch dtC!
    mock.clearTokenResponses();
    await postDevice(clientC.credential, {
      deviceToken: dtC,
      pushToStartToken: ptsC,
      preferences: {
        notificationsEnabled: true,
        onlyWhenNeeded: false,
        liveActivitiesEnabled: true,
      },
    });

    // 3b. Fail ONLY activityPushToken (laC) with 400 BadDeviceToken ->
    //     laC cleared, while dtC AND ptsC remain INTACT!
    mock.setTokenResponse(laC, { status: 400, reason: "BadDeviceToken" });
    clockMs += 5_000;
    const isoSess = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-iso-1",
      title: "令牌隔离测试",
      status: "running",
      nowIso: new Date(clockMs).toISOString(),
    });
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-iso-1",
      sessions: [isoSess as unknown as JsonObject],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();

    expect(store.getApnsLiveActivity(clientC.deviceId)?.activityPushToken).toBeUndefined();
    expect(store.listActiveApnsDeviceTokens(clientC.deviceId)[0]?.deviceToken).toBe(dtC);
    expect(store.getApnsDevicePushProfile(clientC.deviceId)?.pushToStartToken).toBe(ptsC);

    // 3c. Now clientC has no activityPushToken, so next active event triggers Push-to-Start to ptsC.
    //     Fail ONLY pushToStartToken (ptsC) with 400 DeviceTokenNotForTopic ->
    //     ptsC cleared, while dtC remains INTACT!
    mock.setTokenResponse(ptsC, { status: 400, reason: "DeviceTokenNotForTopic" });
    clockMs += 5_000;
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-iso-2",
      sessions: [
        {
          ...isoSess,
          title: "触发PushToStart失败",
          updatedAt: new Date(clockMs).toISOString(),
        } as unknown as JsonObject,
      ],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();

    expect(store.getApnsDevicePushProfile(clientC.deviceId)?.pushToStartToken).toBeUndefined();
    expect(store.listActiveApnsDeviceTokens(clientC.deviceId)[0]?.pushToStartToken).toBeUndefined();
    expect(store.listActiveApnsDeviceTokens(clientC.deviceId)[0]?.deviceToken).toBe(dtC);
  });

  it("supports Live-Activity-only registration and preference sync without deviceToken, and clears profiles on full unregister", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-only-reg-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T12:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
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
    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone LA-Only");

    // Empty registration (no deviceToken, no pushToStartToken, no preferences) -> 400 invalid_request
    const emptyRes = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ environment: "sandbox" }),
    });
    expect(emptyRes.status).toBe(400);

    // (i) Register with ONLY pushToStartToken + preferences (NO deviceToken!)
    const ptsToken = "51".repeat(32);
    const laToken = "52".repeat(32);
    const regRes = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        pushToStartToken: ptsToken,
        preferences: {
          notificationsEnabled: false,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: true,
        },
      }),
    });
    expect(regRes.status).toBe(200);
    const regBody = (await regRes.json()) as {
      registered: boolean;
      registration: { deviceToken?: string; pushToStartToken?: string };
    };
    expect(regBody.registered).toBe(true);
    expect(regBody.registration.deviceToken).toBeUndefined();
    expect(regBody.registration.pushToStartToken).toBe(ptsToken);
    expect(daemon.getStore().listActiveApnsDeviceTokens(client.deviceId)).toHaveLength(0);
    expect(daemon.getStore().getApnsDevicePushProfile(client.deviceId)?.pushToStartToken).toBe(
      ptsToken,
    );

    // Connect machine and start a Coding Session -> Push-to-Start MUST fire to ptsToken!
    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    const startIso = new Date(clockMs).toISOString();
    const mState = makeMachine(machine.deviceId, "Mac Studio", startIso);
    const proj = makeProject(machine.deviceId, "proj-la-only", "Koto", startIso);
    const sess1 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-la-only-1",
      title: "仅灵动岛模式任务",
      status: "running",
      nowIso: startIso,
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: mState as unknown as JsonObject,
      epochId: mState.epochId,
      machineSeq: 1,
      projects: [proj as unknown as JsonObject],
      sessions: [sess1 as unknown as JsonObject],
    });
    await daemon.getApnsService()?.flushPending();

    const startPush = requireDefined(
      mock.pushes.find((p) => p.deviceToken === ptsToken),
      "Push-to-Start for LA-only device",
    );
    expect(startPush.apnsPushType).toBe("liveactivity");
    expect(startPush.body.aps.event).toBe("start");
    expect(parseLiveActivityProps(startPush).activeCount).toBe(1);

    // Arm activityPushToken so active Live Activity exists
    const laRes = await fetch(`${listen.httpUrl}/api/v1/apns/live-activity`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ activityPushToken: laToken, activityId: "act-la-only-1" }),
    });
    expect(laRes.status).toBe(200);
    await daemon.getApnsService()?.flushPending();

    // (ii) Update preferences to liveActivitiesEnabled: false WITHOUT deviceToken ->
    //      ends active Live Activity (contentless, +15s) and prevents future Push-to-Start!
    clockMs += 10_000;
    const disableSec = Math.floor(clockMs / 1000);
    let cursor = mock.pushes.length;
    const disableRes = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        preferences: {
          notificationsEnabled: false,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: false,
        },
      }),
    });
    expect(disableRes.status).toBe(200);
    await daemon.getApnsService()?.flushPending();

    const endPush = requireDefined(
      mock.pushes.slice(cursor).find((p) => p.deviceToken === laToken),
      "contentless end after disabling liveActivitiesEnabled without deviceToken",
    );
    expect(endPush.body.aps.event).toBe("end");
    expect(endPush.body.aps["content-state"]).toBeUndefined();
    expect(endPush.body.aps["dismissal-date"]).toBe(disableSec + 15);

    // Starting another Coding Session must NOT trigger Push-to-Start while liveActivitiesEnabled=false
    clockMs += 70_000;
    cursor = mock.pushes.length;
    const sess2 = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-la-only-2",
      title: "关闭后不应触发",
      status: "running",
      nowIso: new Date(clockMs).toISOString(),
    });
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-la-only-2",
      sessions: [sess2 as unknown as JsonObject],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mock.pushes.slice(cursor)).toHaveLength(0);

    // (iii) Full device unregister (DELETE /api/v1/apns/devices without token path) clears profile & live activity rows
    const unregRes = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(unregRes.status).toBe(200);
    const unregBody = (await unregRes.json()) as { unregistered: boolean; removedCount: number };
    expect(unregBody.unregistered).toBe(true);
    expect(unregBody.removedCount).toBeGreaterThanOrEqual(1);
    expect(daemon.getStore().getApnsDevicePushProfile(client.deviceId)).toBeUndefined();
    expect(daemon.getStore().getApnsLiveActivity(client.deviceId)).toBeUndefined();
  });

  it("sends a contentless event: end (dismissal +15s) when the last completed session is marked Settled past the grace window", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "koto-la-settle-end-"));
    cleanups.push(async () => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    const mock = await startMockApnsServer(tempDir);
    cleanups.push(() => mock.close());

    let clockMs = Date.parse("2026-12-25T13:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: join(tempDir, "hub-data"),
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: false,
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
    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone Settled");

    const dt = "61".repeat(32);
    const la = "62".repeat(32);
    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deviceToken: dt,
        preferences: {
          notificationsEnabled: true,
          onlyWhenNeeded: false,
          liveActivitiesEnabled: true,
        },
      }),
    });
    await fetch(`${listen.httpUrl}/api/v1/apns/live-activity`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ activityPushToken: la, activityId: "act-settle-1" }),
    });
    await daemon.getApnsService()?.flushPending();

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    const t0Iso = new Date(clockMs).toISOString();
    const mState = makeMachine(machine.deviceId, "Mac Studio", t0Iso);
    const proj = makeProject(machine.deviceId, "proj-settle", "Koto", t0Iso);
    const sess = makeSession({
      machineId: machine.deviceId,
      projectId: proj.projectId,
      sessionId: "sess-last-done",
      title: "收尾验证会话",
      status: "running",
      nowIso: t0Iso,
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: mState as unknown as JsonObject,
      epochId: mState.epochId,
      machineSeq: 1,
      projects: [proj as unknown as JsonObject],
      sessions: [sess as unknown as JsonObject],
    });
    await daemon.getApnsService()?.flushPending();

    // Advance past 2-minute freshly-armed grace window and complete the session (so prevAggregate has completed terminal content)
    clockMs += 150_000;
    const compIso = new Date(clockMs).toISOString();
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-settle-comp",
      sessions: [{ ...sess, status: "idle", updatedAt: compIso } as unknown as JsonObject],
      events: [
        {
          type: "event",
          channel: sessionChannel("sess-last-done"),
          event: "session.assistant_message",
          seq: 1,
          epochId: mState.epochId,
          timestamp: compIso,
          payload: { sessionId: "sess-last-done", turnId: "t-done-1", text: "已完成" },
        },
        {
          type: "event",
          channel: sessionChannel("sess-last-done"),
          event: "session.turn.completed",
          seq: 2,
          epochId: mState.epochId,
          timestamp: compIso,
          payload: {
            sessionId: "sess-last-done",
            turnId: "t-done-1",
            status: "completed",
            stopReason: "end_turn",
            completedAt: compIso,
          },
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    // Now mark the last completed session as Settled -> MUST send contentless event: "end" (NO content-state, dismissal-date = now + 15s)
    clockMs += 10_000;
    const settleIso = new Date(clockMs).toISOString();
    const settleSec = Math.floor(clockMs / 1000);
    const cursor = mock.pushes.length;
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: mState.epochId,
      priority: "live",
      batchId: "b-settle-mark",
      sessions: [{ ...sess, status: "settled", updatedAt: settleIso } as unknown as JsonObject],
      events: [],
    });
    await daemon.getApnsService()?.flushPending();

    const endPush = requireDefined(
      mock.pushes.slice(cursor).find((p) => p.deviceToken === la),
      "contentless end after settling last completed session",
    );
    expect(endPush.apnsPushType).toBe("liveactivity");
    expect(endPush.apnsPriority).toBe("10");
    expect(endPush.body.aps).toEqual({
      timestamp: settleSec,
      event: "end",
      "dismissal-date": settleSec + 15,
    });
    expect(endPush.body.aps["content-state"]).toBeUndefined();
  });
});
