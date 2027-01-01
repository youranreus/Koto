import { imageSize } from "image-size";
import { displayAttachment } from "./attachment-display.ts";

export const imageByteLimit = 32 * 1024 * 1024;

// SVG bytes are only served as sandboxed, scriptless image resources. Never
// import nodes into the host document or pass XML to the native decoder.
export async function previewImage(bytes: Buffer<ArrayBuffer>) {
  if (bytes.length > imageByteLimit) throw Error("invalid_preview");
  if (/^\s*</.test(bytes.toString("utf8", 0, 256))) {
    if (bytes.length > 2 * 1024 * 1024) throw Error("invalid_preview");
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const root = source
      .replace(/<!--[\s\S]*?-->/g, "")
      .trimStart()
      .replace(/^<\?xml\s[^?]*\?>\s*/, "");
    if (!/^<svg(?:\s|\/?>)/.test(root) || /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source))
      throw Error("invalid_preview");
    const tag = root.slice(0, root.indexOf(">") + 1);
    if (!tag || tag.length > 8192) throw Error("invalid_preview");
    if (/\s(?:width|height|viewBox)\s*=/.test(tag)) {
      const { width, height } = imageSize(Buffer.from(tag));
      if (!(width > 0 && height > 0 && width * height <= 32000000)) throw Error("invalid_preview");
    }
    return { mime: "image/svg+xml", bytes };
  }
  const { type, width, height } = imageSize(bytes);
  if (
    !type ||
    !["png", "jpg", "gif", "webp", "heic", "heif", "avif", "bmp", "tiff"].includes(type) ||
    !(width > 0 && height > 0 && width * height <= 32000000)
  )
    throw Error("invalid_preview");
  const mime = type === "jpg" ? "image/jpeg" : "image/" + type;
  if (["heic", "heif", "tiff"].includes(type)) {
    const uri = await displayAttachment(
      "data:" + mime + ";base64," + bytes.toString("base64"),
      Math.max(width, height) > 4096 ? 4096 : undefined,
    );
    return { mime: "image/png", bytes: Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64") };
  }
  return { mime, bytes };
}
