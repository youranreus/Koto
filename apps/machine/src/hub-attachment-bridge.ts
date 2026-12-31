import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { type FileHandle, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  ATTACHMENT_HUB_MAX_TOTAL_BYTES,
  ATTACHMENT_MACHINE_TTL_MS,
  ATTACHMENT_MAX_FILE_BYTES,
  type AttachmentMetadata,
  attachmentErrorResponseSchema,
  attachmentMetadataSchema,
  attachmentSourceSchema,
  attachmentUploadResponseSchema,
  type JsonObject,
} from "@koto/protocol";
import { createKotoError, KotoTransportError, uploadAttachmentParts } from "@koto/transport";
import {
  ATTACHMENT_ID_PATTERN,
  extractTextPreview,
  inferAttachmentKind,
  normalizeMimeType,
  parseFilenameFromContentDisposition,
  sanitizeFilename,
} from "./attachment-manager.ts";
import { backupBody } from "./backup-body.ts";
import { assertSufficientDiskSpace, type DiskSpaceCheckOptions } from "./fs-atomic.ts";
import type { MachineHubCredentials } from "./hub-credentials.ts";
import type { MachineStore, StoredAttachmentRecord } from "./store.ts";

export const DEFAULT_HUB_ATTACHMENT_BACKUP_YIELD_MS = 25;
export const DEFAULT_HUB_ATTACHMENT_BACKUP_RETRY_DELAY_MS = 1_000;
export const DEFAULT_HUB_ATTACHMENT_MAX_BACKUP_RETRY_DELAY_MS = 30_000;
export const DEFAULT_HUB_ATTACHMENT_FETCH_TIMEOUT_MS = 30_000;
export const DEFAULT_HUB_ATTACHMENT_METADATA_TIMEOUT_MS = 5_000;

export interface MachineHubAttachmentBridgeOptions {
  readonly credentials: MachineHubCredentials;
  readonly store: MachineStore;
  readonly storageDir: string;
  readonly hasActiveTurns?: () => boolean;
  readonly isHubConnected: () => boolean;
  readonly maxFileBytes?: number;
  readonly ttlMs?: number;
  readonly backupYieldMs?: number;
  readonly backupRetryDelayMs?: number;
  readonly maxBackupRetryDelayMs?: number;
  readonly fetchTimeoutMs?: number;
  readonly now?: () => number;
  readonly fetchFn?: typeof fetch;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions;
  readonly onBackupError?: (attachmentId: string, err: unknown) => void;
}

export interface HubAttachmentBridgeStats {
  readonly backedUpCount: number;
  readonly backupAttempts: number;
  readonly backupFailures: number;
  readonly fetchedFromHubCount: number;
  readonly inFlightBackup: boolean;
}

function buildHubAttachmentEndpointUrl(hubBaseUrl: string, pathSuffix: string): string {
  const normalizedBase = hubBaseUrl.replace(/\/+$/, "");
  return `${normalizedBase}${pathSuffix}`;
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) {
    return new Promise((resolve) => setImmediate(resolve));
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

async function downloadCheckedFile(
  response: Response,
  maxBytes: number,
  attachmentId: string,
  handle: FileHandle,
) {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel error
      }
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Hub attachment "${attachmentId}" exceeds maximum size of ${maxBytes} bytes`,
          false,
          {
            reason: "file_too_large",
            attachmentId,
            maxBytes,
            actualBytes: declared,
          },
        ),
      );
    }
  }

  const hash = createHash("sha256");
  let prefix = Buffer.alloc(0);
  const reader = response.body?.getReader();
  if (!reader) return { length: 0, prefix, sha256: "" };
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Hub attachment "${attachmentId}" exceeds maximum size of ${maxBytes} bytes`,
            false,
            {
              reason: "file_too_large",
              attachmentId,
              maxBytes,
              actualBytes: total,
            },
          ),
        );
      }
      hash.update(value);
      if (prefix.length < 8192)
        prefix = Buffer.concat([prefix, value.subarray(0, 8192 - prefix.length)]);
      await handle.writeFile(value);
    }
  } finally {
    reader.releaseLock();
  }

  return { length: total, prefix, sha256: hash.digest("hex") };
}

/**
 * Coordinates low-priority background backup of locally uploaded attachments to Hub
 * and on-demand authenticated outbound fetch of Hub attachments for cross-machine turns.
 */
export class MachineHubAttachmentBridge {
  readonly credentials: MachineHubCredentials;

  private readonly store: MachineStore;
  private readonly storageDir: string;
  private readonly hasActiveTurns: () => boolean;
  private readonly isHubConnected: () => boolean;
  private readonly maxFileBytes: number;
  private readonly ttlMs: number;
  private readonly backupYieldMs: number;
  private readonly backupRetryDelayMs: number;
  private readonly maxBackupRetryDelayMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly now: () => number;
  private readonly fetchFn: typeof fetch;
  private readonly diskSpaceCheck: DiskSpaceCheckOptions | undefined;
  private readonly onBackupError: ((attachmentId: string, err: unknown) => void) | undefined;

  private readonly stopController = new AbortController();
  private readonly inFlightFetches = new Map<string, Promise<StoredAttachmentRecord>>();
  private readonly inFlightMetadataFetches = new Map<string, Promise<AttachmentMetadata>>();

  private stopped = false;
  private flushingBackups = false;
  private rerunRequested = false;
  private consecutiveBackupFailures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private immediateScheduled = false;

  private backedUpCount = 0;
  private backupAttempts = 0;
  private backupFailures = 0;
  private fetchedFromHubCount = 0;

  constructor(options: MachineHubAttachmentBridgeOptions) {
    this.credentials = options.credentials;
    this.store = options.store;
    this.storageDir = options.storageDir;
    this.hasActiveTurns = options.hasActiveTurns ?? (() => false);
    this.isHubConnected = options.isHubConnected;
    this.maxFileBytes = options.maxFileBytes ?? ATTACHMENT_HUB_MAX_TOTAL_BYTES;
    this.ttlMs = options.ttlMs ?? ATTACHMENT_MACHINE_TTL_MS;
    this.backupYieldMs = Math.max(
      0,
      options.backupYieldMs ?? DEFAULT_HUB_ATTACHMENT_BACKUP_YIELD_MS,
    );
    this.backupRetryDelayMs = Math.max(
      10,
      options.backupRetryDelayMs ?? DEFAULT_HUB_ATTACHMENT_BACKUP_RETRY_DELAY_MS,
    );
    this.maxBackupRetryDelayMs = Math.max(
      this.backupRetryDelayMs,
      options.maxBackupRetryDelayMs ?? DEFAULT_HUB_ATTACHMENT_MAX_BACKUP_RETRY_DELAY_MS,
    );
    this.fetchTimeoutMs = Math.max(
      1_000,
      options.fetchTimeoutMs ?? DEFAULT_HUB_ATTACHMENT_FETCH_TIMEOUT_MS,
    );
    this.now = options.now ?? (() => Date.now());
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.diskSpaceCheck = options.diskSpaceCheck;
    this.onBackupError = options.onBackupError;
  }

  getStats(): HubAttachmentBridgeStats {
    return {
      backedUpCount: this.backedUpCount,
      backupAttempts: this.backupAttempts,
      backupFailures: this.backupFailures,
      fetchedFromHubCount: this.fetchedFromHubCount,
      inFlightBackup: this.flushingBackups,
    };
  }

  /**
   * Called when Machine finishes syncing with Hub (initial connect or reconnect).
   * Resets retry backoff and kicks off background backup for all pending local attachments.
   */
  notifyHubConnected(): void {
    if (this.stopped) {
      return;
    }
    this.consecutiveBackupFailures = 0;
    this.clearRetryTimer();
    this.scheduleBackupFlush();
  }

  /**
   * Called immediately after a local attachment is persisted via loopback upload.
   * Never blocks the caller — queues a low-priority background upload if Hub is connected.
   */
  notifyLocalAttachmentStored(_attachmentId: string): void {
    if (this.stopped) {
      return;
    }
    this.scheduleBackupFlush();
  }

  /**
   * Fetches lightweight attachment metadata from Hub without transferring blob bytes,
   * allowing `session.prompt` to validate and commit turns immediately before async download.
   */
  fetchAttachmentMetadataFromHub(
    attachmentId: string,
    nowMs: number = this.now(),
  ): Promise<AttachmentMetadata> {
    if (!ATTACHMENT_ID_PATTERN.test(attachmentId)) {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("invalid_request", "Invalid attachment ID format", false, {
            reason: "invalid_attachment_id",
            attachmentId,
          }),
        ),
      );
    }

    const existingFetch = this.inFlightMetadataFetches.get(attachmentId);
    if (existingFetch !== undefined) {
      return existingFetch;
    }

    const promise = this.performHubMetadataFetch(attachmentId, nowMs).finally(() => {
      if (this.inFlightMetadataFetches.get(attachmentId) === promise) {
        this.inFlightMetadataFetches.delete(attachmentId);
      }
    });
    this.inFlightMetadataFetches.set(attachmentId, promise);
    return promise;
  }

  /**
   * Fetches an attachment from Hub over outbound HTTP(S) with Machine's Bearer credential,
   * validates path safety & <= 10 MiB size & SHA-256 integrity, and persists it into
   * `~/.koto/tmp/attachments/` with 7-day local TTL protection.
   */
  fetchAttachmentFromHub(
    attachmentId: string,
    nowMs: number = this.now(),
  ): Promise<StoredAttachmentRecord> {
    if (!ATTACHMENT_ID_PATTERN.test(attachmentId)) {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("invalid_request", "Invalid attachment ID format", false, {
            reason: "invalid_attachment_id",
            attachmentId,
          }),
        ),
      );
    }

    const existingFetch = this.inFlightFetches.get(attachmentId);
    if (existingFetch !== undefined) {
      return existingFetch;
    }

    const promise = this.performHubFetch(attachmentId, nowMs).finally(() => {
      if (this.inFlightFetches.get(attachmentId) === promise) {
        this.inFlightFetches.delete(attachmentId);
      }
    });
    this.inFlightFetches.set(attachmentId, promise);
    return promise;
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.clearRetryTimer();
    this.stopController.abort();
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleBackupFlush(): void {
    if (this.stopped) {
      return;
    }
    if (this.flushingBackups) {
      this.rerunRequested = true;
      return;
    }
    if (this.immediateScheduled) {
      return;
    }
    this.immediateScheduled = true;
    setImmediate(() => {
      this.immediateScheduled = false;
      if (!this.stopped) {
        void this.flushPendingBackups();
      }
    });
  }

  private scheduleBackupRetry(): void {
    if (this.stopped || !this.isHubConnected()) {
      return;
    }
    this.clearRetryTimer();
    const delayMs = Math.min(
      this.backupRetryDelayMs * 2 ** Math.max(0, this.consecutiveBackupFailures - 1),
      this.maxBackupRetryDelayMs,
    );
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped && this.isHubConnected()) {
        void this.flushPendingBackups();
      }
    }, delayMs);
    this.retryTimer.unref();
  }

  private async flushPendingBackups(): Promise<void> {
    if (this.flushingBackups || this.stopped) {
      return;
    }
    if (!this.isHubConnected()) {
      return;
    }

    this.flushingBackups = true;
    try {
      do {
        this.rerunRequested = false;
        const nowMs = this.now();
        let pending: StoredAttachmentRecord[];
        try {
          pending = this.store.listPendingHubBackupAttachments(nowMs);
        } catch {
          return;
        }

        for (let i = 0; i < pending.length; i += 1) {
          if (this.stopped || !this.isHubConnected()) {
            return;
          }
          const record = pending[i];
          if (record === undefined) {
            continue;
          }

          // Re-check blob file exists on disk; if already vanished, expire locally and move on
          if (record.storagePath === null || !existsSync(record.storagePath)) {
            try {
              this.store.markAttachmentExpired(
                record.metadata.attachmentId,
                new Date(this.now()).toISOString(),
              );
            } catch {
              // ignore if store closed during shutdown
            }
            continue;
          }

          const outcome = await this.uploadSingleBackup(record);
          if (outcome === "retry") {
            this.consecutiveBackupFailures += 1;
            this.scheduleBackupRetry();
            return;
          }
          if (outcome === "synced") {
            this.consecutiveBackupFailures = 0;
          }

          if (i + 1 < pending.length && !this.stopped) {
            await delay(this.backupYieldMs);
          }
        }
      } while (this.rerunRequested && !this.stopped && this.isHubConnected());
    } finally {
      this.flushingBackups = false;
    }
  }

  private async uploadSingleBackup(
    record: StoredAttachmentRecord,
  ): Promise<"synced" | "permanent_skip" | "retry"> {
    const attachmentId = record.metadata.attachmentId;
    this.backupAttempts += 1;

    let bytes: Buffer;
    try {
      bytes =
        record.metadata.sizeBytes > ATTACHMENT_MAX_FILE_BYTES
          ? Buffer.alloc(0)
          : await readFile(record.storagePath as string);
    } catch {
      return "permanent_skip";
    }

    const url = buildHubAttachmentEndpointUrl(this.credentials.hubUrl, "/api/v1/attachments");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.credentials.credential}`,
      "Content-Type": record.metadata.mimeType,
      "X-Koto-Filename": encodeURIComponent(record.metadata.filename),
      "X-Koto-Attachment-Id": attachmentId,
    };
    if (record.metadata.source !== undefined) {
      headers["X-Koto-Attachment-Source"] = record.metadata.source;
    }

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), this.fetchTimeoutMs);
    timer.unref();
    const signal = AbortSignal.any([this.stopController.signal, timeoutController.signal]);

    try {
      const response =
        record.metadata.sizeBytes > ATTACHMENT_MAX_FILE_BYTES
          ? await uploadAttachmentParts({
              url: String(url),
              token: this.credentials.credential,
              filename: record.metadata.filename,
              mimeType: record.metadata.mimeType,
              source: record.metadata.source,
              sizeBytes: record.metadata.sizeBytes,
              sha256: record.metadata.sha256,
              attachmentId,
              signal: this.stopController.signal,
              fetchFn: (url, init) => {
                if (!(init?.body instanceof Uint8Array)) return this.fetchFn(url, init);
                const headers = new Headers(init.headers);
                headers.set("Content-Length", String(init.body.byteLength));
                return this.fetchFn(url, {
                  ...init,
                  headers,
                  ...backupBody(init.body, init.signal ?? signal, this.hasActiveTurns),
                });
              },
              read: async (start, length) => {
                const handle = await open(record.storagePath as string, "r");
                try {
                  const bytes = Buffer.alloc(length);
                  const read = await handle.read(bytes, 0, length, start);
                  if (read.bytesRead !== length) throw Error("attachment_changed");
                  return bytes;
                } finally {
                  await handle.close();
                }
              },
            })
          : await this.fetchFn(url, {
              method: "POST",
              headers: { ...headers, "Content-Length": String(bytes.length) },
              ...(bytes.length > 32768
                ? backupBody(bytes, signal, this.hasActiveTurns)
                : { body: new Uint8Array(bytes) }),
              signal,
            });

      if (response.status >= 200 && response.status < 300) {
        const rawJson = (await response.json()) as unknown;
        const parsed = attachmentUploadResponseSchema.safeParse(rawJson);
        if (!parsed.success || parsed.data.attachment.attachmentId !== attachmentId) {
          this.backupFailures += 1;
          this.onBackupError?.(
            attachmentId,
            new Error("Hub returned unexpected attachment upload response"),
          );
          return "retry";
        }
        try {
          this.store.markAttachmentHubBackedUp(attachmentId, new Date(this.now()).toISOString());
        } catch {
          // ignore if store closed during shutdown
        }
        this.backedUpCount += 1;
        return "synced";
      }

      // Permanent client-side errors (conflict, payload too large, invalid request) -> do not spin forever
      if (response.status === 400 || response.status === 409 || response.status === 413) {
        await response.body?.cancel().catch(() => {});
        this.backupFailures += 1;
        this.onBackupError?.(
          attachmentId,
          new Error(`Hub rejected backup: HTTP ${response.status}`),
        );
        try {
          this.store.markAttachmentHubBackupNotNeeded(attachmentId);
        } catch {
          // ignore
        }
        return "permanent_skip";
      }

      // Transient failures (401/408/429/5xx) -> retry with backoff / on reconnect
      await response.body?.cancel().catch(() => {});
      this.backupFailures += 1;
      this.onBackupError?.(attachmentId, new Error(`Hub backup failed: HTTP ${response.status}`));
      return "retry";
    } catch (err) {
      if (this.stopped) {
        return "retry";
      }
      this.backupFailures += 1;
      this.onBackupError?.(attachmentId, err);
      return "retry";
    } finally {
      clearTimeout(timer);
    }
  }

  private async performHubMetadataFetch(
    attachmentId: string,
    nowMs: number,
  ): Promise<AttachmentMetadata> {
    const metadataUrl = buildHubAttachmentEndpointUrl(
      this.credentials.hubUrl,
      `/api/v1/attachments/${encodeURIComponent(attachmentId)}/metadata`,
    );

    const timeoutMs = Math.min(this.fetchTimeoutMs, DEFAULT_HUB_ATTACHMENT_METADATA_TIMEOUT_MS);
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
    timer.unref();
    const signal = AbortSignal.any([this.stopController.signal, timeoutController.signal]);

    let response: Response;
    try {
      response = await this.fetchFn(metadataUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.credentials.credential}`,
        },
        signal,
      });
    } catch (err) {
      clearTimeout(timer);
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Failed to fetch attachment metadata "${attachmentId}" from Hub: ${err instanceof Error ? err.message : String(err)}`,
          true,
          {
            reason: "hub_attachment_fetch_failed",
            attachmentId,
          },
        ),
        { cause: err },
      );
    }

    try {
      if (response.status === 200) {
        let rawJson: unknown;
        try {
          rawJson = await response.json();
        } catch (err) {
          throw new KotoTransportError(
            createKotoError(
              "internal_error",
              `Hub returned malformed metadata JSON for attachment "${attachmentId}"`,
              true,
              {
                reason: "hub_attachment_fetch_failed",
                attachmentId,
              },
            ),
            { cause: err },
          );
        }

        const parsed = attachmentUploadResponseSchema.safeParse(rawJson);
        if (!parsed.success || parsed.data.attachment.attachmentId !== attachmentId) {
          throw new KotoTransportError(
            createKotoError(
              "internal_error",
              `Hub returned unexpected attachment metadata for "${attachmentId}"`,
              true,
              {
                reason: "hub_attachment_fetch_failed",
                attachmentId,
              },
            ),
          );
        }

        const metadata = parsed.data.attachment;
        if (metadata.status === "expired") {
          this.store.upsertExpiredAttachmentPlaceholder(metadata, nowMs);
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              `Attachment "${attachmentId}" has expired on Hub`,
              false,
              {
                reason: "attachment_expired",
                attachmentId,
                source: "hub",
                attachment: metadata as unknown as JsonObject,
              },
            ),
          );
        }
        if (metadata.sizeBytes > this.maxFileBytes) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              `Hub attachment "${attachmentId}" exceeds maximum size of ${this.maxFileBytes} bytes`,
              false,
              {
                reason: "file_too_large",
                attachmentId,
                maxBytes: this.maxFileBytes,
                actualBytes: metadata.sizeBytes,
              },
            ),
          );
        }
        return metadata;
      }

      if (response.status === 410) {
        let expiredMetadata: AttachmentMetadata | undefined;
        try {
          const parsed = attachmentErrorResponseSchema.safeParse(await response.json());
          if (parsed.success && parsed.data.attachment !== undefined) {
            expiredMetadata = parsed.data.attachment;
            this.store.upsertExpiredAttachmentPlaceholder(expiredMetadata, nowMs);
          }
        } catch {
          await response.body?.cancel().catch(() => {});
        }
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Attachment "${attachmentId}" has expired on Hub`,
            false,
            {
              reason: "attachment_expired",
              attachmentId,
              source: "hub",
              ...(expiredMetadata !== undefined
                ? { attachment: expiredMetadata as unknown as JsonObject }
                : {}),
            },
          ),
        );
      }

      if (response.status === 404) {
        let reason: unknown;
        try {
          const parsed = attachmentErrorResponseSchema.safeParse(await response.json());
          if (parsed.success) {
            reason = parsed.data.error.details?.reason;
          }
        } catch {
          await response.body?.cancel().catch(() => {});
        }
        if (reason === "attachment_not_found") {
          throw new KotoTransportError(
            createKotoError("not_found", `Attachment "${attachmentId}" not found on Hub`, false, {
              reason: "attachment_not_found",
              attachmentId,
              source: "hub",
            }),
          );
        }
        // Older Hub lacking GET /api/v1/attachments/:id/metadata: fall back to HEAD without downloading bytes.
        return await this.performHubHeadMetadataFallback(attachmentId, nowMs, signal);
      }

      await response.body?.cancel().catch(() => {});
      throw new KotoTransportError(
        createKotoError(
          response.status === 401 ? "unauthorized" : "internal_error",
          `Hub returned HTTP ${response.status} fetching attachment metadata "${attachmentId}"`,
          response.status >= 500 || response.status === 429,
          {
            reason: "hub_attachment_fetch_failed",
            attachmentId,
            statusCode: response.status,
          },
        ),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async performHubHeadMetadataFallback(
    attachmentId: string,
    nowMs: number,
    signal: AbortSignal,
  ): Promise<AttachmentMetadata> {
    const headUrl = buildHubAttachmentEndpointUrl(
      this.credentials.hubUrl,
      `/api/v1/attachments/${encodeURIComponent(attachmentId)}`,
    );

    let headRes: Response;
    try {
      headRes = await this.fetchFn(headUrl, {
        method: "HEAD",
        headers: {
          Authorization: `Bearer ${this.credentials.credential}`,
        },
        signal,
      });
    } catch (err) {
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Failed to probe attachment metadata "${attachmentId}" from Hub: ${err instanceof Error ? err.message : String(err)}`,
          true,
          {
            reason: "hub_attachment_fetch_failed",
            attachmentId,
          },
        ),
        { cause: err },
      );
    }

    await headRes.body?.cancel().catch(() => {});

    if (headRes.status === 405 || headRes.status === 501) {
      const downloaded = await this.fetchAttachmentFromHub(attachmentId, nowMs);
      return downloaded.metadata;
    }

    if (headRes.status === 410) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Attachment "${attachmentId}" has expired on Hub`,
          false,
          {
            reason: "attachment_expired",
            attachmentId,
            source: "hub",
          },
        ),
      );
    }

    if (headRes.status === 404) {
      throw new KotoTransportError(
        createKotoError("not_found", `Attachment "${attachmentId}" not found on Hub`, false, {
          reason: "attachment_not_found",
          attachmentId,
          source: "hub",
        }),
      );
    }

    if (headRes.status !== 200) {
      throw new KotoTransportError(
        createKotoError(
          headRes.status === 401 ? "unauthorized" : "internal_error",
          `Hub returned HTTP ${headRes.status} probing attachment "${attachmentId}"`,
          headRes.status >= 500 || headRes.status === 429,
          {
            reason: "hub_attachment_fetch_failed",
            attachmentId,
            statusCode: headRes.status,
          },
        ),
      );
    }

    const declaredSize = Number.parseInt(headRes.headers.get("content-length") ?? "0", 10);
    const sizeBytes = Number.isFinite(declaredSize) && declaredSize >= 0 ? declaredSize : 0;
    if (sizeBytes > this.maxFileBytes) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Hub attachment "${attachmentId}" exceeds maximum size of ${this.maxFileBytes} bytes`,
          false,
          {
            reason: "file_too_large",
            attachmentId,
            maxBytes: this.maxFileBytes,
            actualBytes: sizeBytes,
          },
        ),
      );
    }

    const mimeType = normalizeMimeType(headRes.headers.get("content-type") ?? undefined);
    const rawFilenameHeader = headRes.headers.get("x-koto-filename");
    let rawFilename: string | undefined;
    if (rawFilenameHeader !== null && rawFilenameHeader.length > 0) {
      try {
        rawFilename = decodeURIComponent(rawFilenameHeader);
      } catch {
        rawFilename = rawFilenameHeader;
      }
    } else {
      rawFilename = parseFilenameFromContentDisposition(
        headRes.headers.get("content-disposition") ?? undefined,
      );
    }
    const filename = sanitizeFilename(rawFilename, mimeType);
    const kind = inferAttachmentKind(mimeType, filename);
    const headerSha = headRes.headers.get("x-koto-attachment-sha256")?.trim().toLowerCase();
    const etagSha = headRes.headers
      .get("etag")
      ?.trim()
      .replace(/^W\//i, "")
      .replace(/^"|"$/g, "")
      .toLowerCase();
    const sha256 =
      headerSha && /^[a-f0-9]{64}$/.test(headerSha)
        ? headerSha
        : etagSha && /^[a-f0-9]{64}$/.test(etagSha)
          ? etagSha
          : createHash("sha256").update(attachmentId).digest("hex");
    const sourceHeader = headRes.headers.get("x-koto-attachment-source");
    const parsedSource = sourceHeader ? attachmentSourceSchema.safeParse(sourceHeader) : undefined;
    const source = parsedSource?.success ? parsedSource.data : undefined;

    return attachmentMetadataSchema.parse({
      attachmentId,
      filename,
      mimeType,
      kind,
      ...(source !== undefined ? { source } : {}),
      sizeBytes,
      sha256,
      status: "available",
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + this.ttlMs).toISOString(),
    });
  }

  private async performHubFetch(
    attachmentId: string,
    nowMs: number,
  ): Promise<StoredAttachmentRecord> {
    const url = buildHubAttachmentEndpointUrl(
      this.credentials.hubUrl,
      `/api/v1/attachments/${encodeURIComponent(attachmentId)}`,
    );

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), this.fetchTimeoutMs);
    timer.unref();
    const signal = AbortSignal.any([this.stopController.signal, timeoutController.signal]);

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.credentials.credential}`,
        },
        signal,
      });
    } catch (err) {
      clearTimeout(timer);
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Failed to fetch attachment "${attachmentId}" from Hub: ${err instanceof Error ? err.message : String(err)}`,
          true,
          {
            reason: "hub_attachment_fetch_failed",
            attachmentId,
          },
        ),
        { cause: err },
      );
    }

    try {
      if (response.status === 410) {
        let expiredMetadata: AttachmentMetadata | undefined;
        try {
          const parsed = attachmentErrorResponseSchema.safeParse(await response.json());
          if (parsed.success && parsed.data.attachment !== undefined) {
            expiredMetadata = parsed.data.attachment;
            this.store.upsertExpiredAttachmentPlaceholder(expiredMetadata, nowMs);
          }
        } catch {
          await response.body?.cancel().catch(() => {});
          // Non-JSON 410 body still surfaces structured attachment_expired error
        }

        const details: JsonObject = {
          reason: "attachment_expired",
          attachmentId,
          source: "hub",
          ...(expiredMetadata !== undefined
            ? { attachment: expiredMetadata as unknown as JsonObject }
            : {}),
        };
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Attachment "${attachmentId}" has expired on Hub`,
            false,
            details,
          ),
        );
      }

      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        throw new KotoTransportError(
          createKotoError("not_found", `Attachment "${attachmentId}" not found on Hub`, false, {
            reason: "attachment_not_found",
            attachmentId,
            source: "hub",
          }),
        );
      }

      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw new KotoTransportError(
          createKotoError(
            response.status === 401 ? "unauthorized" : "internal_error",
            `Hub returned HTTP ${response.status} fetching attachment "${attachmentId}"`,
            response.status >= 500 || response.status === 429,
            {
              reason: "hub_attachment_fetch_failed",
              attachmentId,
              statusCode: response.status,
            },
          ),
        );
      }

      const storagePath = join(this.storageDir, `${attachmentId}.blob`);
      const tempPath = storagePath + "." + randomUUID() + ".tmp";
      assertSufficientDiskSpace(this.storageDir, this.diskSpaceCheck);
      const handle = await open(tempPath, "wx", 0o600);
      try {
        const bytes = await downloadCheckedFile(response, this.maxFileBytes, attachmentId, handle);
        await handle.sync();
        await handle.close();
        if (bytes.length === 0) {
          throw new KotoTransportError(
            createKotoError("invalid_request", `Hub attachment "${attachmentId}" is empty`, false, {
              reason: "empty_attachment",
              attachmentId,
            }),
          );
        }

        const sha256 = bytes.sha256;
        const declaredSha = response.headers.get("x-koto-attachment-sha256")?.trim().toLowerCase();
        if (declaredSha !== undefined && declaredSha.length > 0 && declaredSha !== sha256) {
          throw new KotoTransportError(
            createKotoError(
              "internal_error",
              `Integrity check failed for Hub attachment "${attachmentId}" (SHA-256 mismatch)`,
              true,
              {
                reason: "attachment_integrity_mismatch",
                attachmentId,
              },
            ),
          );
        }

        const mimeType = normalizeMimeType(response.headers.get("content-type") ?? undefined);
        const rawFilenameHeader = response.headers.get("x-koto-filename");
        let rawFilename: string | undefined;
        if (rawFilenameHeader !== null && rawFilenameHeader.length > 0) {
          try {
            rawFilename = decodeURIComponent(rawFilenameHeader);
          } catch {
            rawFilename = rawFilenameHeader;
          }
        } else {
          rawFilename = parseFilenameFromContentDisposition(
            response.headers.get("content-disposition") ?? undefined,
          );
        }
        const filename = sanitizeFilename(rawFilename, mimeType);
        const kind = inferAttachmentKind(mimeType, filename);
        const textPreview = kind === "text" ? extractTextPreview(bytes.prefix) : undefined;
        const sourceHeader = response.headers.get("x-koto-attachment-source");
        const parsedSource = sourceHeader
          ? attachmentSourceSchema.safeParse(sourceHeader)
          : undefined;
        const source = parsedSource?.success ? parsedSource.data : undefined;

        await rename(tempPath, storagePath);

        const record = this.store.upsertDownloadedHubAttachment({
          attachmentId,
          filename,
          mimeType,
          kind,
          ...(source !== undefined ? { source } : {}),
          sizeBytes: bytes.length,
          sha256,
          storagePath,
          ...(textPreview !== undefined ? { textPreview } : {}),
          createdAtMs: nowMs,
          expiresAtMs: nowMs + this.ttlMs,
        });

        this.fetchedFromHubCount += 1;
        return record;
      } finally {
        await handle.close();
        await rm(tempPath, { force: true });
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
