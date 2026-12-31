import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type EventFrame,
  hubDirectorySnapshotSchema,
  hubEnrollIssueMachineResultSchema,
  hubEnrollResponseSchema,
  hubResyncRequiredPayloadSchema,
  hubStatusResultSchema,
  hubSubscribeAckResultSchema,
  parseKotoUri,
  type ResFrame,
} from "@koto/protocol";
import {
  EVENTS_CHANNEL,
  KotoTransportError,
  type StreamMux,
  WssOutboundAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { HubDaemon, type HubDaemonOptions } from "./daemon.ts";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startHub(
  options?: Partial<HubDaemonOptions> & { readonly omitDefaultPublicUrl?: boolean },
): Promise<{
  daemon: HubDaemon;
  baseUrl: string;
  wsUrl: string;
  dbPath: string;
}> {
  const { omitDefaultPublicUrl, ...daemonOptions } = options ?? {};
  const dir = makeTempDir("koto-hub-daemon-");
  const dbPath = join(dir, "hub.db");
  const daemon = new HubDaemon({
    dataDir: dir,
    dbPath,
    host: "127.0.0.1",
    port: 0,
    ...(omitDefaultPublicUrl === true
      ? {}
      : { publicUrl: daemonOptions.publicUrl ?? "https://hub.koto.test" }),
    ...daemonOptions,
  });
  const listen = await daemon.start();
  cleanups.push(async () => {
    await daemon.shutdown({ drainTimeoutMs: 1_000 });
  });
  return {
    daemon,
    baseUrl: listen.httpUrl,
    wsUrl: listen.wsUrl,
    dbPath,
  };
}

async function connectPeer(options: {
  wsUrl: string;
  role: "client" | "machine";
  token: string;
  deviceId?: string;
}): Promise<{ adapter: WssOutboundAdapter; mux: StreamMux }> {
  const adapter = new WssOutboundAdapter({
    url: options.wsUrl,
    allowInsecureLoopbackWs: true,
    role: options.role,
    token: options.token,
    ...(options.deviceId !== undefined ? { deviceId: options.deviceId } : {}),
    capabilities: ["stream-mux", "hub-events"],
  });
  cleanups.push(() => adapter.close());
  const conn = await adapter.connect();
  const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
  cleanups.push(() => mux.close());
  return { adapter, mux };
}

function sendSubAndAwaitRes(
  mux: StreamMux,
  sub: {
    id: string;
    afterSeq?: number;
    epochId?: string;
    excludeMachineIds?: string[];
  },
): Promise<ResFrame> {
  return new Promise<ResFrame>((resolve, reject) => {
    const unsub = mux.onControlFrame((frame) => {
      if (frame.type === "res" && frame.id === sub.id) {
        unsub();
        resolve(frame);
      }
    });
    void mux
      .subscribe({
        id: sub.id,
        channel: EVENTS_CHANNEL,
        ...(sub.afterSeq !== undefined ? { afterSeq: sub.afterSeq } : {}),
        ...(sub.epochId !== undefined ? { epochId: sub.epochId } : {}),
        ...(sub.excludeMachineIds !== undefined
          ? { excludeMachineIds: sub.excludeMachineIds }
          : {}),
      })
      .catch((err) => {
        unsub();
        reject(err);
      });
  });
}

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      // ignore teardown errors
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("HubDaemon integration", () => {
  it("exposes strictly zero-fingerprint GET /healthz returning only ok or degraded", async () => {
    const { daemon, baseUrl } = await startHub({ version: "9.9.9-secret" });

    const okRes = await fetch(`${baseUrl}/healthz`);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(okRes.headers.get("cache-control")).toBe("no-store");
    expect(okRes.headers.get("server")).toBeNull();
    expect(okRes.headers.get("x-powered-by")).toBeNull();
    const okBody = await okRes.text();
    expect(okBody).toBe("ok");
    expect(okBody).not.toContain("9.9.9");
    expect(okBody).not.toContain(daemon.getHubId());

    daemon.setDegraded(true);
    const degradedRes = await fetch(`${baseUrl}/healthz`);
    expect(degradedRes.status).toBe(503);
    expect(await degradedRes.text()).toBe("degraded");
  });

  it("runs complete tiered enroll lifecycle: CLI client -> WS auth -> Client RPC machine -> Machine WS auth, hard rejecting client role over RPC", async () => {
    const { daemon, baseUrl, wsUrl, dbPath } = await startHub();

    // 1. Issue client enroll code locally (VPS CLI seam)
    const clientCode = daemon.issueLocalEnrollCode({ role: "client", label: "My Mac" });

    // 2. Consume via POST /api/v1/enroll
    const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientCode.code,
        role: "client",
        deviceName: "My MacBook Pro",
        platform: "darwin",
        arch: "arm64",
      }),
    });
    expect(enrollRes.status).toBe(200);
    const clientEnrolled = hubEnrollResponseSchema.parse(await enrollRes.json());
    expect(clientEnrolled.role).toBe("client");
    expect(clientEnrolled.hubUrl).toBe("https://hub.koto.test");
    expect(clientEnrolled.wsUrl).toBe("wss://hub.koto.test/ws");

    // Replay of consumed code is rejected
    const replayRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientCode.code,
        role: "client",
        deviceName: "Attacker Mac",
      }),
    });
    expect(replayRes.status).toBe(409);

    // 3. Unauthenticated or invalid credential WS connection is rejected
    const badClient = new WssOutboundAdapter({
      url: wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      token: "invalid-token",
    });
    cleanups.push(() => badClient.close());
    await expect(badClient.connect()).rejects.toThrow(KotoTransportError);

    // 4. Connect paired client over WssServerAdapter
    const { mux: clientMux } = await connectPeer({
      wsUrl,
      role: "client",
      token: clientEnrolled.credential,
      deviceId: clientEnrolled.deviceId,
    });

    // Check hub.status RPC
    const statusRaw = await clientMux.request("hub.status");
    const status = hubStatusResultSchema.parse(statusRaw);
    expect(status.hub.hubId).toBe(clientEnrolled.hubId);
    expect(status.hub.epochId).toBe(clientEnrolled.epochId);
    expect(status.hub.connectedClientCount).toBe(1);
    expect(status.hub.connectedMachineCount).toBe(0);

    // 5. HARD REJECT issuing client enroll code via paired Client RPC
    await expect(
      clientMux.request("hub.enroll.issue_machine", { role: "client" }),
    ).rejects.toMatchObject({
      kotoError: { code: "forbidden" },
    });
    await expect(clientMux.request("hub.enroll.issue", { role: "client" })).rejects.toMatchObject({
      kotoError: { code: "forbidden" },
    });

    // 6. Paired Client CAN issue machine enroll code (with 24h clientActionId idempotency)
    const issueRaw1 = await clientMux.request(
      "hub.enroll.issue_machine",
      { label: "Home Linux Box" },
      { clientActionId: "action-issue-machine-1" },
    );
    const issuedMachine = hubEnrollIssueMachineResultSchema.parse(issueRaw1);
    expect(issuedMachine.role).toBe("machine");
    expect(parseKotoUri(issuedMachine.enrollUri)).toEqual({
      kind: "enroll",
      hub: "https://hub.koto.test",
      code: issuedMachine.code,
      role: "machine",
    });

    // Duplicate clientActionId returns exact cached result without issuing a second code
    const issueRaw2 = await clientMux.request(
      "hub.enroll.issue_machine",
      { label: "Home Linux Box" },
      { clientActionId: "action-issue-machine-1" },
    );
    expect(hubEnrollIssueMachineResultSchema.parse(issueRaw2)).toEqual(issuedMachine);

    // 7. Machine consumes client-issued machine enroll code
    const machineEnrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: issuedMachine.code,
        role: "machine",
        deviceName: "Home Linux Box",
        platform: "linux",
        arch: "x64",
      }),
    });
    expect(machineEnrollRes.status).toBe(200);
    const machineEnrolled = hubEnrollResponseSchema.parse(await machineEnrollRes.json());
    expect(machineEnrolled.role).toBe("machine");

    // 8. Machine credential CANNOT impersonate role "client" during WS handshake
    const impersonator = new WssOutboundAdapter({
      url: wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      token: machineEnrolled.credential,
    });
    cleanups.push(() => impersonator.close());
    const impersonatorConn = await impersonator.connect();
    const impersonatorClosed = await new Promise<{
      code: number | undefined;
      reason: string | undefined;
    }>((resolve) => {
      impersonatorConn.onClose((ev) => resolve({ code: ev.code, reason: ev.reason }));
    });
    expect(impersonatorClosed.code).toBe(4003);
    expect(impersonatorClosed.reason).toBe("forbidden");

    // Machine credential is also rejected at HTTP upgrade on /ws/client
    const wrongPathImpersonator = new WssOutboundAdapter({
      url: `${wsUrl}/client`,
      allowInsecureLoopbackWs: true,
      role: "client",
      token: machineEnrolled.credential,
    });
    cleanups.push(() => wrongPathImpersonator.close());
    await expect(wrongPathImpersonator.connect()).rejects.toThrow(KotoTransportError);

    // 9. Machine connects with role "machine", and CANNOT call hub.enroll.issue_machine
    const { mux: machineMux } = await connectPeer({
      wsUrl,
      role: "machine",
      token: machineEnrolled.credential,
      deviceId: machineEnrolled.deviceId,
    });
    await expect(
      machineMux.request("hub.enroll.issue_machine", { label: "Escalated" }),
    ).rejects.toMatchObject({
      kotoError: { code: "forbidden" },
    });

    await expect(machineMux.request("hub.connection.diagnostics")).rejects.toMatchObject({
      kotoError: { code: "forbidden" },
    });
    // 10. Raw SQLite tables (client_actions, enroll_codes, devices) AND DB/WAL files contain NO plaintext secrets
    const inspectDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const clientActionsRows = inspectDb
        .prepare("SELECT device_id, client_action_id, method, result_json FROM client_actions")
        .all() as unknown as Array<{
        device_id: string;
        client_action_id: string;
        method: string;
        result_json: string;
      }>;
      const enrollCodesRows = inspectDb
        .prepare("SELECT * FROM enroll_codes")
        .all() as unknown as Array<Record<string, unknown>>;
      const devicesRows = inspectDb.prepare("SELECT * FROM devices").all() as unknown as Array<
        Record<string, unknown>
      >;

      expect(clientActionsRows).toHaveLength(1);
      expect(clientActionsRows[0]?.device_id).toBe(clientEnrolled.deviceId);
      const serializedTables = JSON.stringify({
        clientActionsRows,
        enrollCodesRows,
        devicesRows,
      });
      for (const secret of [
        clientEnrolled.credential,
        machineEnrolled.credential,
        clientCode.code,
        issuedMachine.code,
        issuedMachine.enrollUri,
      ]) {
        expect(serializedTables).not.toContain(secret);
      }
    } finally {
      inspectDb.close();
    }

    const rawDb = readFileSync(dbPath).toString("latin1");
    const rawWal = existsSync(`${dbPath}-wal`)
      ? readFileSync(`${dbPath}-wal`).toString("latin1")
      : "";
    for (const secret of [
      clientEnrolled.credential,
      machineEnrolled.credential,
      clientCode.code,
      issuedMachine.code,
      issuedMachine.enrollUri,
    ]) {
      expect(rawDb).not.toContain(secret);
      expect(rawWal).not.toContain(secret);
    }
  });

  it("scopes clientActionId per device and rejects hub.enroll.issue_machine replay after 10m expiry or restart without leaking or duplicating codes", async () => {
    let nowMs = 1_700_000_000_000;
    const dir = makeTempDir("koto-hub-enroll-idem-");
    const dbPath = join(dir, "hub.db");

    const startInstance = async (): Promise<{
      daemon: HubDaemon;
      baseUrl: string;
      wsUrl: string;
    }> => {
      const daemon = new HubDaemon({
        dataDir: dir,
        dbPath,
        host: "127.0.0.1",
        port: 0,
        publicUrl: "https://hub.koto.test",
        now: () => nowMs,
      });
      const listen = await daemon.start();
      cleanups.push(async () => {
        await daemon.shutdown({ drainTimeoutMs: 1_000 });
      });
      return { daemon, baseUrl: listen.httpUrl, wsUrl: listen.wsUrl };
    };

    const enrollClient = async (
      daemon: HubDaemon,
      baseUrl: string,
      name: string,
    ): Promise<{ deviceId: string; credential: string }> => {
      const code = daemon.issueLocalEnrollCode({ role: "client", nowMs });
      const res = await fetch(`${baseUrl}/api/v1/enroll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.code, role: "client", deviceName: name }),
      });
      expect(res.status).toBe(200);
      return hubEnrollResponseSchema.parse(await res.json());
    };

    const inst1 = await startInstance();
    const clientA = await enrollClient(inst1.daemon, inst1.baseUrl, "Client A");
    const clientB = await enrollClient(inst1.daemon, inst1.baseUrl, "Client B");

    const { mux: muxA } = await connectPeer({
      wsUrl: inst1.wsUrl,
      role: "client",
      token: clientA.credential,
      deviceId: clientA.deviceId,
    });
    const { mux: muxB } = await connectPeer({
      wsUrl: inst1.wsUrl,
      role: "client",
      token: clientB.credential,
      deviceId: clientB.deviceId,
    });

    // Client A issues a machine code with clientActionId "shared-action"
    const issuedA1 = hubEnrollIssueMachineResultSchema.parse(
      await muxA.request(
        "hub.enroll.issue_machine",
        { label: "Box A", ttlSeconds: 600 },
        { clientActionId: "shared-action" },
      ),
    );

    // Same Client A retry within 10m returns exact same code without issuing a duplicate
    nowMs += 30_000;
    const issuedA2 = hubEnrollIssueMachineResultSchema.parse(
      await muxA.request(
        "hub.enroll.issue_machine",
        { label: "Box A", ttlSeconds: 600 },
        { clientActionId: "shared-action" },
      ),
    );
    expect(issuedA2).toEqual(issuedA1);

    // Different Client B using the SAME clientActionId gets its own distinct code (device-scoped)
    const issuedB = hubEnrollIssueMachineResultSchema.parse(
      await muxB.request(
        "hub.enroll.issue_machine",
        { label: "Box B", ttlSeconds: 600 },
        { clientActionId: "shared-action" },
      ),
    );
    expect(issuedB.code).not.toBe(issuedA1.code);

    // Advance past Client A's 10m code expiry (still inside 24h client_actions window)
    nowMs += 601_000;
    await expect(
      muxA.request(
        "hub.enroll.issue_machine",
        { label: "Box A" },
        { clientActionId: "shared-action" },
      ),
    ).rejects.toMatchObject({
      kotoError: {
        code: "conflict",
        details: { reason: "enroll_code_expired" },
      },
    });

    // Issue another code for Client A, then restart Hub BEFORE 10m expiry
    const issuedBeforeRestart = hubEnrollIssueMachineResultSchema.parse(
      await muxA.request(
        "hub.enroll.issue_machine",
        { label: "Before Restart", ttlSeconds: 600 },
        { clientActionId: "restart-action" },
      ),
    );

    await inst1.daemon.shutdown({ drainTimeoutMs: 1_000 });

    // Start a fresh daemon on the same hub.db (in-memory cache is cleared on restart)
    nowMs += 5_000;
    const inst2 = await startInstance();
    const { mux: muxA2 } = await connectPeer({
      wsUrl: inst2.wsUrl,
      role: "client",
      token: clientA.credential,
      deviceId: clientA.deviceId,
    });

    // Replaying clientActionId after restart rejects cleanly instead of leaking from disk or issuing duplicate
    await expect(
      muxA2.request(
        "hub.enroll.issue_machine",
        { label: "Before Restart" },
        { clientActionId: "restart-action" },
      ),
    ).rejects.toMatchObject({
      kotoError: {
        code: "conflict",
        details: { reason: "enroll_code_expired" },
      },
    });

    // Verify no extra enroll_codes rows were created on rejected replays and no secrets exist in SQLite
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const codeCountRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM enroll_codes WHERE role = 'machine'")
        .get() as { cnt: number };
      expect(codeCountRow.cnt).toBe(3);

      const actionRows = db
        .prepare("SELECT result_json FROM client_actions")
        .all() as unknown as Array<{ result_json: string }>;
      const allActionJson = actionRows.map((r) => r.result_json).join("\n");
      expect(allActionJson).not.toContain(issuedA1.code);
      expect(allActionJson).not.toContain(issuedB.code);
      expect(allActionJson).not.toContain(issuedBeforeRestart.code);
    } finally {
      db.close();
    }
  });

  it("validates Host header before consuming enroll code and hides internal error details on /api/v1/enroll", async () => {
    const { daemon, baseUrl } = await startHub({ omitDefaultPublicUrl: true });
    const parsedUrl = new URL(baseUrl);
    const issued = daemon.issueLocalEnrollCode({ role: "client", label: "Valid Mac" });

    // Send malformed Host header via node:http request (cannot be spoofed cleanly via undici fetch)
    const badHostResult = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: parsedUrl.hostname,
          port: Number(parsedUrl.port),
          path: "/api/v1/enroll",
          method: "POST",
          headers: {
            Host: "evil.example.com/injected",
            "Content-Type": "application/json",
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            body += chunk;
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on("error", reject);
      req.end(
        JSON.stringify({
          code: issued.code,
          role: "client",
          deviceName: "Should Not Consume",
        }),
      );
    });

    expect(badHostResult.status).toBe(400);
    expect(daemon.getStore().listDevices()).toHaveLength(0);

    // One-time code was NOT burned; subsequent valid request succeeds
    const validRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: issued.code,
        role: "client",
        deviceName: "Valid Mac",
      }),
    });
    expect(validRes.status).toBe(200);
    expect(daemon.getStore().listDevices()).toHaveLength(1);

    // Unexpected internal error on /api/v1/enroll must NOT leak raw err.message
    const originalConsume = daemon.getStore().consumeEnrollCode.bind(daemon.getStore());
    daemon.getStore().consumeEnrollCode = () => {
      throw new Error("SQLITE_SECRET_INTERNAL_PATH:/data/hub/hub.db");
    };
    try {
      const errRes = await fetch(`${baseUrl}/api/v1/enroll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "any-code",
          role: "client",
          deviceName: "Error Probe",
        }),
      });
      expect(errRes.status).toBe(500);
      const errBody = await errRes.text();
      expect(errBody).not.toContain("SQLITE_SECRET_INTERNAL_PATH");
      expect(errBody).toContain("Enrollment failed");
    } finally {
      daemon.getStore().consumeEnrollCode = originalConsume;
    }
  });

  it("returns structured invalid_request KotoError when hub.snapshot receives invalid params", async () => {
    const { daemon, baseUrl, wsUrl } = await startHub();
    const clientCode = daemon.issueLocalEnrollCode({ role: "client" });
    const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientCode.code,
        role: "client",
        deviceName: "Snapshot Client",
      }),
    });
    const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());
    const { mux } = await connectPeer({
      wsUrl,
      role: "client",
      token: enrolled.credential,
      deviceId: enrolled.deviceId,
    });

    await expect(
      mux.request("hub.snapshot", { excludeMachineIds: "not-an-array" }),
    ).rejects.toMatchObject({
      kotoError: { code: "invalid_request" },
    });
  });

  it("enforces KOTO_TRUSTED_PROXIES spoof protection, rate limiting, and failure circuit breaking on /api/v1/enroll", async () => {
    // Hub with NO trusted proxies: spoofed X-Forwarded-For headers must be ignored
    const { baseUrl: untrustedBaseUrl } = await startHub({
      trustedProxies: [],
      rateLimit: {
        maxRequestsPerWindow: 10,
        windowMs: 60_000,
        failureThreshold: 3,
        failureWindowMs: 60_000,
        circuitOpenMs: 60_000,
      },
    });

    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${untrustedBaseUrl}/api/v1/enroll`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // Attempt to spoof a fresh source IP on every request
          "X-Forwarded-For": `198.51.100.${i + 1}`,
        },
        body: JSON.stringify({
          code: `bad-code-${i}`,
          role: "client",
          deviceName: "Spoofer",
        }),
      });
      expect(res.status).toBe(401);
    }

    // 4th attempt is blocked by circuit breaker despite another spoofed X-Forwarded-For
    const blockedRes = await fetch(`${untrustedBaseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.99",
      },
      body: JSON.stringify({
        code: "bad-code-4",
        role: "client",
        deviceName: "Spoofer",
      }),
    });
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.headers.get("retry-after")).toBeTruthy();

    // Hub WITH 127.0.0.1 in trustedProxies: X-Forwarded-For separates distinct client IPs
    const { baseUrl: trustedBaseUrl } = await startHub({
      trustedProxies: ["127.0.0.1", "::1"],
      rateLimit: {
        maxRequestsPerWindow: 2,
        windowMs: 60_000,
        failureThreshold: 10,
        circuitOpenMs: 60_000,
      },
    });

    // Two requests from client A hit rate limit on 3rd
    for (let i = 0; i < 2; i += 1) {
      const r = await fetch(`${trustedBaseUrl}/api/v1/enroll`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.10",
        },
        body: JSON.stringify({ code: "nope", role: "client", deviceName: "A" }),
      });
      expect(r.status).toBe(401);
    }
    const clientABlocked = await fetch(`${trustedBaseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.10",
      },
      body: JSON.stringify({ code: "nope", role: "client", deviceName: "A" }),
    });
    expect(clientABlocked.status).toBe(429);

    // Distinct client B behind trusted proxy is NOT blocked
    const clientB = await fetch(`${trustedBaseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.20",
      },
      body: JSON.stringify({ code: "nope", role: "client", deviceName: "B" }),
    });
    expect(clientB.status).toBe(401);

    // X-Forwarded-Proto is honored ONLY when direct peer is in KOTO_TRUSTED_PROXIES
    const { daemon: untrustedProtoHub, baseUrl: untrustedProtoUrl } = await startHub({
      omitDefaultPublicUrl: true,
      trustedProxies: [],
    });
    const code1 = untrustedProtoHub.issueLocalEnrollCode({ role: "client" });
    const resUntrustedProto = await fetch(`${untrustedProtoUrl}/api/v1/enroll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-Proto": "https",
      },
      body: JSON.stringify({ code: code1.code, role: "client", deviceName: "Untrusted Proto" }),
    });
    expect(resUntrustedProto.status).toBe(200);
    const enrolledUntrustedProto = hubEnrollResponseSchema.parse(await resUntrustedProto.json());
    expect(enrolledUntrustedProto.hubUrl.startsWith("http://")).toBe(true);
    expect(enrolledUntrustedProto.wsUrl.startsWith("ws://")).toBe(true);

    const { daemon: trustedProtoHub, baseUrl: trustedProtoUrl } = await startHub({
      omitDefaultPublicUrl: true,
      trustedProxies: ["127.0.0.1", "::1"],
    });
    const code2 = trustedProtoHub.issueLocalEnrollCode({ role: "client" });
    const resTrustedProto = await fetch(`${trustedProtoUrl}/api/v1/enroll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-Proto": "https",
      },
      body: JSON.stringify({ code: code2.code, role: "client", deviceName: "Trusted Proto" }),
    });
    expect(resTrustedProto.status).toBe(200);
    const enrolledTrustedProto = hubEnrollResponseSchema.parse(await resTrustedProto.json());
    expect(enrolledTrustedProto.hubUrl.startsWith("https://")).toBe(true);
    expect(enrolledTrustedProto.wsUrl.startsWith("wss://")).toBe(true);

    // Expired enroll code over HTTP is rejected with 401
    const expiredCode = trustedProtoHub.issueLocalEnrollCode({
      role: "machine",
      nowMs: Date.now() - 15 * 60 * 1000,
    });
    const expiredRes = await fetch(`${trustedProtoUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: expiredCode.code,
        role: "machine",
        deviceName: "Late Machine",
      }),
    });
    expect(expiredRes.status).toBe(401);
  });

  it("supports hub.events excludeMachineIds filtering, incremental replay, and resync_required on lag/pruning/epoch mismatch", async () => {
    const { daemon, baseUrl, wsUrl } = await startHub({
      maxCatchupLag: 4,
      retentionMaxCount: 20,
    });
    const now = "2026-12-11T10:00:00.000Z";

    // Seed two machines in Hub directory
    daemon.getStore().upsertMachine({
      machineId: "machine-local",
      name: "Local Mac",
      platform: "darwin",
      arch: "arm64",
      status: "online",
      epochId: "me-local",
      machineSeq: 1,
      localCeiling: "read-only",
      maxRuntimeMode: "auto-accept-edits",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      startedAt: now,
    });
    daemon.getStore().upsertMachine({
      machineId: "machine-remote",
      name: "Cloud Linux",
      platform: "linux",
      arch: "x64",
      status: "online",
      epochId: "me-remote",
      machineSeq: 1,
      localCeiling: "approve-required",
      maxRuntimeMode: "auto",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      startedAt: now,
    });

    // Enroll client & connect
    const clientCode = daemon.issueLocalEnrollCode({ role: "client" });
    const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientCode.code,
        role: "client",
        deviceName: "macOS Client",
      }),
    });
    const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());
    const { mux } = await connectPeer({
      wsUrl,
      role: "client",
      token: enrolled.credential,
      deviceId: enrolled.deviceId,
    });

    // 1. Initial sync (no afterSeq) -> resync_required with snapshot excluding machine-local
    const initialRes = await sendSubAndAwaitRes(mux, {
      id: "sub-initial",
      excludeMachineIds: ["machine-local"],
    });
    expect(initialRes.ok).toBe(false);
    expect(initialRes.error?.code).toBe("resync_required");
    const initialPayload = hubResyncRequiredPayloadSchema.parse(initialRes.error?.details);
    expect(initialPayload.reason).toBe("initial_sync");
    expect(initialPayload.snapshot.machines.map((m) => m.machineId)).toEqual(["machine-remote"]);
    expect(initialPayload.snapshot.excludedMachineIds).toEqual(["machine-local"]);

    // Live events: local machine event is filtered out, remote machine event is delivered
    const liveEvents: EventFrame[] = [];
    mux.onEvent((frame) => {
      liveEvents.push(frame);
    });

    daemon.publishEvent("project.updated", { source: "local" }, { machineId: "machine-local" });
    daemon.publishEvent("project.updated", { source: "remote" }, { machineId: "machine-remote" });

    await new Promise((r) => setTimeout(r, 50));
    expect(liveEvents).toHaveLength(1);
    expect(liveEvents[0]?.payload).toEqual({ source: "remote" });

    // 2. Incremental replay within catchup window (lag <= maxCatchupLag) with excludeMachineIds
    const { mux: mux2 } = await connectPeer({
      wsUrl,
      role: "client",
      token: enrolled.credential,
      deviceId: enrolled.deviceId,
    });
    const replayed: EventFrame[] = [];
    mux2.onEvent((frame) => {
      replayed.push(frame);
    });

    const incRes = await sendSubAndAwaitRes(mux2, {
      id: "sub-inc",
      epochId: initialPayload.expectedEpochId,
      afterSeq: initialPayload.latestHubSeq,
      excludeMachineIds: ["machine-local"],
    });
    expect(incRes.ok).toBe(true);
    const ack = hubSubscribeAckResultSchema.parse(incRes.result);
    expect(ack.mode).toBe("incremental");
    expect(ack.replayCount).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.payload).toEqual({ source: "remote" });

    // 3. Exceeding maxCatchupLag -> resync_required (lag_exceeded) with compact snapshot
    for (let i = 0; i < 5; i += 1) {
      daemon.publishEvent("project.updated", { i }, { machineId: "machine-remote" });
    }
    const lagRes = await sendSubAndAwaitRes(mux2, {
      id: "sub-lag",
      epochId: initialPayload.expectedEpochId,
      afterSeq: initialPayload.latestHubSeq,
      excludeMachineIds: ["machine-local"],
    });
    expect(lagRes.ok).toBe(false);
    expect(lagRes.error?.code).toBe("resync_required");
    const lagPayload = hubResyncRequiredPayloadSchema.parse(lagRes.error?.details);
    expect(lagPayload.reason).toBe("lag_exceeded");
    expect(hubDirectorySnapshotSchema.parse(lagPayload.snapshot).machines).toHaveLength(1);

    // 4. Pruned/expired history -> resync_required (history_pruned) WITHOUT manually calling store.pruneEvents()
    // Verified in dedicated clock-advancement test below; also verify explicit prune still triggers history_pruned.
    daemon.getStore().pruneEvents(Date.now() + 8 * 24 * 60 * 60 * 1000);
    const prunedRes = await sendSubAndAwaitRes(mux2, {
      id: "sub-pruned",
      epochId: initialPayload.expectedEpochId,
      afterSeq: daemon.getStore().getLatestSeq() - 1,
      excludeMachineIds: ["machine-local"],
    });
    expect(prunedRes.ok).toBe(false);
    const prunedPayload = hubResyncRequiredPayloadSchema.parse(prunedRes.error?.details);
    expect(prunedPayload.reason).toBe("history_pruned");

    // 5. Epoch mismatch -> resync_required (epoch_mismatch)
    const epochRes = await sendSubAndAwaitRes(mux2, {
      id: "sub-epoch",
      epochId: "stale-epoch-id",
      afterSeq: 1,
    });
    expect(epochRes.ok).toBe(false);
    const epochPayload = hubResyncRequiredPayloadSchema.parse(epochRes.error?.details);
    expect(epochPayload.reason).toBe("epoch_mismatch");
  });

  it("prunes >7d expired events on the subscribe read path even on a quiet Hub without manual pruneEvents()", async () => {
    let currentTimeMs = 1_700_000_000_000;
    const { daemon, baseUrl, wsUrl } = await startHub({
      now: () => currentTimeMs,
    });

    const clientCode = daemon.issueLocalEnrollCode({ role: "client", nowMs: currentTimeMs });
    const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: clientCode.code, role: "client", deviceName: "Quiet Client" }),
    });
    expect(enrollRes.status).toBe(200);
    const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());

    const ev1 = daemon.publishEvent("project.updated", { step: 1 });
    const ev2 = daemon.publishEvent("project.updated", { step: 2 });
    expect(ev2.seq).toBe(ev1.seq + 1);

    // Advance clock > 7 days WITHOUT writing new events and WITHOUT calling store.pruneEvents()
    currentTimeMs += 8 * 24 * 60 * 60 * 1000;

    const { mux } = await connectPeer({
      wsUrl,
      role: "client",
      token: enrolled.credential,
      deviceId: enrolled.deviceId,
    });

    const subRes = await sendSubAndAwaitRes(mux, {
      id: "sub-expired-quiet-hub",
      epochId: daemon.getEpochId(),
      afterSeq: ev1.seq,
    });
    expect(subRes.ok).toBe(false);
    expect(subRes.error?.code).toBe("resync_required");
    const payload = hubResyncRequiredPayloadSchema.parse(subRes.error?.details);
    expect(payload.reason).toBe("history_pruned");
  });

  it("drains in-flight requests cleanly on shutdown (SIGTERM) and rejects new requests while draining", async () => {
    let releaseSlowRpc!: () => void;
    let slowRpcStarted!: () => void;
    const slowRpcStartedPromise = new Promise<void>((resolve) => {
      slowRpcStarted = resolve;
    });

    const { daemon, baseUrl, wsUrl } = await startHub({
      customRpcHandler: async (req) => {
        if (req.method === "test.slow") {
          slowRpcStarted();
          await new Promise<void>((resolve) => {
            releaseSlowRpc = resolve;
          });
          return { completed: true };
        }
        return undefined;
      },
    });

    const clientCode = daemon.issueLocalEnrollCode({ role: "client" });
    const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientCode.code,
        role: "client",
        deviceName: "Drain Client",
      }),
    });
    const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());
    const { mux } = await connectPeer({
      wsUrl,
      role: "client",
      token: enrolled.credential,
      deviceId: enrolled.deviceId,
    });

    // Subscribe before shutdown so peer receives hub.status_changed (draining) before disconnect
    const receivedEvents: EventFrame[] = [];
    mux.onEvent((frame) => {
      receivedEvents.push(frame);
    });
    const initialSub = await sendSubAndAwaitRes(mux, { id: "sub-before-drain" });
    expect(initialSub.error?.code).toBe("resync_required");

    // Kick off an in-flight RPC
    const slowCallPromise = mux.request("test.slow");
    await slowRpcStartedPromise;

    // Trigger graceful shutdown while slow RPC is still in flight
    const shutdownPromise = daemon.shutdown({ reason: "SIGTERM", drainTimeoutMs: 5_000 });

    // While draining, /healthz reports degraded (503) and /api/v1/enroll rejects (503)
    const healthDuringDrain = await fetch(`${baseUrl}/healthz`);
    expect(healthDuringDrain.status).toBe(503);
    expect(await healthDuringDrain.text()).toBe("degraded");

    const enrollDuringDrain = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "x", role: "client", deviceName: "late" }),
    });
    expect(enrollDuringDrain.status).toBe(503);

    // While draining, ALL new incoming WS RPCs (including hub.status, hub.snapshot, hub.enroll.issue_machine)
    // and new subscriptions are rejected with structured hub_draining KotoError
    await expect(mux.request("hub.status")).rejects.toMatchObject({
      kotoError: { retryable: true, details: { reason: "hub_draining" } },
    });
    await expect(mux.request("hub.snapshot", {})).rejects.toMatchObject({
      kotoError: { retryable: true, details: { reason: "hub_draining" } },
    });
    await expect(mux.request("hub.enroll.issue_machine", {})).rejects.toMatchObject({
      kotoError: { retryable: true, details: { reason: "hub_draining" } },
    });

    const subDuringDrain = await sendSubAndAwaitRes(mux, { id: "sub-during-drain" });
    expect(subDuringDrain.ok).toBe(false);
    expect(subDuringDrain.error?.retryable).toBe(true);
    expect(subDuringDrain.error?.details?.reason).toBe("hub_draining");

    // Complete the in-flight RPC and verify clean drain
    releaseSlowRpc();
    const slowResult = await slowCallPromise;
    expect(slowResult).toEqual({ completed: true });

    const drainOutcome = await shutdownPromise;
    expect(drainOutcome.drained).toBe(true);
    expect(drainOutcome.timedOutRequestCount).toBe(0);

    // Active subscriber must have received the draining hub.status_changed event before disconnect
    const drainingEvent = receivedEvents.find(
      (ev) =>
        ev.event === "hub.status_changed" &&
        (ev.payload.hub as { status?: string } | undefined)?.status === "draining",
    );
    expect(drainingEvent).toBeDefined();
  });

  it("flushes hub.status_changed draining event to active peers before disconnect even with zero in-flight requests", async () => {
    const { daemon, baseUrl, wsUrl } = await startHub();
    const clientCode = daemon.issueLocalEnrollCode({ role: "client" });
    const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: clientCode.code, role: "client", deviceName: "Idle Peer" }),
    });
    const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());
    const { mux } = await connectPeer({
      wsUrl,
      role: "client",
      token: enrolled.credential,
      deviceId: enrolled.deviceId,
    });

    const receivedEvents: EventFrame[] = [];
    mux.onEvent((frame) => {
      receivedEvents.push(frame);
    });
    await sendSubAndAwaitRes(mux, { id: "sub-idle-peer" });

    const outcome = await daemon.shutdown({ reason: "SIGTERM", drainTimeoutMs: 1_000 });
    expect(outcome.drained).toBe(true);

    // Give client socket event loop a tick to process already-flushed frame before asserting
    await new Promise((r) => setTimeout(r, 20));
    const drainingEvent = receivedEvents.find(
      (ev) =>
        ev.event === "hub.status_changed" &&
        (ev.payload.hub as { status?: string } | undefined)?.status === "draining",
    );
    expect(drainingEvent).toBeDefined();
  });

  it("forces clean teardown when in-flight request exceeds drain timeout", async () => {
    let hungStarted!: () => void;
    const hungStartedPromise = new Promise<void>((resolve) => {
      hungStarted = resolve;
    });

    const { daemon, baseUrl, wsUrl } = await startHub({
      customRpcHandler: async (req) => {
        if (req.method === "test.hung") {
          hungStarted();
          await new Promise<void>(() => {
            // Never resolves — tests timeout boundary
          });
        }
        return undefined;
      },
    });

    const clientCode = daemon.issueLocalEnrollCode({ role: "client" });
    const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientCode.code,
        role: "client",
        deviceName: "Hung Client",
      }),
    });
    const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());
    const { mux } = await connectPeer({
      wsUrl,
      role: "client",
      token: enrolled.credential,
      deviceId: enrolled.deviceId,
    });

    const hungPromise = mux.request("test.hung", {}, { timeoutMs: 2_000 }).catch(() => "aborted");
    await hungStartedPromise;

    const drainOutcome = await daemon.shutdown({ reason: "SIGTERM", drainTimeoutMs: 100 });
    expect(drainOutcome.drained).toBe(false);
    expect(drainOutcome.timedOutRequestCount).toBeGreaterThanOrEqual(1);
    await hungPromise;
  });
});

async function setupSessionPeers() {
  const { daemon, wsUrl } = await startHub();
  const store = daemon.getStore();
  async function peer(role: "client" | "machine") {
    const { code } = store.issueEnrollCode({
      role,
      issuedBy: role === "client" ? "cli" : "client:test",
    });
    const { device, credential } = store.consumeEnrollCode({ code, role, deviceName: role });
    const { mux } = await connectPeer({
      wsUrl,
      role,
      token: credential,
      deviceId: device.deviceId,
    });
    return { mux, id: device.deviceId };
  }
  return { store, peer };
}

it("accepts an isolated oversized tool event without lifting the multi-event limit", async () => {
  const { peer } = await setupSessionPeers();
  const { mux, id: machineId } = await peer("machine");
  const frame = {
    type: "event",
    channel: "session:large",
    event: "session.tool_call.updated",
    seq: 1,
    epochId: "ep",
    timestamp: new Date().toISOString(),
    payload: { sessionId: "large", output: "x".repeat(1100000) },
  };
  const params = { machineId, epochId: "ep", priority: "backfill", batchId: "large" };
  await expect(
    mux.request("hub.machine.sync.push", { ...params, events: [frame, frame] }),
  ).rejects.toMatchObject({ kotoError: { code: "invalid_request" } });
  await expect(
    mux.request("hub.machine.sync.push", { ...params, events: [frame] }),
  ).resolves.toMatchObject({ acceptedCount: 1, ackedSessionSeqs: { large: 1 } });
});

it("relays an open Coding session once to multiple viewers and detaches the last viewer", async () => {
  const { store, peer } = await setupSessionPeers();
  const { mux: source, id: machineId } = await peer("machine");
  const { mux: a } = await peer("client");
  const { mux: b } = await peer("client");
  const now = "2026-12-11T12:00:00.000Z";
  const defaultCaps = {
    resumeSession: true,
    loadSession: true,
    listSessions: true,
    cancelTurn: true,
    steerTurn: false,
    requestPermission: true,
    thinkingStream: true,
    planStream: true,
    diffStream: true,
    imageInput: true,
    embeddedContext: true,
    rewindCheckpoint: false,
  };

  store.upsertSession({
    sessionId: "sess-a",
    projectId: "proj-a",
    machineId,
    harnessId: "antigravity",
    title: "Source Session",
    cwd: "/Users/dev/a",
    status: "idle",
    runtimeMode: "approval-required",
    interactionMode: "default",
    origin: "user",
    capabilities: defaultCaps,
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: false,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  });

  const channel = "session:sess-a";
  const subscriptions: string[] = [];
  source.onSubscribe((sub) => {
    subscriptions.push(sub.channel);
    void source.sendControlFrame({
      type: "res",
      id: sub.id,
      ok: true,
      result: {
        status: "subscribed",
        mode: "up_to_date",
        sessionId: "sess-a",
        epochId: "machine-epoch",
        sessionSeq: 1,
        hasActiveTurn: false,
      },
    });
  });
  const removed: (string | undefined)[] = [];
  source.onUnsubscribe((sub) => removed.push(sub.channel));
  const received: string[] = [];
  for (const mux of [a, b]) {
    mux.onChannelEvent(channel, (f) => received.push(f.event));
    mux.onChannelEphemeral(channel, (f) => received.push(f.event));
    await mux.subscribeConfirmed({ id: "watch", channel, afterSeq: 1, epochId: "machine-epoch" });
    await mux.request("hub.status");
  }
  await expect.poll(() => subscriptions).toEqual([channel]);
  const payload = { sessionId: "sess-a", turnId: "t1" };
  await source.sendEvent({
    type: "event",
    channel,
    event: "session.turn.started",
    seq: 2,
    epochId: "machine-epoch",
    timestamp: now,
    payload,
  });
  source.sendEphemeral({
    type: "ephemeral",
    channel,
    event: "turn.text_delta",
    payload: { ...payload, delta: "hello", chunkIndex: 1 },
  });
  await expect
    .poll(() => received.slice().sort())
    .toEqual([
      "session.turn.started",
      "session.turn.started",
      "turn.text_delta",
      "turn.text_delta",
    ]);
  const { mux: late } = await peer("client");
  const replay: string[] = [];
  late.onChannelEvent(channel, (frame) => replay.push(frame.event));
  late.onChannelEphemeral(channel, (frame) => replay.push(String(frame.payload.text)));
  await expect(
    late.subscribeConfirmed({ id: "late", channel, afterSeq: 1, epochId: "machine-epoch" }),
  ).resolves.toMatchObject({ sessionSeq: 2, replayCount: 1, hasActiveTurn: true });
  await expect.poll(() => replay).toEqual(["session.turn.started", "hello"]);
  expect(subscriptions).toEqual([channel]);
  await late.unsubscribe({ id: "stop-late", channel });
  await late.request("hub.status");
  await a.unsubscribe({ id: "stop", channel });
  await a.request("hub.status");
  expect(removed).toEqual([]);
  await b.unsubscribe({ id: "stop", channel });
  await expect.poll(() => removed).toEqual([channel]);
});

it("keeps partial uploads connection-local and commits only a complete ordered replay", async () => {
  const { store, peer } = await setupSessionPeers();
  const { mux, id: machineId } = await peer("machine");
  const { mux: other } = await peer("machine");
  const id = "partial";
  const sessionId = "parts-session";
  const bytes = Buffer.from(
    JSON.stringify({
      machineId,
      epochId: "ep",
      priority: "live",
      batchId: id,
      events: [
        {
          type: "event",
          channel: `session:${sessionId}`,
          event: "session.assistant_message",
          seq: 1,
          epochId: "ep",
          timestamp: new Date().toISOString(),
          payload: { sessionId, text: "流式输出" },
        },
      ],
    }),
  );
  const first = { id, index: 0, last: false, data: bytes.subarray(0, 100).toString("base64") };
  const last = { id, index: 1, last: true, data: bytes.subarray(100).toString("base64") };
  const method = "hub.machine.sync.part";
  expect(await mux.request(method, first)).toEqual({ pending: true });
  await expect(other.request(method, last)).rejects.toMatchObject({
    kotoError: { code: "invalid_request" },
  });
  await expect(mux.request(method, { ...last, index: 2 })).rejects.toMatchObject({
    kotoError: { code: "invalid_request" },
  });
  expect(store.getSessionTranscript({ sessionId, machineId }).totalCount).toBe(0);
  await mux.request(method, first);
  await expect(mux.request(method, last)).resolves.toMatchObject({ acceptedCount: 1 });
  await mux.request(method, first);
  await expect(mux.request(method, last)).resolves.toMatchObject({ duplicateCount: 1 });
  expect(store.getSessionTranscript({ sessionId, machineId }).totalCount).toBe(1);
});

it("advertises 15s heartbeatIntervalMs in hello_ack during client handshake", async () => {
  const { daemon, baseUrl, wsUrl } = await startHub();
  const code = daemon.issueLocalEnrollCode({ role: "client", label: "Heartbeat Test Client" });
  const enrollRes = await fetch(`${baseUrl}/api/v1/enroll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: code.code,
      role: "client",
      deviceName: "Heartbeat Client",
    }),
  });
  expect(enrollRes.status).toBe(200);
  const enrolled = hubEnrollResponseSchema.parse(await enrollRes.json());

  const adapter = new WssOutboundAdapter({
    url: wsUrl,
    allowInsecureLoopbackWs: true,
    role: "client",
    token: enrolled.credential,
    deviceId: enrolled.deviceId,
    capabilities: ["stream-mux", "hub-events"],
  });
  cleanups.push(() => adapter.close());

  const conn = await adapter.connect();
  expect(conn.handshake?.heartbeatIntervalMs).toBe(15_000);
});
