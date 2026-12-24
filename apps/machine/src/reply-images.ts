import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_PER_MESSAGE,
  type AttachmentMetadata,
  type TimelineMessage,
} from "@koto/protocol";
import { imageSize } from "image-size";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { AttachmentManager } from "./attachment-manager.ts";

export interface ReplyImages {
  attachments: AttachmentMetadata[];
  imageRefs: { offset: number; attachmentId: string }[];
}

const imageExtensions = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".heic",
  ".heif",
  ".bmp",
  ".tif",
  ".tiff",
]);

const detectedMimeTypes = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["heif", "image/heif"],
  ["bmp", "image/bmp"],
  ["tiff", "image/tiff"],
]);

// Resolve local image paths on the executing Machine (ADR 0030). Any readable
// regular raster image is archived as an Attachment using its detected MIME type.
function localImage(url: string, cwd: string, remaining: number) {
  if (/^(?!file:)[a-z][\w+.-]*:|^\/\//i.test(url)) return;
  const source = url.startsWith("file:") ? fileURLToPath(url) : decodeURIComponent(url);
  if (!source.trim() || source.includes("\0") || source === "~") return;
  const expanded = source.startsWith("~/") ? join(homedir(), source.slice(2)) : source;
  const target = resolve(cwd, expanded);
  const canonical = realpathSync(target);
  if (
    !imageExtensions.has(extname(canonical).toLowerCase()) &&
    !imageExtensions.has(extname(target).toLowerCase())
  )
    return;
  const fd = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > remaining) return;
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const bytesRead = readSync(fd, data, offset, data.length - offset, offset);
      if (bytesRead <= 0) return;
      offset += bytesRead;
    }
    const { type, width, height } = imageSize(data);
    const mimeType = type ? detectedMimeTypes.get(type) : undefined;
    if (!mimeType || !width || !height || width * height > 32_000_000) return;
    return {
      data,
      filename: basename(target) || basename(canonical),
      mimeType,
    };
  } finally {
    closeSync(fd);
  }
}

export function captureReplyImages(
  manager: AttachmentManager,
  messages: TimelineMessage[],
  cwd: string,
  _started?: number,
) {
  const results = new Map<string, ReplyImages>();
  const saved = new Map<string, AttachmentMetadata>();
  let remaining = ATTACHMENT_MAX_FILE_BYTES;
  let attempts = 0;
  for (const message of messages) {
    if (message.kind !== "text" || !message.text.includes("![") || message.text.length > 1_000_000)
      continue;
    const images: ReplyImages = { attachments: [], imageRefs: [] };
    try {
      const nodes = [...fromMarkdown(message.text).children].reverse();
      while (nodes.length && attempts < 32) {
        const node = nodes.pop();
        if (!node) break;
        if ("children" in node) {
          for (let i = node.children.length - 1; i >= 0; i--) nodes.push(node.children[i]!);
        }
        if (node.type !== "image" || node.position?.start.offset === undefined) continue;
        attempts++;
        let file = saved.get(node.url);
        if (!file) {
          if (saved.size >= ATTACHMENT_MAX_PER_MESSAGE) continue;
          try {
            const input = localImage(node.url, cwd, remaining);
            if (!input) continue;
            remaining -= input.data.length;
            file = manager.storeBlob(input);
            saved.set(node.url, file);
          } catch {
            // Missing, denied or malformed images must not fail the turn.
            continue;
          }
        }
        if (!images.attachments.includes(file)) images.attachments.push(file);
        images.imageRefs.push({
          offset: node.position.start.offset,
          attachmentId: file.attachmentId,
        });
      }
    } catch {
      continue;
    }
    if (images.attachments.length) results.set(message.itemId, images);
  }
  return results;
}
