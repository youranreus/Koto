import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import {
  type AttachmentMetadata,
  type AttachmentSource,
  attachmentSourceSchema,
} from "@koto/protocol";

const root = "/api/v1/attachments/uploads";
const partBytes = 512 * 1024;
const ttl = 24 * 3600 * 1000;
const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
type Manifest = {
  owner: string;
  requestId?: string;
  filename: string;
  mimeType: string;
  source: AttachmentSource;
  sizeBytes: number;
  sha256: string;
  attachmentId: string;
  uploadId: string;
  expires: number;
  parts: Record<string, string>;
  receipt?: AttachmentMetadata;
};
export type PreparedBlob = { path: string; length: number; sha256: string; prefix: Buffer };
function respond(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}
function reject(res: ServerResponse, status: number) {
  respond(res, status, {
    error: {
      code: status === 409 ? "conflict" : status === 404 ? "not_found" : "invalid_request",
      message: status === 413 ? "附件超出可用存储空间" : "附件上传失败，请重试",
      retryable: false,
    },
  });
}
async function read(req: IncomingMessage, limit: number) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      return;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export class AttachmentParts {
  private readonly entries = new Map<string, Manifest>();
  private readonly busy = new Set<string>();
  private readonly dir: string;
  private readonly quota: number;
  private readonly now: () => number;
  constructor(storage: string, quota: number, now: () => number) {
    this.quota = quota;
    this.now = now;
    this.dir = join(storage, ".uploads");
    mkdirSync(this.dir, { mode: 0o700, recursive: true });
    for (const file of readdirSync(this.dir)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
      try {
        const item = JSON.parse(readFileSync(join(this.dir, file), "utf8")) as Manifest;
        if (file !== item.uploadId + ".json" || !item.parts || !Number.isSafeInteger(item.expires))
          continue;
        if (!item.receipt && !existsSync(join(this.dir, item.uploadId + ".part"))) {
          this.remove(item);
          continue;
        }
        this.entries.set(item.uploadId, item);
      } catch {
        /* Unreadable staging data must not prevent the daemon from starting. */
      }
    }
    this.sweep();
  }
  sweep() {
    for (const item of this.entries.values())
      if (item.expires <= this.now() && !this.busy.has(item.uploadId)) this.remove(item);
  }
  private remove(item: Manifest) {
    for (const suffix of [".part", ".json", ".tmp"])
      rmSync(join(this.dir, item.uploadId + suffix), { force: true });
    this.entries.delete(item.uploadId);
  }
  private save(item: Manifest) {
    const path = join(this.dir, item.uploadId);
    writeFileSync(path + ".tmp", JSON.stringify(item), { mode: 0o600 });
    renameSync(path + ".tmp", path + ".json");
    this.entries.set(item.uploadId, item);
  }
  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    owner: string,
    backup: boolean,
    commit: (manifest: Manifest, data: PreparedBlob) => AttachmentMetadata,
    allowNew = true,
  ) {
    this.sweep();
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const progress = (item: Manifest) => ({
      uploadId: item.uploadId,
      partBytes,
      expiresAt: new Date(item.expires).toISOString(),
      received: Object.keys(item.parts).map(Number),
    });
    if (path === root && req.method === "POST") {
      const body = await read(req, 8192);
      if (!body) return reject(res, 413);
      let input: Record<string, unknown>;
      try {
        input = JSON.parse(body.toString());
      } catch {
        return reject(res, 400);
      }
      const { filename, mimeType, sizeBytes, sha256, attachmentId, requestId } = input ?? {};
      const source = attachmentSourceSchema.safeParse(input?.source ?? "upload");
      if (
        (requestId !== undefined &&
          (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId))) ||
        !source.success ||
        typeof filename !== "string" ||
        !filename ||
        typeof mimeType !== "string" ||
        !mimeType ||
        typeof sizeBytes !== "number" ||
        !Number.isSafeInteger(sizeBytes) ||
        sizeBytes < 1 ||
        typeof sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(sha256) ||
        (attachmentId !== undefined &&
          (!backup ||
            typeof attachmentId !== "string" ||
            !/^[a-zA-Z0-9_-]{1,128}$/.test(attachmentId)))
      )
        return reject(res, 400);
      let reserved = 0;
      for (const item of this.entries.values()) {
        if (
          (!item.receipt || requestId) &&
          item.requestId === requestId &&
          item.owner === owner &&
          item.filename === filename &&
          item.mimeType === mimeType &&
          item.sizeBytes === sizeBytes &&
          item.sha256 === sha256 &&
          item.source === source.data &&
          (!attachmentId || item.attachmentId === attachmentId)
        )
          return respond(res, 200, progress(item));
        if (!item.receipt) reserved += item.sizeBytes;
      }
      // Rollback stops new allocations but keeps existing manifests resumable.
      if (!allowNew) return reject(res, 409);
      if (this.entries.size >= 8192) return reject(res, 429);
      if (sizeBytes > this.quota - reserved) return reject(res, 413);
      const item: Manifest = {
        owner,
        ...(requestId === undefined ? {} : { requestId }),
        filename,
        mimeType,
        source: source.data,
        sizeBytes,
        sha256,
        attachmentId: attachmentId ?? randomUUID(),
        uploadId: randomUUID(),
        expires: this.now() + ttl,
        parts: {},
      };
      writeFileSync(join(this.dir, item.uploadId + ".part"), "", { mode: 0o600, flag: "wx" });
      this.save(item);
      return respond(res, 201, progress(item));
    }
    const [id, verb, indexRaw, extra] = path.slice(root.length + 1).split("/");
    const item = id ? this.entries.get(id) : undefined;
    if (!item || item.owner !== owner || extra !== undefined) return reject(res, 404);
    if (this.busy.has(item.uploadId)) return reject(res, 409);
    if (!verb && req.method === "GET") return respond(res, 200, progress(item));
    if (!verb && req.method === "DELETE") {
      this.remove(item);
      return respond(res, 200, { cancelled: true });
    }
    const file = join(this.dir, item.uploadId + ".part");
    if (this.busy.size >= 12) return reject(res, 429);
    this.busy.add(item.uploadId);
    try {
      if (
        verb === "parts" &&
        req.method === "PUT" &&
        indexRaw !== undefined &&
        /^\d+$/.test(indexRaw)
      ) {
        const index = Number(indexRaw),
          offset = index * partBytes;
        if (item.receipt || !Number.isSafeInteger(offset) || offset >= item.sizeBytes)
          return reject(res, 409);
        const bytes = await read(req, partBytes);
        if (!bytes || bytes.length !== Math.min(partBytes, item.sizeBytes - offset))
          return reject(res, 400);
        const digest = sha(bytes);
        if (req.headers["x-part-sha256"] !== digest) return reject(res, 400);
        if (item.parts[index] !== undefined && item.parts[index] !== digest)
          return reject(res, 409);
        const handle = await open(file, "r+");
        try {
          let written = 0;
          while (written < bytes.length) {
            const result = await handle.write(
              bytes,
              written,
              bytes.length - written,
              offset + written,
            );
            if (!result.bytesWritten) throw Error("Write stalled");
            written += result.bytesWritten;
          }
          await handle.datasync();
        } finally {
          await handle.close();
        }
        item.parts[index] = digest;
        item.expires = this.now() + ttl;
        this.save(item);
        return respond(res, 200, { index });
      }
      if (verb === "complete" && indexRaw === undefined && req.method === "POST") {
        if (item.receipt) return respond(res, 200, { attachment: item.receipt });
        if (
          Object.keys(item.parts).length !== Math.ceil(item.sizeBytes / partBytes) ||
          !existsSync(file)
        )
          return reject(res, 409);
        const hash = createHash("sha256");
        let prefix: Buffer | undefined;
        for await (const chunk of createReadStream(file)) {
          prefix ??= chunk.subarray(0, 8192);
          hash.update(chunk);
        }
        if (!prefix || hash.digest("hex") !== item.sha256) {
          this.remove(item);
          return reject(res, 409);
        }
        item.receipt = commit(item, {
          path: file,
          length: item.sizeBytes,
          sha256: item.sha256,
          prefix,
        });
        this.save(item);
        rmSync(file, { force: true });
        return respond(res, 201, { attachment: item.receipt });
      }
      return reject(res, 404);
    } finally {
      this.busy.delete(item.uploadId);
    }
  }
}

export function streamAttachment(
  path: string,
  size: number,
  range: string | undefined,
  res: ServerResponse,
  headers: Record<string, string>,
) {
  const match = range?.match(/^bytes=(\d+)-(\d*)$/);
  const start = Number(match?.[1] ?? 0),
    end = Math.min(size - 1, match?.[2] ? Number(match[2]) : size - 1);
  if (range && (!match || start > end)) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` });
    res.end();
    return;
  }
  const fd = openSync(path, "r");
  res.writeHead(range ? 206 : 200, {
    ...headers,
    "Accept-Ranges": "bytes",
    "Content-Length": String(end - start + 1),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
  });
  const stream = createReadStream(path, { start, end, fd });
  res.once("close", () => stream.destroy());
  stream.on("error", () => res.destroy()).pipe(res);
}

// Repeat the manifest after an interruption to recover the server's independently
// verified part set. No credential or local path is used as the upload identity.
export async function uploadAttachmentParts(input: {
  url: string;
  token: string;
  filename: string;
  mimeType: string;
  source?: AttachmentSource | undefined;
  sizeBytes: number;
  sha256: string;
  attachmentId?: string;
  signal?: AbortSignal;
  requestId?: string;
  cancelOnAbort?: boolean;
  read: (start: number, length: number) => Promise<Uint8Array>;
  fetchFn?: typeof fetch;
}) {
  const { filename, mimeType, source, sizeBytes, sha256, attachmentId } = input;
  const base = input.url + "/uploads";
  const call = async (url: string, method: string, body?: Uint8Array | string, digest?: string) => {
    const timeout = AbortSignal.timeout(30000);
    const response = await (input.fetchFn ?? fetch)(url, {
      method,
      redirect: "error",
      signal: input.signal ? AbortSignal.any([timeout, input.signal]) : timeout,
      headers: {
        Authorization: "Bearer " + input.token,
        ...(digest ? { "x-part-sha256": digest } : { "Content-Type": "application/json" }),
      },
      ...(body !== undefined
        ? { body: typeof body === "string" ? body : new Uint8Array(body) }
        : {}),
    });
    return response;
  };
  const initial = await call(
    base,
    "POST",
    JSON.stringify({
      filename,
      mimeType,
      source,
      sizeBytes,
      sha256,
      attachmentId,
      requestId: input.requestId,
    }),
  );
  if (!initial.ok) return initial;
  const progress = (await initial.json()) as {
    uploadId: string;
    partBytes: number;
    received: number[];
  };
  if (
    !/^[a-f0-9-]{36}$/.test(progress.uploadId) ||
    !Number.isSafeInteger(progress.partBytes) ||
    progress.partBytes <= 0 ||
    progress.partBytes > 1024 * 1024 ||
    !Array.isArray(progress.received)
  )
    throw Error("invalid_upload_response");
  const target = base + "/" + progress.uploadId;
  const received = new Set(progress.received);
  try {
    for (let offset = 0, index = 0; offset < sizeBytes; offset += progress.partBytes, index++) {
      if (received.has(index)) continue;
      input.signal?.throwIfAborted();
      const bytes = await input.read(offset, Math.min(sizeBytes - offset, progress.partBytes));
      const response = await call(
        target + "/parts/" + index,
        "PUT",
        bytes,
        sha(Buffer.from(bytes)),
      );
      if (!response.ok) return response;
      await response.body?.cancel();
    }
    return await call(target + "/complete", "POST");
  } finally {
    if (input.cancelOnAbort && input.signal?.aborted) {
      void (input.fetchFn ?? fetch)(target, {
        method: "DELETE",
        redirect: "error",
        headers: { Authorization: "Bearer " + input.token },
        signal: AbortSignal.timeout(5000),
      })
        .then((r) => r.body?.cancel())
        .catch(() => {});
    }
  }
}
