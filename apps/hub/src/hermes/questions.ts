import {
  type MindMessage,
  type MindSessionSendParams,
  mindQuestionGroupSchema,
  type RuntimeRequest,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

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
  if (Object.keys(content).some((id) => !questions.some((q) => q.id === id))) invalid();
  const lines = questions.flatMap((q) => {
    const value = Object.hasOwn(content, q.id) ? content[q.id] : undefined;
    if (value === undefined && !q.required) return [];
    const values = Array.isArray(value) ? value : [value];
    const choices = new Map(q.options.map((o) => [o.value ?? o.label, o.label]));
    if (!values.length || new Set(values).size !== values.length) invalid();
    let custom = 0;
    const labels = values.map((v) => {
      if (typeof v !== "string" || !v.trim()) invalid();
      const label = choices.get(v);
      if (!label && (!q.allowCustom || ++custom > 1)) invalid();
      return label && label !== v ? `${label}（${v}）` : v;
    });
    if (!q.multiSelect && values.length - custom > 1) invalid();
    return [`${q.question}\n${labels.join("、")}`];
  });
  if (!lines.length) invalid();
  return lines.join("\n\n");
}
