import { attachmentUploadResponseSchema } from "@koto/protocol";
import type { AttachmentRef } from "./attachments.ts";

export function uploadReceipt(
  response: unknown,
  expected: Omit<AttachmentRef, "id">,
  ids: readonly string[],
) {
  const result = attachmentUploadResponseSchema.safeParse(response);
  if (!result.success) throw Error("invalid_upload_response");
  const { attachment } = result.data;
  const expiresAt = Date.parse(attachment.expiresAt);
  if (
    attachment.status !== "available" ||
    attachment.expiredAt ||
    !(expiresAt > Date.now()) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(attachment.attachmentId) ||
    ids.includes(attachment.attachmentId) ||
    attachment.source !== expected.source ||
    attachment.mimeType !== expected.mimeType ||
    (expected.mimeType.startsWith("image/") && attachment.kind !== "image") ||
    (expected.mimeType.startsWith("text/") && attachment.kind !== "text") ||
    attachment.filename !== expected.filename ||
    attachment.sizeBytes !== expected.sizeBytes ||
    attachment.sha256 !== expected.sha256
  )
    throw Error("invalid_upload_response");
  return { id: attachment.attachmentId, expiresAt };
}
