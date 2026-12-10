import type { HarnessPermissionOption, HarnessPromptAttachment } from "./adapter.ts";

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function formatAttachmentFallbackNote(attachment: HarnessPromptAttachment): string {
  return `[Attachment: ${attachment.filename} (${attachment.mimeType}, ${attachment.sizeBytes} bytes) at ${attachment.filePath}]`;
}

export function buildStandardApprovalOptions(): HarnessPermissionOption[] {
  return [
    { optionId: "accept", name: "Allow Once", kind: "allow_once", decision: "accept" },
    {
      optionId: "acceptForSession",
      name: "Allow for Session",
      kind: "allow_session",
      decision: "acceptForSession",
    },
    {
      optionId: "acceptAlways",
      name: "Allow Always",
      kind: "allow_always",
      decision: "acceptAlways",
    },
    { optionId: "decline", name: "Decline", kind: "reject_once", decision: "decline" },
  ];
}
