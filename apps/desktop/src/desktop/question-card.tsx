import type { RuntimeAnswer, RuntimeQuestion } from "@koto/client-core";
import { ComposerEditor, Icon } from "@koto/design";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RequestCard } from "../onboarding-types.ts";
import type { HoistedRequestsProps } from "./approval-card.tsx";

type Input = { choices: string[]; text: string };
type Draft = { index: number; collapsed: boolean; inputs: Map<string, Input> };
type QuestionRequest = Extract<RequestCard, { kind: "elicitation" }>;
export function useQuestionDrafts(
  scope: string,
  requests: readonly RequestCard[] | undefined,
  ready: boolean,
) {
  const [drafts] = useState(() => new Map<string, Draft>());
  useEffect(() => {
    if (!ready || !requests) return;
    const pending = new Set(requests.map((r) => JSON.stringify([r.turnId, r.requestId])));
    for (const key of drafts.keys()) {
      if (key.startsWith(scope) && !pending.has(key.slice(scope.length))) drafts.delete(key);
    }
  }, [scope, requests, ready, drafts]);
  return { scope, drafts };
}

export function ElicitationCard({
  request,
  queuedBehind,
  disabled,
  offline,
  expired,
  onAnswer,
  questionDrafts: { scope, drafts },
}: Omit<HoistedRequestsProps, "requests"> & { request: QuestionRequest; queuedBehind: number }) {
  const draftKey = scope + JSON.stringify([request.turnId, request.requestId]);
  const [draft, setDraft] = useState<Draft>(
    () => drafts.get(draftKey) ?? { index: 0, collapsed: false, inputs: new Map() },
  );
  // Keep a live message draft editable until the user switches to answering.
  const [editorMode, setEditorMode] = useState<"message" | "answer" | "idle">(() => {
    const active = document.activeElement;
    return active?.matches('.composer [role="textbox"]') && active.textContent ? "message" : "idle";
  });
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [auto, setAuto] = useState<string>();
  const card = useRef<HTMLElement>(null);
  const locked = disabled || offline || expired || submitting;
  const questions: readonly RuntimeQuestion[] = request.questions ?? [
    {
      id: "",
      question: request.title,
      options: request.choices.map((o) => ({ label: o.name, value: o.id })),
    },
  ];
  const { index, inputs, collapsed } = draft;
  const current = questions[index];
  const input = inputs.get(current?.id ?? "") ?? { choices: [], text: "" };
  const answers: NonNullable<RuntimeAnswer["answers"]> = questions.flatMap((q) => {
    const value = inputs.get(q.id);
    const text = value?.text.trim();
    const choices = value?.choices ?? [];
    if (!text && !choices.length) return [];
    return [
      {
        id: q.id,
        ...(text ? { text } : {}),
        ...(choices.length
          ? q.multiSelect
            ? { selectedOptionIds: choices }
            : { selectedOptionId: choices[0] }
          : {}),
      },
    ];
  });
  const valid = (q: RuntimeQuestion) => q.required === false || answers.some((a) => a.id === q.id);
  const last = index === questions.length - 1;
  const canAdvance = current && valid(current) && (!last || questions.every(valid));
  function update(patch: Partial<Draft>) {
    setEditorMode("idle");
    setAuto(undefined);
    setFailed(false);
    const next = { ...draft, ...patch };
    drafts.set(draftKey, next);
    setDraft(next);
  }
  function edit(next: Input) {
    if (current) update({ inputs: new Map(inputs).set(current.id, next) });
  }
  async function submit(decision: "accept" | "decline") {
    if (locked) return;
    setAuto(undefined);
    setSubmitting(true);
    try {
      const { sessionId, requestId, turnId } = request;
      const first = answers[0];
      const payload =
        decision === "decline"
          ? {}
          : request.questions
            ? { answers }
            : {
                ...(first?.selectedOptionId ? { selectedOptionId: first.selectedOptionId } : {}),
                ...(first?.text ? { text: first.text } : {}),
              };
      const answer: RuntimeAnswer = { sessionId, turnId, requestId, decision, ...payload };
      if ((await onAnswer(answer)) === false) setFailed(true);
      else drafts.delete(draftKey);
    } catch {
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  }
  function advance() {
    if (locked || !canAdvance) return;
    if (last) void submit("accept");
    else update({ index: index + 1 });
  }
  function choose(value: string) {
    if (locked || !current) return;
    const multi = current.multiSelect;
    const choices = multi
      ? input.choices.includes(value)
        ? input.choices.filter((x) => x !== value)
        : [...input.choices, value]
      : [value];
    edit({ choices, text: multi ? input.text : "" });
    setAuto(multi ? undefined : value);
  }
  const autoAdvance = useEffectEvent(advance);
  useEffect(() => {
    if (!auto) return;
    if (locked) {
      setAuto(undefined);
      return;
    }
    const timer = setTimeout(() => autoAdvance(), 200);
    return () => clearTimeout(timer);
  }, [auto, locked]);
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (
      collapsed ||
      locked ||
      e.defaultPrevented ||
      e.repeat ||
      e.isComposing ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    const target = e.target;
    if (target instanceof Element) {
      if (target.closest('[role="dialog"],[role="menu"]')) return;
      if (
        target.closest('input,textarea,[contenteditable=true],[role="textbox"]') &&
        (!e.altKey || !card.current?.contains(target))
      )
        return;
    }
    const key = e.altKey ? e.code.replace(/^Digit/, "") : e.key;
    if (!/^[1-9]$/.test(key)) return;
    const option = current?.options?.[Number(key) - 1];
    if (!option) return;
    e.preventDefault();
    e.stopPropagation();
    choose(option.value ?? option.label);
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => shortcut(e);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);
  return (
    <section
      ref={card}
      className="tCard tCardPending"
      data-pending-approval="current"
      data-pending-question="current"
      data-approval-kind="elicitation"
      data-request-id={request.requestId}
      aria-label="补充提问"
    >
      <RequestOrigin request={request} />
      <div className="tCardContent">
        <button
          type="button"
          className="tCardSummaryRow questionToggle"
          aria-label={collapsed ? "展开提问" : "收起提问"}
          aria-expanded={!collapsed}
          onClick={() => update({ collapsed: !collapsed })}
        >
          <span className="tCardHeaderIcon">
            <Icon name="message-circle-question" size="sm" />
          </span>
          <span className="tCardSummaryStrong">
            {current?.header || (current?.question === request.title ? "补充提问" : request.title)}
          </span>
          {current && (
            <span className="tCardSummaryMuted">
              {index + 1} / {questions.length}
            </span>
          )}
          {queuedBehind > 0 && <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>}
          <Icon name={collapsed ? "chevron-down" : "chevron-up"} size="sm" />
        </button>
        {!collapsed &&
          (current ? (
            <div key={`question:${current.id}`} className="tCardQuestionBlock koto-scroll-area">
              {request.message &&
                request.message !== request.title &&
                !questions.some((q) => q.question === request.message) && (
                  <p className="tCardReasonInline">{request.message}</p>
                )}
              {current.question !== current.header && (
                <div className="tCardQuestionText">{current.question}</div>
              )}
              {(current.multiSelect || current.required === false) && (
                <span className="tCardSummaryMuted">
                  {[current.multiSelect && "可多选", current.required === false && "选填"]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              {!!current.options?.length && (
                <fieldset className="tCardOptionList" aria-label="选择答案">
                  {current.options.map((o, i) => {
                    const value = o.value ?? o.label;
                    const selected = input.choices.includes(value);
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={selected}
                        disabled={locked}
                        className={`tCardOptionRow ${selected ? "selected" : ""}`}
                        onClick={() => choose(value)}
                      >
                        <span
                          className={`tCardRadioDot ${selected ? "selected" : ""}`}
                          data-multiple={!!current.multiSelect}
                          aria-hidden="true"
                        >
                          {selected && <span className="tCardRadioInner" />}
                        </span>
                        <span className="tCardOptionCopy">
                          <span className="tCardOptionLabel">{o.label}</span>
                          {o.description && o.description !== o.label && (
                            <span className="tCardOptionDesc">{o.description}</span>
                          )}
                        </span>
                        {i < 9 && (
                          <span className="tCardBtnKbd" aria-hidden="true">
                            ⌥{i + 1}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </fieldset>
              )}
            </div>
          ) : (
            <p className="tCardStatusNote">暂不支持此提问格式。</p>
          ))}
        {!collapsed && current && current.allowCustom !== false && editorMode !== "message" && (
          <div key={`answer:${current.id}`} className="questionInput">
            <ComposerEditor
              autoFocus={editorMode === "answer"}
              inline
              label="回答"
              context={draftKey + current.id}
              value={input.text}
              disabled={locked}
              placeholder="输入回答…"
              onSubmit={advance}
              onChange={(text) => edit({ text, choices: current.multiSelect ? input.choices : [] })}
            />
          </div>
        )}
      </div>
      {!collapsed && (
        <div className="tCardFooter">
          <span className="tCardStatusNote" role="status">
            {offline
              ? "连接已断开，重连后可继续回答。"
              : expired
                ? "此提问已失效。"
                : submitting
                  ? "正在提交回答…"
                  : failed
                    ? "提交失败，请重试。"
                    : ""}
          </span>
          <div className="tCardFooterRight">
            {current && current.allowCustom !== false && editorMode === "message" && (
              <button
                type="button"
                className="tCardBtnSecondary"
                disabled={locked}
                onClick={() => setEditorMode("answer")}
              >
                填写回答
              </button>
            )}
            {request.dismissible && (
              <button
                type="button"
                className="tCardBtnSkip"
                disabled={locked}
                onClick={() => void submit("decline")}
              >
                跳过
              </button>
            )}
            {index > 0 && (
              <button
                type="button"
                className="tCardBtnSecondary"
                disabled={locked}
                onClick={() => update({ index: index - 1 })}
              >
                上一题
              </button>
            )}
            <button
              type="button"
              className="tCardBtnPrimary"
              disabled={locked || !canAdvance}
              onClick={advance}
            >
              {last ? "提交回答" : "下一题"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function RequestOrigin({ request }: { request: RequestCard }) {
  return request.childOrigin ? (
    <div className="tCardHeader">子会话（{request.childOrigin.label}）</div>
  ) : null;
}
