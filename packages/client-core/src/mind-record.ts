import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  MIND_MAX_REFERENCES_PER_MESSAGE,
  mindContextReferenceInputSchema,
  mindMessageSchema,
  mindSessionSchema,
} from "@koto/protocol";
import { z } from "zod";
import { AttachmentVault, attachmentRefsSchema } from "./attachments.ts";
import { PrivateJsonFile } from "./storage.ts";

const draft = z.object({
  text: z.string(),
  references: z.array(mindContextReferenceInputSchema).max(MIND_MAX_REFERENCES_PER_MESSAGE),
  attachments: attachmentRefsSchema,
});
const operation = z.object({
  targetTurnId: z.string().min(1).optional(),
  unsent: z.object({ bindingId: z.string().min(1), at: z.number() }).optional(),
  clientActionId: z.uuid(),
  input: draft,
  sessionId: z.string().min(1).optional(),
  errorCode: z.string().min(1).optional(),
});
const record = z.object({
  draft,
  session: mindSessionSchema.optional(),
  messages: z.array(mindMessageSchema),
  archives: z
    .array(z.object({ session: mindSessionSchema, messages: z.array(mindMessageSchema) }))
    .optional(),
  archiveId: z.string().optional(),
  sources: z.array(z.object({ turnId: z.string().min(1), uris: z.array(z.string()) })).default([]),
  failed: operation.optional(),
  pending: operation.optional(),
});
export type MindRecord = z.infer<typeof record>;
export type MindDraft = z.infer<typeof draft>;
export function emptyDraft(): MindDraft {
  return { text: "", references: [], attachments: [] };
}
export function outbound(input: MindDraft) {
  const text = input.text.trim();
  if (text) return text;
  if (input.attachments.length)
    return input.references.length ? "请结合引用的上下文查看附件。" : "请查看附加的文件。";
  if (input.references.length) return "请结合引用的上下文进行总结与分析。";
  throw Error("empty_message");
}
function copies(state: MindRecord) {
  return [state.draft, state.failed?.input, state.pending?.input].flatMap(
    (input) => input?.attachments ?? [],
  );
}
// Keep live messages intact. Only the on-disk copy of the primary conversation
// is trimmed, independently of the archive budget and outstanding operations.
function cachedPrimary(state: MindRecord) {
  let remaining =
    8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify({ messages: [], sources: state.sources }));
  let start = state.messages.length;
  while (start > 0) {
    remaining -= Buffer.byteLength(JSON.stringify(state.messages[start - 1])) + 1;
    if (remaining < 0) break;
    start--;
  }
  return start ? { ...state, messages: state.messages.slice(start) } : state;
}
export class MindStore {
  readonly attachments: AttachmentVault;
  readonly file: PrivateJsonFile<MindRecord>;
  state: MindRecord;
  constructor(directory: string, hubId: string, deviceId: string) {
    if (!hubId || !deviceId) throw Error("missing_identity");
    const id = createHash("sha256")
      .update(JSON.stringify([hubId, deviceId]))
      .digest("hex");
    const profile = join(directory, `mind-${id}`);
    this.attachments = new AttachmentVault(profile);
    this.file = new PrivateJsonFile(profile, "mind.json", (value) => record.parse(value));
    this.state = this.file.load() ?? { draft: emptyDraft(), messages: [], sources: [] };
  }
  update(patch: Partial<MindRecord>) {
    const before = this.state;
    const next = record.parse({ ...before, ...patch });
    this.file.save(cachedPrimary(next));
    this.state = next;
    this.attachments.releaseUnused(copies(before), copies(next));
  }
}
