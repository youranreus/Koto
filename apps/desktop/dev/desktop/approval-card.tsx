import type { RuntimeAnswer } from "@koto/client-core";
import { FileIcon, Icon } from "@koto/design";
import { useState } from "react";
import type { RequestCard } from "../../src/onboarding-types.ts";
import { parseUnifiedDiffLines } from "../design/conversation-engine.ts";
import { InlineDiffView } from "../design/message-views.tsx";
import {
  extractCommandKeyword,
  ShellCommandLine,
  stripShellWrapper,
} from "../design/shell-highlight.tsx";

export interface HoistedRequestsProps {
  requests: readonly RequestCard[];
  disabled: boolean;
  offline: boolean;
  expired?: boolean | undefined;
  onAnswer: (answer: RuntimeAnswer) => Promise<unknown>;
}

type PermissionCardKind = "shell" | "mcp" | "fileChange" | "readOrGeneric";

function classifyPermissionRequest(
  request: Extract<RequestCard, { kind: "permission" }>,
): PermissionCardKind {
  const tool = request.toolCall;
  const data = tool?.toolData;
  if (tool?.kind === "execute" || data?.command) return "shell";
  if (tool?.kind === "mcp" || data?.server || data?.tool) return "mcp";
  if (
    tool?.kind === "edit" ||
    tool?.kind === "delete" ||
    (data?.changes && data.changes.length > 0)
  ) {
    return "fileChange";
  }
  return "readOrGeneric";
}

function cleanShellHeaderTitle(requestTitle: string, cleanCmd: string): string {
  const stripped = requestTitle.replace(/^运行命令[：:]\s*/u, "").trim();
  const unwrappedTitle = stripShellWrapper(stripped);
  if (!unwrappedTitle || unwrappedTitle === cleanCmd) {
    return "运行命令";
  }
  return unwrappedTitle;
}

function formatJsonArgs(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function scopeLabel(
  decision: "acceptForSession" | "acceptAlways",
  cardKind: PermissionCardKind,
  keyword: string,
): { label: string; kbd?: string } {
  if (decision === "acceptForSession") {
    return { label: "本会话允许" };
  }
  if (cardKind === "shell") {
    return {
      label: keyword ? `始终运行 ${keyword}` : "始终运行",
      kbd: "⇧⏎",
    };
  }
  return { label: "始终允许" };
}

function PermissionCard({
  request,
  queuedBehind,
  disabled,
  offline,
  expired,
  onAnswer,
}: {
  request: Extract<RequestCard, { kind: "permission" }>;
  queuedBehind: number;
  disabled: boolean;
  offline: boolean;
  expired: boolean;
  onAnswer: (answer: RuntimeAnswer) => Promise<unknown>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const locked = disabled || submitting || expired;
  const tool = request.toolCall;
  const data = tool?.toolData;
  const cardKind = classifyPermissionRequest(request);

  const rawCommand = data?.command || (cardKind === "shell" ? tool?.title : undefined) || "";
  const cleanCommand = rawCommand ? stripShellWrapper(rawCommand) : "";
  const commandKeyword = cleanCommand ? extractCommandKeyword(cleanCommand) : "";

  const changes = data?.changes;
  const jsonArgs = formatJsonArgs(data?.arguments);
  const mcpServer = data?.server;
  const mcpTool =
    data?.tool ||
    (tool?.title && mcpServer && tool.title.startsWith(`${mcpServer}/`)
      ? tool.title.slice(mcpServer.length + 1)
      : tool?.title) ||
    request.title;

  async function decide(decision: RuntimeAnswer["decision"]) {
    if (locked) return;
    setSubmitting(true);
    try {
      await onAnswer({
        sessionId: request.sessionId,
        turnId: request.turnId,
        requestId: request.requestId,
        decision,
      });
    } finally {
      setSubmitting(false);
    }
  }

  const declineDecision = request.decisions.find((d) => d === "decline");
  const scopeDecisions = request.decisions.filter(
    (d): d is "acceptForSession" | "acceptAlways" =>
      d === "acceptForSession" || d === "acceptAlways",
  );
  const acceptDecision = request.decisions.find((d) => d === "accept");
  const primaryLabel = cardKind === "shell" || cardKind === "mcp" ? "运行" : "允许";

  const statusNote = offline
    ? "连接已断开，重连后可继续处理。"
    : expired
      ? "此操作已失效或正在停止，无法继续操作。"
      : submitting
        ? "正在提交决定…"
        : !request.decisions.length
          ? "暂不支持此权限请求，请停止当前任务。"
          : undefined;

  return (
    <section
      className="tCard tCardPending"
      data-pending-approval="current"
      data-approval-kind={cardKind}
      data-request-id={request.requestId}
      aria-label="权限请求"
    >
      {/* ① Shell Approval: Header with terminal icon + description + muted keyword + 1px divider */}
      {cardKind === "shell" && (
        <>
          <div className="tCardHeader tCardHeaderDivider">
            <span className="tCardHeaderIcon" aria-hidden="true">
              <Icon name="terminal" size="sm" />
            </span>
            <div className="tCardHeaderTitleRow">
              <span className="tCardHeaderDesc">
                {cleanShellHeaderTitle(request.title, cleanCommand)}
              </span>
              {commandKeyword && <span className="tCardHeaderKeyword">{commandKeyword}</span>}
            </div>
            {queuedBehind > 0 && <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>}
          </div>
          <div className="tCardContent">
            {cleanCommand && <ShellCommandLine command={cleanCommand} />}
            {request.message && <p className="tCardReasonInline">{request.message}</p>}
          </div>
        </>
      )}

      {/* ② MCP Tool Approval: Server icon + tool/server line + inline JSON args block */}
      {cardKind === "mcp" && (
        <div className="tCardContent">
          <div className="tCardSummaryRow">
            <span className="tCardHeaderIcon" aria-hidden="true">
              <Icon name="server-rack" size="sm" />
            </span>
            <span className="tCardSummaryVerb">调用</span>
            <span className="tCardSummaryStrong">{mcpTool}</span>
            {mcpServer && <span className="tCardSummaryMuted">· {mcpServer}</span>}
            {queuedBehind > 0 && <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>}
          </div>
          {jsonArgs && <pre className="tCardJsonPre koto-scroll-area">{jsonArgs}</pre>}
          {request.message && <p className="tCardReasonInline">{request.message}</p>}
        </div>
      )}

      {/* ③ File Edit / Create / Delete Approval: File icon + path + optional inline diff */}
      {cardKind === "fileChange" && (
        <div className="tCardContent">
          {changes && changes.length > 0 ? (
            <div className="tCardChangesList">
              {changes.map((fc, idx) => {
                const parsed = fc.diff ? parseUnifiedDiffLines(fc.diff, 40) : undefined;
                const verb = fc.kind === "delete" ? "删除" : fc.kind === "add" ? "创建" : "编辑";
                return (
                  <div key={fc.path} className="tCardChangeEntry">
                    <div className="tCardSummaryRow">
                      <FileIcon path={fc.path} />
                      <span className="tCardSummaryVerb">{verb}</span>
                      <span className="tCardSummaryStrong">{fc.path}</span>
                      {parsed && (parsed.additions > 0 || parsed.deletions > 0) && (
                        <span className="stepDiffCounts">
                          {parsed.additions > 0 && (
                            <span className="statAdd">+{parsed.additions}</span>
                          )}
                          {parsed.deletions > 0 && (
                            <span className="statDel">-{parsed.deletions}</span>
                          )}
                        </span>
                      )}
                      {idx === 0 && queuedBehind > 0 && (
                        <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>
                      )}
                    </div>
                    {parsed && parsed.lines.length > 0 && (
                      <InlineDiffView lines={parsed.lines} path={fc.path} />
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="tCardSummaryRow">
              {data?.path ? (
                <FileIcon path={data.path} />
              ) : (
                <span className="tCardHeaderIcon" aria-hidden="true">
                  <Icon name={tool?.kind === "delete" ? "trash" : "pencil"} size="sm" />
                </span>
              )}
              <span className="tCardSummaryVerb">{tool?.kind === "delete" ? "删除" : "编辑"}</span>
              <span className="tCardSummaryStrong">{data?.path ?? request.title}</span>
              {queuedBehind > 0 && <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>}
            </div>
          )}
          {request.message && <p className="tCardReasonInline">{request.message}</p>}
        </div>
      )}

      {/* ④ Read / Search / External Directory / Generic Subject Approval */}
      {cardKind === "readOrGeneric" && (
        <>
          {data?.grantRoot && (
            <div className="tCardHeader tCardHeaderFlat">
              <span className="tCardHeaderSource">工作区外访问</span>
              {queuedBehind > 0 && <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>}
            </div>
          )}
          <div className={`tCardContent ${data?.grantRoot ? "tCardContentSubject" : ""}`}>
            <div className="tCardSummaryRow">
              {data?.path ? (
                <FileIcon path={data.path} />
              ) : (
                <span className="tCardHeaderIcon" aria-hidden="true">
                  <Icon
                    name={
                      tool?.kind === "search"
                        ? "search"
                        : data?.grantRoot
                          ? "folder"
                          : tool?.kind === "read"
                            ? "file-text"
                            : "shield-alert"
                    }
                    size="sm"
                  />
                </span>
              )}
              <span className="tCardSummaryStrong">
                {data?.path ?? data?.grantRoot ?? request.title}
              </span>
              {!data?.grantRoot && queuedBehind > 0 && (
                <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>
              )}
            </div>
            {jsonArgs && <pre className="tCardJsonPre koto-scroll-area">{jsonArgs}</pre>}
            {request.message && <p className="tCardReasonInline">{request.message}</p>}
          </div>
        </>
      )}

      {/* Seamless Footer (ZERO top divider, ZERO grey bar — matches Grok Build Oi / lI.Footer) */}
      <div className={`tCardFooter ${cardKind === "shell" ? "" : "tCardFooterEnd"}`}>
        {statusNote ? (
          <span className="tCardStatusNote">{statusNote}</span>
        ) : (
          <>
            {cardKind === "shell" && (
              <div className="tCardFooterLeft">
                <span className="tCardModeHint">使用允许列表</span>
              </div>
            )}
            <div className="tCardFooterRight">
              {declineDecision && (
                <button
                  type="button"
                  className="tCardBtnSkip"
                  disabled={locked}
                  onClick={() => void decide("decline")}
                >
                  {request.permanentRefusal ? "始终拒绝" : "跳过"}
                </button>
              )}
              {scopeDecisions.map((decision) => {
                const { label, kbd } = scopeLabel(decision, cardKind, commandKeyword);
                return (
                  <button
                    key={decision}
                    type="button"
                    className="tCardBtnSecondary"
                    disabled={locked}
                    onClick={() => void decide(decision)}
                  >
                    <span>{label}</span>
                    {kbd && (
                      <span className="tCardBtnKbd" aria-hidden="true">
                        {kbd}
                      </span>
                    )}
                  </button>
                );
              })}
              {acceptDecision && (
                <button
                  type="button"
                  className="tCardBtnPrimary"
                  disabled={locked}
                  onClick={() => void decide("accept")}
                >
                  <span>{primaryLabel}</span>
                  <span className="tCardBtnKbd" aria-hidden="true">
                    ⏎
                  </span>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function ElicitationCard({
  request,
  queuedBehind,
  disabled,
  offline,
  expired,
  onAnswer,
}: {
  request: Extract<RequestCard, { kind: "elicitation" }>;
  queuedBehind: number;
  disabled: boolean;
  offline: boolean;
  expired: boolean;
  onAnswer: (answer: RuntimeAnswer) => Promise<unknown>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [inputs, setInputs] = useState(new Map<string, { choice: string; text: string }>());
  const locked = disabled || submitting || expired;

  const questions = request.questions ?? [
    {
      id: "",
      question: "",
      options: request.choices.map((item) => ({ label: item.id, description: item.name })),
    },
  ];

  const answers = questions.map(({ id }) => {
    const input = inputs.get(id);
    return {
      id,
      ...(input?.choice ? { selectedOptionId: input.choice } : {}),
      ...(input?.text.trim() ? { text: input.text.trim() } : {}),
    };
  });
  const [first] = answers;
  const canSubmit =
    !locked &&
    questions.length > 0 &&
    Boolean(first) &&
    !answers.some((a) => !a.selectedOptionId && !a.text);

  async function submitAccept() {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await onAnswer({
        sessionId: request.sessionId,
        turnId: request.turnId,
        requestId: request.requestId,
        decision: "accept",
        ...(answers.length > 1
          ? { answers }
          : {
              ...(first?.selectedOptionId ? { selectedOptionId: first.selectedOptionId } : {}),
              ...(first?.text ? { text: first.text } : {}),
            }),
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function submitDecline() {
    if (locked) return;
    setSubmitting(true);
    try {
      await onAnswer({
        sessionId: request.sessionId,
        turnId: request.turnId,
        requestId: request.requestId,
        decision: "decline",
      });
    } finally {
      setSubmitting(false);
    }
  }

  const statusNote = offline
    ? "连接已断开，重连后可继续回答。"
    : expired
      ? "此提问已失效或正在停止，无法继续回答。"
      : submitting
        ? "正在提交回答…"
        : undefined;

  return (
    <section
      className="tCard tCardPending"
      data-pending-approval="current"
      data-pending-question="current"
      data-approval-kind="elicitation"
      data-request-id={request.requestId}
      aria-label="补充提问"
    >
      <div className="tCardContent">
        <div className="tCardSummaryRow">
          <span className="tCardHeaderIcon" aria-hidden="true">
            <Icon name="message-circle-question" size="sm" />
          </span>
          <span className="tCardSummaryStrong">{request.title}</span>
          {queuedBehind > 0 && <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>}
        </div>
        {request.message && request.message !== request.questions?.[0]?.question && (
          <p className="tCardReasonInline">{request.message}</p>
        )}

        {questions.length === 0 ? (
          <p className="tCardStatusNote">暂不支持此提问格式，请跳过或停止当前任务。</p>
        ) : (
          <div className="tCardQuestions">
            {questions.map(({ id, question, options }, idx) => {
              const current = inputs.get(id) ?? { choice: "", text: "" };
              const update = (patch: Partial<typeof current>) =>
                setInputs((prev) => new Map(prev).set(id, { ...current, ...patch }));
              return (
                <div key={id || idx} className="tCardQuestionBlock">
                  {question && question !== request.title && (
                    <div className="tCardQuestionText">{question}</div>
                  )}
                  {!!options?.length && (
                    <fieldset
                      className="tCardOptionList"
                      aria-label={questions.length === 1 ? "选择答案" : question}
                    >
                      {options.map((opt) => {
                        const selected = current.choice === opt.label;
                        const labelText = request.questions
                          ? opt.label
                          : opt.description || opt.label;
                        const descText =
                          request.questions && opt.description && opt.description !== opt.label
                            ? opt.description
                            : undefined;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            aria-pressed={selected}
                            disabled={locked}
                            className={`tCardOptionRow ${selected ? "selected" : ""}`}
                            onClick={() => update({ choice: selected ? "" : opt.label })}
                          >
                            <span
                              className={`tCardRadioDot ${selected ? "selected" : ""}`}
                              aria-hidden="true"
                            >
                              {selected && <span className="tCardRadioInner" />}
                            </span>
                            <span className="tCardOptionCopy">
                              <span className="tCardOptionLabel">{labelText}</span>
                              {descText && <span className="tCardOptionDesc">{descText}</span>}
                            </span>
                          </button>
                        );
                      })}
                    </fieldset>
                  )}
                  <textarea
                    rows={1}
                    className="tCardFreeformInput"
                    disabled={locked}
                    value={current.text}
                    aria-label={questions.length === 1 ? "回答" : question || `回答 ${idx + 1}`}
                    placeholder={current.choice ? "补充说明（选填）" : "或者输入自由回答…"}
                    onChange={(event) => update({ text: event.currentTarget.value })}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="tCardFooter tCardFooterEnd">
        {statusNote ? (
          <span className="tCardStatusNote">{statusNote}</span>
        ) : (
          <div className="tCardFooterRight">
            <button
              type="button"
              className="tCardBtnSkip"
              disabled={locked}
              onClick={() => void submitDecline()}
            >
              跳过
            </button>
            <button
              type="button"
              className="tCardBtnPrimary"
              disabled={!canSubmit}
              onClick={() => void submitAccept()}
            >
              <span>提交</span>
              <span className="tCardBtnKbd" aria-hidden="true">
                ⏎
              </span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

export function HoistedRequests({
  requests,
  disabled,
  offline,
  expired = false,
  onAnswer,
}: HoistedRequestsProps) {
  if (!requests.length) return null;
  const current = requests[0];
  if (!current) return null;
  const queuedBehind = Math.max(0, requests.length - 1);

  if (current.kind === "unsupported") {
    return (
      <section className="tCard tCardPending" data-pending-approval="current" role="status">
        <div className="tCardContent">
          <div className="tCardSummaryRow">
            <span className="tCardHeaderIcon" aria-hidden="true">
              <Icon name="circle-alert" size="sm" />
            </span>
            <span className="tCardSummaryStrong">暂不支持此操作</span>
          </div>
          <p className="tCardReasonInline">当前版本暂不支持此操作，请停止当前任务或更新应用。</p>
        </div>
      </section>
    );
  }

  const key = JSON.stringify([current.sessionId, current.turnId, current.requestId]);
  if (current.kind === "permission") {
    return (
      <PermissionCard
        key={key}
        request={current}
        queuedBehind={queuedBehind}
        disabled={disabled}
        offline={offline}
        expired={expired}
        onAnswer={onAnswer}
      />
    );
  }

  return (
    <ElicitationCard
      key={key}
      request={current}
      queuedBehind={queuedBehind}
      disabled={disabled}
      offline={offline}
      expired={expired}
      onAnswer={onAnswer}
    />
  );
}
