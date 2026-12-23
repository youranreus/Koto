import {
  type RuntimeRequest,
  type RuntimeRequestDecision,
  runtimeRequestDecisionSchema,
  sessionCancelResultSchema,
  sessionRuntimeRequestRespondResultSchema,
} from "@koto/protocol";
import { z } from "zod";
import type { LocalConnection } from "./types.ts";

export const targetSchema = z.strictObject({
  sessionId: z.string().min(1),
  turnId: z.string().min(1),
});
const questionAnswer = z.strictObject({
  selectedOptionIds: z.array(z.string().min(1)).nonempty().optional(),
  id: z.string().min(1),
  selectedOptionId: z.string().min(1).optional(),
  text: z.string().trim().min(1).optional(),
});
export const answerSchema = targetSchema.extend({
  answers: z.array(questionAnswer).nonempty().optional(),
  requestId: z.string().min(1),
  decision: runtimeRequestDecisionSchema,
  selectedOptionId: z.string().min(1).optional(),
  text: z.string().trim().min(1).optional(),
});
export type RuntimeAnswer = z.infer<typeof answerSchema>;

function optionDecision(
  option: RuntimeRequest["options"][number],
): RuntimeRequestDecision | undefined {
  let action: RuntimeRequestDecision;
  switch (option.kind) {
    case "allow_once":
      action = "accept";
      break;
    case "allow_session":
    case "allow_for_session":
      action = "acceptForSession";
      break;
    case "allow_always":
      action = "acceptAlways";
      break;
    case "decline":
    case "reject_always":
    case "reject_once":
      action = "decline";
      break;
    default:
      return undefined;
  }
  return !option.decision || option.decision === action ? action : undefined;
}
export function permissionDecisions(request: RuntimeRequest): RuntimeRequestDecision[] {
  if (request.kind !== "permission" || request.status !== "pending") return [];
  if (new Set(request.options.map((option) => option.optionId)).size !== request.options.length)
    return [];
  return [...new Set(request.options.map(optionDecision).filter((value) => value !== undefined))];
}
const questionsSchema = z
  .array(
    z.object({
      id: z
        .string()
        .min(1)
        .refine((id) => id !== "__proto__"),
      question: z.string().min(1),
      header: z.string().nullish(),
      required: z.boolean().optional(),
      allowCustom: z.boolean().optional(),
      multiSelect: z.boolean().optional(),
      options: z
        .array(
          z.object({
            label: z.string().min(1),
            value: z.string().min(1).optional(),
            description: z.string().nullish(),
          }),
        )
        .nullish(),
    }),
  )
  .nonempty()
  .refine(
    (questions) =>
      new Set(questions.map((q) => q.id)).size === questions.length &&
      questions.every(
        (q) =>
          !q.options || new Set(q.options.map((o) => o.value ?? o.label)).size === q.options.length,
      ),
  );
export type RuntimeQuestion = z.infer<typeof questionsSchema>[number];

export function isAsyncQuestion(request: RuntimeRequest) {
  return (
    request.kind === "elicitation" &&
    request.requestedSchema?.async === true &&
    request.requestId.startsWith("async:")
  );
}

export function runtimeQuestions(request: RuntimeRequest) {
  const questions = request.requestedSchema?.questions;
  if (questions === undefined) return undefined;
  // A malformed form must not fall back to an unrelated generic answer.
  return questionsSchema.safeParse(questions).data ?? [];
}

function questionAnswers(questions: RuntimeQuestion[], answer: RuntimeAnswer) {
  const { answers, selectedOptionId, text } = answer;
  const first = questions[0];
  if (!first || (answers && (selectedOptionId || text)) || (!answers && questions.length !== 1))
    throw Error("invalid_reply");
  const replies = answers ?? [{ id: first.id, selectedOptionId, text }];
  const byId = new Map(replies.map((reply) => [reply.id, reply]));
  if (byId.size !== replies.length) throw Error("duplicate_reply");
  const values: Record<string, string | string[]> = {};
  for (const question of questions) {
    const reply = byId.get(question.id);
    if (!reply && question.required === false) continue;
    if (!reply) throw Error("missing_answer");
    byId.delete(question.id);
    const choices =
      reply.selectedOptionIds ?? (reply.selectedOptionId ? [reply.selectedOptionId] : []);
    if (
      (reply.selectedOptionIds && (!question.multiSelect || reply.selectedOptionId)) ||
      new Set(choices).size !== choices.length ||
      choices.some((value) => !question.options?.some((o) => (o.value ?? o.label) === value)) ||
      (reply.text && question.allowCustom === false)
    )
      throw Error("invalid_choice");
    const parts = reply.text ? [...choices, reply.text] : choices;
    if (!parts[0]) throw Error("missing_answer");
    values[question.id] = question.multiSelect || parts.length > 1 ? parts : parts[0];
  }
  if (byId.size) throw Error("unknown_question");
  return {
    ...(selectedOptionId ? { selectedOptionId } : {}),
    ...(text ? { text } : {}),
    ...values,
  };
}

function formAnswers(request: RuntimeRequest, answer: RuntimeAnswer) {
  const { selectedOptionId, text } = answer;
  const value = selectedOptionId ?? text;
  if (answer.answers || !value) throw Error("invalid_reply");
  if (selectedOptionId) {
    const matches = request.options.filter((o) => o.optionId === selectedOptionId);
    if (matches.length !== 1 || matches[0]?.kind !== "choice" || matches[0].decision)
      throw Error("invalid_choice");
  }
  const payload = { ...(selectedOptionId ? { selectedOptionId } : {}), ...(text ? { text } : {}) };
  const schema = request.requestedSchema;
  if (schema?.properties === undefined) return payload;
  const properties = z
    .record(
      z.string(),
      z.object({ type: z.literal("string"), enum: z.array(z.string()).optional() }),
    )
    .parse(schema.properties);
  const [field] = Object.keys(properties);
  if (
    !field ||
    Object.keys(properties).length !== 1 ||
    (properties[field]?.enum && !properties[field].enum.includes(value))
  )
    throw Error("invalid_reply");
  if (text && selectedOptionId && (schema.additionalProperties === false || field === "text"))
    throw Error("unexpected_note");
  return { ...(schema.additionalProperties === false ? {} : payload), [field]: value };
}

function elicitation(request: RuntimeRequest, answer: RuntimeAnswer) {
  const { sessionId, requestId, decision, selectedOptionId, text, answers } = answer;
  if (decision === "decline" && !text && !selectedOptionId && !answers)
    return { sessionId, requestId, decision };
  if (decision !== "accept") throw Error("invalid_reply");
  const questions = runtimeQuestions(request);
  return {
    sessionId,
    requestId,
    decision,
    responsePayload: questions ? questionAnswers(questions, answer) : formAnswers(request, answer),
    ...(selectedOptionId ? { selectedOptionId } : {}),
  };
}
export function prepareAnswer(request: RuntimeRequest, answer: RuntimeAnswer) {
  const { sessionId, requestId, decision } = answer;
  if (request.kind === "elicitation") return elicitation(request, answer);
  if (
    answer.answers ||
    answer.text ||
    answer.selectedOptionId ||
    !permissionDecisions(request).includes(decision)
  )
    throw Error("invalid_permission");
  const matches = request.options.filter((option) => optionDecision(option) === decision);
  const selectedOptionId = (matches.find((option) => option.kind !== "reject_always") ?? matches[0])
    ?.optionId;
  return { sessionId, requestId, decision, selectedOptionId };
}
export async function sendAnswer(
  connection: LocalConnection,
  request: RuntimeRequest,
  answer: ReturnType<typeof prepareAnswer>,
  actionId: string,
) {
  const result = sessionRuntimeRequestRespondResultSchema.parse(
    await connection.request("session.runtime_request.respond", answer, actionId),
  );
  if (
    result.epochId !== connection.epochId ||
    result.sessionId !== request.sessionId ||
    result.request.sessionId !== request.sessionId ||
    result.request.turnId !== request.turnId ||
    result.request.requestId !== request.requestId ||
    result.request.status !== "resolved" ||
    result.request.decision !== answer.decision ||
    result.request.resolvedByClientActionId !== actionId
  )
    throw Error("wrong_runtime_receipt");
}

export type TurnTarget = z.infer<typeof targetSchema>;
export async function cancelActive(
  connection: LocalConnection,
  target: TurnTarget,
  actionId: string,
) {
  const result = sessionCancelResultSchema.parse(
    await connection.request("session.cancel", target, actionId),
  );
  if (
    result.epochId !== connection.epochId ||
    result.sessionId !== target.sessionId ||
    result.turnId !== target.turnId ||
    !result.cancelled
  )
    throw Error("expired_turn");
}
