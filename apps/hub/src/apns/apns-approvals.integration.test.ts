import { execFileSync } from "node:child_process";
import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createSecureServer, type Http2SecureServer, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APNS_CATEGORY_DISPATCH_PROPOSAL,
  APNS_CATEGORY_RUNTIME_REQUEST,
  type ApprovalQuickDeclineResponse,
  type ApprovalSnapshotResponse,
  approvalSnapshotResponseSchema,
  type CodingSession,
  type DispatchProposal,
  type EventFrame,
  type JsonObject,
  type MachineState,
  mindApprovalListResultSchema,
  mindBindingPairResultSchema,
  mindSessionSendResultSchema,
  type Project,
  type RuntimeRequest,
} from "@koto/protocol";
import {
  createKotoError,
  KotoTransportError,
  type StreamMux,
  sessionChannel,
  type TransportConnection,
  WssOutboundAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { HubDaemon } from "../daemon.ts";
import { buildApnsCollapseId } from "./collapse-id.ts";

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
  setPushInterceptor(
    interceptor: ((push: CapturedApnsPush, proceed: () => void) => void) | null,
  ): void;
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
  let pushInterceptor: ((push: CapturedApnsPush, proceed: () => void) => void) | null = null;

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
      const authorization = String(headers.authorization ?? "");
      const captured: CapturedApnsPush = {
        deviceToken,
        authorization,
        apnsTopic: String(headers["apns-topic"] ?? ""),
        apnsPushType: String(headers["apns-push-type"] ?? ""),
        apnsPriority: String(headers["apns-priority"] ?? ""),
        apnsCollapseId: String(headers["apns-collapse-id"] ?? ""),
        body,
      };
      pushes.push(captured);

      const respondNow = (): void => {
        const override = tokenResponses.get(deviceToken);
        if (override !== undefined && override.status !== 200) {
          stream.respond({ ":status": override.status, "content-type": "application/json" });
          stream.end(JSON.stringify({ reason: override.reason ?? "Error" }));
          return;
        }
        stream.respond({ ":status": 200, "apns-id": `mock-id-${pushes.length}` });
        stream.end();
      };

      if (pushInterceptor !== null) {
        pushInterceptor(captured, respondNow);
      } else {
        respondNow();
      }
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
    setPushInterceptor: (interceptor) => {
      pushInterceptor = interceptor;
    },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function requireDefined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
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
    repoIdentity: "github.com/youranreus/koto",
    defaultBranch: "master",
    authorizationLevel: "approve-required",
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const session: CodingSession = {
    sessionId: "sess-1",
    machineId,
    projectId: project.projectId,
    harnessId: "acp",
    title: "Implement APNs Backend",
    status: "running",
    origin: "user",
    cwd: project.rootPath,
    branch: "master",
    runtimeMode: "approval-required",
    interactionMode: "default",
    capabilities: {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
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

describe("Hub APNs Push, Collapse-ID Withdrawal & 1-RTT Approval APIs (#55)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it("routes Mind requests to exact mobile snapshots while two devices compete", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-mind-apns-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const apns = await startMockApnsServer(dir);
    cleanups.push(() => apns.close());
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "production",
        privateKeyPem: apns.privateKeyPem,
        endpoint: apns.endpoint,
        ca: apns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));
    async function connect(name: string) {
      const device = await enrollDevice(listen.httpUrl, daemon, "client", name);
      const peer = await connectWsPeer({ wsUrl: listen.wsUrl, role: "client", ...device });
      cleanups.push(() => peer.adapter.close());
      return { ...device, mux: peer.mux };
    }
    const phone = await connect("iPhone");
    const mac = await connect("Mac");
    const headers = {
      Authorization: "Bearer " + phone.credential,
      "Content-Type": "application/json",
    };
    await fetch(listen.httpUrl + "/api/v1/apns/devices", {
      method: "POST",
      headers,
      body: JSON.stringify({ deviceToken: "aa".repeat(32), environment: "production" }),
    });
    const { code } = mindBindingPairResultSchema.parse(
      await phone.mux.request("mind.binding.pair", {}),
    );
    const pa = new WebSocket(new URL("/mind", listen.wsUrl));
    cleanups.push(() => pa.terminate());
    await once(pa, "open");
    const send = (o: object) => pa.send(JSON.stringify(o));
    send({ type: "pair", adapter: "demo", code, capabilities: ["approvals", "questions"] });
    const { bindingId, sessionId } = JSON.parse(String((await once(pa, "message"))[0]));
    const received: Record<string, unknown>[] = [];
    pa.on("message", (data) => received.push(JSON.parse(String(data))));
    const { turnId } = mindSessionSendResultSchema.parse(
      await phone.mux.request(
        "mind.session.send",
        { sessionId, text: "check" },
        { clientActionId: "send" },
      ),
    );
    if (!turnId) throw Error("missing turn");
    send({
      type: "approval",
      sessionId,
      turnId,
      eventId: "a",
      requestId: "one",
      title: "读取目录",
      target: "work",
      command: "ls private",
      impact: "read",
      choices: ["deny", "once"],
    });
    send({
      type: "question",
      sessionId,
      turnId,
      eventId: "q",
      requestId: "two",
      mode: "sync",
      group: { questions: [{ id: "id", question: "private question" }], dismissible: true },
    });
    await vi.waitFor(() => expect(apns.pushes).toHaveLength(2));
    expect(JSON.stringify(apns.pushes)).not.toContain("private");
    const { approvals, questions } = mindApprovalListResultSchema.parse(
      await mac.mux.request("mind.approval.list", {}),
    );
    const a = requireDefined(approvals[0], "approval");
    const q = requireDefined(questions[0], "question");
    const snapshot = async (kind: string, id: string) => {
      const response = await fetch(listen.httpUrl + "/api/v1/approvals/" + kind + "/" + id, {
        headers,
      });
      return approvalSnapshotResponseSchema.parse(await response.json());
    };
    const before = await snapshot("mind_approval", a.messageId);
    expect(before.mindMessage?.approval?.actionable).toBe(true);
    const respond = (client: typeof phone, decision: string) =>
      client.mux.request(
        "mind.approval.respond",
        { bindingId, sessionId, turnId, requestId: "one", decision },
        { clientActionId: decision },
      );
    const race = await Promise.allSettled([respond(phone, "once"), respond(mac, "deny")]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await vi.waitFor(() =>
      expect(received.filter((f) => f.type === "approvalDecision")).toHaveLength(1),
    );
    const decision = received.at(-1)?.decision;
    send({
      type: "approvalClosed",
      sessionId,
      turnId,
      eventId: "c",
      requestId: "one",
      decision,
      status: decision === "deny" ? "denied" : "approved",
    });
    send({ type: "result", sessionId, turnId, eventId: "r", status: "interrupted", text: "" });
    await vi.waitFor(() =>
      expect(apns.pushes.filter((p) => p.body.koto.action === "withdraw")).toHaveLength(2),
    );
    expect((await snapshot("mind_approval", a.messageId)).status).toBe(
      decision === "deny" ? "rejected" : "approved",
    );
    expect((await snapshot("mind_question", q.messageId)).status).toBe("cancelled");
    for (const id of [a.messageId, q.messageId])
      expect(
        apns.pushes.filter((p) => p.body.koto.approvalId === id).map((p) => p.body.koto.action),
      ).toEqual(["notify", "withdraw"]);
  });

  it("gracefully disables APNs when unconfigured without affecting Hub startup or zero-fingerprint /healthz", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-no-apns-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      apns: { enabled: false },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    expect(daemon.getApnsService()?.isEnabled()).toBe(false);

    const healthRes = await fetch(`${listen.httpUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.text()).toBe("ok");

    // Registering a device token still persists cleanly and reports apnsEnabled: false
    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone 17 Pro");
    const regRes = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deviceToken: "a1".repeat(32),
        environment: "sandbox",
      }),
    });
    expect(regRes.status).toBe(200);
    const regBody = (await regRes.json()) as { registered: boolean; apnsEnabled: boolean };
    expect(regBody.registered).toBe(true);
    expect(regBody.apnsEnabled).toBe(false);
  });

  it("enforces client Bearer auth, cleans up tokens on unregister/revocation and APNs 410/400 invalid token errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-tokens-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(dir);
    cleanups.push(() => mockApns.close());

    const nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const clientA = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone A");
    const clientB = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone B");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    // Unauthenticated & Machine credentials MUST be rejected on APNs & Approval HTTP endpoints
    expect((await fetch(`${listen.httpUrl}/api/v1/apns/devices`, { method: "POST" })).status).toBe(
      401,
    );
    expect(
      (
        await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${machine.credential}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ deviceToken: "aa".repeat(32) }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${listen.httpUrl}/api/v1/approvals/dispatch_proposal/dp_missing`, {
          headers: { Authorization: `Bearer ${machine.credential}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${listen.httpUrl}/api/v1/approvals/quick-decline`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${machine.credential}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            kind: "dispatch_proposal",
            approvalId: "dp_1",
            clientActionId: "act-1",
          }),
        })
      ).status,
    ).toBe(403);

    // Register 3 tokens: tokenA1 (will 410), tokenA2 (will 400 BadDeviceToken), tokenB1 (healthy)
    const tokenA1 = "11".repeat(32);
    const tokenA2 = "22".repeat(32);
    const tokenB1 = "33".repeat(32);

    // Register tokenA1 via HTTP, tokenA2 via WS RPC, tokenB1 via HTTP
    const regA1 = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientA.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: tokenA1.toUpperCase(), environment: "sandbox" }),
    });
    expect(regA1.status).toBe(200);

    const clientAWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: clientA.deviceId,
      credential: clientA.credential,
    });
    cleanups.push(() => clientAWs.adapter.close());
    const wsRegRes = (await clientAWs.mux.request("apns.device.register", {
      deviceToken: tokenA2,
      environment: "sandbox",
    })) as { registered: boolean; apnsEnabled: boolean };
    expect(wsRegRes.registered).toBe(true);
    expect(wsRegRes.apnsEnabled).toBe(true);

    const regB1 = await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientB.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: tokenB1, environment: "sandbox" }),
    });
    expect(regB1.status).toBe(200);

    // Client B cannot unregister Client A's token
    const crossDelete = await fetch(`${listen.httpUrl}/api/v1/apns/devices/${tokenA1}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${clientB.credential}` },
    });
    expect(crossDelete.status).toBe(200);
    expect(((await crossDelete.json()) as { removedCount: number }).removedCount).toBe(0);
    expect(daemon.getStore().listActiveApnsDeviceTokens()).toHaveLength(3);

    // Configure Mock APNs to reject tokenA1 with 410 Unregistered and tokenA2 with 400 BadDeviceToken
    mockApns.setTokenResponse(tokenA1, { status: 410, reason: "Unregistered" });
    mockApns.setTokenResponse(tokenA2, { status: 400, reason: "BadDeviceToken" });

    // Connect machine & create a Dispatch Proposal to trigger push delivery
    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());
    const fixtures = makeFixtures(machine.deviceId, new Date(nowMs).toISOString());
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject],
    });

    const outcome = await daemon.getDispatchEngine().requestCreateCodingSession({
      sourceMindSessionId: "mind-1",
      machineId: machine.deviceId,
      projectId: fixtures.project.projectId,
      harnessId: "acp",
      prompt: "Refactor APNs client",
    });
    expect(outcome.status).toBe("pending_approval");
    await daemon.getApnsService()?.flushPending();

    // All 3 tokens were attempted, and tokenA1 (410) + tokenA2 (400) were auto-cleaned from SQLite!
    expect(mockApns.pushes).toHaveLength(3);
    const remainingTokens = daemon.getStore().listActiveApnsDeviceTokens();
    expect(remainingTokens.map((t) => t.deviceToken)).toEqual([tokenB1]);

    // Revoking Client B's credential automatically deletes tokenB1 from SQLite
    expect(daemon.getStore().revokeDevice(clientB.deviceId, nowMs)).toBe(true);
    expect(daemon.getStore().listActiveApnsDeviceTokens()).toHaveLength(0);
  });

  it("pushes Dispatch Proposals and sends exact apns-collapse-id withdrawals on WS resolve, TTL expiry, and Panic Stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-dp-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(dir);
    cleanups.push(() => mockApns.close());

    let nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
      dispatchProposalTtlMs: 15 * 60 * 1000,
      dispatchProposalSweepIntervalMs: 60_000,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "production",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");
    const iosToken = "aa".repeat(32);

    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: iosToken, environment: "production" }),
    });

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    machineWs.mux.onRequest(async (req) => {
      if (req.method === "panic.trigger") {
        return {
          panic: { active: true, scope: "machine", machineId: machine.deviceId },
          interruptedSessionIds: [],
        };
      }
      return {};
    });

    const fixtures = makeFixtures(machine.deviceId, new Date(nowMs).toISOString());
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject],
    });

    const clientWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: client.deviceId,
      credential: client.credential,
    });
    cleanups.push(() => clientWs.adapter.close());

    // 1. Proposal 1 -> pushed on creation, withdrawn on WS reject
    const dp1 = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-1",
          machineId: machine.deviceId,
          projectId: fixtures.project.projectId,
          harnessId: "acp",
          prompt: "Proposal 1",
        })
      ).proposal,
      "dp1",
    );
    await daemon.getApnsService()?.flushPending();

    expect(mockApns.pushes).toHaveLength(1);
    const push1 = requireDefined(mockApns.pushes[0], "push1");
    assertValidEs256AuthHeader(push1.authorization, mockApns.publicKey);
    expect(push1.apnsPushType).toBe("alert");
    expect(push1.apnsPriority).toBe("10");
    expect(push1.apnsCollapseId).toBe(buildApnsCollapseId("dispatch_proposal", dp1.proposalId));
    expect(push1.body.aps.category).toBe(APNS_CATEGORY_DISPATCH_PROPOSAL);
    expect(push1.body.aps["interruption-level"]).toBe("time-sensitive");
    expect(push1.body.koto.action).toBe("notify");
    expect(push1.body.koto.approvalId).toBe(dp1.proposalId);

    // Reject via WS -> withdrawal push with identical apns-collapse-id
    await clientWs.mux.request(
      "dispatch.proposal.respond",
      { proposalId: dp1.proposalId, decision: "reject", reason: "Declined on Mac" },
      { clientActionId: "ws-reject-1" },
    );
    await daemon.getApnsService()?.flushPending();

    expect(mockApns.pushes).toHaveLength(2);
    const withdraw1 = requireDefined(mockApns.pushes[1], "withdraw1");
    expect(withdraw1.apnsPushType).toBe("background");
    expect(withdraw1.apnsPriority).toBe("5");
    expect(withdraw1.apnsCollapseId).toBe(push1.apnsCollapseId);
    expect(withdraw1.body.aps["content-available"]).toBe(1);
    expect(withdraw1.body.koto.action).toBe("withdraw");
    expect(withdraw1.body.koto.status).toBe("rejected");

    // 2. Proposal 2 -> pushed, then expires after 15m TTL -> withdrawn automatically
    const dp2 = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-1",
          machineId: machine.deviceId,
          projectId: fixtures.project.projectId,
          harnessId: "acp",
          prompt: "Proposal 2 TTL",
        })
      ).proposal,
      "dp2",
    );
    await daemon.getApnsService()?.flushPending();
    expect(mockApns.pushes).toHaveLength(3);

    nowMs += 15 * 60 * 1000 + 1_000;
    // Accessing GET /api/v1/approvals/dispatch_proposal/:id triggers expiration sweep & returns expired snapshot!
    const snapRes = await fetch(
      `${listen.httpUrl}/api/v1/approvals/dispatch_proposal/${encodeURIComponent(dp2.proposalId)}`,
      { headers: { Authorization: `Bearer ${client.credential}` } },
    );
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as ApprovalSnapshotResponse;
    expect(snap.status).toBe("expired");
    expect(snap.remainingTtlMs).toBe(0);
    await daemon.getApnsService()?.flushPending();

    expect(mockApns.pushes).toHaveLength(4);
    const withdraw2 = requireDefined(mockApns.pushes[3], "withdraw2");
    expect(withdraw2.apnsPushType).toBe("background");
    expect(withdraw2.apnsCollapseId).toBe(buildApnsCollapseId("dispatch_proposal", dp2.proposalId));
    expect(withdraw2.body.koto.action).toBe("withdraw");
    expect(withdraw2.body.koto.status).toBe("expired");

    // 3. Proposal 3 -> pushed, then cancelled by Panic Stop -> withdrawn automatically
    const dp3 = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-1",
          machineId: machine.deviceId,
          projectId: fixtures.project.projectId,
          harnessId: "acp",
          prompt: "Proposal 3 Panic",
        })
      ).proposal,
      "dp3",
    );
    await daemon.getApnsService()?.flushPending();
    expect(mockApns.pushes).toHaveLength(5);

    await clientWs.mux.request(
      "panic.trigger",
      { scope: "global", reason: "Emergency test stop" },
      { clientActionId: "panic-act-1" },
    );
    await daemon.getApnsService()?.flushPending();

    expect(mockApns.pushes).toHaveLength(6);
    const withdraw3 = requireDefined(mockApns.pushes[5], "withdraw3");
    expect(withdraw3.apnsPushType).toBe("background");
    expect(withdraw3.apnsCollapseId).toBe(buildApnsCollapseId("dispatch_proposal", dp3.proposalId));
    expect(withdraw3.body.koto.action).toBe("withdraw");
    expect(withdraw3.body.koto.status).toBe("cancelled");
  });

  it("pushes ONLY live Runtime Requests (never backfill or normal stream events) and supports 1-RTT snapshot, quick-decline, and concurrent CAS races", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-rr-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(dir);
    cleanups.push(() => mockApns.close());

    const nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const clientMac = await enrollDevice(listen.httpUrl, daemon, "client", "MacBook Pro");
    const clientIos = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone 17");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    const iosToken = "cc".repeat(32);
    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: iosToken, environment: "sandbox" }),
    });

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    // Simulated Machine atomic CAS state for runtime_requests
    const machineRuntimeRequests = new Map<string, RuntimeRequest>();
    machineWs.mux.onRequest(async (req) => {
      if (req.method === "session.create") {
        return {
          session: {
            ...fixtures.session,
            sessionId: "sess-created-by-dp",
            origin: "mind",
          } as unknown as JsonObject,
          epochId: fixtures.machine.epochId,
          machineSeq: 5,
          sessionSeq: 1,
        };
      }
      if (req.method === "session.runtime_request.respond") {
        const params = req.params as {
          sessionId: string;
          requestId: string;
          decision: "accept" | "decline";
        };
        const current = machineRuntimeRequests.get(params.requestId);
        if (current === undefined) {
          throw new KotoTransportError(
            createKotoError("not_found", `Runtime Request ${params.requestId} not found`, false),
          );
        }
        if (current.status !== "pending") {
          throw new KotoTransportError(
            createKotoError("already_resolved", "Runtime Request was already resolved", false, {
              requestId: current.requestId,
              sessionId: current.sessionId,
              status: current.status,
              ...(current.decision !== undefined ? { decision: current.decision } : {}),
              ...(current.resolvedAt !== undefined ? { resolvedAt: current.resolvedAt } : {}),
              ...(current.resolvedByClientActionId !== undefined
                ? { resolvedByClientActionId: current.resolvedByClientActionId }
                : {}),
            }),
          );
        }
        const resolved: RuntimeRequest = {
          ...current,
          status: "resolved",
          decision: params.decision,
          ...(req.clientActionId !== undefined
            ? { resolvedByClientActionId: req.clientActionId }
            : {}),
          resolvedAt: nowIso,
        };
        machineRuntimeRequests.set(params.requestId, resolved);
        return {
          sessionId: params.sessionId,
          request: resolved as unknown as JsonObject,
          epochId: "machine-epoch-1",
          sessionSeq: 10,
        };
      }
      return {};
    });

    const fixtures = makeFixtures(machine.deviceId, nowIso);
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject],
    });

    // 1. Normal stream events & backfill Runtime Request MUST NOT trigger APNs pushes
    const backfillReq: RuntimeRequest = {
      requestId: "rr_backfill_1",
      sessionId: fixtures.session.sessionId,
      turnId: "turn-0",
      kind: "permission",
      status: "pending",
      title: "Historical backfill permission",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" }],
      createdAt: nowIso,
    };
    const noiseEvents: EventFrame[] = [
      {
        type: "event",
        channel: sessionChannel(fixtures.session.sessionId),
        epochId: "machine-epoch-1",
        seq: 2,
        event: "session.assistant.message",
        payload: { sessionId: fixtures.session.sessionId, turnId: "turn-0", text: "Hello noise" },
        timestamp: nowIso,
      },
      {
        type: "event",
        channel: sessionChannel(fixtures.session.sessionId),
        epochId: "machine-epoch-1",
        seq: 3,
        event: "session.tool_call",
        payload: {
          sessionId: fixtures.session.sessionId,
          turnId: "turn-0",
          toolCall: { toolCallId: "tc-1", title: "ls", status: "completed" },
        },
        timestamp: nowIso,
      },
    ];
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "machine-epoch-1",
      priority: "live",
      batchId: "batch-noise-1",
      events: noiseEvents as unknown as JsonObject[],
    });
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "machine-epoch-1",
      priority: "backfill",
      batchId: "batch-backfill-1",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: "machine-epoch-1",
          seq: 4,
          event: "session.runtime_request.created",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-0",
            request: backfillReq as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mockApns.pushes).toHaveLength(0);

    // 2. Live Runtime Request -> triggers APNs alert push & is readable in 1-RTT via GET /api/v1/approvals/runtime_request/:id
    const liveReq1: RuntimeRequest = {
      requestId: "rr_live_1",
      sessionId: fixtures.session.sessionId,
      turnId: "turn-1",
      kind: "permission",
      status: "pending",
      title: "Run rm -rf ./build",
      message: "Harness wants to execute shell command",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" },
        { optionId: "deny", name: "Decline", kind: "reject_once", decision: "decline" },
      ],
      createdAt: nowIso,
    };
    machineRuntimeRequests.set(liveReq1.requestId, liveReq1);

    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "machine-epoch-1",
      priority: "live",
      batchId: "batch-live-rr-1",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: "machine-epoch-1",
          seq: 5,
          event: "session.runtime_request.created",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-1",
            request: liveReq1 as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    expect(mockApns.pushes).toHaveLength(1);
    const rrPush = requireDefined(mockApns.pushes[0], "rrPush");
    expect(rrPush.apnsPushType).toBe("alert");
    expect(rrPush.apnsCollapseId).toBe(buildApnsCollapseId("runtime_request", liveReq1.requestId));
    expect(rrPush.body.aps.category).toBe(APNS_CATEGORY_RUNTIME_REQUEST);
    expect(rrPush.body.koto.action).toBe("notify");
    expect(rrPush.body.koto.sessionId).toBe(fixtures.session.sessionId);

    // 1-RTT GET /api/v1/approvals/runtime_request/:id snapshot
    const rrSnapRes = await fetch(
      `${listen.httpUrl}/api/v1/approvals/runtime_request/${liveReq1.requestId}`,
      { headers: { Authorization: `Bearer ${clientIos.credential}` } },
    );
    expect(rrSnapRes.status).toBe(200);
    const rrSnap = (await rrSnapRes.json()) as ApprovalSnapshotResponse;
    expect(rrSnap.kind).toBe("runtime_request");
    expect(rrSnap.status).toBe("pending");
    expect(rrSnap.machineOnline).toBe(true);
    expect(rrSnap.machineName).toBe("Mac Studio M4");
    expect(rrSnap.projectName).toBe("Koto");
    expect(rrSnap.sessionTitle).toBe("Implement APNs Backend");
    expect(rrSnap.runtimeRequest?.title).toBe("Run rm -rf ./build");

    // Invariant 9: quick-decline strictly forbids approve attempts (403)
    const forbidApproveRes = await fetch(`${listen.httpUrl}/api/v1/approvals/quick-decline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        kind: "runtime_request",
        approvalId: liveReq1.requestId,
        clientActionId: "act-forbid-approve",
        decision: "approve",
      }),
    });
    expect(forbidApproveRes.status).toBe(403);

    // Concurrent race: macOS WS approves Runtime Request while iOS HTTP quick-declines it simultaneously!
    const macWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: clientMac.deviceId,
      credential: clientMac.credential,
    });
    cleanups.push(() => macWs.adapter.close());

    const [wsRace, httpRace] = await Promise.allSettled([
      macWs.mux.request(
        "session.runtime_request.respond",
        {
          machineId: machine.deviceId,
          sessionId: fixtures.session.sessionId,
          requestId: liveReq1.requestId,
          decision: "accept",
        },
        { clientActionId: "mac-accept-rr1" },
      ),
      fetch(`${listen.httpUrl}/api/v1/approvals/quick-decline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${clientIos.credential}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          kind: "runtime_request",
          approvalId: liveReq1.requestId,
          clientActionId: "ios-decline-rr1",
        }),
      }).then(async (r) => ({
        status: r.status,
        body: (await r.json()) as ApprovalQuickDeclineResponse,
      })),
    ]);

    expect(httpRace.status).toBe("fulfilled");
    if (httpRace.status !== "fulfilled") {
      throw new Error("Expected HTTP quick-decline promise to fulfill");
    }
    expect(httpRace.value.status).toBe(200);

    if (wsRace.status === "fulfilled") {
      // WS won -> HTTP MUST gracefully return already_resolved (200, never 5xx)
      expect(httpRace.value.body.outcome).toBe("already_resolved");
      expect(httpRace.value.body.code).toBe("already_resolved");
      expect(httpRace.value.body.status).toBe("resolved");
    } else {
      // HTTP won -> WS MUST reject with already_resolved
      expect(wsRace.reason).toBeInstanceOf(KotoTransportError);
      expect((wsRace.reason as KotoTransportError).kotoError.code).toBe("already_resolved");
      expect(httpRace.value.body.outcome).toBe("declined");
      expect(httpRace.value.body.status).toBe("resolved");
    }

    await daemon.getApnsService()?.flushPending();
    const rrWithdrawals = mockApns.pushes.filter(
      (p) =>
        p.apnsCollapseId === buildApnsCollapseId("runtime_request", liveReq1.requestId) &&
        p.body.koto.action === "withdraw",
    );
    expect(rrWithdrawals.length).toBeGreaterThanOrEqual(1);
    expect(requireDefined(rrWithdrawals[0], "rrWithdrawals[0]").apnsPushType).toBe("background");

    // 3. Concurrent WS approve vs HTTP quick-decline race on a Dispatch Proposal + idempotency
    const dpRace: DispatchProposal = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-1",
          machineId: machine.deviceId,
          projectId: fixtures.project.projectId,
          harnessId: "acp",
          prompt: "Race test proposal",
        })
      ).proposal,
      "dpRace",
    );
    await daemon.getApnsService()?.flushPending();

    // 1-RTT snapshot check before race
    const dpSnapRes = await fetch(
      `${listen.httpUrl}/api/v1/approvals/dispatch_proposal/${dpRace.proposalId}`,
      { headers: { Authorization: `Bearer ${clientIos.credential}` } },
    );
    expect(dpSnapRes.status).toBe(200);
    const dpSnap = (await dpSnapRes.json()) as ApprovalSnapshotResponse;
    expect(dpSnap.kind).toBe("dispatch_proposal");
    expect(dpSnap.status).toBe("pending");
    expect(dpSnap.machineOnline).toBe(true);
    expect(dpSnap.remainingTtlMs).toBeGreaterThan(0);

    const [dpWsRace, dpHttpRace] = await Promise.allSettled([
      macWs.mux.request(
        "dispatch.proposal.respond",
        { proposalId: dpRace.proposalId, decision: "approve" },
        { clientActionId: "mac-approve-dp-race" },
      ),
      fetch(`${listen.httpUrl}/api/v1/approvals/quick-decline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${clientIos.credential}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          kind: "dispatch_proposal",
          approvalId: dpRace.proposalId,
          clientActionId: "ios-decline-dp-race",
        }),
      }).then(async (r) => ({
        status: r.status,
        body: (await r.json()) as ApprovalQuickDeclineResponse,
      })),
    ]);

    expect(dpHttpRace.status).toBe("fulfilled");
    if (dpHttpRace.status !== "fulfilled") {
      throw new Error("Expected HTTP dispatch quick-decline to fulfill");
    }
    expect(dpHttpRace.value.status).toBe(200);
    if (dpWsRace.status === "fulfilled") {
      expect(dpHttpRace.value.body.outcome).toBe("already_resolved");
      expect(dpHttpRace.value.body.code).toBe("already_resolved");
      expect(dpHttpRace.value.body.status).toBe("approved");
    } else {
      expect((dpWsRace.reason as KotoTransportError).kotoError.code).toBe("already_resolved");
      expect(dpHttpRace.value.body.outcome).toBe("declined");
      expect(dpHttpRace.value.body.status).toBe("rejected");
    }

    // Retrying with the SAME clientActionId is idempotent
    const retryRes = await fetch(`${listen.httpUrl}/api/v1/approvals/quick-decline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        kind: "dispatch_proposal",
        approvalId: dpRace.proposalId,
        clientActionId: "ios-decline-dp-race",
      }),
    });
    expect(retryRes.status).toBe(200);
    expect((await retryRes.json()) as ApprovalQuickDeclineResponse).toEqual(dpHttpRace.value.body);

    // 4. Offline Machine behavior for Runtime Request: snapshot reports machineOnline=false, quick-decline returns 503 machine_disconnected
    const liveReq2: RuntimeRequest = {
      requestId: "rr_live_offline",
      sessionId: fixtures.session.sessionId,
      turnId: "turn-2",
      kind: "permission",
      status: "pending",
      title: "Run deploy script",
      options: [{ optionId: "deny", name: "Decline", kind: "reject_once", decision: "decline" }],
      createdAt: nowIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "machine-epoch-1",
      priority: "live",
      batchId: "batch-live-rr-2",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: "machine-epoch-1",
          seq: 6,
          event: "session.runtime_request.created",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-2",
            request: liveReq2 as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await machineWs.adapter.close();
    // Wait briefly for server onClose to mark machine offline
    await new Promise((r) => setTimeout(r, 50));

    const offlineSnapRes = await fetch(
      `${listen.httpUrl}/api/v1/approvals/runtime_request/${liveReq2.requestId}`,
      { headers: { Authorization: `Bearer ${clientIos.credential}` } },
    );
    expect(offlineSnapRes.status).toBe(200);
    const offlineSnap = (await offlineSnapRes.json()) as ApprovalSnapshotResponse;
    expect(offlineSnap.machineOnline).toBe(false);

    const offlineDeclineRes = await fetch(`${listen.httpUrl}/api/v1/approvals/quick-decline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        kind: "runtime_request",
        approvalId: liveReq2.requestId,
        clientActionId: "ios-decline-offline-1",
      }),
    });
    expect(offlineDeclineRes.status).toBe(503);
    const offlineErr = (await offlineDeclineRes.json()) as { error: { code: string } };
    expect(offlineErr.error.code).toBe("machine_disconnected");
  });

  it("triggers forced apns-collapse-id withdrawal on late already_resolved quick-decline and on live machine runtime_request.resolved sync", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-late-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(dir);
    cleanups.push(() => mockApns.close());

    const nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const clientMac = await enrollDevice(listen.httpUrl, daemon, "client", "Mac");
    const clientIos = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: "dd".repeat(32), environment: "sandbox" }),
    });

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    const fixtures = makeFixtures(machine.deviceId, nowIso);
    machineWs.mux.onRequest(async (req) => {
      if (req.method === "session.create") {
        return {
          session: {
            ...fixtures.session,
            sessionId: "sess-dp-late",
            origin: "mind",
          } as unknown as JsonObject,
          epochId: fixtures.machine.epochId,
          machineSeq: 2,
          sessionSeq: 1,
        };
      }
      return {};
    });

    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject],
    });

    const macWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: clientMac.deviceId,
      credential: clientMac.credential,
    });
    cleanups.push(() => macWs.adapter.close());

    // 1. Dispatch Proposal approved on Mac FIRST, then iOS sends late quick-decline -> 200 already_resolved + forced withdrawal
    const dp = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-1",
          machineId: machine.deviceId,
          projectId: fixtures.project.projectId,
          harnessId: "acp",
          prompt: "Approve on Mac first",
        })
      ).proposal,
      "dp",
    );
    await daemon.getApnsService()?.flushPending();

    await macWs.mux.request(
      "dispatch.proposal.respond",
      { proposalId: dp.proposalId, decision: "approve" },
      { clientActionId: "mac-approve-first" },
    );
    await daemon.getApnsService()?.flushPending();
    const pushesBeforeLateDecline = mockApns.pushes.length;

    const lateRes = await fetch(`${listen.httpUrl}/api/v1/approvals/quick-decline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        kind: "dispatch_proposal",
        approvalId: dp.proposalId,
        clientActionId: "ios-late-decline-1",
      }),
    });
    expect(lateRes.status).toBe(200);
    const lateBody = (await lateRes.json()) as ApprovalQuickDeclineResponse;
    expect(lateBody.outcome).toBe("already_resolved");
    expect(lateBody.code).toBe("already_resolved");
    expect(lateBody.status).toBe("approved");
    await daemon.getApnsService()?.flushPending();
    expect(mockApns.pushes.length).toBe(pushesBeforeLateDecline + 1);
    const lastLatePush = requireDefined(
      mockApns.pushes[mockApns.pushes.length - 1],
      "lastLatePush",
    );
    expect(lastLatePush.body.koto.action).toBe("withdraw");
    expect(lastLatePush.apnsCollapseId).toBe(
      buildApnsCollapseId("dispatch_proposal", dp.proposalId),
    );

    // 2. Runtime Request created live & then resolved locally on Machine (synced via hub.machine.sync.push) -> triggers withdrawal
    const rrLocal: RuntimeRequest = {
      requestId: "rr_local_resolve",
      sessionId: fixtures.session.sessionId,
      turnId: "turn-local",
      kind: "permission",
      status: "pending",
      title: "Edit package.json",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" }],
      createdAt: nowIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "machine-epoch-1",
      priority: "live",
      batchId: "batch-rr-local-1",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: "machine-epoch-1",
          seq: 11,
          event: "session.runtime_request.created",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-local",
            request: rrLocal as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const rrResolved: RuntimeRequest = {
      ...rrLocal,
      status: "resolved",
      decision: "accept",
      resolvedAt: nowIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "machine-epoch-1",
      priority: "live",
      batchId: "batch-rr-local-2",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: "machine-epoch-1",
          seq: 12,
          event: "session.runtime_request.resolved",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-local",
            request: rrResolved as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const rrPushes = mockApns.pushes.filter(
      (p) => p.apnsCollapseId === buildApnsCollapseId("runtime_request", rrLocal.requestId),
    );
    expect(rrPushes).toHaveLength(2);
    expect(requireDefined(rrPushes[0], "rrPushes[0]").body.koto.action).toBe("notify");
    expect(requireDefined(rrPushes[1], "rrPushes[1]").body.koto.action).toBe("withdraw");
    expect(requireDefined(rrPushes[1], "rrPushes[1]").body.koto.status).toBe("resolved");
  });

  it("enforces 24h clientActionId idempotency on apns.device.register and apns.device.unregister WS RPCs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-idemp-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    let nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const client = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone 16 Pro");
    const ws = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: client.deviceId,
      credential: client.credential,
    });
    cleanups.push(() => ws.adapter.close());

    const token = "aa".repeat(32);

    // 1. Register with clientActionId -> retrying after clock advance replays identical recorded result
    const reg1 = (await ws.mux.request(
      "apns.device.register",
      { deviceToken: token, environment: "sandbox", appVersion: "1.0.0" },
      { clientActionId: "act-apns-reg-1" },
    )) as { registered: boolean; registration: { updatedAt: string; deviceToken: string } };
    expect(reg1.registered).toBe(true);
    expect(reg1.registration.deviceToken).toBe(token);

    nowMs += 60_000;
    const regReplay = (await ws.mux.request(
      "apns.device.register",
      { deviceToken: token, environment: "sandbox", appVersion: "1.0.0" },
      { clientActionId: "act-apns-reg-1" },
    )) as { registered: boolean; registration: { updatedAt: string; deviceToken: string } };
    expect(regReplay).toEqual(reg1);

    // 2. Unregister with clientActionId -> retrying replays { unregistered: true, removedCount: 1 }
    const unreg1 = (await ws.mux.request(
      "apns.device.unregister",
      { deviceToken: token },
      { clientActionId: "act-apns-unreg-1" },
    )) as { unregistered: boolean; removedCount: number };
    expect(unreg1).toEqual({ unregistered: true, removedCount: 1 });

    nowMs += 60_000;
    const unregReplay = (await ws.mux.request(
      "apns.device.unregister",
      { deviceToken: token },
      { clientActionId: "act-apns-unreg-1" },
    )) as { unregistered: boolean; removedCount: number };
    expect(unregReplay).toEqual({ unregistered: true, removedCount: 1 });

    // 3. New clientActionId on already-deleted token returns { unregistered: false, removedCount: 0 }
    const unregFresh = (await ws.mux.request(
      "apns.device.unregister",
      { deviceToken: token },
      { clientActionId: "act-apns-unreg-2" },
    )) as { unregistered: boolean; removedCount: number };
    expect(unregFresh).toEqual({ unregistered: false, removedCount: 0 });

    // 4. Reusing same clientActionId on a different method returns conflict
    await expect(
      ws.mux.request(
        "apns.device.register",
        { deviceToken: token, environment: "sandbox" },
        { clientActionId: "act-apns-unreg-1" },
      ),
    ).rejects.toThrow(/already used/i);
  });

  it("withdraws previously pushed live Runtime Requests resolved in a backfill batch without pushing unpushed backfill events", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-backfill-resolve-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(dir);
    cleanups.push(() => mockApns.close());

    const nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const clientIos = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: "ee".repeat(32), environment: "sandbox" }),
    });

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    const fixtures = makeFixtures(machine.deviceId, nowIso);
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject],
    });

    // 1. Live creation -> pushed as APNs alert
    const rrLive: RuntimeRequest = {
      requestId: "rr_live_then_offline_resolved",
      sessionId: fixtures.session.sessionId,
      turnId: "turn-bf-1",
      kind: "permission",
      status: "pending",
      title: "Run deploy script",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" }],
      createdAt: nowIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: fixtures.machine.epochId,
      priority: "live",
      batchId: "batch-live-rr-1",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: fixtures.machine.epochId,
          seq: 10,
          event: "session.runtime_request.created",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-bf-1",
            request: rrLive as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mockApns.pushes).toHaveLength(1);
    expect(requireDefined(mockApns.pushes[0], "live push").apnsPushType).toBe("alert");

    // 2. Machine reconnects and sends a BACKFILL batch containing:
    //    - an unpushed historical creation + resolution (must trigger ZERO APNs pushes)
    //    - the offline resolution of rrLive (MUST trigger APNs background withdrawal!)
    const rrHistorical: RuntimeRequest = {
      requestId: "rr_historical_never_pushed",
      sessionId: fixtures.session.sessionId,
      turnId: "turn-bf-0",
      kind: "permission",
      status: "pending",
      title: "Old historical permission",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" }],
      createdAt: nowIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: fixtures.machine.epochId,
      priority: "backfill",
      batchId: "batch-backfill-rr-2",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: fixtures.machine.epochId,
          seq: 11,
          event: "session.runtime_request.created",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-bf-0",
            request: rrHistorical as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: fixtures.machine.epochId,
          seq: 12,
          event: "session.runtime_request.resolved",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-bf-0",
            request: {
              ...rrHistorical,
              status: "resolved",
              decision: "accept",
              resolvedAt: nowIso,
            } as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: fixtures.machine.epochId,
          seq: 13,
          event: "session.runtime_request.resolved",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-bf-1",
            request: {
              ...rrLive,
              status: "resolved",
              decision: "accept",
              resolvedAt: nowIso,
            } as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    // Unpushed historical request produced ZERO APNs pushes
    const histCollapseId = buildApnsCollapseId("runtime_request", rrHistorical.requestId);
    expect(mockApns.pushes.filter((p) => p.apnsCollapseId === histCollapseId)).toHaveLength(0);

    // Previously pushed live request WAS withdrawn via background push with identical apns-collapse-id
    const liveCollapseId = buildApnsCollapseId("runtime_request", rrLive.requestId);
    const livePushes = mockApns.pushes.filter((p) => p.apnsCollapseId === liveCollapseId);
    expect(livePushes).toHaveLength(2);
    expect(requireDefined(livePushes[0], "livePushes[0]").apnsPushType).toBe("alert");
    expect(requireDefined(livePushes[0], "livePushes[0]").body.koto.action).toBe("notify");
    expect(requireDefined(livePushes[1], "livePushes[1]").apnsPushType).toBe("background");
    expect(requireDefined(livePushes[1], "livePushes[1]").body.koto.action).toBe("withdraw");
    expect(requireDefined(livePushes[1], "livePushes[1]").body.koto.status).toBe("resolved");
  });

  it("serializes notify and withdrawApproval per collapseId so background withdrawal never overtakes an in-flight alert push", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-serialize-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(dir);
    cleanups.push(() => mockApns.close());

    const timeline: string[] = [];
    mockApns.setPushInterceptor((push, proceed) => {
      if (push.apnsPushType === "alert") {
        timeline.push("alert:start");
        setTimeout(() => {
          timeline.push("alert:end");
          proceed();
        }, 120);
      } else {
        timeline.push("withdraw:start");
        timeline.push("withdraw:end");
        proceed();
      }
    });

    const nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const clientMac = await enrollDevice(listen.httpUrl, daemon, "client", "Mac");
    const clientIos = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: "ff".repeat(32), environment: "sandbox" }),
    });

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    const fixtures = makeFixtures(machine.deviceId, nowIso);
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject],
    });

    const macWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "client",
      deviceId: clientMac.deviceId,
      credential: clientMac.credential,
    });
    cleanups.push(() => macWs.adapter.close());

    // Create proposal -> fires delayed alert push; DO NOT flush before rejecting!
    const dp = requireDefined(
      (
        await daemon.getDispatchEngine().requestCreateCodingSession({
          sourceMindSessionId: "mind-serial-1",
          machineId: machine.deviceId,
          projectId: fixtures.project.projectId,
          harnessId: "acp",
          prompt: "Serialize alert before withdraw",
        })
      ).proposal,
      "dp",
    );

    // Immediately reject on Mac while the alert HTTP/2 POST is still in-flight!
    await macWs.mux.request(
      "dispatch.proposal.respond",
      { proposalId: dp.proposalId, decision: "reject", reason: "No longer needed" },
      { clientActionId: "mac-reject-immediately" },
    );

    await daemon.getApnsService()?.flushPending();

    expect(timeline).toEqual(["alert:start", "alert:end", "withdraw:start", "withdraw:end"]);
    expect(mockApns.pushes).toHaveLength(2);
    expect(requireDefined(mockApns.pushes[0], "push[0]").apnsPushType).toBe("alert");
    expect(requireDefined(mockApns.pushes[1], "push[1]").apnsPushType).toBe("background");
    expect(requireDefined(mockApns.pushes[0], "push[0]").apnsCollapseId).toBe(
      requireDefined(mockApns.pushes[1], "push[1]").apnsCollapseId,
    );
  });

  it("withdraws already-pushed pending Runtime Requests on session.deleted and sync.hello session removal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hub-apns-session-del-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const mockApns = await startMockApnsServer(dir);
    cleanups.push(() => mockApns.close());

    const nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const nowIso = new Date(nowMs).toISOString();
    const daemon = new HubDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      now: () => nowMs,
      apns: {
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        bundleId: "dev.koto.ios",
        environment: "sandbox",
        privateKeyPem: mockApns.privateKeyPem,
        endpoint: mockApns.endpoint,
        ca: mockApns.ca,
      },
    });
    const listen = await daemon.start();
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const clientIos = await enrollDevice(listen.httpUrl, daemon, "client", "iPhone");
    const machine = await enrollDevice(listen.httpUrl, daemon, "machine", "Mac Studio");

    await fetch(`${listen.httpUrl}/api/v1/apns/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientIos.credential}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deviceToken: "11".repeat(32), environment: "sandbox" }),
    });

    const machineWs = await connectWsPeer({
      wsUrl: listen.wsUrl,
      role: "machine",
      deviceId: machine.deviceId,
      credential: machine.credential,
    });
    cleanups.push(() => machineWs.adapter.close());

    const fixtures = makeFixtures(machine.deviceId, nowIso);
    const session2: CodingSession = {
      ...fixtures.session,
      sessionId: "sess-2",
      title: "Second Session",
    };
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 1,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [fixtures.session as unknown as JsonObject, session2 as unknown as JsonObject],
    });

    // Push live pending Runtime Requests for both sessions
    const rr1: RuntimeRequest = {
      requestId: "rr_pending_on_deleted_sess1",
      sessionId: fixtures.session.sessionId,
      turnId: "turn-del-1",
      kind: "permission",
      status: "pending",
      title: "Delete temp files",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" }],
      createdAt: nowIso,
    };
    const rr2: RuntimeRequest = {
      requestId: "rr_pending_on_hello_removed_sess2",
      sessionId: session2.sessionId,
      turnId: "turn-del-2",
      kind: "permission",
      status: "pending",
      title: "Run migration",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" }],
      createdAt: nowIso,
    };
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: fixtures.machine.epochId,
      priority: "live",
      batchId: "batch-rr-del-create",
      events: [
        {
          type: "event",
          channel: sessionChannel(fixtures.session.sessionId),
          epochId: fixtures.machine.epochId,
          seq: 1,
          event: "session.runtime_request.created",
          payload: {
            sessionId: fixtures.session.sessionId,
            turnId: "turn-del-1",
            request: rr1 as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
        {
          type: "event",
          channel: sessionChannel(session2.sessionId),
          epochId: fixtures.machine.epochId,
          seq: 1,
          event: "session.runtime_request.created",
          payload: {
            sessionId: session2.sessionId,
            turnId: "turn-del-2",
            request: rr2 as unknown as JsonObject,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();
    expect(mockApns.pushes).toHaveLength(2);

    // 1. session.deleted for sess-1 -> withdraws rr1 with status "cancelled"
    await machineWs.mux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: fixtures.machine.epochId,
      priority: "live",
      batchId: "batch-sess1-deleted",
      events: [
        {
          type: "event",
          channel: "events",
          epochId: fixtures.machine.epochId,
          seq: 2,
          event: "session.deleted",
          payload: {
            sessionId: fixtures.session.sessionId,
            projectId: fixtures.project.projectId,
            machineId: machine.deviceId,
          },
          timestamp: nowIso,
        },
      ],
    });
    await daemon.getApnsService()?.flushPending();

    const rr1CollapseId = buildApnsCollapseId("runtime_request", rr1.requestId);
    const rr1Pushes = mockApns.pushes.filter((p) => p.apnsCollapseId === rr1CollapseId);
    expect(rr1Pushes).toHaveLength(2);
    expect(requireDefined(rr1Pushes[0], "rr1Pushes[0]").body.koto.action).toBe("notify");
    expect(requireDefined(rr1Pushes[1], "rr1Pushes[1]").apnsPushType).toBe("background");
    expect(requireDefined(rr1Pushes[1], "rr1Pushes[1]").body.koto.action).toBe("withdraw");
    expect(requireDefined(rr1Pushes[1], "rr1Pushes[1]").body.koto.status).toBe("cancelled");

    // 2. hub.machine.sync.hello omitting sess-2 -> withdraws rr2 with status "cancelled"
    await machineWs.mux.request("hub.machine.sync.hello", {
      machine: fixtures.machine as unknown as JsonObject,
      epochId: fixtures.machine.epochId,
      machineSeq: 3,
      projects: [fixtures.project as unknown as JsonObject],
      sessions: [],
    });
    await daemon.getApnsService()?.flushPending();

    const rr2CollapseId = buildApnsCollapseId("runtime_request", rr2.requestId);
    const rr2Pushes = mockApns.pushes.filter((p) => p.apnsCollapseId === rr2CollapseId);
    expect(rr2Pushes).toHaveLength(2);
    expect(requireDefined(rr2Pushes[0], "rr2Pushes[0]").body.koto.action).toBe("notify");
    expect(requireDefined(rr2Pushes[1], "rr2Pushes[1]").apnsPushType).toBe("background");
    expect(requireDefined(rr2Pushes[1], "rr2Pushes[1]").body.koto.action).toBe("withdraw");
    expect(requireDefined(rr2Pushes[1], "rr2Pushes[1]").body.koto.status).toBe("cancelled");
  });
});
