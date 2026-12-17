import type { RuntimeAnswer } from "@koto/client-core";
import { Button, FileIcon, Icon, TextArea } from "@koto/design";
import { useState } from "react";
import { decisionLabels, type RequestCard } from "../../src/onboarding-types.ts";
import { parseUnifiedDiffLines } from "../design/conversation-engine.ts";
import { InlineDiffView } from "../design/message-views.tsx";

export interface HoistedRequestsProps {
  requests: readonly RequestCard[];
  disabled: boolean;
  offline: boolean;
  expired?: boolean | undefined;
  onAnswer: (answer: RuntimeAnswer) => Promise<unknown>;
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
  const isShell = tool?.kind === "execute" || Boolean(data?.command);
  const changes = data?.changes;
  const hasArgs = data?.arguments !== undefined;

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

  // Put decline on the left, scopes in the middle, primary accept on the right (Grok Build Li.ApprovalRow)
  const declineDecision = request.decisions.find((d) => d === "decline");
  const scopeDecisions = request.decisions.filter(
    (d) => d === "acceptForSession" || d === "acceptAlways",
  );
  const acceptDecision = request.decisions.find((d) => d === "accept");

  return (
    <section
      className="approvalCard"
      data-pending-approval="current"
      data-request-id={request.requestId}
      aria-label="权限请求"
    >
      <div className="approvalCardHeader">
        <div className="approvalCardTitle">
          <Icon name="shield-alert" size="xs" />
          <span>等待审批</span>
        </div>
        {queuedBehind > 0 && (
          <span className="approvalQueuedBadge">还有 {queuedBehind} 项待处理</span>
        )}
      </div>

      <div className="approvalCardBody">
        <div className="approvalSubject">{request.title}</div>

        {isShell && (data?.command || tool?.title) && (
          <div className="approvalCommandBox">
            <div className="stepShellCommand">
              <span className="stepShellPrompt" aria-hidden="true">
                $
              </span>
              <code>{data?.command || tool?.title}</code>
            </div>
            {data?.cwd && <div className="stepShellCwd">{data.cwd}</div>}
          </div>
        )}

        {changes && changes.length > 0 && (
          <div className="approvalChangesList">
            {changes.map((fc) => {
              const parsed = fc.diff ? parseUnifiedDiffLines(fc.diff, 40) : undefined;
              return (
                <div key={fc.path} className="approvalChangeEntry">
                  <div className="approvalChangePath">
                    <FileIcon path={fc.path} />
                    <span>{fc.path}</span>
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
                  </div>
                  {parsed && parsed.lines.length > 0 && (
                    <InlineDiffView lines={parsed.lines} path={fc.path} />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!changes?.length && (data?.path || data?.grantRoot) && (
          <div className="approvalTargetPath">
            {data.path ? <FileIcon path={data.path} /> : <Icon name="folder" size="xs" />}
            <span>{data.path ?? data.grantRoot}</span>
          </div>
        )}

        {hasArgs && (
          <pre className="stepMcpPre koto-scroll-area">
            {typeof data?.arguments === "string"
              ? data.arguments
              : JSON.stringify(data?.arguments, null, 2)}
          </pre>
        )}

        {request.message && <p className="approvalReason">{request.message}</p>}
      </div>

      <div className="approvalCardFooter">
        {offline ? (
          <span className="approvalStatusNote">连接已断开，重连后可继续处理。</span>
        ) : expired ? (
          <span className="approvalStatusNote">此操作已失效或正在停止，无法继续操作。</span>
        ) : submitting ? (
          <span className="approvalStatusNote">正在提交决定…</span>
        ) : !request.decisions.length ? (
          <span className="approvalStatusNote">暂不支持此权限请求，请停止当前任务。</span>
        ) : (
          <div className="approvalActions">
            <div className="approvalActionsLeft">
              {declineDecision && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={locked}
                  onClick={() => void decide("decline")}
                >
                  {request.permanentRefusal ? "始终拒绝" : decisionLabels.decline}
                </Button>
              )}
            </div>
            <div className="approvalActionsRight">
              {scopeDecisions.map((decision) => (
                <Button
                  key={decision}
                  size="sm"
                  variant="secondary"
                  disabled={locked}
                  onClick={() => void decide(decision)}
                >
                  {decisionLabels[decision]}
                </Button>
              ))}
              {acceptDecision && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={locked}
                  onClick={() => void decide("accept")}
                >
                  {decisionLabels.accept}
                </Button>
              )}
            </div>
          </div>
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

  return (
    <section
      className="approvalCard elicitationCard"
      data-pending-approval="current"
      data-pending-question="current"
      data-request-id={request.requestId}
      aria-label="补充提问"
    >
      <div className="approvalCardHeader">
        <div className="approvalCardTitle">
          <Icon name="message-square" size="xs" />
          <span>补充提问</span>
        </div>
        {queuedBehind > 0 && (
          <span className="approvalQueuedBadge">还有 {queuedBehind} 项待处理</span>
        )}
      </div>

      <div className="approvalCardBody">
        <div className="approvalSubject">{request.title}</div>
        {request.message && request.message !== request.questions?.[0]?.question && (
          <p className="approvalReason">{request.message}</p>
        )}

        {questions.length === 0 ? (
          <p className="approvalStatusNote">暂不支持此提问格式，请拒绝或停止当前任务。</p>
        ) : (
          <div className="elicitationQuestions">
            {questions.map(({ id, question, options }, idx) => {
              const current = inputs.get(id) ?? { choice: "", text: "" };
              const update = (patch: Partial<typeof current>) =>
                setInputs((prev) => new Map(prev).set(id, { ...current, ...patch }));
              return (
                <div key={id || idx} className="elicitationQuestionBlock">
                  {question && question !== request.title && (
                    <div className="elicitationQuestionText">{question}</div>
                  )}
                  {!!options?.length && (
                    <fieldset
                      className="elicitationOptionList"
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
                            className={`elicitationOptionBtn ${selected ? "selected" : ""}`}
                            onClick={() => update({ choice: selected ? "" : opt.label })}
                          >
                            <span className="elicitationOptionLabel">{labelText}</span>
                            {descText && <span className="elicitationOptionDesc">{descText}</span>}
                          </button>
                        );
                      })}
                    </fieldset>
                  )}
                  <TextArea
                    rows={2}
                    disabled={locked}
                    value={current.text}
                    aria-label={questions.length === 1 ? "回答" : question || `回答 ${idx + 1}`}
                    placeholder={current.choice ? "补充说明（选填）" : "填写自由回答"}
                    onChange={(event) => update({ text: event.currentTarget.value })}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="approvalCardFooter">
        {offline ? (
          <span className="approvalStatusNote">连接已断开，重连后可继续回答。</span>
        ) : expired ? (
          <span className="approvalStatusNote">此提问已失效或正在停止，无法继续回答。</span>
        ) : submitting ? (
          <span className="approvalStatusNote">正在提交回答…</span>
        ) : (
          <div className="approvalActions">
            <div className="approvalActionsLeft">
              <Button
                size="sm"
                variant="secondary"
                disabled={locked}
                onClick={() => void submitDecline()}
              >
                拒绝
              </Button>
            </div>
            <div className="approvalActionsRight">
              <Button
                size="sm"
                variant="primary"
                disabled={!canSubmit}
                onClick={() => void submitAccept()}
              >
                提交回答
              </Button>
            </div>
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
      <section className="approvalCard" data-pending-approval="current" role="status">
        <div className="approvalCardHeader">
          <div className="approvalCardTitle">
            <Icon name="circle-alert" size="xs" />
            <span>暂不支持此操作</span>
          </div>
        </div>
        <div className="approvalCardBody">
          <p className="approvalReason">当前版本暂不支持此操作，请停止当前任务或更新应用。</p>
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
