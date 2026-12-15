import { randomUUID } from "node:crypto";
import { type FileHandle, open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDocument, WorkspaceFiles } from "@koto/client-core";

export function previewUrl(url: string) {
  return /^koto-preview:\/\/document\/[a-f0-9-]{36}$/.test(url);
}
const inlineLimit = 256 * 1024;
type Bytes = Buffer<ArrayBuffer> | FileHandle;
type Preview = {
  bytes: Bytes;
  size: number;
  mime: string;
  current: () => boolean;
  claimed: boolean;
  timer: NodeJS.Timeout;
};

// Unlink the empty file before writing any private content. Only the open
// descriptor can serve it, and process exit releases it even after a crash.
async function temporaryFile() {
  const path = join(tmpdir(), randomUUID());
  const file = await open(path, "wx+", 0o600);
  try {
    await unlink(path);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export class PreviewStore {
  private readonly documents = new Map<string, Preview>();
  async read(
    client: Pick<WorkspaceFiles, "readInto">,
    path: string,
    options: { revision?: string; signal?: AbortSignal },
    current: () => boolean,
  ) {
    let file: FileHandle | undefined;
    let small: Buffer<ArrayBuffer> = Buffer.alloc(0);
    let written = 0;
    try {
      const doc = await client.readInto(path, options, async (bytes, size) => {
        if (!current()) throw Error("stale_preview");
        if (size <= inlineLimit && !written) small = bytes;
        else {
          if (!file) {
            file = await temporaryFile();
            if (small.length) await file.writeFile(small);
          }
          await file.writeFile(bytes);
        }
        written += bytes.length;
      });
      if (!current() || options.signal?.aborted || written !== doc.byteLength)
        throw Error("stale_preview");
      if (doc.kind === "text" && !file) return { ...doc, text: small.toString("utf8") };
      const url = this.store(
        file ?? small,
        doc.kind === "text" ? "text/plain; charset=utf-8" : doc.mime,
        current,
        written,
      );
      file = undefined;
      return doc.kind === "text" ? { ...doc, kind: "utf8" as const, url } : { ...doc, url };
    } finally {
      await file?.close();
    }
  }
  clear() {
    for (const key of this.documents.keys()) this.release(key);
  }
  private release(url: string) {
    const entry = this.documents.get(url);
    if (!entry) return;
    this.documents.delete(url);
    clearTimeout(entry.timer);
    if (!Buffer.isBuffer(entry.bytes)) void entry.bytes.close().catch(() => {});
  }
  publish(
    { base64, ...doc }: Exclude<WorkspaceDocument, { kind: "text" }>,
    current: () => boolean,
  ) {
    const url = this.store(Buffer.from(base64, "base64"), doc.mime, current);
    return { ...doc, url };
  }
  publishText(
    { text, ...doc }: Extract<WorkspaceDocument, { kind: "text" }>,
    current: () => boolean,
  ) {
    const url = this.store(Buffer.from(text), "text/plain; charset=utf-8", current);
    return { ...doc, kind: "utf8" as const, url };
  }
  private store(bytes: Bytes, mime: string, current: () => boolean, size?: number) {
    if (
      mime !== "text/plain; charset=utf-8" &&
      !/^(application\/pdf|image\/(png|jpeg|gif|webp|heic|heif|avif|bmp|tiff))$/.test(mime)
    )
      throw Error("invalid_preview");
    const url = `koto-preview://document/${randomUUID()}`;
    const timer = setTimeout(() => this.release(url), 120000).unref();
    this.documents.set(url, {
      bytes,
      mime,
      current,
      size: size ?? (Buffer.isBuffer(bytes) ? bytes.length : 0),
      claimed: false,
      timer,
    });
    while (this.documents.size > 4) this.release(this.documents.keys().next().value ?? "");
    return url;
  }
  serve({ url, method }: Request): Response {
    const entry = this.documents.get(url);
    if (!entry || method !== "GET" || entry.claimed) return new Response(null, { status: 403 });
    if (!entry.current()) {
      this.release(url);
      return new Response(null, { status: 403 });
    }
    entry.claimed = entry.mime.startsWith("text/");
    const { bytes, size } = entry;
    const valid = () => this.documents.get(url) === entry && entry.current();
    const release = () => this.release(url);
    let offset = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            if (!valid()) throw Error("stale_preview");
            const count = Math.min(inlineLimit, size - offset);
            if (count) {
              let block: Uint8Array;
              if (Buffer.isBuffer(bytes)) block = bytes.subarray(offset, offset + count);
              else {
                const { buffer, bytesRead } = await bytes.read(
                  Buffer.alloc(count),
                  0,
                  count,
                  offset,
                );
                if (!bytesRead || !valid()) throw Error("stale_preview");
                block = buffer.subarray(0, bytesRead);
              }
              offset += block.length;
              controller.enqueue(block);
            }
            if (offset === size) {
              controller.close();
              if (entry.claimed) release();
            }
          } catch (error) {
            release();
            controller.error(error);
          }
        },
        cancel() {
          if (entry.claimed) release();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      headers: {
        "Content-Length": String(size),
        "Content-Type": entry.mime,
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "koto-app://desktop",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
}
