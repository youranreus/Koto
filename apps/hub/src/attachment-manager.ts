import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join } from "node:path";
import {
  ATTACHMENT_HUB_MAX_TOTAL_BYTES,
  ATTACHMENT_HUB_TTL_MS,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_REQUEST_BODY_BYTES,
  type AttachmentKind,
  type AttachmentMetadata,
  type AttachmentSource,
  attachmentErrorResponseSchema,
  attachmentSourceSchema,
  attachmentUploadResponseSchema,
  type HubDeviceSummary,
} from "@koto/protocol";
import {
  AttachmentParts,
  createKotoError,
  KotoTransportError,
  type PreparedBlob,
  sendThumbnail,
  streamAttachment,
  withImageInfo,
} from "@koto/transport";
import type { HubStore, StoredHubAttachmentRecord } from "./store.ts";
import { syncEnabled } from "./sync-rollout.ts";

export const DEFAULT_HUB_ATTACHMENT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TEXT_PREVIEW_CHARS = 240;

export interface HubAttachmentManagerOptions {
  readonly store: HubStore;
  readonly storageDir: string;
  readonly maxFileBytes?: number;
  readonly maxRequestBodyBytes?: number;
  readonly ttlMs?: number;
  readonly maxTotalBytes?: number;
  readonly cleanupIntervalMs?: number;
  readonly now?: () => number;
}

export interface HubRetentionSweepResult {
  readonly ttlExpiredCount: number;
  readonly lruEvictedCount: number;
  readonly reclaimedBytes: number;
  readonly totalAvailableBytes: number;
}

class PayloadTooLargeError extends Error {
  readonly limitBytes: number;
  readonly actualBytes?: number;

  constructor(message: string, limitBytes: number, actualBytes?: number) {
    super(message);
    this.name = "PayloadTooLargeError";
    this.limitBytes = limitBytes;
    if (actualBytes !== undefined) {
      this.actualBytes = actualBytes;
    }
  }
}

function writeBlobAtomic(targetPath: string, data: Buffer, storageDir: string): void {
  mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  chmodSync(storageDir, 0o700);
  const tmpPath = join(storageDir, `.tmp-${process.pid}-${randomUUID()}`);
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    let offset = 0;
    while (offset < data.byteLength) {
      offset += writeSync(fd, data, offset, data.byteLength - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath);
      }
    } catch {
      // ignore
    }
    throw err;
  }
}

function sanitizeFilename(raw: string | undefined, mimeType: string): string {
  const trimmed = (raw ?? "").trim();
  const base = trimmed.length > 0 ? basename(trimmed.replaceAll("\\", "/")) : "";
  const cleaned = base.replaceAll(/[\r\n\0]/g, "").trim();
  if (cleaned.length > 0) {
    return cleaned.slice(0, 200);
  }
  const normalizedMime = mimeType.toLowerCase();
  if (normalizedMime === "image/png") return "image.png";
  if (normalizedMime === "image/jpeg") return "image.jpg";
  if (normalizedMime === "image/webp") return "image.webp";
  if (normalizedMime === "image/gif") return "image.gif";
  if (normalizedMime === "text/plain") return "attachment.txt";
  if (normalizedMime === "text/markdown") return "attachment.md";
  if (normalizedMime === "application/json") return "attachment.json";
  return "attachment.bin";
}

const VALID_MIME_TYPE_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;
const UNSAFE_INLINE_MIME_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/ecmascript",
  "application/ecmascript",
  "text/xml",
  "application/xml",
  "application/x-shockwave-flash",
  "text/xsl",
  "application/xslt+xml",
]);

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

function normalizeMimeType(raw: string | undefined): string {
  if (raw === undefined) {
    return "application/octet-stream";
  }
  const withoutControls = stripControlChars(raw);
  const base = withoutControls.split(";")[0]?.trim().toLowerCase() ?? "";
  return VALID_MIME_TYPE_PATTERN.test(base) ? base : "application/octet-stream";
}

function dispositionForMimeType(mimeType: string): "inline" | "attachment" {
  const normalized = normalizeMimeType(mimeType);
  if (
    UNSAFE_INLINE_MIME_TYPES.has(normalized) ||
    normalized.endsWith("+xml") ||
    normalized.endsWith("+html")
  ) {
    return "attachment";
  }
  return "inline";
}

function toAsciiFallbackFilename(filename: string): string {
  let ascii = "";
  for (let i = 0; i < filename.length; i += 1) {
    const code = filename.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    const ch = filename[i] ?? "";
    if (code > 0x7e || ch === '"' || ch === "\\" || ch === ";") {
      ascii += "_";
    } else {
      ascii += ch;
    }
  }
  const trimmed = ascii.trim();
  if (trimmed.length === 0 || /^_+$/.test(trimmed)) {
    return "attachment";
  }
  return trimmed;
}

function encodeRfc5987ValueChars(value: string): string {
  return encodeURIComponent(value).replaceAll(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function formatContentDisposition(disposition: "inline" | "attachment", filename: string): string {
  const asciiFallback = toAsciiFallbackFilename(filename);
  const encodedUtf8 = encodeRfc5987ValueChars(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function inferAttachmentKind(mimeType: string, filename: string): AttachmentKind {
  const mime = normalizeMimeType(mimeType);
  if (mime.startsWith("image/")) {
    return "image";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    mime === "application/x-yaml" ||
    mime === "application/yaml"
  ) {
    return "text";
  }
  const lower = filename.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/.test(lower)) {
    return "image";
  }
  if (
    /\.(txt|md|markdown|json|yaml|yml|toml|xml|csv|log|ts|tsx|js|jsx|swift|py|rs|go|sh|css|html)$/.test(
      lower,
    )
  ) {
    return "text";
  }
  return "file";
}

function extractTextPreview(buffer: Buffer): string | undefined {
  if (buffer.length === 0) {
    return undefined;
  }
  const slice = buffer.subarray(0, Math.min(buffer.length, 2048));
  const text = slice.toString("utf8").replaceAll("\r\n", "\n").trim();
  if (text.length === 0) {
    return undefined;
  }
  if (text.length <= MAX_TEXT_PREVIEW_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_TEXT_PREVIEW_CHARS)}…`;
}

function parseFilenameFromContentDisposition(header: string | undefined): string | undefined {
  if (!header) {
    return undefined;
  }
  const utf8Match = /filename\*=UTF-8''([^;\r\n]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const quotedMatch = /filename="([^"]+)"/i.exec(header);
  if (quotedMatch?.[1]) {
    return quotedMatch[1];
  }
  const bareMatch = /filename=([^;\r\n]+)/i.exec(header);
  if (bareMatch?.[1]) {
    return bareMatch[1].trim();
  }
  return undefined;
}

function parseMultipartSingleFile(
  body: Buffer,
  contentTypeHeader: string,
): {
  readonly data: Buffer;
  readonly filename?: string;
  readonly mimeType?: string;
  readonly source?: string;
  readonly attachmentId?: string;
} | null {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentTypeHeader);
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary) {
    return null;
  }

  const delimiter = Buffer.from(`--${boundary}`, "utf8");
  const headerSep = Buffer.from("\r\n\r\n", "utf8");
  let offset = body.indexOf(delimiter);
  if (offset === -1) {
    return null;
  }

  let fileData: Buffer | undefined;
  let filename: string | undefined;
  let mimeType: string | undefined;
  let source: string | undefined;
  let attachmentId: string | undefined;

  while (offset !== -1) {
    const partStart = offset + delimiter.length;
    if (body.subarray(partStart, partStart + 2).toString("utf8") === "--") {
      break;
    }
    const afterBoundary =
      body[partStart] === 0x0d && body[partStart + 1] === 0x0a ? partStart + 2 : partStart;
    const headerEnd = body.indexOf(headerSep, afterBoundary);
    if (headerEnd === -1) {
      break;
    }
    const nextDelimiter = body.indexOf(delimiter, headerEnd + headerSep.length);
    if (nextDelimiter === -1) {
      break;
    }

    const rawHeaders = body.subarray(afterBoundary, headerEnd).toString("utf8");
    let contentEnd = nextDelimiter;
    if (contentEnd >= 2 && body[contentEnd - 2] === 0x0d && body[contentEnd - 1] === 0x0a) {
      contentEnd -= 2;
    }
    const content = body.subarray(headerEnd + headerSep.length, contentEnd);

    const headers = new Map<string, string>();
    for (const line of rawHeaders.split("\r\n")) {
      const colonIdx = line.indexOf(":");
      if (colonIdx > 0) {
        headers.set(line.slice(0, colonIdx).trim().toLowerCase(), line.slice(colonIdx + 1).trim());
      }
    }

    const disposition = headers.get("content-disposition") ?? "";
    const nameMatch = /\bname="([^"]+)"/i.exec(disposition);
    const fieldName = nameMatch?.[1];
    const partFilename = parseFilenameFromContentDisposition(disposition);

    if (fieldName === "file" || partFilename !== undefined) {
      fileData = content;
      if (partFilename !== undefined) {
        filename = partFilename;
      }
      const partContentType = headers.get("content-type");
      if (partContentType !== undefined) {
        mimeType = partContentType;
      }
    } else if (fieldName === "filename") {
      const textVal = content.toString("utf8").trim();
      if (textVal.length > 0) {
        filename = textVal;
      }
    } else if (fieldName === "source") {
      const textVal = content.toString("utf8").trim();
      if (textVal.length > 0) {
        source = textVal;
      }
    } else if (fieldName === "attachmentId") {
      const textVal = content.toString("utf8").trim();
      if (textVal.length > 0) {
        attachmentId = textVal;
      }
    }

    offset = nextDelimiter;
  }

  if (fileData === undefined) {
    return null;
  }
  return {
    data: fileData,
    ...(filename !== undefined ? { filename } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(attachmentId !== undefined ? { attachmentId } : {}),
  };
}

async function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const contentLengthRaw = req.headers["content-length"];
  const contentLengthStr = Array.isArray(contentLengthRaw) ? contentLengthRaw[0] : contentLengthRaw;
  if (contentLengthStr !== undefined) {
    const declared = Number.parseInt(contentLengthStr, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      throw new PayloadTooLargeError(
        `Request body exceeds ${maxBytes} bytes limit (Content-Length: ${declared})`,
        maxBytes,
        declared,
      );
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      req.destroy();
      throw new PayloadTooLargeError(
        `Request body exceeds ${maxBytes} bytes limit`,
        maxBytes,
        total,
      );
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks, total);
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.headersSent || res.writableEnded || res.destroyed) {
    return;
  }
  const encoded = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(encoded.length),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(encoded);
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) {
    return val[0];
  }
  return val;
}

export class HubAttachmentManager {
  readonly storageDir: string;

  private readonly store: HubStore;
  private readonly parts: AttachmentParts;
  private readonly maxFileBytes: number;
  private readonly maxRequestBodyBytes: number;
  private readonly ttlMs: number;
  private readonly maxTotalBytes: number;
  private readonly cleanupIntervalMs: number;
  private readonly now: () => number;

  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: HubAttachmentManagerOptions) {
    this.store = options.store;
    this.storageDir = options.storageDir;
    this.maxFileBytes = options.maxFileBytes ?? ATTACHMENT_MAX_FILE_BYTES;
    this.maxRequestBodyBytes = options.maxRequestBodyBytes ?? ATTACHMENT_MAX_REQUEST_BODY_BYTES;
    this.ttlMs = options.ttlMs ?? ATTACHMENT_HUB_TTL_MS;
    this.maxTotalBytes = options.maxTotalBytes ?? ATTACHMENT_HUB_MAX_TOTAL_BYTES;
    this.cleanupIntervalMs =
      options.cleanupIntervalMs ?? DEFAULT_HUB_ATTACHMENT_CLEANUP_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.parts = new AttachmentParts(
      this.storageDir,
      Math.min(options.maxFileBytes ?? Number.MAX_SAFE_INTEGER, this.maxTotalBytes),
      this.now,
    );

    mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
    chmodSync(this.storageDir, 0o700);
  }

  startCleanupLoop(): void {
    if (this.cleanupTimer !== null) {
      return;
    }
    this.enforceRetention();
    if (this.cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(() => {
        try {
          this.enforceRetention();
        } catch {
          // Non-fatal periodic sweep error
        }
      }, this.cleanupIntervalMs);
      this.cleanupTimer.unref();
    }
  }

  stopCleanupLoop(): void {
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * Runs both 30-day TTL expiration and 2 GiB total-capacity LRU eviction.
   * Evicted blobs are deleted from disk while their SQLite metadata rows are
   * preserved with `status = "expired"` and `expiredAt` so transcripts remain readable.
   */
  enforceRetention(
    nowMs: number = this.now(),
    options?: { readonly protectAttachmentIds?: readonly string[] },
  ): HubRetentionSweepResult {
    this.parts.sweep();
    const protectedIds = new Set(options?.protectAttachmentIds ?? []);
    const expiredAtIso = new Date(nowMs).toISOString();

    let ttlExpiredCount = 0;
    let lruEvictedCount = 0;
    let reclaimedBytes = 0;

    // 1. 30-day TTL expiration
    const ttlExpired = this.store.listExpiredAvailableAttachments(nowMs);
    for (const record of ttlExpired) {
      if (protectedIds.has(record.metadata.attachmentId)) {
        continue;
      }
      this.deleteBlobFileBestEffort(record.storagePath);
      this.store.markAttachmentExpired(record.metadata.attachmentId, expiredAtIso);
      ttlExpiredCount += 1;
      reclaimedBytes += record.metadata.sizeBytes;
    }

    // 2. 2 GiB total-capacity LRU eviction
    let totalBytes = this.store.getAvailableAttachmentsTotalBytes();
    if (totalBytes > this.maxTotalBytes) {
      const candidates = this.store.listAvailableAttachmentsOldestAccessed();
      for (const candidate of candidates) {
        if (totalBytes <= this.maxTotalBytes) {
          break;
        }
        if (protectedIds.has(candidate.metadata.attachmentId)) {
          continue;
        }
        this.deleteBlobFileBestEffort(candidate.storagePath);
        this.store.markAttachmentExpired(candidate.metadata.attachmentId, expiredAtIso);
        totalBytes = Math.max(0, totalBytes - candidate.metadata.sizeBytes);
        lruEvictedCount += 1;
        reclaimedBytes += candidate.metadata.sizeBytes;
      }
    }

    return {
      ttlExpiredCount,
      lruEvictedCount,
      reclaimedBytes,
      totalAvailableBytes: this.store.getAvailableAttachmentsTotalBytes(),
    };
  }

  storeBlob(input: {
    readonly data: Buffer | PreparedBlob;
    readonly attachmentId?: string;
    readonly filename?: string;
    readonly mimeType?: string;
    readonly source?: AttachmentSource;
    readonly uploadedByDeviceId?: string;
    readonly nowMs?: number;
  }): { readonly metadata: AttachmentMetadata; readonly created: boolean } {
    if (input.data.length === 0) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "Attachment payload must not be empty", false, {
          reason: "empty_attachment",
        }),
      );
    }
    if (Buffer.isBuffer(input.data) && input.data.length > this.maxFileBytes) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Attachment exceeds maximum size of ${this.maxFileBytes} bytes`,
          false,
          {
            reason: "file_too_large",
            maxBytes: this.maxFileBytes,
            actualBytes: input.data.length,
          },
        ),
      );
    }

    if (input.attachmentId !== undefined && !ATTACHMENT_ID_PATTERN.test(input.attachmentId)) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "Invalid attachment ID format", false, {
          reason: "invalid_attachment_id",
        }),
      );
    }

    const nowMs = input.nowMs ?? this.now();
    const mimeType = normalizeMimeType(input.mimeType);
    const filename = sanitizeFilename(input.filename, mimeType);
    const kind = inferAttachmentKind(mimeType, filename);
    const sha256 = Buffer.isBuffer(input.data)
      ? createHash("sha256").update(input.data).digest("hex")
      : input.data.sha256;
    const textPreview =
      kind === "text"
        ? extractTextPreview(Buffer.isBuffer(input.data) ? input.data : input.data.prefix)
        : undefined;
    const attachmentId = input.attachmentId ?? randomUUID();
    const storagePath = join(this.storageDir, `${attachmentId}.blob`);

    // Check idempotency / conflict BEFORE touching disk
    const existing = this.store.getAttachment(attachmentId);
    let forceRestore = false;
    if (existing !== undefined) {
      if (existing.metadata.sha256 !== sha256) {
        throw new KotoTransportError(
          createKotoError(
            "conflict",
            `Attachment "${attachmentId}" already exists with different content hash`,
            false,
            {
              reason: "attachment_id_conflict",
              attachmentId,
            },
          ),
        );
      }
      if (
        existing.metadata.status === "available" &&
        nowMs < existing.expiresAtMs &&
        existing.storagePath !== null &&
        existsSync(existing.storagePath)
      ) {
        const touched = this.store.touchAttachmentAccess(attachmentId, nowMs) ?? existing;
        return { metadata: withImageInfo(touched.metadata, touched.storagePath), created: false };
      }
      forceRestore = true;
    }

    if (Buffer.isBuffer(input.data)) writeBlobAtomic(storagePath, input.data, this.storageDir);
    else renameSync(input.data.path, storagePath);

    const outcome = this.store.createOrRestoreAttachment({
      attachmentId,
      filename,
      mimeType,
      kind,
      ...(input.source !== undefined ? { source: input.source } : {}),
      sizeBytes: input.data.length,
      sha256,
      storagePath,
      ...(textPreview !== undefined ? { textPreview } : {}),
      ...(input.uploadedByDeviceId !== undefined
        ? { uploadedByDeviceId: input.uploadedByDeviceId }
        : {}),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      ...(forceRestore ? { forceRestore: true } : {}),
    });

    this.enforceRetention(nowMs, { protectAttachmentIds: [attachmentId] });

    return {
      metadata: withImageInfo(outcome.record.metadata, outcome.record.storagePath),
      created: outcome.created,
    };
  }

  async handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    device: HubDeviceSummary,
  ): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://koto.local");
    } catch {
      sendJson(res, 400, {
        error: createKotoError("invalid_request", "Malformed request URL", false),
      });
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();
    const pathname = url.pathname;

    if (
      pathname === "/api/v1/attachments/uploads" ||
      pathname.startsWith("/api/v1/attachments/uploads/")
    ) {
      return this.parts.handle(
        req,
        res,
        device.deviceId,
        device.role === "machine",
        (meta, data) =>
          this.storeBlob({
            data,
            attachmentId: meta.attachmentId,
            filename: meta.filename,
            mimeType: meta.mimeType,
            source: meta.source,
            uploadedByDeviceId: device.deviceId,
          }).metadata,
        syncEnabled("UPLOAD", device.deviceId),
      );
    }
    if (pathname === "/api/v1/attachments" && method === "POST") {
      await this.handleUploadRequest(req, res, device);
      return;
    }

    if (pathname.startsWith("/api/v1/attachments/")) {
      const rest = pathname.slice("/api/v1/attachments/".length);
      if (rest.endsWith("/metadata") && method === "GET") {
        const rawId = rest.slice(0, -"/metadata".length);
        const attachmentId = this.decodeAttachmentId(rawId, res);
        if (attachmentId === null) {
          return;
        }
        this.handleMetadataRequest(attachmentId, res);
        return;
      }

      const thumbnail = method === "GET" && rest.endsWith("/thumbnail");
      if (thumbnail || ((method === "GET" || method === "HEAD") && !rest.includes("/"))) {
        const attachmentId = this.decodeAttachmentId(
          thumbnail ? rest.slice(0, -"/thumbnail".length) : rest,
          res,
        );
        if (attachmentId === null) {
          return;
        }
        await this.handleDownloadRequest(
          attachmentId,
          method === "HEAD",
          res,
          req.headers.range,
          thumbnail,
        );
        return;
      }
    }

    sendJson(res, 404, {
      error: createKotoError("not_found", `Route ${method} ${pathname} not found`, false),
    });
  }

  private decodeAttachmentId(rawId: string, res: ServerResponse): string | null {
    let attachmentId: string;
    try {
      attachmentId = decodeURIComponent(rawId);
    } catch {
      sendJson(
        res,
        400,
        attachmentErrorResponseSchema.parse({
          error: createKotoError("invalid_request", "Invalid attachment ID encoding", false),
        }),
      );
      return null;
    }
    if (!ATTACHMENT_ID_PATTERN.test(attachmentId)) {
      sendJson(
        res,
        400,
        attachmentErrorResponseSchema.parse({
          error: createKotoError("invalid_request", "Invalid attachment ID format", false, {
            reason: "invalid_attachment_id",
          }),
        }),
      );
      return null;
    }
    return attachmentId;
  }

  private async handleUploadRequest(
    req: IncomingMessage,
    res: ServerResponse,
    device: HubDeviceSummary,
  ): Promise<void> {
    let rawBody: Buffer;
    try {
      rawBody = await readRequestBody(req, this.maxRequestBodyBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(
          res,
          413,
          attachmentErrorResponseSchema.parse({
            error: createKotoError("invalid_request", err.message, false, {
              reason: "request_body_too_large",
              maxBytes: err.limitBytes,
              ...(err.actualBytes !== undefined ? { actualBytes: err.actualBytes } : {}),
            }),
          }),
        );
        return;
      }
      if (req.destroyed || res.destroyed || res.writableEnded) {
        return;
      }
      throw err;
    }

    const contentTypeHeader = headerValue(req, "content-type") ?? "";
    const rawIdHeader = headerValue(req, "x-koto-attachment-id")?.trim();
    const headerAttachmentId =
      rawIdHeader !== undefined && rawIdHeader.length > 0 ? rawIdHeader : undefined;
    let fileBytes: Buffer;
    let filename: string | undefined;
    let mimeType: string | undefined;
    let sourceRaw: string | undefined;
    let attachmentId: string | undefined;

    if (contentTypeHeader.toLowerCase().includes("multipart/form-data")) {
      const parsed = parseMultipartSingleFile(rawBody, contentTypeHeader);
      if (parsed === null) {
        sendJson(
          res,
          400,
          attachmentErrorResponseSchema.parse({
            error: createKotoError(
              "invalid_request",
              "Malformed multipart/form-data upload: missing file part",
              false,
            ),
          }),
        );
        return;
      }
      fileBytes = parsed.data;
      filename = parsed.filename;
      mimeType = parsed.mimeType;
      sourceRaw = parsed.source;
      attachmentId = parsed.attachmentId ?? headerAttachmentId;
    } else {
      fileBytes = rawBody;
      const encodedName = headerValue(req, "x-koto-filename");
      if (encodedName !== undefined && encodedName.length > 0) {
        try {
          filename = decodeURIComponent(encodedName);
        } catch {
          filename = encodedName;
        }
      } else {
        filename = parseFilenameFromContentDisposition(headerValue(req, "content-disposition"));
      }
      mimeType = contentTypeHeader || undefined;
      sourceRaw = headerValue(req, "x-koto-attachment-source");
      attachmentId = headerAttachmentId;
    }

    const parsedSource = sourceRaw ? attachmentSourceSchema.safeParse(sourceRaw) : undefined;
    const source = parsedSource?.success ? parsedSource.data : undefined;

    try {
      const outcome = this.storeBlob({
        data: fileBytes,
        ...(attachmentId !== undefined ? { attachmentId } : {}),
        ...(filename !== undefined ? { filename } : {}),
        ...(mimeType !== undefined ? { mimeType } : {}),
        ...(source !== undefined ? { source } : {}),
        uploadedByDeviceId: device.deviceId,
      });
      sendJson(
        res,
        outcome.created ? 201 : 200,
        attachmentUploadResponseSchema.parse({ attachment: outcome.metadata }),
      );
    } catch (err) {
      if (err instanceof KotoTransportError) {
        const reason = err.kotoError.details?.reason;
        const statusCode =
          reason === "file_too_large" ? 413 : err.kotoError.code === "conflict" ? 409 : 400;
        sendJson(res, statusCode, attachmentErrorResponseSchema.parse({ error: err.kotoError }));
        return;
      }
      throw err;
    }
  }

  private handleMetadataRequest(attachmentId: string, res: ServerResponse): void {
    const record = this.store.getAttachment(attachmentId);
    if (record === undefined) {
      sendJson(
        res,
        404,
        attachmentErrorResponseSchema.parse({
          error: createKotoError("not_found", `Attachment "${attachmentId}" not found`, false, {
            reason: "attachment_not_found",
            attachmentId,
          }),
        }),
      );
      return;
    }

    const nowMs = this.now();
    const effective = this.isRecordExpiredOrMissing(record, nowMs)
      ? this.expireRecord(record, nowMs)
      : record;
    sendJson(
      res,
      200,
      attachmentUploadResponseSchema.parse({
        attachment: withImageInfo(effective.metadata, effective.storagePath),
      }),
    );
  }

  private async handleDownloadRequest(
    attachmentId: string,
    headOnly: boolean,
    res: ServerResponse,
    range: string | undefined,
    thumbnail: boolean,
  ): Promise<void> {
    const record = this.store.getAttachment(attachmentId);
    if (record === undefined) {
      if (headOnly) {
        res.writeHead(404, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      sendJson(
        res,
        404,
        attachmentErrorResponseSchema.parse({
          error: createKotoError("not_found", `Attachment "${attachmentId}" not found`, false, {
            reason: "attachment_not_found",
            attachmentId,
          }),
        }),
      );
      return;
    }

    const nowMs = this.now();
    if (this.isRecordExpiredOrMissing(record, nowMs)) {
      const expired = this.expireRecord(record, nowMs);
      this.sendExpiredResponse(attachmentId, headOnly, expired, res);
      return;
    }

    const touched = headOnly
      ? record
      : (this.store.touchAttachmentAccess(attachmentId, nowMs) ?? record);

    const safeMimeType = normalizeMimeType(touched.metadata.mimeType);
    const disposition = dispositionForMimeType(safeMimeType);
    const responseHeaders: Record<string, string> = {
      "Content-Type": safeMimeType,
      "Content-Length": String(touched.metadata.sizeBytes),
      "Content-Disposition": formatContentDisposition(disposition, touched.metadata.filename),
      "X-Content-Type-Options": "nosniff",
      ETag: `"${touched.metadata.sha256}"`,
      "X-Koto-Attachment-Id": touched.metadata.attachmentId,
      "X-Koto-Filename": encodeURIComponent(touched.metadata.filename),
      "X-Koto-Attachment-Sha256": touched.metadata.sha256,
      "X-Koto-Attachment-Status": "available",
      "Cache-Control": "private, max-age=3600",
    };
    if (touched.metadata.source !== undefined) {
      responseHeaders["X-Koto-Attachment-Source"] = touched.metadata.source;
    }

    if (headOnly) {
      res.writeHead(200, responseHeaders);
      res.end();
      return;
    }

    if (touched.storagePath === null) {
      const expired = this.expireRecord(touched, nowMs);
      this.sendExpiredResponse(attachmentId, headOnly, expired, res);
      return;
    }

    if (thumbnail) return sendThumbnail(res, touched.metadata, touched.storagePath);
    try {
      streamAttachment(
        touched.storagePath,
        touched.metadata.sizeBytes,
        range,
        res,
        responseHeaders,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.sendExpiredResponse(attachmentId, headOnly, this.expireRecord(touched, nowMs), res);
    }
  }

  private sendExpiredResponse(
    attachmentId: string,
    headOnly: boolean,
    expired: StoredHubAttachmentRecord,
    res: ServerResponse,
  ): void {
    if (headOnly) {
      if (res.headersSent || res.writableEnded || res.destroyed) {
        return;
      }
      res.writeHead(410, {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Koto-Attachment-Id": expired.metadata.attachmentId,
        "X-Koto-Attachment-Status": "expired",
      });
      res.end();
      return;
    }
    sendJson(
      res,
      410,
      attachmentErrorResponseSchema.parse({
        error: createKotoError(
          "not_found",
          `Attachment "${attachmentId}" has expired and its Hub blob was reclaimed`,
          false,
          {
            reason: "attachment_expired",
            attachmentId,
          },
        ),
        attachment: expired.metadata,
      }),
    );
  }

  private isRecordExpiredOrMissing(record: StoredHubAttachmentRecord, nowMs: number): boolean {
    if (record.metadata.status === "expired") {
      return true;
    }
    if (nowMs >= record.expiresAtMs) {
      return true;
    }
    if (record.storagePath === null || !existsSync(record.storagePath)) {
      return true;
    }
    return false;
  }

  private expireRecord(
    record: StoredHubAttachmentRecord,
    nowMs: number,
  ): StoredHubAttachmentRecord {
    this.deleteBlobFileBestEffort(record.storagePath);
    const updated = this.store.markAttachmentExpired(
      record.metadata.attachmentId,
      new Date(nowMs).toISOString(),
    );
    return updated ?? record;
  }

  private deleteBlobFileBestEffort(storagePath: string | null): void {
    if (storagePath === null) {
      return;
    }
    try {
      if (existsSync(storagePath)) {
        unlinkSync(storagePath);
      }
    } catch {
      // Ignore unlink errors if file was already removed
    }
  }
}
