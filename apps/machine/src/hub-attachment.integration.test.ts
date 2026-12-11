import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ATTACHMENT_MACHINE_TTL_MS,
  type AttachmentMetadata,
  attachmentUploadResponseSchema,
  type JsonObject,
  sessionCreateResultSchema,
  sessionPromptResultSchema,
} from "@koto/protocol";
import {
  createKotoError,
  KotoTransportError,
  LocalLoopbackAdapter,
  StreamMux,
  sessionChannel,
  WssServerAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { saveHubCredentials } from "./hub-credentials.ts";
import { ensureMachineDirectories, resolveMachinePaths } from "./paths.ts";

const FAKE_ACP_SERVER = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "harness/fake-acp-server.mjs",
);

interface FakeHubAttachmentEntry {
  readonly metadata: AttachmentMetadata;
  data: Buffer | null;
}

class FakeHubServer {
  readonly expectedToken = "koto_m_0123456789abcdef_MachineTestCredentialSecretValue123456";
  readonly attachments = new Map<string, FakeHubAttachmentEntry>();
  readonly uploadRequests: Array<{ readonly attachmentId?: string; readonly sizeBytes: number }> =
    [];
  readonly downloadRequests: string[] = [];

  uploadDelayMs = 0;
  failNextUploads = 0;
  oversizedResponseForId: string | null = null;
  oversizedResponseBytes = 0;

  private httpServer: ReturnType<typeof createHttpServer> | null = null;
  private wssAdapter: WssServerAdapter | null = null;
  private port = 0;

  get httpUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.port}/ws`;
  }

  seedAttachment(input: {
    readonly attachmentId: string;
    readonly filename: string;
    readonly mimeType: string;
    readonly data: Buffer | null;
    readonly status?: "available" | "expired";
    readonly textPreview?: string;
  }): AttachmentMetadata {
    const nowIso = "2026-12-10T10:00:00.000Z";
    const expiresIso = "2027-01-09T10:00:00.000Z";
    const sha256 = createHash("sha256")
      .update(input.data ?? Buffer.from("expired-original"))
      .digest("hex");
    const metadata: AttachmentMetadata = {
      attachmentId: input.attachmentId,
      filename: input.filename,
      mimeType: input.mimeType,
      kind: input.mimeType.startsWith("image/")
        ? "image"
        : input.mimeType.startsWith("text/")
          ? "text"
          : "file",
      sizeBytes: input.data?.length ?? 128,
      sha256,
      status: input.status ?? "available",
      ...(input.textPreview !== undefined ? { textPreview: input.textPreview } : {}),
      createdAt: nowIso,
      expiresAt: expiresIso,
      ...(input.status === "expired" ? { expiredAt: "2026-12-11T00:00:00.000Z" } : {}),
      lastAccessedAt: nowIso,
    };
    this.attachments.set(input.attachmentId, { metadata, data: input.data });
    return metadata;
  }

  async start(preferredPort = 0): Promise<void> {
    this.wssAdapter = new WssServerAdapter({
      host: "127.0.0.1",
      port: preferredPort,
      path: ["/ws"],
      auth: {
        verifyToken: (token) => token === this.expectedToken,
      },
      originPolicy: { allowMissingOrigin: true },
      handshake: {
        role: "hub",
        epochId: "fake-hub-epoch-1",
        allowedPeerRoles: ["machine"],
        capabilities: ["stream-mux", "machine-sync", "attachments"],
      },
    });

    this.wssAdapter.onConnection((conn) => {
      const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
      mux.onRequest(async (req) => {
        if (req.method === "hub.machine.sync.hello") {
          return {
            hubEpochId: "fake-hub-epoch-1",
            hubSeq: 1,
            machineEpochId: String((req.params as JsonObject | undefined)?.epochId ?? "ep-1"),
            ackedMachineSeq: 0,
            ackedSessionSeqs: {},
            needsFullBackfill: false,
          };
        }
        if (req.method === "hub.machine.sync.push") {
          return {
            hubEpochId: "fake-hub-epoch-1",
            hubSeq: 1,
            ackedMachineSeq: 0,
            ackedSessionSeqs: {},
            acceptedCount: 0,
            duplicateCount: 0,
          };
        }
        return {};
      });
    });

    this.httpServer = createHttpServer((req, res) => {
      void this.handleHttp(req, res);
    });

    this.httpServer.on("upgrade", (req, socket, head) => {
      if (this.wssAdapter !== null) {
        void this.wssAdapter.handleUpgrade(req, socket, head);
      }
    });

    await new Promise<void>((resolveFn, rejectFn) => {
      const srv = this.httpServer;
      if (srv === null) {
        rejectFn(new Error("HTTP server not created"));
        return;
      }
      srv.once("error", rejectFn);
      srv.listen(preferredPort, "127.0.0.1", () => {
        const addr = srv.address() as AddressInfo;
        this.port = addr.port;
        resolveFn();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.wssAdapter !== null) {
      await this.wssAdapter.close();
      this.wssAdapter = null;
    }
    if (this.httpServer !== null) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolveFn) => {
        srv.close(() => resolveFn());
        srv.closeAllConnections?.();
      });
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${this.expectedToken}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: createKotoError("unauthorized", "Invalid Bearer token", false),
        }),
      );
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/api/v1/attachments") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const data = Buffer.concat(chunks);
      const attachmentId = String(req.headers["x-koto-attachment-id"] ?? `hub-${Date.now()}`);
      this.uploadRequests.push({ attachmentId, sizeBytes: data.length });

      if (this.uploadDelayMs > 0) {
        await new Promise((r) => setTimeout(r, this.uploadDelayMs));
      }
      if (this.failNextUploads > 0) {
        this.failNextUploads -= 1;
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: createKotoError("internal_error", "Transient Hub outage", true),
          }),
        );
        return;
      }

      const rawName = String(req.headers["x-koto-filename"] ?? "file.bin");
      const filename = decodeURIComponent(rawName);
      const mimeType = String(req.headers["content-type"] ?? "application/octet-stream");
      const sha256 = createHash("sha256").update(data).digest("hex");
      const existing = this.attachments.get(attachmentId);
      if (existing !== undefined && existing.metadata.sha256 === sha256) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ attachment: existing.metadata }));
        return;
      }
      const meta = this.seedAttachment({
        attachmentId,
        filename,
        mimeType,
        data,
        status: "available",
      });
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ attachment: meta }));
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/v1/attachments/")) {
      const attachmentId = decodeURIComponent(url.pathname.slice("/api/v1/attachments/".length));
      this.downloadRequests.push(attachmentId);

      if (this.oversizedResponseForId === attachmentId) {
        const big = Buffer.alloc(this.oversizedResponseBytes, 0x58);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "X-Koto-Filename": "too-large.bin",
          "Content-Length": String(big.length),
        });
        res.end(big);
        return;
      }

      const entry = this.attachments.get(attachmentId);
      if (entry === undefined) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: createKotoError("not_found", `Attachment "${attachmentId}" not found`, false, {
              reason: "attachment_not_found",
              attachmentId,
            }),
          }),
        );
        return;
      }

      if (entry.metadata.status === "expired" || entry.data === null) {
        res.writeHead(410, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: createKotoError(
              "not_found",
              `Attachment "${attachmentId}" expired on Hub`,
              false,
              {
                reason: "attachment_expired",
                attachmentId,
              },
            ),
            attachment: entry.metadata,
          }),
        );
        return;
      }

      res.writeHead(200, {
        "Content-Type": entry.metadata.mimeType,
        "Content-Length": String(entry.data.length),
        "X-Koto-Filename": encodeURIComponent(entry.metadata.filename),
        "X-Koto-Attachment-Id": entry.metadata.attachmentId,
        "X-Koto-Attachment-Sha256": entry.metadata.sha256,
        ETag: `"${entry.metadata.sha256}"`,
      });
      res.end(entry.data);
      return;
    }

    res.writeHead(404);
    res.end();
  }
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

const tempDirs: string[] = [];
const cleanups: Array<() => unknown> = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeTestHubCredentials(baseDir: string, hub: FakeHubServer, machineId = "mach-test-1") {
  const paths = resolveMachinePaths(baseDir);
  ensureMachineDirectories(paths);
  saveHubCredentials(
    paths.hubCredentialsPath,
    {
      hubId: "fake-hub-1",
      hubUrl: hub.httpUrl,
      wsUrl: hub.wsUrl,
      deviceId: machineId,
      credential: hub.expectedToken,
      epochId: "fake-hub-epoch-1",
      enrolledAt: "2026-12-10T10:00:00.000Z",
    },
    { force: true, diskSpaceCheck: false },
  );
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

describe("koto-machine Hub attachment async backup & cross-machine outbound fetch", () => {
  it("backs up local loopback attachments asynchronously to Hub without blocking local uploads and retries idempotently after failure/reconnect", async () => {
    const hub = new FakeHubServer();
    await hub.start();
    cleanups.push(() => hub.stop());

    // Simulate slow Hub response (300ms) and one transient 503 failure
    hub.uploadDelayMs = 250;
    hub.failNextUploads = 1;

    const baseDir = createTempDir("koto-mach-backup-");
    writeTestHubCredentials(baseDir, hub);

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      attachmentCleanupIntervalMs: 0,
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100 },
      hubAttachmentBackupYieldMs: 5,
      hubAttachmentBackupRetryDelayMs: 40,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      },
    });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }));

    const discovery = await daemon.start();
    await daemon.waitForHubSynced(5_000);
    const httpBase = `http://${discovery.host}:${discovery.port}`;

    // Upload via local loopback — MUST return immediately without blocking on 250ms Hub backup!
    const t0 = Date.now();
    const payload = "local screenshot notes for async hub backup";
    const uploadRes = await fetch(`${httpBase}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${discovery.loopbackToken}`,
        "Content-Type": "text/plain",
        "X-Koto-Filename": "local-note.txt",
        "X-Koto-Attachment-Source": "paste_text",
      },
      body: payload,
    });
    const elapsedMs = Date.now() - t0;
    expect(uploadRes.status).toBe(201);
    // Must complete well before the 250ms Hub delay!
    expect(elapsedMs).toBeLessThan(200);

    const uploaded = attachmentUploadResponseSchema.parse(await uploadRes.json());
    const attachmentId = uploaded.attachment.attachmentId;

    // Wait for background retry to succeed on Hub preserving the exact same attachmentId
    await waitForCondition(() => hub.attachments.has(attachmentId), 5_000);

    const hubEntry = hub.attachments.get(attachmentId);
    expect(hubEntry?.metadata.attachmentId).toBe(attachmentId);
    expect(hubEntry?.metadata.filename).toBe("local-note.txt");
    expect(hubEntry?.metadata.sha256).toBe(uploaded.attachment.sha256);
    expect(hubEntry?.data?.toString("utf8")).toBe(payload);

    // Local store marks attachment as synced
    await waitForCondition(
      () => daemon.getStore().getAttachment(attachmentId)?.hubBackupStatus === "synced",
      3_000,
    );
    expect(hub.uploadRequests.filter((r) => r.attachmentId === attachmentId).length).toBe(2);

    // Now test offline upload -> Hub restart/reconnect triggers automatic pending backup
    const savedPort = new URL(hub.httpUrl).port;
    await hub.stop();
    hub.uploadDelayMs = 0;
    hub.failNextUploads = 0;

    // Wait for machine to notice Hub disconnect
    await waitForCondition(() => daemon.getHubSyncClient()?.isSynced === false, 3_000);

    const offlinePayload = "uploaded while hub was unreachable";
    const offlineUploadRes = await fetch(`${httpBase}/api/v1/attachments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${discovery.loopbackToken}`,
        "Content-Type": "text/plain",
        "X-Koto-Filename": "offline.txt",
      },
      body: offlinePayload,
    });
    expect(offlineUploadRes.status).toBe(201);
    const offlineUploaded = attachmentUploadResponseSchema.parse(await offlineUploadRes.json());
    const offlineId = offlineUploaded.attachment.attachmentId;
    expect(daemon.getStore().getAttachment(offlineId)?.hubBackupStatus).toBe("pending");

    // Bring Hub back on the same port -> Machine reconnects & backs up pending attachment
    await hub.start(Number.parseInt(savedPort, 10));
    await waitForCondition(() => daemon.getHubSyncClient()?.isSynced === true, 5_000);
    await waitForCondition(() => hub.attachments.has(offlineId), 5_000);

    expect(hub.attachments.get(offlineId)?.data?.toString("utf8")).toBe(offlinePayload);
    await waitForCondition(
      () => daemon.getStore().getAttachment(offlineId)?.hubBackupStatus === "synced",
      3_000,
    );
  });

  it("fetches missing cross-machine Hub attachments into ~/.koto/tmp/attachments/ for Harness consumption and enforces 7-day local TTL", async () => {
    const hub = new FakeHubServer();
    await hub.start();
    cleanups.push(() => hub.stop());

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const textBytes = Buffer.from("cross-machine trace log payload", "utf8");
    hub.seedAttachment({
      attachmentId: "hub-att-img-1",
      filename: "remote-shot.png",
      mimeType: "image/png",
      data: pngBytes,
    });
    hub.seedAttachment({
      attachmentId: "hub-att-txt-1",
      filename: "remote-log.txt",
      mimeType: "text/plain",
      data: textBytes,
    });

    const baseDir = createTempDir("koto-mach-fetch-");
    const projectDir = join(baseDir, "repo");
    mkdirSync(projectDir, { recursive: true });
    writeTestHubCredentials(baseDir, hub);

    let fakeNowMs = Date.parse("2026-12-10T10:00:00.000Z");
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      attachmentCleanupIntervalMs: 0,
      attachmentNow: () => fakeNowMs,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      },
    });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }));

    const discovery = await daemon.start();
    await daemon.waitForHubSynced(5_000);

    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
      handshake: { role: "client", capabilities: ["stream-mux", "sessions", "attachments"] },
    });
    const conn = await adapter.connect();
    const mux = new StreamMux(conn.channel);
    cleanups.push(() => {
      mux.close();
      conn.close();
    });

    const regRes = (await mux.request(
      "project.register",
      { rootPath: projectDir, name: "Cross Machine Repo" },
      { clientActionId: "act-reg-fetch" },
    )) as { project: { projectId: string } };
    const projectId = regRes.project.projectId;

    const createRes = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        {
          projectId,
          harnessId: "antigravity",
          title: "Remote Attachment Session",
        },
        { clientActionId: "act-create-fetch" },
      ),
    );
    const sessionId = createRes.session.sessionId;
    await mux.subscribe({ id: "sub-fetch", channel: sessionChannel(sessionId) });

    let assistantText = "";
    let resolveDone!: () => void;
    const turnDone = new Promise<void>((r) => {
      resolveDone = r;
    });
    mux.onEvent((frame) => {
      if (frame.channel !== sessionChannel(sessionId)) return;
      if (frame.event === "session.assistant_message") {
        assistantText = String(frame.payload.text ?? "");
      }
      if (frame.event === "session.turn.completed") {
        resolveDone();
      }
    });

    // Neither attachment exists locally yet — Machine MUST fetch them over outbound HTTP from Hub!
    expect(daemon.getStore().getAttachment("hub-att-img-1")).toBeUndefined();
    expect(daemon.getStore().getAttachment("hub-att-txt-1")).toBeUndefined();

    const promptRes = sessionPromptResultSchema.parse(
      await mux.request(
        "session.prompt",
        {
          sessionId,
          prompt: "ECHO_ATTACHMENTS check remote files",
          attachmentIds: ["hub-att-img-1", "hub-att-txt-1"],
        },
        { clientActionId: "act-prompt-remote" },
      ),
    );
    expect(promptRes.turn.attachments).toHaveLength(2);
    expect(promptRes.turn.attachments?.[0]?.filename).toBe("remote-shot.png");
    expect(promptRes.turn.attachments?.[1]?.filename).toBe("remote-log.txt");

    await turnDone;

    // Verify Fake ACP received BOTH attachments seamlessly from local tmp path
    expect(assistantText.startsWith("ATTACHMENTS:")).toBe(true);
    const blocks = JSON.parse(assistantText.slice("ATTACHMENTS:".length)) as Array<
      Record<string, unknown>
    >;
    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(blocks[2]).toMatchObject({
      type: "resource",
      mimeType: "text/plain",
      hasText: true,
      textLength: textBytes.length,
    });

    // Verify downloaded blobs are persisted in ~/.koto/tmp/attachments with 0600 mode and hubBackupStatus='not_needed'
    const imgLocalPath = join(daemon.paths.tmpAttachmentsDir, "hub-att-img-1.blob");
    expect(existsSync(imgLocalPath)).toBe(true);
    expect(statSync(imgLocalPath).mode & 0o777).toBe(0o600);
    expect(daemon.getStore().getAttachment("hub-att-img-1")?.origin).toBe("hub");
    expect(daemon.getStore().getAttachment("hub-att-img-1")?.hubBackupStatus).toBe("not_needed");
    // Fetched Hub attachments must NOT be uploaded back to Hub
    expect(hub.uploadRequests).toHaveLength(0);

    // Advance clock past 7-day local TTL -> local temp files are cleaned up
    fakeNowMs += ATTACHMENT_MACHINE_TTL_MS + 60_000;
    const swept = daemon.getAttachmentManager().sweepExpired(fakeNowMs);
    expect(swept).toBe(2);
    expect(existsSync(imgLocalPath)).toBe(false);
  });

  it("handles expired Hub attachments (410 Gone), path traversal IDs, and oversized outbound payloads gracefully", async () => {
    const hub = new FakeHubServer();
    await hub.start();
    cleanups.push(() => hub.stop());

    hub.seedAttachment({
      attachmentId: "hub-att-expired",
      filename: "ancient-crash.log",
      mimeType: "text/plain",
      data: null,
      status: "expired",
      textPreview: "Old stack trace...",
    });
    hub.oversizedResponseForId = "hub-att-huge";
    hub.oversizedResponseBytes = 2048;

    const baseDir = createTempDir("koto-mach-err-");
    const projectDir = join(baseDir, "repo");
    mkdirSync(projectDir, { recursive: true });
    writeTestHubCredentials(baseDir, hub);

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      attachmentCleanupIntervalMs: 0,
      attachmentMaxFileBytes: 1024, // 1 KiB limit for fast deterministic test
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      },
    });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 500 }));

    const discovery = await daemon.start();
    await daemon.waitForHubSynced(5_000);

    // 1. Expired Hub attachment (410 Gone) -> structured attachment_expired error with metadata placeholder, no crash
    try {
      await daemon.getAttachmentManager().resolveForTurn(["hub-att-expired"]);
      expect.fail("Expected expired Hub attachment to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(KotoTransportError);
      const kotoErr = (err as KotoTransportError).kotoError;
      expect(kotoErr.code).toBe("invalid_request");
      expect(kotoErr.details?.reason).toBe("attachment_expired");
      expect(kotoErr.details?.attachmentId).toBe("hub-att-expired");
      expect(kotoErr.details?.attachment).toMatchObject({
        attachmentId: "hub-att-expired",
        filename: "ancient-crash.log",
        status: "expired",
      });
    }
    // Expired placeholder is preserved locally too without any blob file on disk
    expect(daemon.getStore().getAttachment("hub-att-expired")?.metadata.status).toBe("expired");
    expect(existsSync(join(daemon.paths.tmpAttachmentsDir, "hub-att-expired.blob"))).toBe(false);

    // 2. Path traversal attachmentId is rejected BEFORE hitting Hub or disk
    const beforeDownloadCount = hub.downloadRequests.length;
    await expect(
      daemon.getAttachmentManager().resolveForTurn(["../etc/passwd"]),
    ).rejects.toMatchObject({
      kotoError: {
        code: "invalid_request",
        details: { reason: "invalid_attachment_id" },
      },
    });
    expect(hub.downloadRequests.length).toBe(beforeDownloadCount);

    // 3. Oversized Hub response (> maxFileBytes) is rejected and NEVER saved to disk
    await expect(
      daemon.getAttachmentManager().resolveForTurn(["hub-att-huge"]),
    ).rejects.toMatchObject({
      kotoError: {
        code: "invalid_request",
        details: { reason: "file_too_large" },
      },
    });
    expect(existsSync(join(daemon.paths.tmpAttachmentsDir, "hub-att-huge.blob"))).toBe(false);
    expect(daemon.getStore().getAttachment("hub-att-huge")).toBeUndefined();

    // Daemon stays healthy & responsive after all error cases
    expect(daemon.getStatus()).toBe("online");
    expect(discovery.port).toBeGreaterThan(0);
  });
});
