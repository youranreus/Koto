import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_HUB_MAX_TOTAL_BYTES,
  ATTACHMENT_HUB_TTL_MS,
  ATTACHMENT_KINDS,
  ATTACHMENT_MACHINE_TTL_MS,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_PER_MESSAGE,
  ATTACHMENT_MAX_REQUEST_BODY_BYTES,
  ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES,
  ATTACHMENT_SOURCES,
  ATTACHMENT_STATUSES,
  attachmentErrorResponseSchema,
  attachmentKindSchema,
  attachmentMetadataSchema,
  attachmentSourceSchema,
  attachmentStatusSchema,
  attachmentUploadResponseSchema,
  sessionCreateParamsSchema,
  sessionPromptParamsSchema,
  sessionTurnSchema,
  sessionUserMessagePayloadSchema,
} from "./index.ts";

describe("@koto/protocol attachment schemas", () => {
  it("exports expected attachment size, count, paste, and TTL constants", () => {
    expect(ATTACHMENT_MAX_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(ATTACHMENT_MAX_PER_MESSAGE).toBe(5);
    expect(ATTACHMENT_MAX_REQUEST_BODY_BYTES).toBe(12 * 1024 * 1024);
    expect(ATTACHMENT_PASTE_TEXT_THRESHOLD_BYTES).toBe(32 * 1024);
    expect(ATTACHMENT_MACHINE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(ATTACHMENT_HUB_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(ATTACHMENT_HUB_MAX_TOTAL_BYTES).toBe(2 * 1024 * 1024 * 1024);
    expect(ATTACHMENT_KINDS).toEqual(["image", "text", "file"]);
    expect(ATTACHMENT_STATUSES).toEqual(["available", "expired"]);
    expect(ATTACHMENT_SOURCES).toEqual(["upload", "paste_image", "paste_text"]);
  });

  it("validates available and expired attachment metadata and HTTP responses", () => {
    expect(attachmentKindSchema.parse("image")).toBe("image");
    expect(attachmentStatusSchema.parse("expired")).toBe("expired");
    expect(attachmentSourceSchema.parse("paste_text")).toBe("paste_text");

    const available = attachmentMetadataSchema.parse({
      attachmentId: "att-1",
      filename: "screenshot.png",
      mimeType: "image/png",
      kind: "image",
      source: "paste_image",
      sizeBytes: 2048,
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      status: "available",
      createdAt: "2026-12-10T10:00:00.000Z",
      expiresAt: "2026-12-17T10:00:00.000Z",
      lastAccessedAt: "2026-12-10T10:05:00.000Z",
    });
    expect(available.status).toBe("available");
    expect(available.lastAccessedAt).toBe("2026-12-10T10:05:00.000Z");

    const uploadResp = attachmentUploadResponseSchema.parse({ attachment: available });
    expect(uploadResp.attachment.attachmentId).toBe("att-1");

    const expired = attachmentMetadataSchema.parse({
      attachmentId: "att-2",
      filename: "pasted-text.txt",
      mimeType: "text/plain",
      kind: "text",
      source: "paste_text",
      sizeBytes: 40_000,
      sha256: "abcdef0123456789",
      status: "expired",
      textPreview: "Error: stack trace...",
      createdAt: "2026-12-01T10:00:00.000Z",
      expiresAt: "2026-12-08T10:00:00.000Z",
      expiredAt: "2026-12-08T10:05:00.000Z",
    });
    expect(expired.expiredAt).toBe("2026-12-08T10:05:00.000Z");

    const errResp = attachmentErrorResponseSchema.parse({
      error: {
        code: "not_found",
        message: "Attachment blob expired",
        retryable: false,
      },
      attachment: expired,
    });
    expect(errResp.attachment?.status).toBe("expired");
  });

  it("validates message attachment references and supports six attachments per message", () => {
    const validPrompt = sessionPromptParamsSchema.parse({
      sessionId: "sess-1",
      prompt: "",
      attachmentIds: ["att-1", "att-2", "att-3", "att-4", "att-5"],
    });
    expect(validPrompt.attachmentIds).toHaveLength(5);

    expect(() =>
      sessionPromptParamsSchema.parse({
        sessionId: "sess-1",
        prompt: "too many",
        attachmentIds: ["a1", "a2", "a3", "a4", "a5", "a6"],
      }),
    ).not.toThrow();

    expect(() =>
      sessionCreateParamsSchema.parse({
        projectId: "proj-1",
        attachmentIds: ["a1", "a2", "a3", "a4", "a5", "a6"],
      }),
    ).not.toThrow();

    const attachment = {
      attachmentId: "att-1",
      filename: "log.txt",
      mimeType: "text/plain",
      kind: "text" as const,
      sizeBytes: 128,
      sha256: "deadbeef",
      status: "available" as const,
      textPreview: "hello",
      createdAt: "2026-12-10T10:00:00.000Z",
      expiresAt: "2026-12-17T10:00:00.000Z",
    };

    const userMessage = sessionUserMessagePayloadSchema.parse({
      sessionId: "sess-1",
      turnId: "turn-1",
      text: "",
      attachments: [attachment],
    });
    expect(userMessage.attachments?.[0]?.filename).toBe("log.txt");

    const turn = sessionTurnSchema.parse({
      turnId: "turn-1",
      sessionId: "sess-1",
      status: "running",
      prompt: "",
      attachments: [attachment],
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdAt: "2026-12-10T10:00:00.000Z",
    });
    expect(turn.attachments?.[0]?.attachmentId).toBe("att-1");
  });
});
