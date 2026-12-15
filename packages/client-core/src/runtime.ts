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
export const answerSchema = targetSchema.extend({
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
function elicitation(request: RuntimeRequest, answer: RuntimeAnswer) {
  const { sessionId, requestId, decision, selectedOptionId, text } = answer;
  if (decision === "decline" && !text && !selectedOptionId)
    return { sessionId, requestId, decision };
  if (decision !== "accept" || (!text && !selectedOptionId)) throw Error("invalid_reply");
  if (selectedOptionId) {
    const matches = request.options.filter((o) => o.optionId === selectedOptionId);
    if (matches.length !== 1 || matches[0]?.kind !== "choice" || matches[0].decision)
      throw Error("invalid_choice");
  }
  const payload: Record<string, string> = {
    ...(selectedOptionId ? { selectedOptionId } : {}),
    ...(text ? { text } : {}),
  };
  const value = selectedOptionId ?? text;
  const schema = request.requestedSchema;
  if (schema && value) {
    if (schema.questions !== undefined) {
      // Codex expects the answer keyed by the question id. Never copy a
      // single choice into multiple unrelated questions.
      const [{ id }] = z.tuple([z.object({ id: z.string().min(1) })]).parse(schema.questions);
      Object.defineProperty(payload, id, { value, enumerable: true });
    } else if (schema.properties !== undefined) {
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
        (properties[field]?.enum && !properties[field]?.enum?.includes(value))
      )
        throw Error("invalid_reply");
      if (schema.additionalProperties === false) {
        if (text && selectedOptionId) throw Error("unexpected_note");
        return {
          sessionId,
          requestId,
          decision,
          responsePayload: { [field]: value },
          ...(selectedOptionId ? { selectedOptionId } : {}),
        };
      }
      Object.defineProperty(payload, field, { value, enumerable: true });
    }
  }
  return {
    sessionId,
    requestId,
    decision,
    responsePayload: payload,
    ...(selectedOptionId ? { selectedOptionId } : {}),
  };
}
function response(request: RuntimeRequest, answer: RuntimeAnswer) {
  const { sessionId, requestId, decision } = answer;
  if (request.kind === "elicitation") return elicitation(request, answer);
  if (answer.text || answer.selectedOptionId || !permissionDecisions(request).includes(decision))
    throw Error("invalid_permission");
  const selectedOptionId = request.options.find(
    (option) => optionDecision(option) === decision,
  )?.optionId;
  return { sessionId, requestId, decision, selectedOptionId };
}
export async function sendAnswer(
  connection: LocalConnection,
  request: RuntimeRequest,
  answer: RuntimeAnswer,
  actionId: string,
) {
  const result = sessionRuntimeRequestRespondResultSchema.parse(
    await connection.request(
      "session.runtime_request.respond",
      response(request, answer),
      actionId,
    ),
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
