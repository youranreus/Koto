import { createHash, randomUUID } from "node:crypto";
import { HUB_MACHINE_BACKFILL_MAX_BYTES, type JsonObject } from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import type { HubStore } from "./store.ts";

// At most one partial upload per authenticated Machine connection. Never move
// durable cursors until the reassembled request passes normal batch validation.
const uploads = new WeakMap<
  object,
  { id: string; parts: Buffer[]; bytes: number; expires: NodeJS.Timeout }
>();
function invalid(): never {
  throw new KotoTransportError(createKotoError("invalid_request", "Invalid sync fragment", false));
}

const staged = new WeakMap<
  object,
  {
    id: string;
    key: string;
    next: number;
    length: number;
    digest: ReturnType<typeof createHash>;
    expire: NodeJS.Timeout;
    store: HubStore;
  }
>();

export function clearSyncParts(connection: object) {
  clearTimeout(pages.get(connection)?.expire);
  pages.delete(connection);
  const partial = staged.get(connection);
  if (partial) {
    clearTimeout(partial.expire);
    partial.store.discardContentParts(partial.key);
    staged.delete(connection);
  }
  const upload = uploads.get(connection);
  if (upload) clearTimeout(upload.expires);
  uploads.delete(connection);
}

export function acceptSyncPart(
  connection: object,
  params: JsonObject | undefined,
): JsonObject | undefined {
  const { id, index, data, last } = params ?? {};
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 128 ||
    typeof data !== "string" ||
    !data ||
    typeof last !== "boolean" ||
    Buffer.byteLength(JSON.stringify(params)) > HUB_MACHINE_BACKFILL_MAX_BYTES
  )
    invalid();
  if (index === 0) {
    clearSyncParts(connection);
    uploads.set(connection, {
      id,
      parts: [],
      bytes: 0,
      expires: setTimeout(() => clearSyncParts(connection), 60000).unref(),
    });
  }
  const upload = uploads.get(connection);
  if (!upload || id !== upload.id || index !== upload.parts.length) invalid();
  const bytes = Buffer.from(data, "base64");
  if (
    bytes.toString("base64") !== data ||
    upload.parts.length >= 32 ||
    upload.bytes + bytes.length > 16 * HUB_MACHINE_BACKFILL_MAX_BYTES
  ) {
    clearSyncParts(connection);
    invalid();
  }
  upload.bytes += bytes.length;
  upload.parts.push(bytes);
  if (!last) return;
  clearSyncParts(connection);
  try {
    const batch = JSON.parse(Buffer.concat(upload.parts).toString("utf8"));
    if (
      batch?.batchId !== id ||
      batch.events?.length !== 1 ||
      !batch.events[0]?.channel?.startsWith("session:") ||
      batch.machine ||
      batch.projects ||
      batch.sessions
    )
      invalid();
    return batch;
  } catch {
    invalid();
  }
}

// A short-lived, server-owned key isolates concurrent uploads even when two
// Machines pick the same batch id. Only the final request carries the summary.
export function stageSyncContent(connection: object, store: HubStore, params?: JsonObject) {
  const { id, index, data, batch } = params ?? {};
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 128 ||
    typeof data !== "string" ||
    !data ||
    Buffer.byteLength(JSON.stringify(params)) > HUB_MACHINE_BACKFILL_MAX_BYTES
  )
    invalid();
  if (index === 0) {
    clearSyncParts(connection);
    staged.set(connection, {
      id,
      key: randomUUID(),
      next: 0,
      length: 0,
      digest: createHash("sha256"),
      store,
      expire: setTimeout(() => clearSyncParts(connection), 60_000).unref(),
    });
  }
  const item = staged.get(connection);
  if (!item || item.id !== id || index !== item.next) invalid();
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.toString("base64") !== data) invalid();
  store.stageContentPart(item.key, index, bytes);
  item.next++;
  item.expire.refresh();
  item.digest.update(bytes);
  item.length += bytes.length;
  if (batch === undefined) return;
  const sha256 = item.digest.digest("hex");
  if (params?.sha256 !== sha256) {
    clearSyncParts(connection);
    invalid();
  }
  return { key: item.key, batch, ref: { partCount: item.next, bytes: item.length, sha256 } };
}

// Keep half-written snapshots invisible. A reconnect restarts from byte zero.
const pages = new WeakMap<
  object,
  { key: string; parts: Buffer[]; bytes: number; expire: NodeJS.Timeout }
>();
export function acceptHtmlPart(
  connection: object,
  store: HubStore,
  machineId: string,
  params: JsonObject = {},
) {
  const { sessionId, snapshotId, turnId, data, offset, size } = params;
  if (
    typeof sessionId !== "string" ||
    store.getSession(sessionId)?.machineId !== machineId ||
    typeof snapshotId !== "string" ||
    !/^[0-9a-f]{64}$/.test(snapshotId) ||
    typeof turnId !== "string" ||
    typeof data !== "string" ||
    data.length > 350000 ||
    typeof size !== "number" ||
    size > 96 * 1024 * 1024 ||
    typeof offset !== "number" ||
    offset < 0 ||
    offset >= size
  )
    invalid();
  const key = JSON.stringify([sessionId, turnId, snapshotId, size]);
  let current = pages.get(connection);
  if (offset === 0) {
    clearTimeout(current?.expire);
    current = {
      key,
      parts: [],
      bytes: 0,
      expire: setTimeout(() => pages.delete(connection), 60000).unref(),
    };
    pages.set(connection, current);
  }
  const part = Buffer.from(data, "base64");
  if (
    !current ||
    current.key !== key ||
    current.bytes !== offset ||
    part.length !== Math.min(256 * 1024, size - offset)
  )
    invalid();
  current.parts.push(part);
  current.bytes += part.length;
  current.expire.refresh();
  if (current.bytes < size) return { pending: true };
  pages.delete(connection);
  clearTimeout(current.expire);
  store.htmlSnapshots.import(sessionId, turnId, snapshotId, Buffer.concat(current.parts));
  return { pending: false };
}
