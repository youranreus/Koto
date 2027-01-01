import { randomUUID } from "node:crypto";
import { mediaMime, type WorkspaceMedia } from "@koto/client-core";
import { fetchPreviewResource } from "@koto/transport/html-network";

const chunk = 256 * 1024;

export async function openWebMedia(
  path: string,
  signal: AbortSignal,
  request: (request: Request) => Promise<Response> = fetchPreviewResource,
): Promise<WorkspaceMedia> {
  let size = 0;
  async function range(offset: number) {
    const end = Math.min(offset + chunk, size || chunk) - 1;
    const response = await request(
      new Request(path, { headers: { Range: "bytes=" + offset + "-" + end }, signal }),
    );
    const reader = response.body?.getReader();
    if (!reader) throw Error("invalid_range");
    try {
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
      const total = Number(match?.[3]);
      if (response.status === 200 && !offset) {
        // A small non-seekable response may fit in the initial block.
        size = Number(response.headers.get("content-length"));
        if (!Number.isSafeInteger(size) || size < 1 || size > chunk) throw Error("invalid_range");
      } else {
        if (
          response.status !== 206 ||
          !Number.isSafeInteger(total) ||
          total <= offset ||
          (size && total !== size) ||
          Number(match?.[1]) !== offset ||
          Number(match?.[2]) !== Math.min(end, total - 1)
        )
          throw Error("invalid_range");
        size = total;
      }
      const buffer = Buffer.alloc(Math.min(chunk, size - offset));
      let pos = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (pos + value.length > buffer.length) throw Error("invalid_range");
        buffer.set(value, pos);
        pos += value.length;
      }
      if (pos !== buffer.length) throw Error("invalid_range");
      return buffer;
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  const head = await range(0);
  const mime = mediaMime(new URL(path).pathname, head);
  return {
    path,
    revision: randomUUID(),
    mime,
    byteLength: size,
    kind: mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : "pdf",
    async read(offset) {
      signal.throwIfAborted();
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size)
        throw Error("invalid_range");
      return offset < head.length ? head.subarray(offset) : range(offset);
    },
  };
}
