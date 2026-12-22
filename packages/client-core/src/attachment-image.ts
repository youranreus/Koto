import { createHash } from "node:crypto";
import type { AttachmentMetadata } from "@koto/protocol";

// Scope both cached renditions and credentials to one authenticated connection.
export function imageReader(base: string, token: string) {
  const cache = new Map<string, string>();
  let bytes = 0;
  return async (
    image: Pick<
      AttachmentMetadata,
      "kind" | "sizeBytes" | "status" | "attachmentId" | "thumbnailId" | "sha256" | "filename"
    >,
    thumbnail: boolean,
    save = false,
  ) => {
    if (image.status === "expired") throw Error("attachment_expired");
    if (
      (!save && image.kind !== "image") ||
      (thumbnail && !image.thumbnailId) ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(image.attachmentId)
    )
      throw Error("invalid_image");
    const key = `${image.attachmentId}:${image.sha256}:${thumbnail}:${save}`;
    if (cache.has(key)) return cache.get(key);
    const url = new URL(
      `/api/v1/attachments/${image.attachmentId}${thumbnail ? "/thumbnail" : ""}`,
      base,
    );
    const chunks: Buffer[] = [];
    const budget = thumbnail ? 1024 * 1024 : 64 * 1024 * 1024;
    if (!thumbnail && image.sizeBytes > budget) throw Error("image_too_large");
    let mime = "";
    for (let offset = 0; offset < image.sizeBytes; offset += 1024 * 1024) {
      const end = Math.min(image.sizeBytes, offset + 1024 * 1024) - 1;
      const res = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: `Bearer ${token}`,
          ...(thumbnail ? {} : { Range: `bytes=${offset}-${end}` }),
        },
      }).catch(() => undefined);
      // Undefined means "try again"; invalid metadata, authorization failures
      // and expired objects stop the renderer's retry loop.
      if (!res) return;
      if ([404, 408, 429, 500, 502, 503, 504].includes(res.status)) {
        await res.body?.cancel().catch(() => {});
        return;
      }
      if (res.status === 410) {
        await res.body?.cancel().catch(() => {});
        throw Error("attachment_expired");
      }
      mime = res.headers.get("content-type")?.split(";")[0] ?? "";
      if (mime === "application/octet-stream" && /\.hei[cf]$/i.test(image.filename))
        mime = "image/heic";
      const length = Number(res.headers.get("content-length"));
      if (
        (!save && !/^image\/(png|jpeg|webp|gif|avif|heic|heif|tiff|bmp)$/.test(mime)) ||
        length < 1 ||
        length > budget ||
        !Number.isSafeInteger(length) ||
        (thumbnail ? res.status !== 200 : res.status !== 206 || length !== end - offset + 1)
      ) {
        await res.body?.cancel().catch(() => {});
        throw Error("image_unavailable");
      }
      const body = await res.arrayBuffer().catch(() => undefined);
      if (!body) return;
      if (body.byteLength !== length) throw Error("invalid_image");
      chunks.push(Buffer.from(body));
      if (thumbnail) break;
    }
    const data = Buffer.concat(chunks);
    if (!thumbnail && createHash("sha256").update(data).digest("hex") !== image.sha256)
      throw Error("invalid_image");
    const uri = `data:${save ? "application/octet-stream" : mime};base64,${data.toString("base64")}`;
    if (bytes + uri.length > 32 * 1024 * 1024) {
      cache.clear();
      bytes = 0;
    }
    if (uri.length <= 32 * 1024 * 1024 && !cache.has(key)) {
      bytes += uri.length;
      cache.set(key, uri);
    }
    return uri;
  };
}
