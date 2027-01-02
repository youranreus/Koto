import {
  attachmentMetadataSchema,
  codingSessionSchema,
  type EventFrame,
  eventFrameSchema,
  generationSpeedSchema,
  projectSchema,
  replyImageRefSchema,
  sessionContextCompactionPayloadSchema,
  sessionCreateParamsSchema,
  sessionPlanUpdatedPayloadSchema,
} from "@koto/protocol";
import { z } from "zod";
import { type AttachmentVault, attachmentRefsSchema } from "./attachments.ts";
import { pastedTextsSchema } from "./pastes.ts";

export const createFields = sessionCreateParamsSchema
  .pick({
    sideChat: true,
    harnessId: true,
    title: true,
    runtimeMode: true,
    interactionMode: true,
    model: true,
    contextWindow: true,
    fastMode: true,
    thinkingLevel: true,
    worktreeId: true,
    createWorktree: true,
    attachmentIds: true,
  })
  .extend({ prompt: z.string() })
  .strict();
export const localCreateSchema = createFields.refine(
  ({ prompt, attachmentIds }) => !!prompt.trim() || !!attachmentIds?.length,
);
export type LocalCreate = z.infer<typeof localCreateSchema>;

const selection = {
  attachments: attachmentRefsSchema.optional(),
  references: z
    .array(
      z.strictObject({
        sessionId: z.string().min(1),
        seq: z.number().int().positive(),
        text: z.string().min(1),
      }),
    )
    .optional(),
};
export const editableDraftSchema = createFields.omit({ attachmentIds: true }).extend({
  sessionId: z.string().min(1).optional(),
  projectId: z.string().min(1),
  prompt: z.string(),
  harnessId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  pastedTexts: pastedTextsSchema.optional(),
});
export const localDraftSchema = editableDraftSchema.extend(selection);
export type LocalDraft = z.infer<typeof localDraftSchema>;

const pendingCreateSchema = z
  .strictObject({
    steerTurnId: z.string().optional(),
    unsent: z.object({ expectedTurnId: z.string().optional() }).optional(),
    clientActionId: z.string().min(1),
    createdAt: z.iso.datetime(),
    input: createFields,
    ...selection,
    pastedTexts: pastedTextsSchema.optional(),
    sessionId: z.string().min(1).optional(),
    unconfirmed: z.literal(true).optional(),
    errorCode: z.string().min(1).optional(),
  })
  .refine(
    ({ input, references, unsent, attachments, pastedTexts }) =>
      !!references?.length ||
      Boolean(unsent && (attachments?.length || pastedTexts?.length)) ||
      localCreateSchema.safeParse(input).success,
  );
export type PendingCreate = z.infer<typeof pendingCreateSchema>;
export function wireAttachmentLinks(
  text: string,
  attachments: readonly { id: string }[],
  uploaded: readonly string[],
) {
  // Receipts are indexed by the submitted draft, independent of upload timing.
  const ids = new Map(attachments.map((file, index) => [file.id, uploaded[index]]));
  return text.replace(
    /\[((?:\\.|[^\]\\\r\n])+)\]\(#att-([^)\r\n]+?)( "path:[^"\r\n)]+")?\)/gu,
    (_, label: string, localId: string, title = "") => {
      const id = ids.get(localId);
      return id ? `[${label}](koto-attachment://file/${id}${title})` : label;
    },
  );
}
export function wirePrompt({
  input,
  references,
  attachments,
}: Pick<PendingCreate, "input" | "references" | "attachments">) {
  const prompt = wireAttachmentLinks(input.prompt, attachments ?? [], input.attachmentIds ?? []);
  if (!references?.length) return prompt;
  const quotes = references.map((r) => r.text.replace(/^/gm, "> "));
  if (prompt) quotes.push(prompt);
  return quotes.join("\n\n");
}
const projectStateSchema = z
  .strictObject({
    project: projectSchema,
    epochId: z.string().min(1),
    session: codingSessionSchema.optional(),
    pending: pendingCreateSchema.optional(),
    failed: pendingCreateSchema.optional(),
  })
  .refine(
    ({ session, project, pending }) =>
      !session ||
      ((!pending || pending.sessionId === session.sessionId) &&
        session.projectId === project.projectId &&
        session.machineId === project.machineId),
  );
export const localRecordSchema = z
  .strictObject({
    version: z.literal(1),
    sideDraftKey: z.string().optional(),
    timelineVersion: z.literal(2).optional(),
    epochId: z.string().min(1),
    project: projectSchema,
    session: codingSessionSchema.optional(),
    directory: z.array(projectSchema).optional(),
    sessions: z.array(codingSessionSchema).optional(),
    inactive: z.array(projectStateSchema).optional(),
    activeDraftId: z.uuid().optional(),
    drafts: z
      .array(
        z.strictObject({
          id: z.uuid().optional(),
          discarded: z.boolean().optional(),
          updatedAt: z.number().optional(),
          listed: z.boolean().optional(),
          rootPath: z.string().min(1),
          value: localDraftSchema,
        }),
      )
      .optional(),
    otherFailures: z
      .array(
        z.strictObject({
          projectId: z.string().min(1),
          rootPath: z.string().min(1),
          failed: pendingCreateSchema,
        }),
      )
      .optional(),
    pending: pendingCreateSchema.optional(),
    failed: pendingCreateSchema.optional(),
  })
  .refine(
    ({ project, session, pending, directory, inactive, sessions }) =>
      (!session ||
        ((!pending || pending.sessionId === session.sessionId) &&
          session.projectId === project.projectId &&
          session.machineId === project.machineId)) &&
      !directory?.some((p) => p.machineId !== project.machineId) &&
      !sessions?.some((s) => s.machineId !== project.machineId) &&
      !inactive?.some((state) => state.project.machineId !== project.machineId),
  );
export type LocalRecord = z.infer<typeof localRecordSchema>;

// A read-only transcript is never used as an authorization or as a live cursor.
// Pending requests and credentials do not belong in the transcript.
export const historySchema = z
  .strictObject({
    epochId: z.string().min(1),
    session: codingSessionSchema,
    events: z.array(eventFrameSchema),
    plan: sessionPlanUpdatedPayloadSchema.optional(),
    generationSpeed: generationSpeedSchema.optional(),
  })
  .refine(({ session, plan }) => !plan || plan.sessionId === session.sessionId)
  .refine(({ session, epochId, events }) =>
    events.every(
      (e, i) =>
        e.epochId === epochId &&
        e.channel === `session:${session.sessionId}` &&
        (e.payload.sessionId === undefined || e.payload.sessionId === session.sessionId) &&
        e.seq <= session.sessionSeq &&
        (i === 0 || e.seq === 1 + (events[i - 1]?.seq ?? 0)),
    ),
  );
export type History = z.infer<typeof historySchema>;
export function allAttachments(record?: LocalRecord) {
  if (!record) return [];
  return [
    ...(record.drafts ?? []).flatMap((d) => d.value.attachments ?? []),
    ...[record, ...(record.inactive ?? [])].flatMap((item) => [
      ...(item.pending?.attachments ?? []),
      ...(item.failed?.attachments ?? []),
    ]),
    ...(record.otherFailures ?? []).flatMap((item) => item.failed.attachments ?? []),
  ];
}
// A first launch can close before any project is selected. This cache never
// authorizes writes and cannot introduce an implicit project selection.
export const sessionDirectorySchema = z
  .strictObject({
    machineId: z.string().min(1),
    epochId: z.string().min(1),
    projects: z.array(projectSchema),
    sessions: z.array(codingSessionSchema),
  })
  .refine(
    ({ machineId, projects, sessions }) =>
      projects.every((p) => p.machineId === machineId) &&
      sessions.every(
        (s) => s.machineId === machineId && projects.some((p) => p.projectId === s.projectId),
      ),
  );
type SessionDirectory = z.infer<typeof sessionDirectorySchema>;
export interface LocalStorage {
  readonly terminals?: import("./terminals.ts").TerminalStorage;
  readonly directoryCache?: {
    load(): SessionDirectory | undefined;
    save(directory: SessionDirectory): void;
  };
  readonly attachments?: AttachmentVault;
  readonly history?: { load(sessionId: string): History | undefined; save(history: History): void };
  load(): LocalRecord | undefined;
  save(record: LocalRecord): void;
}

// Event payloads are open records. Cache only the transcript projection,
// never provider metadata, tool inputs, runtime answers or attachment URLs.
export function transcriptEvent(frame: EventFrame): EventFrame {
  const { sessionId, turnId, text, attachments, request, toolCall, errorMessage } = frame.payload;
  const payload: EventFrame["payload"] = {};
  if (frame.event === "session.plan.updated")
    Object.assign(payload, sessionPlanUpdatedPayloadSchema.parse(frame.payload));
  if (frame.event === "session.context_compaction")
    Object.assign(payload, sessionContextCompactionPayloadSchema.parse(frame.payload));
  for (const key of ["itemId", "afterSeq", "firstChunk"]) {
    const value = frame.payload[key];
    if (typeof value === "string" || typeof value === "number") payload[key] = value;
  }
  if (typeof sessionId === "string") payload.sessionId = sessionId;
  if (typeof turnId === "string") payload.turnId = turnId;
  if (
    ["session.user_message", "session.assistant_message", "session.thinking"].includes(
      frame.event,
    ) &&
    typeof text === "string"
  )
    payload.text = text;
  if (
    ["session.turn.failed", "session.turn.interrupted"].includes(frame.event) &&
    typeof errorMessage === "string" &&
    errorMessage.length > 0
  )
    payload.errorMessage = errorMessage;
  if (frame.event === "session.assistant_message" && Array.isArray(frame.payload.imageRefs))
    payload.imageRefs = frame.payload.imageRefs.flatMap((ref) => {
      const result = replyImageRefSchema.safeParse(ref);
      return result.success ? [result.data] : [];
    });
  if (
    (frame.event === "session.user_message" || frame.event === "session.assistant_message") &&
    Array.isArray(attachments) &&
    attachments.length
  )
    payload.attachments = attachments.map((raw) => {
      const parsed = attachmentMetadataSchema.safeParse(raw);
      if (!parsed.success) return {};
      const { textPreview: _preview, ...metadata } = parsed.data;
      return metadata;
    });
  if (request && typeof request === "object" && !Array.isArray(request)) {
    const summary: EventFrame["payload"] = {};
    for (const key of ["kind", "status", "decision"]) {
      const value = request[key];
      if (typeof value === "string") summary[key] = value;
    }
    payload.request = summary;
  }
  if (toolCall && typeof toolCall === "object" && !Array.isArray(toolCall)) {
    const summary: EventFrame["payload"] = {};
    for (const key of ["toolCallId", "title", "status"]) {
      const value = toolCall[key];
      if (typeof value === "string") summary[key] = value;
    }
    payload.toolCall = summary;
  }
  return { ...frame, payload };
}
