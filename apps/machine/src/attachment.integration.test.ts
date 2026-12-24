import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ATTACHMENT_MACHINE_TTL_MS,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_REQUEST_BODY_BYTES,
  attachmentErrorResponseSchema,
  attachmentUploadResponseSchema,
  sessionAssistantMessagePayloadSchema,
  sessionCreateResultSchema,
  sessionPromptResultSchema,
  sessionSnapshotSchema,
} from "@koto/protocol";
import {
  LocalLoopbackAdapter,
  StreamMux,
  sessionChannel,
  uploadAttachmentParts,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { captureReplyImages } from "./reply-images.ts";

const FAKE_ACP_SERVER = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "harness/fake-acp-server.mjs",
);

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("koto-machine HTTP Blob attachments, 7-day TTL reclamation, and ACP passthrough", () => {
  it("enforces Bearer auth, 10 MiB file limit, 12 MiB body limit, and 0700/0600 local permissions", async () => {
    const baseDir = createTempDir("koto-att-auth-");
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      attachmentCleanupIntervalMs: 0,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      },
    });

    const discovery = await daemon.start();
    const httpBase = `http://${discovery.host}:${discovery.port}`;

    try {
      // 1. Reject unauthenticated and wrong-token uploads & downloads
      const unauthUpload = await fetch(`${httpBase}/api/v1/attachments`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "hello",
      });
      expect(unauthUpload.status).toBe(401);

      const wrongTokenUpload = await fetch(`${httpBase}/api/v1/attachments`, {
        method: "POST",
        headers: {
          Authorization: "Bearer wrong-token",
          "Content-Type": "text/plain",
        },
        body: "hello",
      });
      expect(wrongTokenUpload.status).toBe(401);

      // 2. Valid raw binary upload + download round-trip
      const payloadText = "hello from koto attachment\nline 2";
      const uploadRes = await fetch(`${httpBase}/api/v1/attachments`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${discovery.loopbackToken}`,
          "Content-Type": "text/plain",
          "X-Koto-Filename": encodeURIComponent("notes.txt"),
          "X-Koto-Attachment-Source": "paste_text",
        },
        body: payloadText,
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = attachmentUploadResponseSchema.parse(await uploadRes.json());
      expect(uploaded.attachment.filename).toBe("notes.txt");
      expect(uploaded.attachment.mimeType).toBe("text/plain");
      expect(uploaded.attachment.kind).toBe("text");
      expect(uploaded.attachment.source).toBe("paste_text");
      expect(uploaded.attachment.status).toBe("available");
      expect(uploaded.attachment.sizeBytes).toBe(Buffer.byteLength(payloadText, "utf8"));
      expect(uploaded.attachment.textPreview).toContain("hello from koto attachment");

      // Verify protected directory (0700) and file (0600) permissions
      const dirMode = statSync(daemon.paths.tmpAttachmentsDir).mode & 0o777;
      expect(dirMode).toBe(0o700);
      const blobPath = join(
        daemon.paths.tmpAttachmentsDir,
        `${uploaded.attachment.attachmentId}.blob`,
      );
      expect(existsSync(blobPath)).toBe(true);
      expect(statSync(blobPath).mode & 0o777).toBe(0o600);

      // Unauthenticated GET must fail with 401
      const unauthGet = await fetch(
        `${httpBase}/api/v1/attachments/${uploaded.attachment.attachmentId}`,
      );
      expect(unauthGet.status).toBe(401);

      // Authenticated GET returns exact bytes
      const downloadRes = await fetch(
        `${httpBase}/api/v1/attachments/${uploaded.attachment.attachmentId}`,
        {
          headers: { Authorization: `Bearer ${discovery.loopbackToken}` },
        },
      );
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers.get("content-type")).toBe("text/plain");
      expect(await downloadRes.text()).toBe(payloadText);

      // 2b. Non-ASCII (Chinese) filename upload + RFC 5987 download must not 500
      const cjkText = "中文附件内容检查\n";
      const cjkUploadRes = await fetch(`${httpBase}/api/v1/attachments`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${discovery.loopbackToken}`,
          "Content-Type": "text/plain",
          "X-Koto-Filename": encodeURIComponent("本地测试报告.txt"),
          "X-Koto-Attachment-Source": "upload",
        },
        body: cjkText,
      });
      expect(cjkUploadRes.status).toBe(201);
      const cjkUploaded = attachmentUploadResponseSchema.parse(await cjkUploadRes.json());
      expect(cjkUploaded.attachment.filename).toBe("本地测试报告.txt");
      const cjkDownloadRes = await fetch(
        `${httpBase}/api/v1/attachments/${cjkUploaded.attachment.attachmentId}`,
        {
          headers: { Authorization: `Bearer ${discovery.loopbackToken}` },
        },
      );
      expect(cjkDownloadRes.status).toBe(200);
      expect(cjkDownloadRes.headers.get("content-disposition")).toContain(
        `filename*=UTF-8''${encodeURIComponent("本地测试报告.txt")}`,
      );
      expect(await cjkDownloadRes.text()).toBe(cjkText);

      // 3. Multipart upload also works
      const form = new FormData();
      form.append("file", new Blob(["multipart-body"], { type: "text/plain" }), "part.txt");
      form.append("source", "upload");
      const mpRes = await fetch(`${httpBase}/api/v1/attachments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${discovery.loopbackToken}` },
        body: form,
      });
      expect(mpRes.status).toBe(201);
      const mpUploaded = attachmentUploadResponseSchema.parse(await mpRes.json());
      expect(mpUploaded.attachment.filename).toBe("part.txt");
      expect(mpUploaded.attachment.sizeBytes).toBe(Buffer.byteLength("multipart-body", "utf8"));

      // 4. Reject single file > 10 MiB (but <= 12 MiB body cap)
      const overTenMiB = Buffer.alloc(ATTACHMENT_MAX_FILE_BYTES + 1, 0x61);
      const overFileRes = await fetch(`${httpBase}/api/v1/attachments`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${discovery.loopbackToken}`,
          "Content-Type": "application/octet-stream",
          "X-Koto-Filename": "too-big.bin",
        },
        body: overTenMiB,
      });
      expect(overFileRes.status).toBe(413);
      const overFileErr = attachmentErrorResponseSchema.parse(await overFileRes.json());
      expect(overFileErr.error.code).toBe("invalid_request");
      expect(overFileErr.error.details?.reason).toBe("file_too_large");

      // 5. Reject request body > 12 MiB
      const overTwelveMiB = Buffer.alloc(ATTACHMENT_MAX_REQUEST_BODY_BYTES + 1024, 0x62);
      const overBodyRes = await fetch(`${httpBase}/api/v1/attachments`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${discovery.loopbackToken}`,
          "Content-Type": "application/octet-stream",
          "X-Koto-Filename": "huge.bin",
        },
        body: overTwelveMiB,
      });
      expect(overBodyRes.status).toBe(413);
      const overBodyErr = attachmentErrorResponseSchema.parse(await overBodyRes.json());
      expect(overBodyErr.error.code).toBe("invalid_request");
      expect(overBodyErr.error.details?.reason).toBe("request_body_too_large");
    } finally {
      await daemon.shutdown({ drainTimeoutMs: 500 });
    }
  });

  async function openImageSession(now: () => number = Date.now) {
    const baseDir = createTempDir("koto-att-e2e-");
    const projectDir = join(baseDir, "repo");
    mkdirSync(projectDir, { recursive: true });

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      attachmentCleanupIntervalMs: 0,
      attachmentNow: now,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      },
    });

    const discovery = await daemon.start();
    const httpBase = `http://${discovery.host}:${discovery.port}`;

    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
      handshake: { role: "client", capabilities: ["stream-mux", "sessions", "attachments"] },
    });
    const conn = await adapter.connect();
    const mux = new StreamMux(conn.channel);

    try {
      const regRes = await mux.request(
        "project.register",
        {
          rootPath: projectDir,
          name: "Attachment Repo",
        },
        { clientActionId: "act-reg-1" },
      );
      const projectId = (regRes as { project: { projectId: string } }).project.projectId;

      const createRes = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          {
            projectId,
            harnessId: "antigravity",
            title: "Attachment Session",
          },
          { clientActionId: "act-create-1" },
        ),
      );
      const sessionId = createRes.session.sessionId;

      return { daemon, conn, discovery, httpBase, projectDir, baseDir, mux, sessionId };
    } catch (error) {
      mux.close();
      conn.close();
      await daemon.shutdown({ drainTimeoutMs: 500 });
      throw error;
    }
  }

  it("retains valid Markdown images inside and outside the workspace after originals disappear", async () => {
    const { daemon, conn, discovery, httpBase, projectDir, baseDir, mux, sessionId } =
      await openImageSession();
    try {
      const bytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
      // 1x1 JPEG bytes saved under a .png filename (common from web/rembg exports).
      const jpegBytes = Buffer.from(
        "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
        "base64",
      );
      const image = join(projectDir, "result 1.png");
      const hiddenTmp = join(baseDir, ".koto", "tmp", "device-icons");
      mkdirSync(hiddenTmp, { recursive: true });
      const outside = join(hiddenTmp, "icons.png");
      const mismatched = join(hiddenTmp, "rembg.png");
      const relativeOutside = join(baseDir, "outside.png");
      writeFileSync(image, bytes);
      writeFileSync(outside, bytes);
      writeFileSync(mismatched, jpegBytes);
      writeFileSync(relativeOutside, bytes);
      writeFileSync(join(projectDir, "code.png"), bytes);
      writeFileSync(join(projectDir, "vector.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
      const tempMessage = {
        kind: "text",
        itemId: "temp",
        afterSeq: 0,
        firstChunk: 1,
        text: "![图](" + outside + ") ![伪png](" + mismatched + ") ![矢量](vector.svg)",
      };
      const born = statSync(outside).birthtimeMs;
      const capture = (started: number) =>
        captureReplyImages(daemon.getAttachmentManager(), [tempMessage], projectDir, started);
      // Outside-workspace images in hidden dirs & JPEG-in-PNG are captured regardless of birthtime; SVG stays excluded.
      const capturedTemp = capture(born + 60_000).get("temp");
      expect(capturedTemp?.attachments).toHaveLength(2);
      expect(capturedTemp?.attachments[1]?.mimeType).toBe("image/jpeg");
      writeFileSync(join(projectDir, "fake.png"), "not a picture");
      symlinkSync(outside, join(projectDir, "link.png"));
      await mux.subscribe({ id: "image", channel: sessionChannel(sessionId) });
      const done = new Promise<void>((resolve) =>
        mux.onEvent((frame) => {
          if (frame.event === "session.turn.completed") resolve();
        }),
      );
      await mux.request(
        "session.prompt",
        {
          sessionId,
          prompt:
            "![one](result%201.png) ![repeat](result%201.png) ![link](link.png) ![bad](fake.png) ![outside](../outside.png) `![code](code.png)`",
        },
        { clientActionId: "image-prompt" },
      );
      await done;
      rmSync(image);
      rmSync(outside);
      rmSync(relativeOutside);
      const snap = sessionSnapshotSchema.parse(
        await mux.request("session.snapshot", { sessionId }),
      );
      const payload = sessionAssistantMessagePayloadSchema.parse(
        snap.recentEvents.find((e) => e.event === "session.assistant_message")?.payload,
      );
      expect(payload.attachments).toHaveLength(3);
      const [first, linked, relOut] = payload.attachments ?? [];
      expect(payload.imageRefs).toEqual([
        { offset: payload.text.indexOf("![one]"), attachmentId: first?.attachmentId },
        { offset: payload.text.indexOf("![repeat]"), attachmentId: first?.attachmentId },
        { offset: payload.text.indexOf("![link]"), attachmentId: linked?.attachmentId },
        { offset: payload.text.indexOf("![outside]"), attachmentId: relOut?.attachmentId },
      ]);
      const response = await fetch(httpBase + "/api/v1/attachments/" + first?.attachmentId, {
        headers: { Authorization: "Bearer " + discovery.loopbackToken },
      });
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      daemon.getAttachmentManager().sweepExpired(Date.now() + ATTACHMENT_MACHINE_TTL_MS + 1000);
      const expired = sessionSnapshotSchema.parse(
        await mux.request("session.snapshot", { sessionId }),
      );
      expect(
        expired.recentEvents.find((e) => e.event === "session.assistant_message")?.payload
          .attachments,
      ).toMatchObject([{ status: "expired" }, { status: "expired" }, { status: "expired" }]);
    } finally {
      mux.close();
      conn.close();
      await daemon.shutdown({ drainTimeoutMs: 500 });
    }
  });

  it("accepts six attachments per message, passes image & text attachments to ACP, and preserves expired metadata placeholder after 7-day TTL cleanup", async () => {
    let fakeNowMs = Date.parse("2026-12-01T10:00:00.000Z");
    const { daemon, conn, discovery, httpBase, mux, sessionId } = await openImageSession(
      () => fakeNowMs,
    );
    try {
      // Six attachments, including one larger than the legacy single-request budget.
      const uploadedIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        const image = i % 2 === 0;
        const res = await fetch(`${httpBase}/api/v1/attachments`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${discovery.loopbackToken}`,
            "Content-Type": image ? "image/png" : "text/plain",
            "X-Koto-Filename": i === 2 ? "path.png" : image ? "shot.png" : `log-${i}.txt`,
            "X-Koto-Attachment-Source": image ? "paste_image" : "paste_text",
          },
          body: image
            ? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(i).fill(0)])
            : `log content #${i}`,
        });
        expect(res.status).toBe(201);
        const parsed = attachmentUploadResponseSchema.parse(await res.json());
        uploadedIds.push(parsed.attachment.attachmentId);
      }

      const large = Buffer.alloc(11 * 1024 * 1024, 65);
      const response = await uploadAttachmentParts({
        url: httpBase + "/api/v1/attachments",
        token: discovery.loopbackToken,
        filename: "large.bin",
        mimeType: "application/octet-stream",
        sizeBytes: large.length,
        sha256: createHash("sha256").update(large).digest("hex"),
        read: async (start, length) => large.subarray(start, start + length),
      });
      uploadedIds.push(
        attachmentUploadResponseSchema.parse(await response.json()).attachment.attachmentId,
      );
      await mux.subscribe({ id: "sub-1", channel: sessionChannel(sessionId) });

      let completedTurnText = "";
      let resolveTurnDone!: () => void;
      const turnDone = new Promise<void>((resolveFn) => {
        resolveTurnDone = resolveFn;
      });

      mux.onEvent((frame) => {
        if (frame.channel !== sessionChannel(sessionId)) return;
        if (frame.event === "session.assistant_message") {
          completedTurnText = String(frame.payload.text ?? "");
        }
        if (frame.event === "session.turn.completed") {
          resolveTurnDone();
        }
      });

      const inline = `[shot.png](koto-attachment://file/${uploadedIds[4]})ECHO_ATTACHMENTS inspect [shot.png](koto-attachment://file/${uploadedIds[0]}) and [ref](koto-attachment://file/unknown) [path.png](koto-attachment://file/${uploadedIds[2]} "path:dir/path.png") end`;
      const promptRes = sessionPromptResultSchema.parse(
        await mux.request(
          "session.prompt",
          {
            sessionId,
            prompt: inline,
            attachmentIds: uploadedIds,
          },
          { clientActionId: "act-prompt-1" },
        ),
      );
      expect(promptRes.turn.prompt).toBe(inline);
      expect(promptRes.turn.attachments).toHaveLength(6);
      expect(promptRes.turn.attachments?.[0]?.kind).toBe("image");
      expect(promptRes.turn.attachments?.[1]?.kind).toBe("text");

      await turnDone;

      expect(completedTurnText.startsWith("ATTACHMENTS:")).toBe(true);
      const blocks = JSON.parse(completedTurnText.slice("ATTACHMENTS:".length)) as Array<
        Record<string, unknown>
      >;
      expect(blocks).toHaveLength(9);
      expect(blocks[8]).toMatchObject({ type: "text", text: expect.stringContaining("large.bin") });
      expect(blocks[0]).toMatchObject({ type: "image", mimeType: "image/png" });
      expect(blocks[1]).toEqual({ type: "text", text: "ECHO_ATTACHMENTS inspect " });
      expect(blocks[2]).toMatchObject({ type: "image", mimeType: "image/png" });
      expect(blocks[0]?.dataLength).toBe(16);
      expect(blocks[2]?.dataLength).toBe(12);
      expect(blocks[3]).toEqual({ type: "text", text: " and ref [path.png](dir/path.png)" });
      expect(blocks[4]).toMatchObject({ type: "image" });
      expect(blocks[5]).toEqual({ type: "text", text: " end" });
      expect(blocks[6]).toMatchObject({
        type: "resource",
        mimeType: "text/plain",
        hasText: true,
        textLength: "log content #1".length,
      });

      // 3. Advance clock past 7-day TTL and run cleanup sweep
      fakeNowMs += ATTACHMENT_MACHINE_TTL_MS + 60_000;
      const swept = daemon.getAttachmentManager().sweepExpired(fakeNowMs);
      expect(swept).toBe(6);

      // Verify blob files are deleted on disk
      const imgBlobPath = join(daemon.paths.tmpAttachmentsDir, `${uploadedIds[0]}.blob`);
      expect(existsSync(imgBlobPath)).toBe(false);

      // GET returns 410 Gone with expired metadata placeholder
      const expiredGet = await fetch(`${httpBase}/api/v1/attachments/${uploadedIds[0]}`, {
        headers: { Authorization: `Bearer ${discovery.loopbackToken}` },
      });
      expect(expiredGet.status).toBe(410);
      const expiredBody = attachmentErrorResponseSchema.parse(await expiredGet.json());
      expect(expiredBody.error.details?.reason).toBe("attachment_expired");
      expect(expiredBody.attachment?.status).toBe("expired");
      expect(expiredBody.attachment?.filename).toBe("shot.png");
      expect(expiredBody.attachment?.expiredAt).toBeDefined();

      // Session snapshot preserves historical message attachment metadata with expired status
      const snap = sessionSnapshotSchema.parse(
        await mux.request("session.snapshot", { sessionId }),
      );
      const userEvent = snap.recentEvents.find((e) => e.event === "session.user_message");
      expect(userEvent).toBeDefined();
      const eventAttachments = userEvent?.payload.attachments as Array<Record<string, unknown>>;
      expect(eventAttachments).toHaveLength(6);
      expect(eventAttachments[0]).toMatchObject({
        attachmentId: uploadedIds[0],
        filename: "shot.png",
        status: "expired",
      });
      expect(eventAttachments[1]).toMatchObject({
        attachmentId: uploadedIds[1],
        filename: "log-1.txt",
        status: "expired",
        textPreview: "log content #1",
      });
    } finally {
      mux.close();
      conn.close();
      await daemon.shutdown({ drainTimeoutMs: 500 });
    }
  });
});
