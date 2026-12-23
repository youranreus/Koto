interface Question {
  id: string;
  question: string;
  header: string;
  options: { label: string; value: string }[];
  required: boolean;
  multiSelect: boolean;
  allowCustom: boolean;
}

// Preserve the original position even when earlier optional answers are absent.
export function questionTitles(questions: Question[]) {
  const used = new Set<string>();
  return questions.map((q, index) => {
    let title = q.question;
    if (questions.some((other) => other !== q && other.question === title)) {
      title = `第 ${index + 1} 题${q.header ? ` · ${q.header}` : ""}：${title}`;
      while (used.has(title) || questions.some((other) => other.question === title))
        title = `第 ${index + 1} 题：${title}`;
    }
    used.add(title);
    return title;
  });
}

export function formatQuestionAnswers(
  questions: Question[],
  content: Record<string, unknown>,
  invalid: () => never,
) {
  if (Object.keys(content).some((id) => !questions.some((q) => q.id === id))) invalid();
  const titles = questionTitles(questions);
  const lines = questions.flatMap((q, index) => {
    const value = Object.hasOwn(content, q.id) ? content[q.id] : undefined;
    if (value === undefined && !q.required) return [];
    const values = Array.isArray(value) ? value : [value];
    const choices = new Map(q.options.map((o) => [o.value, o.label]));
    if (!values.length || new Set(values).size !== values.length) invalid();
    let custom = 0;
    const labels = values.map((v) => {
      if (typeof v !== "string" || !v.trim()) invalid();
      const label = choices.get(v);
      if (!label && (!q.allowCustom || ++custom > 1)) invalid();
      return label ?? v;
    });
    if (!q.multiSelect && values.length - custom > 1) invalid();
    return [`${titles[index]}\n${labels.join("、")}`];
  });
  return lines.join("\n\n") || "已跳过所有可选问题";
}
