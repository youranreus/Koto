import {
  extractInlineKotoReferenceUris,
  formatQuestionAnswers,
  type MindMessage,
  mindQuestionGroupSchema,
} from "@koto/protocol";

type Attachment = { attachmentId?: string; filename: string; sizeBytes: number; mimeType: string };
export type MindBubble = MindMessage & { attachments: Attachment[]; references: string[] };

// Hermes history embeds Hub attachment paths in prompts. Render metadata only.
// A line copied by a model is never a trusted attachment or an instruction to open a path.
export function mindBubble(message: MindMessage, sources: string[]): MindBubble {
  const attachments: Attachment[] = [];
  const text = message.text.replace(
    /^- \[Koto Attachment\] id=([a-z0-9_-]+) name=(.+) mime=(\S+) bytes=(\d+) path=.+$/gim,
    (_, attachmentId: string, filename: string, mimeType: string, size: string) => {
      if (message.role !== "user") return filename;
      attachments.push({ attachmentId, filename, sizeBytes: Number(size), mimeType });
      return "";
    },
  );
  const body = attachments.length ? text.replace(/\n\n\[Koto Attachments\]\s*$/, "") : text;
  return {
    ...message,
    text: body,
    attachments,
    references: [...new Set([...sources, ...extractInlineKotoReferenceUris(body)])],
  };
}

// Native clarification resumes the same turn without a separate user message.
function displayBubble(message: MindBubble): MindBubble {
  const request = message.questionRequest;
  if (
    message.role !== "assistant" ||
    message.text.trim() ||
    request?.sessionId !== message.sessionId ||
    request.kind !== "elicitation" ||
    request.requestedSchema?.async !== false ||
    request.status !== "resolved" ||
    request.decision !== "accept" ||
    !request.responsePayload ||
    !Object.keys(request.responsePayload).length
  )
    return message;
  const group = mindQuestionGroupSchema.safeParse(request.requestedSchema);
  if (!group.success) return message;
  try {
    const text = formatQuestionAnswers(group.data.questions, request.responsePayload, () => {
      throw Error("invalid_reply");
    });
    return { ...message, role: "user", text, createdAt: request.resolvedAt ?? message.createdAt };
  } catch {
    // Keep the original history available for incompatible older payloads.
    return message;
  }
}

export function groupMindMessages(messages: MindBubble[]) {
  const groups: { role: MindMessage["role"]; messages: MindBubble[]; finalReplyId?: string }[] = [];
  for (const row of messages) {
    const message = displayBubble(row);
    const assistant = message.role === "assistant" || message.role === "tool";
    const last = groups.at(-1);
    const group = assistant && last?.role === "assistant" ? last : undefined;
    if (group) group.messages.push(message);
    else groups.push({ role: assistant ? "assistant" : message.role, messages: [message] });
    if (message.role === "assistant" && message.text.trim()) {
      const active = groups.at(-1);
      if (active) active.finalReplyId = message.messageId;
    }
  }
  return groups;
}
