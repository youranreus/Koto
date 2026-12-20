import { z } from "zod";
import { kotoErrorSchema } from "./errors.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const ATTACHMENT_MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB per ADR-0008 / koto-v1 §4.1
export const ATTACHMENT_MAX_PER_MESSAGE = 5; // 5 attachments per message
export const ATTACHMENT_MAX_REQUEST_BODY_BYTES = 12 * 1024 * 1024; // 12 MiB reverse-proxy & HTTP body cap
export const ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES = 32 * 1024; // 32 KiB auto-convert threshold
export const ATTACHMENT_MACHINE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days local retention on Machine
export const ATTACHMENT_HUB_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days retention on Hub
export const ATTACHMENT_HUB_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB LRU capacity on Hub

export const ATTACHMENT_KINDS = ["image", "text", "file"] as const;
export const attachmentKindSchema = z.enum(ATTACHMENT_KINDS);
export type AttachmentKind = z.infer<typeof attachmentKindSchema>;

export const ATTACHMENT_STATUSES = ["available", "expired"] as const;
export const attachmentStatusSchema = z.enum(ATTACHMENT_STATUSES);
export type AttachmentStatus = z.infer<typeof attachmentStatusSchema>;

export const ATTACHMENT_SOURCES = ["upload", "paste_image", "paste_text"] as const;
export const attachmentSourceSchema = z.enum(ATTACHMENT_SOURCES);
export type AttachmentSource = z.infer<typeof attachmentSourceSchema>;

export const attachmentMetadataSchema = z.object({
  attachmentId: nonEmptyString,
  filename: nonEmptyString,
  mimeType: nonEmptyString,
  kind: attachmentKindSchema,
  source: attachmentSourceSchema.optional(),
  sizeBytes: nonNegativeInt,
  sha256: nonEmptyString,
  status: attachmentStatusSchema,
  textPreview: z.string().optional(),
  pixelWidth: z.number().int().positive().optional(),
  pixelHeight: z.number().int().positive().optional(),
  imageOrientation: z.number().int().min(1).max(8).optional(),
  thumbnailId: nonEmptyString.optional(),
  createdAt: isoTimestamp,
  expiresAt: isoTimestamp,
  expiredAt: isoTimestamp.optional(),
  lastAccessedAt: isoTimestamp.optional(),
});
export type AttachmentMetadata = z.infer<typeof attachmentMetadataSchema>;

export const attachmentUploadResponseSchema = z.object({
  attachment: attachmentMetadataSchema,
});
export type AttachmentUploadResponse = z.infer<typeof attachmentUploadResponseSchema>;

export const attachmentErrorResponseSchema = z.object({
  error: kotoErrorSchema,
  attachment: attachmentMetadataSchema.optional(),
});
export type AttachmentErrorResponse = z.infer<typeof attachmentErrorResponseSchema>;
