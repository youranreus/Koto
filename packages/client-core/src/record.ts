import {
  codingSessionSchema,
  eventFrameSchema,
  projectSchema,
  sessionCreateParamsSchema,
} from "@koto/protocol";
import { z } from "zod";
import { pastedTextsSchema } from "./pastes.ts";

export const localCreateSchema = sessionCreateParamsSchema
  .pick({
    harnessId: true,
    title: true,
    runtimeMode: true,
    interactionMode: true,
    model: true,
    thinkingLevel: true,
    worktreeId: true,
    createWorktree: true,
    attachmentIds: true,
  })
  .extend({ prompt: z.string() })
  .strict()
  .refine(({ prompt, attachmentIds }) => !!prompt.trim() || !!attachmentIds?.length);
export type LocalCreate = z.infer<typeof localCreateSchema>;

export const localDraftSchema = z.strictObject({
  sessionId: z.string().min(1).optional(),
  projectId: z.string().min(1),
  prompt: z.string(),
  harnessId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  pastedTexts: pastedTextsSchema.optional(),
});
export type LocalDraft = z.infer<typeof localDraftSchema>;

const pendingCreateSchema = z.strictObject({
  clientActionId: z.string().min(1),
  createdAt: z.iso.datetime(),
  input: localCreateSchema,
  pastedTexts: pastedTextsSchema.optional(),
  sessionId: z.string().min(1).optional(),
  unconfirmed: z.literal(true).optional(),
});
export type PendingCreate = z.infer<typeof pendingCreateSchema>;
export const localRecordSchema = z
  .strictObject({
    version: z.literal(1),
    epochId: z.string().min(1),
    project: projectSchema,
    session: codingSessionSchema.optional(),
    drafts: z
      .array(z.strictObject({ rootPath: z.string().min(1), value: localDraftSchema }))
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
    ({ project, session, pending }) =>
      !session ||
      ((!pending || pending.sessionId === session.sessionId) &&
        session.projectId === project.projectId &&
        session.machineId === project.machineId),
  );
export type LocalRecord = z.infer<typeof localRecordSchema>;

// A read-only transcript is never used as an authorization or as a live cursor.
// Pending requests and credentials do not belong in the transcript.
export const historySchema = z
  .strictObject({
    epochId: z.string().min(1),
    session: codingSessionSchema,
    events: z.array(eventFrameSchema).max(200),
  })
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
export interface LocalStorage {
  readonly history?: { load(): History | undefined; save(history: History): void };
  load(): LocalRecord | undefined;
  save(record: LocalRecord): void;
}
