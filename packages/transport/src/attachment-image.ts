import { execFile } from "node:child_process";
import { closeSync, openSync, readSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { AttachmentMetadata } from "@koto/protocol";
import { imageSize } from "image-size";

const run = promisify(execFile);
const pixelBudget = 32_000_000;
let running = 0;

export function validAvatarUpload({ image, rows }: { image: string; rows: number }): boolean {
  try {
    const bytes = Buffer.from(image.slice(image.indexOf(",") + 1), "base64");
    const { type, width, height } = imageSize(bytes);
    if (
      !type ||
      !["jpg", "webp", "png"].includes(type) ||
      !image.startsWith("data:image/" + (type === "jpg" ? "jpeg" : type) + ";base64,")
    )
      return false;
    return rows === 1
      ? width > 0 && height > 0 && width * height <= pixelBudget
      : width === 1536 && height === 208 * rows;
  } catch {
    return false;
  }
}

export function validAvatarDimensions(dataUrl: string): boolean {
  try {
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
    const { type, width, height } = imageSize(bytes);
    return type === "jpg" && width > 0 && height > 0 && width * height <= pixelBudget;
  } catch {
    return false;
  }
}

// Read only the bounded image header, never decode on the websocket event loop.
export function withImageInfo(
  metadata: AttachmentMetadata,
  path: string | null,
): AttachmentMetadata {
  if (metadata.kind !== "image" || !path || metadata.status !== "available") return metadata;
  try {
    const header = Buffer.alloc(Math.min(metadata.sizeBytes, 65536));
    const fd = openSync(path, "r");
    try {
      readSync(fd, header);
    } finally {
      closeSync(fd);
    }
    const { type, width, height, orientation } = imageSize(header);
    if (
      !type ||
      !["jpg", "png", "gif", "webp", "heif", "avif", "bmp", "tiff"].includes(type) ||
      width < 1 ||
      height < 1
    )
      return metadata;
    return {
      ...metadata,
      pixelWidth: width,
      pixelHeight: height,
      imageOrientation: orientation && orientation >= 1 && orientation <= 8 ? orientation : 1,
      ...(width * height <= pixelBudget ? { thumbnailId: metadata.attachmentId } : {}),
    };
  } catch {
    return metadata;
  }
}

export async function sendThumbnail(
  res: ServerResponse,
  metadata: AttachmentMetadata,
  path: string,
) {
  if (!withImageInfo(metadata, path).thumbnailId) {
    res.writeHead(415);
    res.end();
    return;
  }
  if (running >= 2) {
    res.writeHead(503, { "Retry-After": "1" });
    res.end();
    return;
  }
  running++;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(dirname(path), ".thumbnail-"));
    const out = join(dir, "preview.jpg");
    const options = { timeout: 8000, maxBuffer: 65536 };
    if (process.platform === "darwin")
      await run(
        "/usr/bin/sips",
        ["-s", "format", "jpeg", "-Z", "480", path, "--out", out],
        options,
      );
    else
      await run(
        "/usr/bin/vipsthumbnail",
        [path, "--size", "480x480", "-o", out + "[strip]"],
        options,
      );
    const result = await readFile(out);
    if (result.length > 1024 * 1024) throw Error("thumbnail_size");
    res.writeHead(200, {
      "Cache-Control": "private, max-age=3600",
      "Content-Type": "image/jpeg",
      "Content-Length": String(result.length),
      "X-Content-Type-Options": "nosniff",
    });
    res.end(result);
  } catch {
    res.writeHead(415);
    res.end();
  } finally {
    running--;
    if (dir) await rm(dir, { force: true, recursive: true });
  }
}
