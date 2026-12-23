import type {
  JsonObject,
  RuntimeRequest,
  SessionRuntimeRequestRespondParams,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}
function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function questionsFrom(input: unknown) {
  const used = new Set<string>();
  if (!Array.isArray(input)) return [];
  return input.flatMap((raw, index) => {
    const q = object(raw);
    const question = text(q.question);
    if (!question) return [];
    const header = text(q.header);
    let id = text(q.id) ?? header ?? `q_${index + 1}`;
    while (used.has(id)) id += "_";
    used.add(id);
    const options = (Array.isArray(q.options) ? q.options : []).flatMap((rawOption) => {
      const option = object(rawOption);
      const label = text(option.label) ?? text(rawOption);
      if (!label) return [];
      const value = text(option.value) ?? text(option.id) ?? label;
      return [{ label, value, description: text(option.description) ?? "" }];
    });
    return [
      {
        id,
        question,
        header: header ?? "",
        options,
        multiSelect: q.multiSelect === true,
        required: q.required !== false,
        allowCustom: !options.length || (q.allowCustom ?? q.isOther) !== false,
      },
    ];
  });
}

export function answerText(request: RuntimeRequest, params: SessionRuntimeRequestRespondParams) {
  const schema = request.requestedSchema;
  const questions = questionsFrom(schema?.questions);
  if (request.kind !== "elicitation" || !questions.length) return "";
  function invalid(): never {
    throw new KotoTransportError(createKotoError("invalid_request", "请检查每道题的答案。", false));
  }
  if (params.decision === "decline" && schema?.dismissible === true) return "";
  if (params.decision !== "accept") invalid();
  const content = params.responsePayload ?? {};
  if (
    Object.keys(content).some(
      (k) => !["text", "selectedOptionId"].includes(k) && !questions.some((q) => q.id === k),
    )
  )
    invalid();
  return (
    questions
      .flatMap((q) => {
        const answer = Object.hasOwn(content, q.id) ? content[q.id] : undefined;
        if (answer === undefined && !q.required) return [];
        const values = Array.isArray(answer) ? answer : [answer];
        if (
          (q.required && !values.length) ||
          (!q.multiSelect &&
            Array.isArray(answer) &&
            !(
              q.allowCustom &&
              values.length === 2 &&
              q.options.some((o) => o.value === values[0]) &&
              !q.options.some((o) => o.value === values[1])
            )) ||
          new Set(values).size !== values.length ||
          values.some((v) => !text(v) || (!q.allowCustom && !q.options.some((o) => o.value === v)))
        )
          invalid();
        return [`${q.question}\n${values.join("、")}`];
      })
      .join("\n\n") || "已跳过所有可选问题"
  );
}

// Native MCP and ACP form requests use a JSON Schema object. Keep the original
// fields for round trips and only project forms with supported answer types.
export function formSchema(
  raw: unknown,
  message?: string,
  choices: readonly { optionId: string; name: string }[] = [],
): JsonObject {
  const schema = object(raw);
  const direct = questionsFrom(schema.questions);
  if (direct.length) return { ...schema, questions: direct };
  const entries = Object.entries(object(schema.properties));
  const fields = [];
  for (const [id, rawField] of entries) {
    const field = object(rawField);
    const multiSelect = field.type === "array";
    const item = multiSelect ? object(field.items) : field;
    if (
      item.type !== "string" &&
      item.enum === undefined &&
      item.oneOf === undefined &&
      item.anyOf === undefined
    )
      return schema;
    const variants = item.enum ?? item.oneOf ?? item.anyOf;
    const options = (Array.isArray(variants) ? variants : []).map((variant, index) => {
      const opt = object(variant);
      const value = text(opt.const) ?? text(variant);
      const label =
        text(opt.title) ??
        (Array.isArray(item.enumNames) ? text(item.enumNames[index]) : undefined) ??
        choices.find((c) => c.optionId === value)?.name ??
        value;
      return { label, value, description: opt.description };
    });
    fields.push({
      id,
      question:
        text(field.title) ??
        text(field.description) ??
        (entries.length === 1 ? message : undefined) ??
        id,
      multiSelect,
      required: Array.isArray(schema.required) && schema.required.includes(id),
      allowCustom: !options.length,
      options,
    });
  }
  return fields.length ? { ...schema, questions: questionsFrom(fields) } : schema;
}
