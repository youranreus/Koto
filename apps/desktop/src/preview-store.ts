import { randomUUID } from "node:crypto";
import { type FileHandle, open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDocument, WorkspaceFiles, WorkspaceMedia } from "@koto/client-core";

import { fetchPreviewResource } from "@koto/transport/html-network";
import { isImagePath, isStreamPath } from "./file-access.ts";
import { imageByteLimit, previewImage } from "./media-image.ts";
import { openWebMedia } from "./web-media.ts";

export function previewUrl(url: string) {
  return /^koto-preview:\/\/document\/[a-f0-9-]{36}$/.test(url);
}
const inlineLimit = 256 * 1024;
type Bytes = Buffer<ArrayBuffer> | FileHandle | WorkspaceMedia;
type Preview = {
  bytes: Bytes;
  size: number;
  mime: string;
  current: () => boolean;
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
  async open(
    client: Pick<WorkspaceFiles, "readInto" | "openMedia"> | undefined,
    path: string,
    options: { revision?: string; signal: AbortSignal },
    current: () => boolean,
    inline: boolean,
  ) {
    const web = /^https?:\/\//i.test(path);
    if (!client && !web) throw Error("invalid_preview");
    if (web && inline && isStreamPath(new URL(path).pathname)) {
      const media = await openWebMedia(path, options.signal);
      if (!current()) throw Error("stale_preview");
      return this.stream(media, current);
    }
    if (client && isStreamPath(path)) {
      const media = await client.openMedia(path, options);
      if (!current()) throw Error("stale_preview");
      return this.stream(media, current);
    }
    if (client && (!isImagePath(path) || (!inline && /\.svg$/i.test(path)))) {
      if (inline) throw Error("invalid_preview");
      return this.read(client, path, options, current);
    }
    const blocks: Uint8Array[] = [];
    let length = 0;
    function add(bytes: Uint8Array) {
      length += bytes.length;
      if (length > imageByteLimit || !current()) throw Error("invalid_preview");
      blocks.push(bytes);
    }
    let revision: string;
    if (web && inline) {
      const response = await fetchPreviewResource(new Request(path, { signal: options.signal }));
      if (
        !response.ok ||
        !response.body ||
        Number(response.headers.get("content-length")) > imageByteLimit
      ) {
        await response.body?.cancel();
        throw Error("invalid_preview");
      }
      for await (const bytes of response.body) add(bytes);
      revision = randomUUID();
    } else if (client) {
      const info = await client.readInto(path, options, async (bytes, total) => {
        if (total > imageByteLimit) throw Error("invalid_preview");
        add(bytes);
      });
      revision = info.revision;
    } else throw Error("invalid_preview");
    const { bytes, mime } = await previewImage(Buffer.concat(blocks, length));
    if (!current() || options.signal.aborted) throw Error("stale_preview");
    return {
      kind: "image" as const,
      path,
      revision,
      byteLength: bytes.length,
      mime,
      url: this.store(bytes, mime, current),
    };
  }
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
  release(url: string) {
    const entry = this.documents.get(url);
    if (!entry) return;
    this.documents.delete(url);
    clearTimeout(entry.timer);
    if ("close" in entry.bytes) void entry.bytes.close().catch(() => {});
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
  stream({ read, ...doc }: WorkspaceMedia, current: () => boolean) {
    return { ...doc, url: this.store({ ...doc, read }, doc.mime, current, doc.byteLength) };
  }
  private store(bytes: Bytes, mime: string, current: () => boolean, size?: number) {
    if (
      mime !== "text/plain; charset=utf-8" &&
      !/^(application\/pdf|audio\/(mpeg|wav|flac|aac|ogg|mp4)|video\/(mp4|quicktime|webm)|image\/(png|jpeg|gif|webp|heic|heif|avif|bmp|tiff|svg\+xml))$/.test(
        mime,
      )
    )
      throw Error("invalid_preview");
    const url = `koto-preview://document/${randomUUID()}`;
    const timer = setTimeout(() => this.release(url), "kind" in bytes ? 3600000 : 120000).unref();
    this.documents.set(url, {
      bytes,
      mime,
      current,
      size: size ?? (Buffer.isBuffer(bytes) ? bytes.length : 0),
      timer,
    });

    return url;
  }
  serve({ url, method, headers, signal }: Request): Response {
    const entry = this.documents.get(url);
    if (!entry || method !== "GET") return new Response(null, { status: 403 });
    if (!entry.current()) {
      this.release(url);
      return new Response(null, { status: 403 });
    }
    const { bytes, size } = entry;
    const valid = () => this.documents.get(url) === entry && entry.current();
    const release = () => this.release(url);
    const range = headers.get("Range");
    let offset = 0;
    let end = size;
    if (range !== null) {
      const parts = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (parts) {
        offset = parts[1] ? Number(parts[1]) : Math.max(size - Number(parts[2]), 0);
        if (parts[1] && parts[2]) end = Math.min(size, Number(parts[2]) + 1);
      }
      if (!parts || offset >= end || !Number.isSafeInteger(offset) || !Number.isSafeInteger(end))
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    entry.timer.refresh();
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            if (!valid() || signal.aborted) throw Error("stale_preview");
            entry.timer.refresh();
            const count = Math.min(inlineLimit, end - offset);
            if (count) {
              let block: Uint8Array;
              if (Buffer.isBuffer(bytes)) block = bytes.subarray(offset, offset + count);
              else if ("kind" in bytes) {
                block = (await bytes.read(offset)).subarray(0, count);
                if (!block.length || !valid() || signal.aborted) throw Error("stale_preview");
              } else {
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
            if (offset === end) {
              controller.close();
            }
          } catch (error) {
            if (!valid()) release();
            controller.error(error);
          }
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      status: range ? 206 : 200,
      headers: {
        ...(range ? { "Content-Range": `bytes ${offset}-${end - 1}/${size}` } : {}),
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges",
        "Content-Length": String(end - offset),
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
