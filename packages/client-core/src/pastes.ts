import { createHash } from "node:crypto";
import { ATTACHMENT_MAX_FILE_BYTES, ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES } from "@koto/protocol";
import { uploadAttachmentParts } from "@koto/transport";
import { z } from "zod";
import type { AttachmentInput } from "./attachments.ts";
import type { LocalConnection } from "./types.ts";
import { uploadReceipt } from "./upload-receipt.ts";

export const pastedTextsSchema = z
  .array(
    z.string().refine((text) => {
      const bytes = Buffer.byteLength(text);
      return bytes > ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES;
    }),
  )
  .min(1);

export async function uploadPastes(
  connection: Pick<LocalConnection, "connected" | "uploadText">,
  pastedTexts: readonly string[],
  isCurrent: () => boolean,
  firstIndex = 0,
  signal?: AbortSignal,
  expires?: (at: number) => void,
) {
  const texts = pastedTextsSchema.parse(pastedTexts);
  const ids: string[] = [];
  let deadline = Infinity;
  for (const text of texts) {
    if (!connection.connected || !connection.uploadText || !isCurrent() || deadline <= Date.now())
      throw Error("invalid_upload_target");
    const filename = `粘贴的文本-${firstIndex + ids.length + 1}.txt`;
    const receipt = uploadReceipt(
      await connection.uploadText(text, filename, ...(signal ? [signal] : [])),
      {
        source: "paste_text",
        mimeType: "text/plain",
        filename,
        sizeBytes: Buffer.byteLength(text),
        sha256: createHash("sha256").update(text).digest("hex"),
      },
      ids,
    );
    deadline = Math.min(deadline, receipt.expiresAt);
    expires?.(deadline);
    if (!connection.connected || !isCurrent() || deadline <= Date.now())
      throw Error("invalid_upload_response");
    ids.push(receipt.id);
  }
  return ids;
}

export function textInput(text: string, filename: string): AttachmentInput {
  return { filename, mimeType: "text/plain", source: "paste_text", bytes: Buffer.from(text) };
}

export async function postAttachment(base: string, token: string, input: AttachmentInput) {
  const url = new URL("/api/v1/attachments", base);
  const res =
    input.bytes.byteLength > ATTACHMENT_MAX_FILE_BYTES
      ? await uploadAttachmentParts({
          ...(input.signal ? { signal: input.signal, cancelOnAbort: true } : {}),
          url: url.toString(),
          token,
          filename: input.filename,
          mimeType: input.mimeType,
          source: input.source,
          sizeBytes: input.bytes.byteLength,
          sha256: createHash("sha256").update(input.bytes).digest("hex"),
          read: async (start, length) => input.bytes.subarray(start, start + length),
        })
      : await fetch(url, {
          method: "POST",
          redirect: "error",
          signal: input.signal
            ? AbortSignal.any([input.signal, AbortSignal.timeout(30000)])
            : AbortSignal.timeout(30000),
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": input.mimeType,
            "X-Koto-Filename": encodeURIComponent(input.filename),
            "X-Koto-Attachment-Source": input.source,
          },
          body: new Uint8Array(input.bytes),
        });
  if (!res.ok) throw Error("upload_failed");
  return res.json();
}

export function postFileParts(
  base: string,
  token: string,
): NonNullable<LocalConnection["uploadFileParts"]> {
  return async (file, read, signal) => {
    const { filename, mimeType, source, sha256, sizeBytes, id } = file;
    const response = await uploadAttachmentParts({
      url: new URL("/api/v1/attachments", base).toString(),
      token,
      filename,
      mimeType,
      source,
      sha256,
      sizeBytes,
      read,
      requestId: id,
      cancelOnAbort: true,
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw Error("upload_failed");
    return response.json();
  };
}
