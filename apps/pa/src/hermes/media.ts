import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { type MindHubFrame, PROJECT_FILE_CHUNK_BYTES } from "@koto/protocol";

export async function scratchChunk(
  home: string,
  request: Extract<MindHubFrame, { type: "mediaChunk" }>,
) {
  const root = resolve(home, "cache", "scratch");
  const path = request.path.startsWith("~/cache/scratch/")
    ? home + request.path.slice(1)
    : request.path;
  if (
    !path.startsWith(root + sep) ||
    path !== resolve(path) ||
    !/\.(png|jpe?g|webp|gif|heic|heif|avif|bmp|tiff?|mp3|wav|m4a|flac|ogg|opus|aac|mp4|mov|m4v|webm|pdf)$/i.test(
      path,
    ) ||
    (await realpath(path)) !== path
  )
    throw Error("invalid_media");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat({ bigint: true });
    const size = Number(stat.size);
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      !Number.isSafeInteger(size) ||
      request.offset >= size ||
      (await realpath(path)) !== path
    )
      throw Error("invalid_media");
    const revision = createHash("sha256")
      .update([stat.dev, stat.ino, stat.ctimeNs, stat.size].join(":"))
      .digest("hex");
    if (request.revision && revision !== request.revision) throw Error("stale_media");
    const data = Buffer.alloc(Math.min(size - request.offset, PROJECT_FILE_CHUNK_BYTES));
    const result = await file.read(data, 0, data.length, request.offset);
    if (
      result.bytesRead !== data.length ||
      (await file.stat({ bigint: true })).ctimeNs !== stat.ctimeNs
    )
      throw Error("stale_media");
    return { size, revision, data: data.toString("base64"), offset: request.offset };
  } finally {
    await file.close();
  }
}
