import { createHash, randomUUID } from "node:crypto";
import { existsSync, renameSync, unlinkSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join } from "node:path";
import {
  ATTACHMENT_HUB_MAX_TOTAL_BYTES,
  ATTACHMENT_MACHINE_TTL_MS,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_REQUEST_BODY_BYTES,
  type AttachmentKind,
  type AttachmentMetadata,
  type AttachmentSource,
  attachmentErrorResponseSchema,
  attachmentSourceSchema,
  attachmentUploadResponseSchema,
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
import { type DiskSpaceCheckOptions, writeFileAtomic } from "./fs-atomic.ts";
import type { MachineStore, StoredAttachmentRecord } from "./store.ts";

export const DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
export const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TEXT_PREVIEW_CHARS = 240;

export interface AttachmentHubBridgeContract {
  notifyLocalAttachmentStored(attachmentId: string): void;
  fetchAttachmentMetadataFromHub?(
    attachmentId: string,
    nowMs?: number,
  ): Promise<AttachmentMetadata>;
  fetchAttachmentFromHub(attachmentId: string, nowMs?: number): Promise<StoredAttachmentRecord>;
}

export interface AttachmentManagerOptions {
  readonly store: MachineStore;
  readonly storageDir: string;
  readonly maxFileBytes?: number;
  readonly maxRequestBodyBytes?: number;
  readonly maxPerMessage?: number;
  readonly ttlMs?: number;
  readonly cleanupIntervalMs?: number;
  readonly now?: () => number;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions;
  readonly hubBridge?: AttachmentHubBridgeContract;
}

export interface ResolvedTurnAttachment {
  readonly metadata: AttachmentMetadata;
  readonly filePath: string;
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

export function sanitizeFilename(raw: string | undefined, mimeType: string): string {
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

export function normalizeMimeType(raw: string | undefined): string {
  if (raw === undefined) {
    return "application/octet-stream";
  }
  const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return base.length > 0 ? base : "application/octet-stream";
}

export function inferAttachmentKind(mimeType: string, filename: string): AttachmentKind {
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

export function extractTextPreview(buffer: Buffer): string | undefined {
  if (buffer.length === 0) {
    return undefined;
  }
  // Read at most 2 KiB for preview extraction to avoid decoding huge buffers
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

export function parseFilenameFromContentDisposition(
  header: string | undefined,
): string | undefined {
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
    // Strip trailing \r\n before next boundary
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
  if (res.writableEnded) {
    return;
  }
  const encoded = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(encoded.length),
    "Cache-Control": "no-store",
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

export class AttachmentManager {
  private readonly store: MachineStore;
  private readonly storageDir: string;
  private readonly parts: AttachmentParts;
  private readonly maxFileBytes: number;
  private readonly maxRequestBodyBytes: number;
  private readonly maxPerMessage: number;
  private readonly ttlMs: number;
  private readonly cleanupIntervalMs: number;
  private readonly now: () => number;
  private readonly diskSpaceCheck: DiskSpaceCheckOptions | undefined;

  private hubBridge: AttachmentHubBridgeContract | null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: AttachmentManagerOptions) {
    this.store = options.store;
    this.storageDir = options.storageDir;
    this.maxFileBytes = options.maxFileBytes ?? ATTACHMENT_MAX_FILE_BYTES;
    this.maxRequestBodyBytes = options.maxRequestBodyBytes ?? ATTACHMENT_MAX_REQUEST_BODY_BYTES;
    this.maxPerMessage = options.maxPerMessage ?? Number.POSITIVE_INFINITY;
    this.ttlMs = options.ttlMs ?? ATTACHMENT_MACHINE_TTL_MS;
    this.cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.parts = new AttachmentParts(
      this.storageDir,
      Math.min(options.maxFileBytes ?? Number.MAX_SAFE_INTEGER, ATTACHMENT_HUB_MAX_TOTAL_BYTES),
      this.now,
    );
    this.diskSpaceCheck = options.diskSpaceCheck;
    this.hubBridge = options.hubBridge ?? null;
  }

  setHubBridge(bridge: AttachmentHubBridgeContract | null): void {
    this.hubBridge = bridge;
  }

  startCleanupLoop(): void {
    if (this.cleanupTimer !== null) {
      return;
    }
    // Immediate sweep on startup
    this.sweepExpired();
    if (this.cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(() => {
        try {
          this.sweepExpired();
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

  sweepExpired(nowMs: number = this.now()): number {
    this.parts.sweep();
    const expiredRecords = this.store.listExpiredAvailableAttachments(nowMs);
    const expiredAtIso = new Date(nowMs).toISOString();
    let count = 0;

    for (const record of expiredRecords) {
      this.deleteBlobFileBestEffort(record.storagePath);
      this.store.markAttachmentExpired(record.metadata.attachmentId, expiredAtIso);
      count += 1;
    }
    return count;
  }

  storeBlob(input: {
    readonly data: Buffer | PreparedBlob;
    readonly filename?: string;
    readonly mimeType?: string;
    readonly source?: AttachmentSource;
    readonly nowMs?: number;
  }): AttachmentMetadata {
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
    const attachmentId = randomUUID();
    const storagePath = join(this.storageDir, `${attachmentId}.blob`);

    if (!Buffer.isBuffer(input.data)) renameSync(input.data.path, storagePath);
    else
      writeFileAtomic(storagePath, input.data, {
        mode: 0o600,
        ...(this.diskSpaceCheck !== undefined ? { diskSpaceCheck: this.diskSpaceCheck } : {}),
      });

    const record = this.store.createAttachment({
      attachmentId,
      filename,
      mimeType,
      kind,
      ...(input.source !== undefined ? { source: input.source } : {}),
      sizeBytes: input.data.length,
      sha256,
      storagePath,
      ...(textPreview !== undefined ? { textPreview } : {}),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      origin: "local",
      hubBackupStatus: "pending",
    });

    // Fire-and-forget low-priority background backup to Hub (never blocks local upload or turn)
    this.hubBridge?.notifyLocalAttachmentStored(record.metadata.attachmentId);

    return withImageInfo(record.metadata, record.storagePath);
  }

  async resolveMetadataForTurn(
    attachmentIds: readonly string[],
    nowMs: number = this.now(),
  ): Promise<AttachmentMetadata[]> {
    if (attachmentIds.length === 0) {
      return [];
    }

    if (attachmentIds.length > this.maxPerMessage) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `A single message can include at most ${this.maxPerMessage} attachments`,
          false,
          {
            reason: "too_many_attachments",
            maxCount: this.maxPerMessage,
            actualCount: attachmentIds.length,
          },
        ),
      );
    }

    const resolved: AttachmentMetadata[] = [];
    const resolve = async (id: string): Promise<AttachmentMetadata> => {
      if (!ATTACHMENT_ID_PATTERN.test(id)) {
        throw new KotoTransportError(
          createKotoError("invalid_request", `Invalid attachment ID format: "${id}"`, false, {
            reason: "invalid_attachment_id",
            attachmentId: id,
          }),
        );
      }

      const record = this.store.getAttachment(id);
      if (record !== undefined && !this.isRecordExpiredOrMissing(record, nowMs)) {
        return withImageInfo(record.metadata, record.storagePath);
      }

      if (this.hubBridge !== null) {
        try {
          if (this.hubBridge.fetchAttachmentMetadataFromHub !== undefined) {
            return await this.hubBridge.fetchAttachmentMetadataFromHub(id, nowMs);
          }
          const fetched = await this.hubBridge.fetchAttachmentFromHub(id, nowMs);
          return withImageInfo(fetched.metadata, fetched.storagePath);
        } catch (err) {
          if (
            record !== undefined &&
            err instanceof KotoTransportError &&
            err.kotoError.code === "not_found"
          ) {
            this.expireRecord(record, nowMs);
            throw new KotoTransportError(
              createKotoError("invalid_request", `Attachment "${id}" has expired`, false, {
                reason: "attachment_expired",
                attachmentId: id,
              }),
            );
          }
          throw err;
        }
      }

      if (record === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Attachment "${id}" not found`, false, {
            reason: "attachment_not_found",
            attachmentId: id,
          }),
        );
      }

      this.expireRecord(record, nowMs);
      throw new KotoTransportError(
        createKotoError("invalid_request", `Attachment "${id}" has expired`, false, {
          reason: "attachment_expired",
          attachmentId: id,
        }),
      );
    };

    for (let i = 0; i < attachmentIds.length; i += 3) {
      resolved.push(...(await Promise.all(attachmentIds.slice(i, i + 3).map(resolve))));
    }
    return resolved;
  }

  async resolveForTurn(
    attachmentIds: readonly string[],
    nowMs: number = this.now(),
  ): Promise<ResolvedTurnAttachment[]> {
    if (attachmentIds.length === 0) {
      return [];
    }

    if (attachmentIds.length > this.maxPerMessage) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `A single message can include at most ${this.maxPerMessage} attachments`,
          false,
          {
            reason: "too_many_attachments",
            maxCount: this.maxPerMessage,
            actualCount: attachmentIds.length,
          },
        ),
      );
    }

    const resolved: ResolvedTurnAttachment[] = [];
    const resolve = async (id: string): Promise<ResolvedTurnAttachment> => {
      if (!ATTACHMENT_ID_PATTERN.test(id)) {
        throw new KotoTransportError(
          createKotoError("invalid_request", `Invalid attachment ID format: "${id}"`, false, {
            reason: "invalid_attachment_id",
            attachmentId: id,
          }),
        );
      }

      const record = this.store.getAttachment(id);
      if (record !== undefined && !this.isRecordExpiredOrMissing(record, nowMs)) {
        return {
          metadata: withImageInfo(record.metadata, record.storagePath),
          filePath: record.storagePath as string,
        };
      }

      // If missing locally (or locally expired/cleaned up) and paired with Hub,
      // automatically fetch the attachment from Hub into ~/.koto/tmp/attachments/ for the Harness.
      if (this.hubBridge !== null) {
        try {
          const fetched = await this.hubBridge.fetchAttachmentFromHub(id, nowMs);
          return {
            metadata: withImageInfo(fetched.metadata, fetched.storagePath),
            filePath: fetched.storagePath as string,
          };
        } catch (err) {
          if (
            record !== undefined &&
            err instanceof KotoTransportError &&
            err.kotoError.code === "not_found"
          ) {
            this.expireRecord(record, nowMs);
            throw new KotoTransportError(
              createKotoError("invalid_request", `Attachment "${id}" has expired`, false, {
                reason: "attachment_expired",
                attachmentId: id,
              }),
            );
          }
          throw err;
        }
      }

      if (record === undefined) {
        throw new KotoTransportError(
          createKotoError("not_found", `Attachment "${id}" not found`, false, {
            reason: "attachment_not_found",
            attachmentId: id,
          }),
        );
      }

      this.expireRecord(record, nowMs);
      throw new KotoTransportError(
        createKotoError("invalid_request", `Attachment "${id}" has expired`, false, {
          reason: "attachment_expired",
          attachmentId: id,
        }),
      );
    };

    for (let i = 0; i < attachmentIds.length; i += 3) {
      resolved.push(...(await Promise.all(attachmentIds.slice(i, i + 3).map(resolve))));
    }
    return resolved;
  }

  async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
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
      return this.parts.handle(req, res, "local", false, (meta, data) =>
        this.storeBlob({
          data,
          filename: meta.filename,
          mimeType: meta.mimeType,
          source: meta.source,
        }),
      );
    }
    if (pathname === "/api/v1/attachments" && method === "POST") {
      await this.handleUploadRequest(req, res);
      return;
    }

    if (pathname.startsWith("/api/v1/attachments/") && method === "GET") {
      const thumbnail = pathname.endsWith("/thumbnail");
      const rawId = pathname.slice(
        "/api/v1/attachments/".length,
        thumbnail ? -"/thumbnail".length : undefined,
      );
      let attachmentId: string;
      try {
        attachmentId = decodeURIComponent(rawId);
      } catch {
        sendJson(res, 400, {
          error: createKotoError("invalid_request", "Invalid attachment id encoding", false),
        });
        return;
      }
      await this.handleDownloadRequest(attachmentId, res, req.headers.range, thumbnail);
      return;
    }

    sendJson(res, 404, {
      error: createKotoError("not_found", `Route ${method} ${pathname} not found`, false),
    });
  }

  private async handleUploadRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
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
      throw err;
    }

    const contentTypeHeader = headerValue(req, "content-type") ?? "";
    let fileBytes: Buffer;
    let filename: string | undefined;
    let mimeType: string | undefined;
    let sourceRaw: string | undefined;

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
    }

    const parsedSource = sourceRaw ? attachmentSourceSchema.safeParse(sourceRaw) : undefined;
    const source = parsedSource?.success ? parsedSource.data : undefined;

    try {
      const metadata = this.storeBlob({
        data: fileBytes,
        ...(filename !== undefined ? { filename } : {}),
        ...(mimeType !== undefined ? { mimeType } : {}),
        ...(source !== undefined ? { source } : {}),
      });
      sendJson(res, 201, attachmentUploadResponseSchema.parse({ attachment: metadata }));
    } catch (err) {
      if (err instanceof KotoTransportError) {
        const reason = err.kotoError.details?.reason;
        const statusCode = reason === "file_too_large" ? 413 : 400;
        sendJson(res, statusCode, attachmentErrorResponseSchema.parse({ error: err.kotoError }));
        return;
      }
      throw err;
    }
  }

  private async handleDownloadRequest(
    attachmentId: string,
    res: ServerResponse,
    range: string | undefined,
    thumbnail: boolean,
  ): Promise<void> {
    if (!ATTACHMENT_ID_PATTERN.test(attachmentId)) {
      sendJson(
        res,
        400,
        attachmentErrorResponseSchema.parse({
          error: createKotoError("invalid_request", "Invalid attachment ID format", false),
        }),
      );
      return;
    }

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
    if (this.isRecordExpiredOrMissing(record, nowMs)) {
      const expired = this.expireRecord(record, nowMs);
      sendJson(
        res,
        410,
        attachmentErrorResponseSchema.parse({
          error: createKotoError(
            "not_found",
            `Attachment "${attachmentId}" has expired and its local blob was reclaimed`,
            false,
            {
              reason: "attachment_expired",
              attachmentId,
            },
          ),
          attachment: expired.metadata,
        }),
      );
      return;
    }

    if (thumbnail && record.storagePath)
      return sendThumbnail(res, record.metadata, record.storagePath);
    const asciiFallback = (() => {
      let ascii = "";
      for (let i = 0; i < record.metadata.filename.length; i += 1) {
        const code = record.metadata.filename.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) {
          continue;
        }
        const ch = record.metadata.filename[i] ?? "";
        if (code > 0x7e || ch === '"' || ch === "\\" || ch === ";") {
          ascii += "_";
        } else {
          ascii += ch;
        }
      }
      const trimmed = ascii.trim();
      return trimmed.length === 0 || /^_+$/.test(trimmed) ? "attachment" : trimmed;
    })();
    const encodedUtf8 = encodeURIComponent(record.metadata.filename).replaceAll(
      /[!'()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    streamAttachment(record.storagePath as string, record.metadata.sizeBytes, range, res, {
      "Content-Type": record.metadata.mimeType,
      "Content-Disposition": `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
      "X-Content-Type-Options": "nosniff",
      ETag: `"${record.metadata.sha256}"`,
      "X-Koto-Attachment-Id": record.metadata.attachmentId,
      "X-Koto-Filename": encodeURIComponent(record.metadata.filename),
      "Cache-Control": "private, max-age=3600",
    });
  }

  private isRecordExpiredOrMissing(record: StoredAttachmentRecord, nowMs: number): boolean {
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

  private expireRecord(record: StoredAttachmentRecord, nowMs: number): StoredAttachmentRecord {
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
