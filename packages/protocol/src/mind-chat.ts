import { z } from "zod";

const id = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() === value);
const content = z
  .string()
  .min(1)
  .refine((value) => !!value.trim());

export const mindApprovalDecisionSchema = z.enum(["deny", "once", "session", "always"]);
export type MindApprovalDecision = z.infer<typeof mindApprovalDecisionSchema>;
export const mindApprovalStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "expired",
  "cancelled",
]);
export type MindApprovalStatus = z.infer<typeof mindApprovalStatusSchema>;

export const mindApprovalDetailSchema = z.strictObject({
  requestId: id,
  title: content,
  target: content,
  impact: content,
  command: content,
  choices: z
    .array(mindApprovalDecisionSchema)
    .min(1)
    .max(4)
    .refine((values) => new Set(values).size === values.length),
  expiresAt: z.iso.datetime().optional(),
});
const identity = { bindingId: id, sessionId: id, turnId: id, requestId: id };
export const mindApprovalSchema = mindApprovalDetailSchema
  .extend({
    ...identity,
    messageId: id,
    createdAt: z.iso.datetime(),
    status: mindApprovalStatusSchema,
    decision: mindApprovalDecisionSchema.optional(),
    resolvedAt: z.iso.datetime().optional(),
    actionable: z.boolean().optional(),
  })
  .refine((a) => !a.decision || a.choices.includes(a.decision));
export type MindApproval = z.infer<typeof mindApprovalSchema>;
export const mindApprovalRespondParamsSchema = z.strictObject({
  ...identity,
  decision: mindApprovalDecisionSchema,
});
export type MindApprovalRespondParams = z.infer<typeof mindApprovalRespondParamsSchema>;
export const mindApprovalRespondResultSchema = z.object({ approval: mindApprovalSchema });
export type MindApprovalRespondResult = z.infer<typeof mindApprovalRespondResultSchema>;
export const mindApprovalUpdatedPayloadSchema = z.object({ approval: mindApprovalSchema });
export type MindApprovalUpdatedPayload = z.infer<typeof mindApprovalUpdatedPayloadSchema>;
export const mindApprovalListParamsSchema = z.strictObject({});
export type MindApprovalListParams = z.infer<typeof mindApprovalListParamsSchema>;

export const mindSendModeSchema = z.enum(["queue", "steer"]);
export type MindSendMode = z.infer<typeof mindSendModeSchema>;

const builtin = z.enum(["new", "compress", "status", "context", "usage"]);
const reserved = new Set([
  ...builtin.options,
  "approve",
  "deny",
  "skills",
  "skill",
  "stop",
  "interrupt",
  "queue",
  "steer",
  "background",
  "undo",
  "fork",
  "model",
  "help",
  "reset",
  "tools",
  "memory",
  "config",
  "sessions",
  "resume",
]);
const skillName = z
  .string()
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,127}$/u)
  .refine((name) => !reserved.has(name.toLowerCase()));
export const mindSkillSchema = z.strictObject({
  name: skillName,
  description: z.string().optional(),
});
export type MindSkill = z.infer<typeof mindSkillSchema>;
export const mindSkillListParamsSchema = z.strictObject({ sessionId: id });
export type MindSkillListParams = z.infer<typeof mindSkillListParamsSchema>;
export const mindSkillListResultSchema = z.object({ skills: z.array(mindSkillSchema) });
export type MindSkillListResult = z.infer<typeof mindSkillListResultSchema>;
export const mindCommandSchema = z.discriminatedUnion("name", [
  z.strictObject({ name: builtin }),
  z.strictObject({ name: z.literal("skill"), skill: skillName, args: z.string() }),
]);
export type MindCommand = z.infer<typeof mindCommandSchema>;

// A skill candidate must still match the connector's live skill catalog.
export function parseMindCommand(text: string): MindCommand | undefined {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return;
  const name = match[1];
  const args = match[2] ?? "";
  const command = builtin.safeParse(name);
  if (command.success) return args ? undefined : { name: command.data };
  const skill = skillName.safeParse(name);
  if (skill.success) return { name: "skill", skill: skill.data, args };
}
