import type { RuntimeAnswer } from "@koto/client-core";
import { FileIcon, Icon } from "@koto/design";
import { useState } from "react";
import { ApprovalActions, useExpandedApproval } from "../design/compact-approval.tsx";
import { parseUnifiedDiffLines } from "../design/conversation-engine.ts";
import { InlineDiffView } from "../design/message-views.tsx";
import {
  extractCommandKeyword,
  ShellCommandLine,
  stripShellWrapper,
} from "../design/shell-highlight.tsx";
import type { RequestCard } from "../onboarding-types.ts";
import { ElicitationCard, RequestOrigin, type useQuestionDrafts } from "./question-card.tsx";

export interface HoistedRequestsProps {
  requests: readonly RequestCard[];
  questionDrafts: ReturnType<typeof useQuestionDrafts>;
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
  const [open, setOpen] = useState(false);
  const card = useExpandedApproval(open);
  const locked = offline || disabled || submitting || expired;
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

  const choices = request.decisions.flatMap((d) =>
    d === "accept"
      ? ["once" as const]
      : d === "decline"
        ? ["deny" as const]
        : d === "acceptForSession"
          ? ["session" as const]
          : d === "acceptAlways"
            ? ["always" as const]
            : [],
  );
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
      ref={card}
      className="tCard tCardPending compactApproval"
      data-pending-approval="current"
      data-approval-kind={cardKind}
      data-request-id={request.requestId}
      aria-label="权限请求"
    >
      <RequestOrigin request={request} />
      <div className="approvalHeading">
        <Icon name="shield-alert" size="sm" />
        <strong>
          {cardKind === "shell"
            ? "运行命令"
            : cardKind === "fileChange"
              ? "更改文件"
              : request.title}
        </strong>
        <span>{queuedBehind > 0 ? `还有 ${queuedBehind} 项` : "请求授权"}</span>
      </div>
      <div className="approvalImpact">
        {data?.grantRoot ??
          data?.path ??
          changes?.[0]?.path ??
          (cardKind === "shell" ? commandKeyword : mcpServer)}{" "}
        {request.message ??
          (cardKind === "shell"
            ? cleanShellHeaderTitle(request.title, cleanCommand)
            : request.title)}
      </div>
      {open && (
        <div className="approvalDetails">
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
                {queuedBehind > 0 && (
                  <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>
                )}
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
                {queuedBehind > 0 && (
                  <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>
                )}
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
                    const verb =
                      fc.kind === "delete" ? "删除" : fc.kind === "add" ? "创建" : "编辑";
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
                  <span className="tCardSummaryVerb">
                    {tool?.kind === "delete" ? "删除" : "编辑"}
                  </span>
                  <span className="tCardSummaryStrong">{data?.path ?? request.title}</span>
                  {queuedBehind > 0 && (
                    <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>
                  )}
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
                  {queuedBehind > 0 && (
                    <span className="tCardQueuedHint">还有 {queuedBehind} 项</span>
                  )}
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
        </div>
      )}
      {statusNote && <span className="tCardStatusNote">{statusNote}</span>}
      <ApprovalActions
        open={open}
        toggle={() => setOpen(!open)}
        label={
          cardKind === "shell" ? "查看命令" : cardKind === "fileChange" ? "查看更改" : "查看详情"
        }
        choices={choices}
        disabled={locked}
        denyLabel={request.permanentRefusal ? "始终拒绝" : "拒绝"}
        scope={
          data?.grantRoot
            ? `对 ${data.grantRoot} 的访问`
            : commandKeyword
              ? `运行 ${commandKeyword} 的同类操作`
              : "此类操作"
        }
        onChoose={(choice) =>
          void decide(
            (
              {
                once: "accept",
                deny: "decline",
                session: "acceptForSession",
                always: "acceptAlways",
              } as const
            )[choice],
          )
        }
      />
    </section>
  );
}

export function HoistedRequests({
  requests,
  questionDrafts,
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
      <section
        className="tCard tCardPending compactApproval"
        data-pending-approval="current"
        role="status"
      >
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
      questionDrafts={questionDrafts}
      key={questionDrafts.scope + key}
      request={current}
      queuedBehind={queuedBehind}
      disabled={disabled}
      offline={offline}
      expired={expired}
      onAnswer={onAnswer}
    />
  );
}
