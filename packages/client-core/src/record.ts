import { codingSessionSchema, projectSchema, sessionCreateParamsSchema } from "@koto/protocol";
import { z } from "zod";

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
  .extend({ prompt: z.string().refine((text) => text.trim().length > 0) })
  .strict();
export type LocalCreate = z.infer<typeof localCreateSchema>;

const pendingCreateSchema = z.strictObject({
  clientActionId: z.string().min(1),
  createdAt: z.iso.datetime(),
  input: localCreateSchema,
});
export type PendingCreate = z.infer<typeof pendingCreateSchema>;
export const localRecordSchema = z
  .strictObject({
    version: z.literal(1),
    epochId: z.string().min(1),
    project: projectSchema,
    session: codingSessionSchema.optional(),
    pending: pendingCreateSchema.optional(),
  })
  .refine(
    ({ project, session, pending }) =>
      !session ||
      (!pending &&
        session.projectId === project.projectId &&
        session.machineId === project.machineId),
  );
export type LocalRecord = z.infer<typeof localRecordSchema>;

export interface LocalStorage {
  load(): LocalRecord | undefined;
  save(record: LocalRecord): void;
}
