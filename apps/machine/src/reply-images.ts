import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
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

const formats = new Map([
  [".png", "png"],
  [".jpg", "jpg"],
  [".jpeg", "jpg"],
  [".webp", "webp"],
  [".gif", "gif"],
]);

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

// Resolve paths only on the executing machine. Never open arbitrary host files
// on behalf of the renderer. Temporary output must have been born this turn.
function localImage(url: string, cwd: string, started: number, remaining: number) {
  if (/^(?!file:)[a-z][\w+.-]*:|^\/\//i.test(url)) return;
  const source = url.startsWith("file:") ? fileURLToPath(url) : decodeURIComponent(url);
  if (source.split(sep).includes("..")) return;
  const path = resolve(cwd, source);
  const format = formats.get(extname(path).toLowerCase());
  if (!format) return;
  const workspace = inside(cwd, path);
  const root = workspace
    ? cwd
    : [tmpdir(), "/tmp", "/private/tmp"].find((dir) => inside(dir, path));
  if (!root) return;
  const rel = relative(root, path);
  if (rel.split(sep).some((part) => part.startsWith("."))) return;
  const canonical = join(realpathSync(root), rel);
  if (realpathSync(path) !== canonical) return;
  const fd = openSync(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size < 1 ||
      stat.size > remaining ||
      (!workspace &&
        (stat.uid !== process.getuid?.() || stat.birthtimeMs < started || stat.birthtimeMs <= 0))
    )
      return;
    const data = Buffer.alloc(stat.size);
    if (readSync(fd, data, 0, data.length, 0) !== data.length) return;
    const { type, width, height } = imageSize(data.subarray(0, 65536));
    if (type !== format || !width || !height || width * height > 32_000_000) return;
    return {
      data,
      filename: basename(path),
      mimeType: format === "jpg" ? "image/jpeg" : "image/" + format,
    };
  } finally {
    closeSync(fd);
  }
}

export function captureReplyImages(
  manager: AttachmentManager,
  messages: TimelineMessage[],
  cwd: string,
  started: number,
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
            const input = localImage(node.url, cwd, started, remaining);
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
