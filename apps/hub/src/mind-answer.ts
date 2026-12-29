import {
  formatQuestionAnswers,
  type MindSessionSendParams,
  mindQuestionGroupSchema,
  type RuntimeRequest,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

export function mindAnswerText(
  request: RuntimeRequest,
  response: NonNullable<MindSessionSendParams["questionResponse"]>,
) {
  function invalid(): never {
    throw new KotoTransportError(createKotoError("invalid_request", "请检查每道题的答案。", false));
  }
  const { questions, dismissible } = mindQuestionGroupSchema.parse(request.requestedSchema);
  const content = response.responsePayload;
  if (response.decision === "decline") {
    if (!dismissible || Object.keys(content).length) invalid();
    return `已跳过提问\n${questions.map((q) => q.question).join("\n")}`;
  }
  return formatQuestionAnswers(questions, content, invalid);
}
