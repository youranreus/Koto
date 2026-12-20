import { HUB_MACHINE_BACKFILL_MAX_BYTES, type JsonObject } from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

// At most one partial upload per authenticated Machine connection. Never move
// durable cursors until the reassembled request passes normal batch validation.
const uploads = new WeakMap<
  object,
  { id: string; parts: Buffer[]; bytes: number; expires: NodeJS.Timeout }
>();
function invalid(): never {
  throw new KotoTransportError(createKotoError("invalid_request", "Invalid sync fragment", false));
}

export function clearSyncParts(connection: object) {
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
