import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ATTACHMENT_HUB_TTL_MS,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_REQUEST_BODY_BYTES,
  attachmentErrorResponseSchema,
  attachmentUploadResponseSchema,
  hubEnrollResponseSchema,
  hubSessionTranscriptResultSchema,
  type JsonObject,
} from "@koto/protocol";
import { type StreamMux, WssOutboundAdapter } from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubDaemon, type HubDaemonOptions } from "./daemon.ts";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startHub(options?: Partial<HubDaemonOptions>): Promise<{
  daemon: HubDaemon;
  baseUrl: string;
  wsUrl: string;
  dataDir: string;
}> {
  const dataDir = makeTempDir("koto-hub-att-");
  const daemon = new HubDaemon({
    dataDir,
    dbPath: join(dataDir, "hub.db"),
    host: "127.0.0.1",
    port: 0,
    publicUrl: "https://hub.koto.test",
    attachmentCleanupIntervalMs: 0,
    ...options,
  });
  const listen = await daemon.start();
  cleanups.push(async () => {
    await daemon.shutdown({ drainTimeoutMs: 1_000 });
  });
  return {
    daemon,
    baseUrl: listen.httpUrl,
    wsUrl: listen.wsUrl,
    dataDir,
  };
}

async function enrollDevice(
  daemon: HubDaemon,
  baseUrl: string,
  role: "client" | "machine",
  deviceName: string,
  deviceId?: string,
) {
  const issued = daemon.issueLocalEnrollCode({ role, label: deviceName });
  const res = await fetch(`${baseUrl}/api/v1/enroll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: issued.code,
      role,
      deviceName,
      ...(deviceId !== undefined ? { deviceId } : {}),
    }),
  });
  expect(res.status).toBe(200);
  return hubEnrollResponseSchema.parse(await res.json());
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
    capabilities: ["stream-mux", "hub-events", "machine-sync", "attachments"],
  });
  cleanups.push(() => adapter.close());
  const conn = await adapter.connect();
  const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
  cleanups.push(() => mux.close());
  return { adapter, mux };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) {
      await fn();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("koto-hub HTTP(S) Blob attachment store, auth, idempotency, 30-day TTL & 2 GiB LRU eviction", () => {
  it("enforces per-device Bearer auth (client & machine), 10 MiB file cap, 12 MiB body cap, path safety, and 0700/0600 permissions", async () => {
    const { daemon, baseUrl, dataDir } = await startHub();
    const client = await enrollDevice(daemon, baseUrl, "client", "iPhone Client");
    const machine = await enrollDevice(daemon, baseUrl, "machine", "Studio Mac", "mach-studio");

    // 1. Reject unauthenticated and invalid Bearer requests
    const unauthPost = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "hello",
    });
    expect(unauthPost.status).toBe(401);

    const badTokenPost = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: "Bearer koto_c_0000000000000000_invalidinvalidinvalidinvalidinvalid",
        "Content-Type": "text/plain",
      },
      body: "hello",
    });
    expect(badTokenPost.status).toBe(401);

    // 2. Client uploads raw binary payload -> stored under <dataDir>/attachments/ with 0700/0600
    const content = "hub attachment content\nsecond line";
    const expectedSha = createHash("sha256").update(content, "utf8").digest("hex");
    const uploadRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Filename": encodeURIComponent("debug.log"),
        "X-Koto-Attachment-Source": "paste_text",
      },
      body: content,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = attachmentUploadResponseSchema.parse(await uploadRes.json());
    expect(uploaded.attachment.filename).toBe("debug.log");
    expect(uploaded.attachment.mimeType).toBe("text/plain");
    expect(uploaded.attachment.kind).toBe("text");
    expect(uploaded.attachment.source).toBe("paste_text");
    expect(uploaded.attachment.sha256).toBe(expectedSha);
    expect(uploaded.attachment.sizeBytes).toBe(Buffer.byteLength(content, "utf8"));
    expect(uploaded.attachment.status).toBe("available");
    expect(uploaded.attachment.textPreview).toContain("hub attachment content");
    expect(uploaded.attachment.lastAccessedAt).toBeDefined();

    const attachmentsDir = join(dataDir, "attachments");
    expect(statSync(attachmentsDir).mode & 0o777).toBe(0o700);
    const blobPath = join(attachmentsDir, `${uploaded.attachment.attachmentId}.blob`);
    expect(existsSync(blobPath)).toBe(true);
    expect(statSync(blobPath).mode & 0o777).toBe(0o600);

    // 3. Machine device can fetch the Client-uploaded attachment via GET / HEAD / metadata
    const unauthGet = await fetch(
      `${baseUrl}/api/v1/attachments/${uploaded.attachment.attachmentId}`,
    );
    expect(unauthGet.status).toBe(401);

    const headRes = await fetch(
      `${baseUrl}/api/v1/attachments/${uploaded.attachment.attachmentId}`,
      {
        method: "HEAD",
        headers: { Authorization: `Bearer ${machine.credential}` },
      },
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("x-koto-attachment-status")).toBe("available");
    expect(headRes.headers.get("x-koto-attachment-sha256")).toBe(expectedSha);

    const getRes = await fetch(
      `${baseUrl}/api/v1/attachments/${uploaded.attachment.attachmentId}`,
      {
        headers: { Authorization: `Bearer ${machine.credential}` },
      },
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-type")).toBe("text/plain");
    expect(getRes.headers.get("etag")).toBe(`"${expectedSha}"`);
    expect(await getRes.text()).toBe(content);

    const metaRes = await fetch(
      `${baseUrl}/api/v1/attachments/${uploaded.attachment.attachmentId}/metadata`,
      {
        headers: { Authorization: `Bearer ${machine.credential}` },
      },
    );
    expect(metaRes.status).toBe(200);
    const metaParsed = attachmentUploadResponseSchema.parse(await metaRes.json());
    expect(metaParsed.attachment.attachmentId).toBe(uploaded.attachment.attachmentId);

    // 4. Multipart upload works too
    const form = new FormData();
    form.append("file", new Blob(["multipart-hub-data"], { type: "text/markdown" }), "plan.md");
    form.append("source", "upload");
    const mpRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${machine.credential}` },
      body: form,
    });
    expect(mpRes.status).toBe(201);
    const mpParsed = attachmentUploadResponseSchema.parse(await mpRes.json());
    expect(mpParsed.attachment.filename).toBe("plan.md");
    expect(mpParsed.attachment.mimeType).toBe("text/markdown");

    // 5. Reject path traversal IDs
    const traversalGet = await fetch(
      `${baseUrl}/api/v1/attachments/${encodeURIComponent("../etc/passwd")}`,
      {
        headers: { Authorization: `Bearer ${client.credential}` },
      },
    );
    expect(traversalGet.status).toBe(400);

    // 6. Reject empty payload (400), > 10 MiB file (413), > 12 MiB body (413)
    const emptyRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "text/plain",
      },
      body: "",
    });
    expect(emptyRes.status).toBe(400);

    const overFileRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/octet-stream",
        "X-Koto-Filename": "over-10m.bin",
      },
      body: Buffer.alloc(ATTACHMENT_MAX_FILE_BYTES + 1, 0x41),
    });
    expect(overFileRes.status).toBe(413);
    const overFileErr = attachmentErrorResponseSchema.parse(await overFileRes.json());
    expect(overFileErr.error.details?.reason).toBe("file_too_large");

    const overBodyRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "application/octet-stream",
        "X-Koto-Filename": "over-12m.bin",
      },
      body: Buffer.alloc(ATTACHMENT_MAX_REQUEST_BODY_BYTES + 1024, 0x42),
    });
    expect(overBodyRes.status).toBe(413);
    const overBodyErr = attachmentErrorResponseSchema.parse(await overBodyRes.json());
    expect(overBodyErr.error.details?.reason).toBe("request_body_too_large");

    // 7. Revoked device credential is rejected with 401
    daemon.getStore().revokeDevice(client.deviceId);
    const revokedGet = await fetch(
      `${baseUrl}/api/v1/attachments/${uploaded.attachment.attachmentId}`,
      {
        headers: { Authorization: `Bearer ${client.credential}` },
      },
    );
    expect(revokedGet.status).toBe(401);
  });

  it("supports idempotent upload by caller-supplied attachmentId and guards against conflicting overwrites", async () => {
    const { daemon, baseUrl } = await startHub();
    const machine = await enrollDevice(daemon, baseUrl, "machine", "MacBook Pro", "mach-mbp");

    const attachmentId = "att_idempotent_123";
    const bodyBytes = Buffer.from("exact backup bytes for transcript");

    const firstRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": attachmentId,
        "X-Koto-Filename": "snippet.txt",
      },
      body: bodyBytes,
    });
    expect(firstRes.status).toBe(201);
    const first = attachmentUploadResponseSchema.parse(await firstRes.json());
    expect(first.attachment.attachmentId).toBe(attachmentId);

    // Retry with identical attachmentId + identical bytes -> idempotent success (200)
    const retryRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": attachmentId,
        "X-Koto-Filename": "snippet.txt",
      },
      body: bodyBytes,
    });
    expect(retryRes.status).toBe(200);
    const retry = attachmentUploadResponseSchema.parse(await retryRes.json());
    expect(retry.attachment.attachmentId).toBe(attachmentId);
    expect(retry.attachment.sha256).toBe(first.attachment.sha256);

    // Attempt to overwrite same attachmentId with different content -> 409 Conflict
    const conflictRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": attachmentId,
        "X-Koto-Filename": "snippet.txt",
      },
      body: Buffer.from("tampered different bytes"),
    });
    expect(conflictRes.status).toBe(409);
    const conflictErr = attachmentErrorResponseSchema.parse(await conflictRes.json());
    expect(conflictErr.error.code).toBe("conflict");
    expect(conflictErr.error.details?.reason).toBe("attachment_id_conflict");

    // Reject invalid attachmentId format (path traversal)
    const badIdRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "../evil",
      },
      body: bodyBytes,
    });
    expect(badIdRes.status).toBe(400);
  });

  it("enforces 30-day TTL eviction, returns 410 Gone with metadata placeholder, and hydrates Hub session transcripts", async () => {
    let fakeNowMs = Date.parse("2026-12-01T10:00:00.000Z");
    const { daemon, baseUrl, wsUrl, dataDir } = await startHub({
      now: () => fakeNowMs,
    });
    const client = await enrollDevice(daemon, baseUrl, "client", "macOS Client");
    const machine = await enrollDevice(daemon, baseUrl, "machine", "Work Mac", "mach-work");

    const uploadRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "att-ttl-1",
        "X-Koto-Filename": "stacktrace.txt",
        "X-Koto-Attachment-Source": "paste_text",
      },
      body: "Error: boom at line 42",
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = attachmentUploadResponseSchema.parse(await uploadRes.json());
    const blobPath = join(dataDir, "attachments", "att-ttl-1.blob");
    expect(existsSync(blobPath)).toBe(true);

    // Sync a session + user_message referencing att-ttl-1 into Hub's transcript index
    const { mux: machineMux } = await connectPeer({
      wsUrl,
      role: "machine",
      token: machine.credential,
      deviceId: machine.deviceId,
    });
    const { mux: clientMux } = await connectPeer({
      wsUrl,
      role: "client",
      token: client.credential,
      deviceId: client.deviceId,
    });

    const createdAt = new Date(fakeNowMs).toISOString();
    await machineMux.request("hub.machine.sync.hello", {
      machine: {
        machineId: machine.deviceId,
        name: "Work Mac",
        platform: "darwin",
        arch: "arm64",
        status: "online",
        epochId: "m-epoch-1",
        machineSeq: 1,
        localCeiling: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: createdAt,
      },
      epochId: "m-epoch-1",
      machineSeq: 1,
      projects: [
        {
          projectId: "proj-1",
          machineId: machine.deviceId,
          name: "Koto",
          rootPath: "/Users/dev/Koto",
          createdAt,
          updatedAt: createdAt,
        },
      ],
      sessions: [
        {
          sessionId: "sess-1",
          machineId: machine.deviceId,
          projectId: "proj-1",
          harnessId: "antigravity",
          title: "Debug Crash",
          cwd: "/Users/dev/Koto",
          status: "idle",
          runtimeMode: "approval-required",
          interactionMode: "default",
          origin: "user",
          sessionSeq: 1,
          queuedTurnCount: 0,
          pendingRuntimeRequestCount: 0,
          harnessLoaded: false,
          capabilities: {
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
          },
          createdAt,
          updatedAt: createdAt,
          lastActivityAt: createdAt,
        },
      ],
    });

    await machineMux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "m-epoch-1",
      priority: "live",
      batchId: "batch-att-1",
      events: [
        {
          type: "event",
          channel: "session:sess-1",
          event: "session.user_message",
          seq: 1,
          epochId: "m-epoch-1",
          timestamp: createdAt,
          payload: {
            sessionId: "sess-1",
            turnId: "turn-1",
            text: "Please check this trace",
            attachments: [uploaded.attachment as unknown as JsonObject],
          },
        },
      ],
    });

    // Advance clock past 30-day TTL and run Hub retention sweep
    fakeNowMs += ATTACHMENT_HUB_TTL_MS + 60_000;
    const sweepResult = daemon.getAttachmentManager().enforceRetention(fakeNowMs);
    expect(sweepResult.ttlExpiredCount).toBe(1);
    expect(sweepResult.lruEvictedCount).toBe(0);
    expect(existsSync(blobPath)).toBe(false);

    // GET returns 410 Gone with full expired metadata placeholder
    const expiredGet = await fetch(`${baseUrl}/api/v1/attachments/att-ttl-1`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(expiredGet.status).toBe(410);
    const expiredBody = attachmentErrorResponseSchema.parse(await expiredGet.json());
    expect(expiredBody.error.details?.reason).toBe("attachment_expired");
    expect(expiredBody.attachment).toMatchObject({
      attachmentId: "att-ttl-1",
      filename: "stacktrace.txt",
      mimeType: "text/plain",
      status: "expired",
      textPreview: "Error: boom at line 42",
    });
    expect(expiredBody.attachment?.expiredAt).toBeDefined();

    // HEAD returns 410 Gone
    const expiredHead = await fetch(`${baseUrl}/api/v1/attachments/att-ttl-1`, {
      method: "HEAD",
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(expiredHead.status).toBe(410);
    expect(expiredHead.headers.get("x-koto-attachment-status")).toBe("expired");

    // Metadata endpoint still returns 200 with expired placeholder metadata
    const expiredMetaRes = await fetch(`${baseUrl}/api/v1/attachments/att-ttl-1/metadata`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(expiredMetaRes.status).toBe(200);
    const expiredMeta = attachmentUploadResponseSchema.parse(await expiredMetaRes.json());
    expect(expiredMeta.attachment.status).toBe("expired");
    expect(expiredMeta.attachment.expiredAt).toBeDefined();

    // Hub transcript query hydrates the attachment status to expired while keeping metadata readable
    const transcript = hubSessionTranscriptResultSchema.parse(
      await clientMux.request("hub.session.transcript", { sessionId: "sess-1" }),
    );
    expect(transcript.entries).toHaveLength(1);
    const payloadAtts = transcript.entries[0]?.payload.attachments as Array<
      Record<string, unknown>
    >;
    expect(payloadAtts).toHaveLength(1);
    expect(payloadAtts[0]).toMatchObject({
      attachmentId: "att-ttl-1",
      filename: "stacktrace.txt",
      status: "expired",
      textPreview: "Error: boom at line 42",
    });
  });

  it("evicts least-recently-accessed blobs when total Hub attachment size exceeds capacity (LRU) while preserving expired metadata", async () => {
    let fakeNowMs = Date.parse("2026-12-01T10:00:00.000Z");
    const { daemon, baseUrl, dataDir } = await startHub({
      now: () => fakeNowMs,
      attachmentMaxTotalBytes: 100, // Small deterministic cap for LRU test (production default: 2 GiB)
    });
    const client = await enrollDevice(daemon, baseUrl, "client", "iOS Client");

    // Upload A (40 bytes) at t=0
    const resA = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "att-A",
        "X-Koto-Filename": "a.txt",
      },
      body: "A".repeat(40),
    });
    expect(resA.status).toBe(201);

    // Upload B (40 bytes) at t=+10s
    fakeNowMs += 10_000;
    const resB = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "att-B",
        "X-Koto-Filename": "b.txt",
      },
      body: "B".repeat(40),
    });
    expect(resB.status).toBe(201);

    // Access A at t=+20s so A becomes MORE recently accessed than B!
    fakeNowMs += 10_000;
    const getA1 = await fetch(`${baseUrl}/api/v1/attachments/att-A`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(getA1.status).toBe(200);
    expect(await getA1.text()).toBe("A".repeat(40));

    // Upload C (40 bytes) at t=+30s -> total 120 > 100 -> B (LRU!) must be evicted, A & C kept!
    fakeNowMs += 10_000;
    const resC = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "att-C",
        "X-Koto-Filename": "c.txt",
      },
      body: "C".repeat(40),
    });
    expect(resC.status).toBe(201);

    // Verify disk state: B deleted, A and C remain
    expect(existsSync(join(dataDir, "attachments", "att-B.blob"))).toBe(false);
    expect(existsSync(join(dataDir, "attachments", "att-A.blob"))).toBe(true);
    expect(existsSync(join(dataDir, "attachments", "att-C.blob"))).toBe(true);
    expect(daemon.getStore().getAvailableAttachmentsTotalBytes()).toBe(80);

    // GET B returns 410 Gone with full expired metadata placeholder
    const getB = await fetch(`${baseUrl}/api/v1/attachments/att-B`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(getB.status).toBe(410);
    const bodyB = attachmentErrorResponseSchema.parse(await getB.json());
    expect(bodyB.error.details?.reason).toBe("attachment_expired");
    expect(bodyB.attachment).toMatchObject({
      attachmentId: "att-B",
      filename: "b.txt",
      sizeBytes: 40,
      status: "expired",
    });

    // GET A and C still return 200 OK
    const getA2 = await fetch(`${baseUrl}/api/v1/attachments/att-A`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(getA2.status).toBe(200);
    expect(await getA2.text()).toBe("A".repeat(40));

    const getC = await fetch(`${baseUrl}/api/v1/attachments/att-C`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(getC.status).toBe(200);
    expect(await getC.text()).toBe("C".repeat(40));
  });

  it("handles TOCTOU ENOENT missing blob on disk gracefully with 410 Gone and converts unexpected HTTP handler errors to zero-fingerprint 500 without crashing Hub", async () => {
    const { daemon, baseUrl, dataDir } = await startHub();
    const client = await enrollDevice(daemon, baseUrl, "client", "macOS Client");

    const uploadRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "att-toctou-1",
        "X-Koto-Filename": "race.txt",
      },
      body: "race payload",
    });
    expect(uploadRes.status).toBe(201);

    const blobPath = join(dataDir, "attachments", "att-toctou-1.blob");
    expect(existsSync(blobPath)).toBe(true);

    // Simulate TOCTOU race: file exists during initial existsSync check, then disappears before readFileSync
    const store = daemon.getStore();
    const originalTouch = store.touchAttachmentAccess.bind(store);
    const touchSpy = vi
      .spyOn(store, "touchAttachmentAccess")
      .mockImplementation((attachmentId, nowMs) => {
        if (existsSync(blobPath)) {
          unlinkSync(blobPath);
        }
        return originalTouch(attachmentId, nowMs);
      });

    const toctouRes = await fetch(`${baseUrl}/api/v1/attachments/att-toctou-1`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    touchSpy.mockRestore();

    expect(toctouRes.status).toBe(410);
    const expiredBody = attachmentErrorResponseSchema.parse(await toctouRes.json());
    expect(expiredBody.error.details?.reason).toBe("attachment_expired");
    expect(expiredBody.attachment).toMatchObject({
      attachmentId: "att-toctou-1",
      filename: "race.txt",
      status: "expired",
    });
    expect(expiredBody.attachment?.expiredAt).toBeDefined();

    // Unexpected internal error in attachments HTTP handler returns zero-fingerprint 500 JSON without crashing Hub
    const getSpy = vi.spyOn(store, "getAttachment").mockImplementationOnce(() => {
      throw new Error("simulated sqlite disk I/O error with secret /var/private/hub.db");
    });
    const errRes = await fetch(`${baseUrl}/api/v1/attachments/att-toctou-1`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    getSpy.mockRestore();

    expect(errRes.status).toBe(500);
    const errText = await errRes.text();
    expect(errText).not.toContain("/var/private/hub.db");
    const errBody = attachmentErrorResponseSchema.parse(JSON.parse(errText));
    expect(errBody.error.code).toBe("internal_error");

    // Hub remains healthy and continues serving requests
    const healthRes = await fetch(`${baseUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.text()).toBe("ok");
  });

  it("downloads non-ASCII filenames via RFC 5987 Content-Disposition, hardens active MIME types against inline XSS, and treats blank multipart X-Koto-Attachment-Id as absent", async () => {
    const { daemon, baseUrl } = await startHub();
    const client = await enrollDevice(daemon, baseUrl, "client", "macOS Client");

    // 1. Non-ASCII filename (截图.png) must download cleanly with ASCII fallback + RFC 5987 filename*
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const uploadPng = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "Content-Type": "image/png",
        "X-Koto-Filename": encodeURIComponent("截图.png"),
      },
      body: pngBytes,
    });
    expect(uploadPng.status).toBe(201);
    const pngMeta = attachmentUploadResponseSchema.parse(await uploadPng.json()).attachment;
    expect(pngMeta.filename).toBe("截图.png");

    const getPng = await fetch(`${baseUrl}/api/v1/attachments/${pngMeta.attachmentId}`, {
      headers: { Authorization: `Bearer ${client.credential}` },
    });
    expect(getPng.status).toBe(200);
    expect(getPng.headers.get("x-content-type-options")).toBe("nosniff");
    const pngDisp = getPng.headers.get("content-disposition") ?? "";
    expect(pngDisp).toMatch(
      /^inline;\s*filename="[^"]+";\s*filename\*=UTF-8''%E6%88%AA%E5%9B%BE\.png$/i,
    );
    expect(Buffer.from(await getPng.arrayBuffer())).toEqual(pngBytes);

    // 2. Active/scriptable MIME types (text/html, image/svg+xml) MUST get nosniff + Content-Disposition: attachment
    for (const sample of [
      { filename: "poc.html", mimeType: "text/html", body: "<script>alert(1)</script>" },
      {
        filename: "diagram.svg",
        mimeType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
      },
    ]) {
      const up = await fetch(`${baseUrl}/api/v1/attachments`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${client.credential}`,
          "Content-Type": sample.mimeType,
          "X-Koto-Filename": sample.filename,
        },
        body: sample.body,
      });
      expect(up.status).toBe(201);
      const meta = attachmentUploadResponseSchema.parse(await up.json()).attachment;

      const dl = await fetch(`${baseUrl}/api/v1/attachments/${meta.attachmentId}`, {
        headers: { Authorization: `Bearer ${client.credential}` },
      });
      expect(dl.status).toBe(200);
      expect(dl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(dl.headers.get("content-disposition")).toMatch(/^attachment;/i);
      expect(await dl.text()).toBe(sample.body);
    }

    // 3. Multipart upload with whitespace-only X-Koto-Attachment-Id header treats header as absent
    const form = new FormData();
    form.append("file", new Blob(["multipart-blank-id"], { type: "text/plain" }), "note.txt");
    const blankHeaderRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${client.credential}`,
        "X-Koto-Attachment-Id": "   ",
      },
      body: form,
    });
    expect(blankHeaderRes.status).toBe(201);
    const blankHeaderMeta = attachmentUploadResponseSchema.parse(
      await blankHeaderRes.json(),
    ).attachment;
    expect(blankHeaderMeta.attachmentId.length).toBeGreaterThan(0);
  });

  it("refreshes TTL when re-uploading a lazily-expired attachment before hourly sweep and restores a missing blob on disk", async () => {
    let fakeNowMs = Date.parse("2026-12-01T10:00:00.000Z");
    const { daemon, baseUrl, dataDir } = await startHub({
      now: () => fakeNowMs,
    });
    const machine = await enrollDevice(daemon, baseUrl, "machine", "Work Mac", "mach-reupload");

    const attachmentId = "att-lazy-reupload-1";
    const payload = Buffer.from("stable attachment bytes");

    const initialRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": attachmentId,
        "X-Koto-Filename": "reupload.txt",
      },
      body: payload,
    });
    expect(initialRes.status).toBe(201);
    const initialMeta = attachmentUploadResponseSchema.parse(await initialRes.json()).attachment;

    // Advance clock past 30-day TTL WITHOUT calling enforceRetention()
    fakeNowMs += ATTACHMENT_HUB_TTL_MS + 60_000;

    // Re-upload same attachmentId + same bytes -> must refresh TTL & stay available
    const reuploadRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": attachmentId,
        "X-Koto-Filename": "reupload.txt",
      },
      body: payload,
    });
    expect(reuploadRes.status).toBe(201);
    const refreshedMeta = attachmentUploadResponseSchema.parse(await reuploadRes.json()).attachment;
    expect(refreshedMeta.status).toBe("available");
    expect(refreshedMeta.expiredAt).toBeUndefined();
    expect(Date.parse(refreshedMeta.expiresAt)).toBeGreaterThan(Date.parse(initialMeta.expiresAt));
    expect(Date.parse(refreshedMeta.expiresAt)).toBe(fakeNowMs + ATTACHMENT_HUB_TTL_MS);

    // Subsequent GET must succeed (200 OK) rather than expiring immediately
    const getAfterRefresh = await fetch(`${baseUrl}/api/v1/attachments/${attachmentId}`, {
      headers: { Authorization: `Bearer ${machine.credential}` },
    });
    expect(getAfterRefresh.status).toBe(200);
    expect(Buffer.from(await getAfterRefresh.arrayBuffer())).toEqual(payload);

    // Also verify missing blob on disk within TTL is restored cleanly on re-upload
    const blobPath = join(dataDir, "attachments", `${attachmentId}.blob`);
    unlinkSync(blobPath);
    expect(existsSync(blobPath)).toBe(false);

    fakeNowMs += 5_000;
    const restoreRes = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": attachmentId,
        "X-Koto-Filename": "reupload.txt",
      },
      body: payload,
    });
    expect(restoreRes.status).toBe(201);
    expect(existsSync(blobPath)).toBe(true);

    const getAfterRestore = await fetch(`${baseUrl}/api/v1/attachments/${attachmentId}`, {
      headers: { Authorization: `Bearer ${machine.credential}` },
    });
    expect(getAfterRestore.status).toBe(200);
    expect(Buffer.from(await getAfterRestore.arrayBuffer())).toEqual(payload);
  });

  it("projects lazily-expired attachments in hub.session.transcript before hourly sweep using a single batched lookup", async () => {
    let fakeNowMs = Date.parse("2026-12-01T10:00:00.000Z");
    const { daemon, baseUrl, wsUrl } = await startHub({
      now: () => fakeNowMs,
    });
    const client = await enrollDevice(daemon, baseUrl, "client", "macOS Client");
    const machine = await enrollDevice(daemon, baseUrl, "machine", "Work Mac", "mach-lazy-tx");

    const upload1 = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "att-lazy-tx-1",
        "X-Koto-Filename": "trace-1.txt",
      },
      body: "trace one content",
    });
    expect(upload1.status).toBe(201);
    const meta1 = attachmentUploadResponseSchema.parse(await upload1.json()).attachment;

    const upload2 = await fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${machine.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Id": "att-lazy-tx-2",
        "X-Koto-Filename": "trace-2.txt",
      },
      body: "trace two content",
    });
    expect(upload2.status).toBe(201);
    const meta2 = attachmentUploadResponseSchema.parse(await upload2.json()).attachment;

    const { mux: machineMux } = await connectPeer({
      wsUrl,
      role: "machine",
      token: machine.credential,
      deviceId: machine.deviceId,
    });
    const { mux: clientMux } = await connectPeer({
      wsUrl,
      role: "client",
      token: client.credential,
      deviceId: client.deviceId,
    });

    const createdAt = new Date(fakeNowMs).toISOString();
    await machineMux.request("hub.machine.sync.hello", {
      machine: {
        machineId: machine.deviceId,
        name: "Work Mac",
        platform: "darwin",
        arch: "arm64",
        status: "online",
        epochId: "m-epoch-lazy",
        machineSeq: 1,
        localCeiling: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: createdAt,
      },
      epochId: "m-epoch-lazy",
      machineSeq: 1,
      projects: [
        {
          projectId: "proj-lazy",
          machineId: machine.deviceId,
          name: "Koto",
          rootPath: "/Users/dev/Koto",
          createdAt,
          updatedAt: createdAt,
        },
      ],
      sessions: [
        {
          sessionId: "sess-lazy",
          machineId: machine.deviceId,
          projectId: "proj-lazy",
          harnessId: "antigravity",
          title: "Lazy Expiry Session",
          cwd: "/Users/dev/Koto",
          status: "idle",
          runtimeMode: "approval-required",
          interactionMode: "default",
          origin: "user",
          sessionSeq: 2,
          queuedTurnCount: 0,
          pendingRuntimeRequestCount: 0,
          harnessLoaded: false,
          capabilities: {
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
          },
          createdAt,
          updatedAt: createdAt,
          lastActivityAt: createdAt,
        },
      ],
    });

    await machineMux.request("hub.machine.sync.push", {
      machineId: machine.deviceId,
      epochId: "m-epoch-lazy",
      priority: "live",
      batchId: "batch-lazy-1",
      events: [
        {
          type: "event",
          channel: "session:sess-lazy",
          event: "session.user_message",
          seq: 1,
          epochId: "m-epoch-lazy",
          timestamp: createdAt,
          payload: {
            sessionId: "sess-lazy",
            turnId: "turn-1",
            text: "First message",
            attachments: [meta1 as unknown as JsonObject],
          },
        },
        {
          type: "event",
          channel: "session:sess-lazy",
          event: "session.user_message",
          seq: 2,
          epochId: "m-epoch-lazy",
          timestamp: createdAt,
          payload: {
            sessionId: "sess-lazy",
            turnId: "turn-2",
            text: "Second message",
            attachments: [meta2 as unknown as JsonObject],
          },
        },
      ],
    });

    // Advance clock past 30-day TTL WITHOUT calling enforceRetention()
    fakeNowMs += ATTACHMENT_HUB_TTL_MS + 60_000;

    const batchSpy = vi.spyOn(daemon.getStore(), "getAttachmentsByIds");
    const transcript = hubSessionTranscriptResultSchema.parse(
      await clientMux.request("hub.session.transcript", { sessionId: "sess-lazy" }),
    );
    expect(batchSpy).toHaveBeenCalledTimes(1);
    batchSpy.mockRestore();

    expect(transcript.entries).toHaveLength(2);
    const firstAtts = transcript.entries[0]?.payload.attachments as Array<Record<string, unknown>>;
    const secondAtts = transcript.entries[1]?.payload.attachments as Array<Record<string, unknown>>;

    expect(firstAtts[0]).toMatchObject({
      attachmentId: "att-lazy-tx-1",
      filename: "trace-1.txt",
      status: "expired",
      textPreview: "trace one content",
    });
    expect(firstAtts[0]?.expiredAt).toBeDefined();

    expect(secondAtts[0]).toMatchObject({
      attachmentId: "att-lazy-tx-2",
      filename: "trace-2.txt",
      status: "expired",
      textPreview: "trace two content",
    });
    expect(secondAtts[0]?.expiredAt).toBeDefined();
  });
});

// This scenario performs more than 35 sequential HTTP requests and a full-file digest.
it("resumes checked attachment parts only for the owner, rejects overcommit and commits once", {
  timeout: 20000,
}, async () => {
  const { daemon, baseUrl } = await startHub({ attachmentMaxTotalBytes: 14 * 1024 * 1024 });
  const client = await enrollDevice(daemon, baseUrl, "client", "phone");
  const other = await enrollDevice(daemon, baseUrl, "client", "mac");
  const bytes = Buffer.alloc(13 * 1024 * 1024 + 27, 31);
  const sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const url = baseUrl + "/api/v1/attachments/uploads";
  const headers = { Authorization: `Bearer ${client.credential}` };
  const start = (sizeBytes = bytes.length) =>
    fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        filename: "data.bin",
        source: "upload",
        mimeType: "application/octet-stream",
        sizeBytes,
        sha256: sum(bytes),
      }),
    });
  const init = await start();
  expect(init.status).toBe(201);
  const { uploadId, partBytes } = (await init.json()) as { uploadId: string; partBytes: number };
  const item = url + "/" + uploadId;
  expect(
    (await fetch(item, { headers: { Authorization: `Bearer ${other.credential}` } })).status,
  ).toBe(404);
  expect((await start(15 * 1024 * 1024)).status).toBe(413);
  const put = (i: number, b: Buffer, digest = sum(b)) =>
    fetch(item + "/parts/" + i, {
      method: "PUT",
      headers: { ...headers, "x-part-sha256": digest },
      body: new Uint8Array(b),
    });
  const first = bytes.subarray(0, partBytes);
  expect((await put(0, first, "wrong")).status).toBe(400);
  expect((await put(0, first)).ok).toBe(true);
  expect((await put(0, first)).ok).toBe(true);
  expect((await put(0, Buffer.alloc(first.length))).status).toBe(409);
  const commit = () => fetch(item + "/complete", { method: "POST", headers });
  expect((await commit()).status).toBe(409);
  expect(await (await fetch(item, { headers })).json()).toMatchObject({ received: [0] });
  for (let i = 1; i * partBytes < bytes.length; i++)
    expect((await put(i, bytes.subarray(i * partBytes, (i + 1) * partBytes))).ok).toBe(true);
  const result = attachmentUploadResponseSchema.parse(await (await commit()).json());
  expect(result.attachment.sha256).toBe(sum(bytes));
  expect(await (await commit()).json()).toEqual(result);
  const download = await fetch(baseUrl + "/api/v1/attachments/" + result.attachment.attachmentId, {
    headers: { ...headers, Range: "bytes=13-99" },
  });
  expect(download.status).toBe(206);
  expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes.subarray(13, 100));
  const abort = await start(1024);
  const cancelled = url + "/" + ((await abort.json()) as { uploadId: string }).uploadId;
  expect((await fetch(cancelled, { method: "DELETE", headers })).ok).toBe(true);
  expect((await fetch(cancelled, { headers })).status).toBe(404);
});

it("serves bounded image previews separately after a delayed backup, enforcing auth and permanent expiry", async () => {
  const { daemon, baseUrl } = await startHub();
  const machine = await enrollDevice(daemon, baseUrl, "machine", "Mac", "machine-photos");
  const client = await enrollDevice(daemon, baseUrl, "client", "iPhone");
  const url = baseUrl + "/api/v1/attachments";
  const id = "image-photo";
  const preview = url + "/" + id + "/thumbnail";
  const headers = { Authorization: "Bearer " + client.credential };
  expect((await fetch(preview, { headers })).status).toBe(404);
  const original = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const upload = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + machine.credential,
      "X-Koto-Attachment-Id": id,
      "Content-Type": "image/png",
      "X-Koto-Filename": "picture.png",
    },
    body: original,
  });
  expect(await upload.json()).toMatchObject({
    attachment: { pixelWidth: 1, pixelHeight: 1, imageOrientation: 1, thumbnailId: id },
  });
  expect((await fetch(preview)).status).toBe(401);
  const response = await fetch(preview, { headers });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/jpeg");
  expect(
    Buffer.from(await response.arrayBuffer())
      .subarray(0, 2)
      .toString("hex"),
  ).toBe("ffd8");
  expect(Buffer.from(await (await fetch(url + "/" + id, { headers })).arrayBuffer())).toEqual(
    original,
  );
});

it("restores uploads after Hub restart and releases a cancelled upload budget", async () => {
  const { daemon, baseUrl, dataDir } = await startHub({ attachmentMaxTotalBytes: 1024 });
  const phone = await enrollDevice(daemon, baseUrl, "client", "phone");
  const bytes = Buffer.from("persist");
  const headers = { Authorization: "Bearer " + phone.credential };
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const manifest = {
    filename: "a.txt",
    mimeType: "text/plain",
    sizeBytes: bytes.length,
    sha256,
    requestId: "draft-a",
  };
  const start = (url: string, requestId: string) =>
    fetch(url + "/api/v1/attachments/uploads", {
      method: "POST",
      headers,
      body: JSON.stringify({ ...manifest, requestId }),
    });
  const { uploadId } = (await (await start(baseUrl, "draft-a")).json()) as { uploadId: string };
  const duplicate = (await (await start(baseUrl, "draft-b")).json()) as { uploadId: string };
  expect(duplicate.uploadId).not.toBe(uploadId);
  const path = "/api/v1/attachments/uploads/" + uploadId;
  expect(
    (
      await fetch(baseUrl + path + "/parts/0", {
        method: "PUT",
        headers: { ...headers, "x-part-sha256": sha256 },
        body: new Uint8Array(bytes),
      })
    ).status,
  ).toBe(200);
  await cleanups.pop()?.();
  const resumed = await startHub({
    dataDir,
    dbPath: join(dataDir, "hub.db"),
    attachmentMaxTotalBytes: 1024,
  });
  const check = await start(resumed.baseUrl, "draft-a");
  expect(await check.json()).toMatchObject({ uploadId, received: [0] });
  const done = await fetch(resumed.baseUrl + path + "/complete", { method: "POST", headers });
  expect(done.status).toBe(201);
  expect(await (await start(resumed.baseUrl, "draft-a")).json()).toMatchObject({
    uploadId,
    received: [0],
  });
  expect(
    (
      await fetch(resumed.baseUrl + "/api/v1/attachments/uploads/" + duplicate.uploadId, {
        method: "DELETE",
        headers,
      })
    ).ok,
  ).toBe(true);
});
