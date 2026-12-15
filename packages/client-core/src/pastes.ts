import { createHash } from "node:crypto";
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_PER_MESSAGE,
  ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES,
  attachmentUploadResponseSchema,
} from "@koto/protocol";
import { z } from "zod";
import type { AttachmentInput } from "./attachments.ts";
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
  let deadline = Infinity;
  for (const text of texts) {
    if (!connection.connected || !connection.uploadText || !isCurrent() || deadline <= Date.now())
      throw Error("invalid_upload_target");
    const filename = `粘贴的文本-${ids.length + 1}.txt`;
    const { attachment } = attachmentUploadResponseSchema.parse(
      await connection.uploadText(text, filename),
    );
    deadline = Math.min(deadline, Date.parse(attachment.expiresAt));
    if (
      !connection.connected ||
      !isCurrent() ||
      attachment.status !== "available" ||
      attachment.expiredAt ||
      deadline <= Date.now() ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(attachment.attachmentId) ||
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

export function textInput(text: string, filename: string): AttachmentInput {
  return { filename, mimeType: "text/plain", source: "paste_text", bytes: Buffer.from(text) };
}

export async function postAttachment(base: string, token: string, input: AttachmentInput) {
  const res = await fetch(new URL("/api/v1/attachments", base), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": input.mimeType,
      "X-Koto-Filename": encodeURIComponent(input.filename),
      "X-Koto-Attachment-Source": input.source,
    },
    body: new Uint8Array(input.bytes),
  });
  if (res.status !== 201) throw Error("upload_failed");
  return res.json();
}
