import { createHash } from "node:crypto";
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_PER_MESSAGE,
  ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES,
  attachmentUploadResponseSchema,
} from "@koto/protocol";
import { LOOPBACK_HOST } from "@koto/transport";
import { z } from "zod";
import type { LocalConnection } from "./types.ts";

export const pastedTextsSchema = z
  .array(
    z.string().refine((text) => {
      const bytes = Buffer.byteLength(text);
      return bytes > ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES && bytes <= ATTACHMENT_MAX_FILE_BYTES;
    }),
  )
  .min(1)
  .max(ATTACHMENT_MAX_PER_MESSAGE);

export async function uploadPastes(
  connection: Pick<LocalConnection, "connected" | "uploadText">,
  pastedTexts: readonly string[],
  isCurrent: () => boolean,
) {
  const texts = pastedTextsSchema.parse(pastedTexts);
  const ids: string[] = [];
  for (const text of texts) {
    if (!connection.connected || !connection.uploadText || !isCurrent())
      throw Error("invalid_upload_target");
    const filename = `粘贴的文本-${ids.length + 1}.txt`;
    const { attachment } = attachmentUploadResponseSchema.parse(
      await connection.uploadText(text, filename),
    );
    if (
      !connection.connected ||
      !isCurrent() ||
      attachment.status !== "available" ||
      attachment.expiredAt ||
      Date.parse(attachment.expiresAt) <= Date.now() ||
      attachment.source !== "paste_text" ||
      attachment.kind !== "text" ||
      attachment.mimeType !== "text/plain" ||
      attachment.filename !== filename ||
      attachment.sizeBytes !== Buffer.byteLength(text) ||
      ids.includes(attachment.attachmentId) ||
      attachment.sha256 !== createHash("sha256").update(text).digest("hex")
    )
      throw Error("invalid_upload_response");
    ids.push(attachment.attachmentId);
  }
  return ids;
}

export async function postText(port: number, token: string, text: string, filename: string) {
  const res = await fetch(`http://${LOOPBACK_HOST}:${port}/api/v1/attachments`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain",
      "X-Koto-Filename": encodeURIComponent(filename),
      "X-Koto-Attachment-Source": "paste_text",
    },
    body: text,
  });
  if (res.status !== 201) throw Error("upload_failed");
  return res.json();
}
