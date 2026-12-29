import { type MindMessage, mindQuestionGroupSchema } from "@koto/protocol";

const marker = "<koto-question>";

export function visibleMindText(text: string) {
  const start = text.lastIndexOf("\n") + 1;
  const line = text.slice(start);
  const index = text.startsWith(marker) ? 0 : text.indexOf(`\n${marker}`);
  if (index >= 0) return text.slice(0, index).trimEnd();
  return marker.startsWith(line) && line ? text.slice(0, start) : text;
}

export function projectQuestion(message: MindMessage, turnId: string) {
  const match = /(?:^|\n)<koto-question>([\s\S]+)<\/koto-question>\s*$/.exec(message.text);
  if (!match?.[1] || message.status !== "complete") return;
  let raw: unknown;
  try {
    raw = JSON.parse(match[1]);
  } catch {
    return;
  }
  const group = mindQuestionGroupSchema.safeParse(raw);
  if (!group.success) return;
  message.text = message.text.slice(0, match.index).trimEnd();
  message.questionRequest = {
    requestId: `async:mind:${turnId}`,
    sessionId: message.sessionId,
    turnId,
    kind: "elicitation",
    status: "pending",
    title: group.data.questions[0]?.header || "补充提问",
    requestedSchema: { async: true, ...group.data },
    options: [],
    createdAt: message.createdAt,
  };
}

export { mindAnswerText } from "../mind-answer.ts";
// Hermes sends the whole batch on one reverse RPC. Keep its qids and display
// choices verbatim: Hermes maps the displayed labels back to original values.
export function nativeQuestions(raw: unknown) {
  const questions = Array.isArray(raw)
    ? raw.map((q) => ({
        id: q?.qid,
        question: q?.question,
        multiSelect: q?.multi_select === true,
        options: Array.isArray(q?.choices) ? q.choices.map((label: unknown) => ({ label })) : [],
      }))
    : [];
  const group = mindQuestionGroupSchema.safeParse({ questions, dismissible: true });
  return group.success ? group.data : undefined;
}
