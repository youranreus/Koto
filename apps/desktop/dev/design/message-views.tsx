import { Button, FileIcon, Icon } from "@koto/design";
import { useLayoutEffect, useRef, useState } from "react";
import {
  type AssistantMessage,
  type AssistantWaitingVariant,
  computeAssistantBubbleLayout,
  formatDayDivider,
  formatRelativeTime,
  formatTimeHm,
} from "./assistant-bubble.ts";
import {
  type ActivityTurnItem,
  aggregateFileChanges,
  buildTurnRows,
  computeWorkDurationMs,
  estimateChangeSummaryHeight,
  formatWorkDuration,
  type GroupedRow,
  resolveFoldOpen,
  summarizeActivities,
  type TurnItem,
} from "./conversation-engine.ts";
import {
  type CopyRecord,
  type FileOpenPayload,
  type RichContentCallbacks,
  RichImageView,
  RichMarkdown,
  TIDE_COAST_IMAGE,
  TimedCopyIconButton,
  writeClipboardText,
} from "./rich-content.tsx";
import { getLongMessageMetrics } from "./rich-content-utils.ts";

export interface CodingTurn {
  id: string;
  userText: string;
  userTimestampMs: number;
  userAttachments?: readonly { id: string; name: string; kind: "file" | "image" }[] | undefined;
  userReferences?: readonly string[] | undefined;
  items: TurnItem[];
  isGenerating: boolean;
  stoppedByUser?: boolean | undefined;
  errorKind?: "business" | "technical" | undefined;
  errorMessage?: string | undefined;
  completedAtMs?: number | undefined;
}

function formatAbsoluteTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")} ${formatTimeHm(timestampMs)}`;
}

export function ThreeDotsIndicator({
  variant,
  assistantName = "助理",
}: {
  variant: Exclude<AssistantWaitingVariant, "none">;
  assistantName?: string;
}) {
  return (
    <div
      className="assistantWaitingBubble"
      role="status"
      aria-label={
        variant === "working" ? `${assistantName}正在后台处理` : `${assistantName}正在准备回复`
      }
      data-waiting-variant={variant}
    >
      <span className={`threeDots ${variant}`} aria-hidden="true">
        <span className="dot" />
        <span className="dot" />
        <span className="dot" />
      </span>
    </div>
  );
}

export function UserMessageBubble({
  text,
  timestampMs,
  attachments,
  references,
  compactCorners,
  extraTopMarginPx = 0,
  onCopyRecord,
  onOpenFile,
}: {
  text: string;
  timestampMs: number;
  attachments?: readonly { id: string; name: string; kind: "file" | "image" }[] | undefined;
  references?: readonly string[] | undefined;
  compactCorners?: { prev: boolean; next: boolean } | undefined;
  extraTopMarginPx?: number | undefined;
  onCopyRecord?: ((record: CopyRecord) => void) | undefined;
  onOpenFile?: ((payload: FileOpenPayload) => void) | undefined;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [metrics, setMetrics] = useState(() => getLongMessageMetrics(24));

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    void text.length;
    const measure = () => {
      const style = getComputedStyle(el);
      const lh = Number.parseFloat(style.lineHeight) || 24;
      const m = getLongMessageMetrics(lh);
      setMetrics(m);
      // Probe overflow against 12.5 * lineHeight + 28 (Appendix A composer.md)
      setOverflows(el.scrollHeight > m.probeHeightPx);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  const isCollapsed = overflows && !expanded;
  const cornerClasses = compactCorners
    ? `${compactCorners.prev ? "contPrev" : ""} ${compactCorners.next ? "contNext" : ""}`
    : "";

  return (
    <div
      className="userMessageWrap"
      style={extraTopMarginPx ? { marginTop: `${extraTopMarginPx}px` } : undefined}
      data-user-message="true"
    >
      <div
        className={`userBubble message ${cornerClasses}`}
        data-collapsed={isCollapsed ? "true" : "false"}
      >
        {references && references.length > 0 && (
          <div className="userMetaChips">
            {references.map((refStr) => {
              const m = /^([\w./-]+?)(?::(\d+)(?:-\d+)?)?$/.exec(refStr);
              const path = m?.[1] ?? refStr;
              const line = m?.[2] ? Number(m[2]) : undefined;
              return (
                <button
                  key={refStr}
                  type="button"
                  className="userRefChip"
                  onClick={() => onOpenFile?.({ path, line, label: refStr })}
                >
                  <FileIcon path={path} />
                  <span>{refStr}</span>
                </button>
              );
            })}
          </div>
        )}
        {attachments && attachments.length > 0 && (
          <div className="userMetaChips">
            {attachments.map((att) => (
              <span key={att.id} className="userAttachChip">
                {att.kind === "image" ? (
                  <Icon name="image" size="xs" />
                ) : (
                  <FileIcon path={att.name} />
                )}
                <span>{att.name}</span>
              </span>
            ))}
          </div>
        )}
        <div
          ref={bodyRef}
          className={`userBubbleBody ${isCollapsed ? "isClamped" : ""}`}
          style={
            isCollapsed
              ? {
                  maxHeight: `${metrics.clampedHeightPx}px`,
                  ["--fade-height" as string]: `${metrics.fadeHeightPx}px`,
                }
              : undefined
          }
        >
          {text}
        </div>
        {overflows && (
          <button
            type="button"
            className="showMoreBtn"
            aria-expanded={expanded}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
          >
            {expanded ? "收起" : "展开全文"}
          </button>
        )}
        <div className="userBubbleHoverAction">
          <TimedCopyIconButton
            label="复制用户消息"
            className="msgCopyBtn"
            onCopy={() => writeClipboardText(text, "text", onCopyRecord)}
          />
        </div>
      </div>
      <time
        className="userTimestamp"
        dateTime={new Date(timestampMs).toISOString()}
        title={formatAbsoluteTime(timestampMs)}
      >
        {formatRelativeTime(timestampMs)}
      </time>
    </div>
  );
}

export function AssistantTranscriptView({
  messages,
  waitingVariant,
  assistantName = "助理",
  callbacks,
  onRetry,
  nowMs = Date.now(),
}: {
  messages: readonly AssistantMessage[];
  waitingVariant: AssistantWaitingVariant;
  assistantName?: string;
  callbacks: RichContentCallbacks;
  onRetry?: (() => void) | undefined;
  nowMs?: number | undefined;
}) {
  const layout = computeAssistantBubbleLayout(messages, {
    hasActiveWaitingBubble: waitingVariant !== "none",
  });

  return (
    <div className="assistantTranscript" data-transcript-kind="assistant">
      {messages.map((msg, idx) => {
        const meta = layout[idx];
        const showSep = meta?.showSeparatorBefore ?? false;

        if (msg.role === "user") {
          return (
            <div key={msg.id} className="assistantRowGroup">
              {showSep && (
                <div className="timeSeparator">
                  <span>{formatDayDivider(msg.timestampMs, nowMs)}</span>
                </div>
              )}
              <UserMessageBubble
                text={msg.text}
                timestampMs={msg.timestampMs}
                attachments={msg.attachments}
                references={msg.references}
                compactCorners={{
                  prev: Boolean(meta?.isContinuedFromPrev),
                  next: Boolean(meta?.isContinuedToNext),
                }}
                extraTopMarginPx={meta?.extraTopMarginPx ?? 0}
                onCopyRecord={callbacks.onCopyRecord}
                onOpenFile={callbacks.onOpenFile}
              />
            </div>
          );
        }

        const isMediaOnly = Boolean(msg.mediaOnly);
        const cornerClasses = `${meta?.isContinuedFromPrev ? "contPrev" : ""} ${
          meta?.isContinuedToNext ? "contNext" : ""
        }`;

        return (
          <div key={msg.id} className="assistantRowGroup">
            {showSep && (
              <div className="timeSeparator">
                <span>{formatDayDivider(msg.timestampMs, nowMs)}</span>
              </div>
            )}
            <div
              className="assistantBubbleRow"
              style={
                meta?.extraTopMarginPx ? { marginTop: `${meta.extraTopMarginPx}px` } : undefined
              }
              data-assistant-bubble="true"
              data-cont-prev={meta?.isContinuedFromPrev ? "true" : "false"}
              data-cont-next={meta?.isContinuedToNext ? "true" : "false"}
              data-media-only={isMediaOnly ? "true" : "false"}
            >
              {isMediaOnly ? (
                <div className="assistantMediaOnly">
                  <RichImageView
                    src={msg.imageUrl ?? TIDE_COAST_IMAGE}
                    alt={msg.imageCaption || "媒体图片"}
                    caption={msg.imageCaption}
                    broken={msg.imageBroken}
                    mediaOnly
                    callbacks={callbacks}
                  />
                </div>
              ) : (
                <div className={`assistantBubble message assistant ${cornerClasses}`}>
                  <RichMarkdown text={msg.text} streaming={msg.streaming} callbacks={callbacks} />
                  {msg.stopped && (
                    <div className="turnStatusTag stopped" role="status">
                      <Icon name="circle-stop" size="xs" />
                      <span>已停止生成，以上已保留</span>
                    </div>
                  )}
                  {msg.errorKind && (
                    <div
                      className={`turnStatusTag ${msg.errorKind === "business" ? "business" : "technical"}`}
                      role="alert"
                    >
                      <Icon name="circle-alert" size="xs" />
                      <span>
                        {msg.errorKind === "business" ? "任务未通过" : "连接或服务异常"}：
                        {msg.errorMessage}
                      </span>
                      {onRetry && (
                        <Button size="sm" variant="secondary" onClick={onRetry}>
                          重试
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div className="assistantHoverMeta">
                {!isMediaOnly && msg.text.trim() && (
                  <TimedCopyIconButton
                    label={`复制${assistantName}消息`}
                    className="msgCopyBtn"
                    onCopy={() => writeClipboardText(msg.text, "text", callbacks.onCopyRecord)}
                  />
                )}
                <time
                  dateTime={new Date(msg.timestampMs).toISOString()}
                  title={formatAbsoluteTime(msg.timestampMs)}
                >
                  {formatTimeHm(msg.timestampMs)}
                </time>
              </div>
            </div>
          </div>
        );
      })}
      {waitingVariant !== "none" && (
        <div className="assistantBubbleRow waitingRow">
          <ThreeDotsIndicator variant={waitingVariant} assistantName={assistantName} />
        </div>
      )}
    </div>
  );
}

function ActivityStepRow({
  item,
  stepFoldKey,
  foldOverrides,
  onToggleFold,
  agentFontSize,
}: {
  item: ActivityTurnItem;
  stepFoldKey: string;
  foldOverrides: Record<string, boolean>;
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void;
  agentFontSize: number;
}) {
  const open = foldOverrides[stepFoldKey] ?? false;
  const isRunning = item.status === "running";
  const isError = item.status === "error";
  const isAborted = item.status === "aborted";
  const isPendingApproval = item.kind === "approval" && item.status === "pending";
  const hasDetail = Boolean(item.detail || item.path || item.approvalDetail);

  return (
    <div
      className={`stepRow ${isPendingApproval ? "dimmed" : ""} ${isError ? "error" : ""} ${
        isAborted ? "aborted" : ""
      }`}
      data-step-status={item.status}
      style={{ fontSize: `${agentFontSize}px` }}
    >
      <button
        type="button"
        className="stepRowTrigger"
        aria-expanded={hasDetail ? open : undefined}
        disabled={!hasDetail}
        onClick={() => hasDetail && onToggleFold(stepFoldKey, !open)}
      >
        {isError && <Icon name="circle-x" size="xs" />}
        {isAborted && <Icon name="circle-stop" size="xs" />}
        {isPendingApproval && <Icon name="shield-alert" size="xs" />}
        <span className={isRunning ? "shimmerText" : ""}>
          {isPendingApproval ? `待确认：${item.approvalTitle ?? item.label}` : item.label}
        </span>
        {item.path && <span className="stepPath">{item.path}</span>}
        {hasDetail && (
          <span className={`stepChevron ${open ? "open" : ""}`} aria-hidden="true">
            <Icon name="chevron-right" size="xs" />
          </span>
        )}
      </button>
      {open && hasDetail && (
        <div className="stepDetail koto-scroll-area" data-step-detail="true">
          {item.detail ?? item.approvalDetail ?? item.path}
        </div>
      )}
    </div>
  );
}

function ActivityGroupView({
  row,
  sessionId,
  turnId,
  foldKey,
  foldOverrides,
  onToggleFold,
  agentFontSize,
}: {
  row: Extract<GroupedRow, { type: "activityGroup" }>;
  sessionId: string;
  turnId: string;
  foldKey: string;
  foldOverrides: Record<string, boolean>;
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void;
  agentFontSize: number;
}) {
  const sourceIds = row.items.map((item) => item.id);
  const sourceOverrides = sourceIds.map((sid) => foldOverrides[`src:${sid}`]);
  const hasError = row.items.some((item) => item.status === "error");
  const isOpen = resolveFoldOpen({
    overrides: sourceOverrides,
    groupOverride: foldOverrides[foldKey],
    defaultOpen: hasError,
  });
  const isRunning = row.items.some((item) => item.status === "running");
  const summary = summarizeActivities(row.items);

  return (
    <div
      className="activityGroup"
      data-activity-group="true"
      data-open={isOpen ? "true" : "false"}
      style={{ fontSize: `${agentFontSize}px` }}
    >
      <button
        type="button"
        className="activityGroupHeader"
        aria-expanded={isOpen}
        onClick={() => onToggleFold(foldKey, !isOpen, sourceIds)}
      >
        {hasError && <Icon name="circle-alert" size="xs" />}
        <span className={isRunning ? "shimmerText" : ""}>{summary}</span>
        <span className={`stepChevron ${isOpen ? "open" : ""}`} aria-hidden="true">
          <Icon name="chevron-right" size="xs" />
        </span>
      </button>

      {row.activeTail && isRunning && !isOpen && (
        <div className="stepPeek koto-scroll-area" data-step-peek="true">
          {row.items.map((item) => (
            <div key={item.id} className="stepPeekLine">
              <span className={item.status === "running" ? "shimmerText" : ""}>{item.label}</span>
              {item.path && <span className="stepPath">{item.path}</span>}
            </div>
          ))}
        </div>
      )}

      {isOpen && (
        <div className="activityGroupBody">
          {row.items.map((item) => (
            <ActivityStepRow
              key={item.id}
              item={item}
              stepFoldKey={`${sessionId}::${turnId}::step:${item.id}`}
              foldOverrides={foldOverrides}
              onToggleFold={onToggleFold}
              agentFontSize={agentFontSize}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function renderGroupedRow(
  row: GroupedRow,
  sessionId: string,
  turnId: string,
  foldOverrides: Record<string, boolean>,
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void,
  agentFontSize: number,
  callbacks: RichContentCallbacks,
) {
  if (row.type === "markdown") {
    return (
      <div key={row.id} className="codingProseBlock message">
        <RichMarkdown text={row.item.text} streaming={row.item.streaming} callbacks={callbacks} />
      </div>
    );
  }
  if (row.type === "activity") {
    return (
      <ActivityStepRow
        key={row.id}
        item={row.item}
        stepFoldKey={`${sessionId}::${turnId}::step:${row.item.id}`}
        foldOverrides={foldOverrides}
        onToggleFold={onToggleFold}
        agentFontSize={agentFontSize}
      />
    );
  }
  const foldKey = `${sessionId}::${turnId}::${row.id}`;
  return (
    <ActivityGroupView
      key={row.id}
      row={row}
      sessionId={sessionId}
      turnId={turnId}
      foldKey={foldKey}
      foldOverrides={foldOverrides}
      onToggleFold={onToggleFold}
      agentFontSize={agentFontSize}
    />
  );
}

export function CodingTurnView({
  sessionId,
  turn,
  showPublicProseAlways,
  foldOverrides,
  onToggleFold,
  agentFontSize,
  callbacks,
  onOpenReview,
  onRetry,
  isLatestTurn,
}: {
  sessionId: string;
  turn: CodingTurn;
  showPublicProseAlways: boolean;
  foldOverrides: Record<string, boolean>;
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void;
  agentFontSize: number;
  callbacks: RichContentCallbacks;
  onOpenReview?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
  isLatestTurn: boolean;
}) {
  const [showAllChanges, setShowAllChanges] = useState(false);

  const rows = buildTurnRows(turn.items, {
    isGenerating: turn.isGenerating,
    showPublicProseAlways,
  });

  // Collect trailing contiguous assistant markdown for the turn copy button (Appendix B §五)
  const finalProseChunks: string[] = [];
  for (let i = turn.items.length - 1; i >= 0; i--) {
    const item = turn.items[i];
    if (!item) continue;
    if (item.kind === "markdown") {
      finalProseChunks.unshift(item.text);
    } else if (finalProseChunks.length > 0) {
      break;
    }
  }
  const finalCopyText = finalProseChunks.join("\n\n");
  const workDurationMs = computeWorkDurationMs(turn.items);
  const workDurationLabel = formatWorkDuration(workDurationMs);
  const fileChanges = !turn.isGenerating ? aggregateFileChanges(turn.items) : [];
  const visibleChanges = showAllChanges ? fileChanges : fileChanges.slice(0, 5);
  const turnEndMs = turn.completedAtMs ?? turn.userTimestampMs;

  return (
    <section
      className="codingTurn"
      data-coding-turn={turn.id}
      data-generating={turn.isGenerating ? "true" : "false"}
    >
      <UserMessageBubble
        text={turn.userText}
        timestampMs={turn.userTimestampMs}
        attachments={turn.userAttachments}
        references={turn.userReferences}
        onCopyRecord={callbacks.onCopyRecord}
        onOpenFile={callbacks.onOpenFile}
      />

      <div className="codingReplyLane">
        {rows.map((row) => {
          if (row.type === "workGroup") {
            const wgKey = `${sessionId}::${turn.id}::${row.id}`;
            const sourceOverrides = row.sourceIds.map((sid) => foldOverrides[`src:${sid}`]);
            const wgOpen = resolveFoldOpen({
              overrides: sourceOverrides,
              groupOverride: foldOverrides[wgKey],
              defaultOpen: Boolean(row.hasError),
            });
            const label = formatWorkDuration(row.durationMs);
            return (
              <div
                key={row.id}
                className="workGroup"
                data-work-group="true"
                data-has-error={row.hasError ? "true" : "false"}
                data-open={wgOpen ? "true" : "false"}
                style={{ fontSize: `${agentFontSize}px` }}
              >
                <button
                  type="button"
                  className="workGroupHeader"
                  aria-expanded={wgOpen}
                  onClick={() => onToggleFold(wgKey, !wgOpen, row.sourceIds)}
                >
                  {row.hasError && <Icon name="circle-alert" size="xs" />}
                  <span>
                    {row.hasError
                      ? `执行含失败步骤：${row.errorSummary ?? "查看详情"}`
                      : `已工作${label ? ` 用时 ${label}` : ""}`}
                  </span>
                  <span className={`stepChevron ${wgOpen ? "open" : ""}`} aria-hidden="true">
                    <Icon name="chevron-right" size="xs" />
                  </span>
                </button>
                {wgOpen && (
                  <div className="workGroupBody">
                    {row.children.map((child) =>
                      renderGroupedRow(
                        child,
                        sessionId,
                        turn.id,
                        foldOverrides,
                        onToggleFold,
                        agentFontSize,
                        callbacks,
                      ),
                    )}
                  </div>
                )}
              </div>
            );
          }
          return renderGroupedRow(
            row,
            sessionId,
            turn.id,
            foldOverrides,
            onToggleFold,
            agentFontSize,
            callbacks,
          );
        })}

        {turn.stoppedByUser && (
          <div className="turnStatusTag stopped" role="status">
            <Icon name="circle-stop" size="xs" />
            <span>已主动停止生成，保留已输出内容</span>
          </div>
        )}

        {turn.errorKind && (
          <div
            className={`turnStatusTag ${turn.errorKind === "business" ? "business" : "technical"}`}
            role="alert"
          >
            <Icon name="circle-alert" size="xs" />
            <span>
              {turn.errorKind === "business" ? "业务校验未通过" : "技术异常中断"}：
              {turn.errorMessage}
            </span>
            {onRetry && (
              <Button size="sm" variant="secondary" onClick={onRetry}>
                重试
              </Button>
            )}
          </div>
        )}

        {fileChanges.length > 0 && (
          <div
            className="changeSummaryCard"
            data-estimated-height={estimateChangeSummaryHeight(fileChanges.length)}
          >
            <div className="changeSummaryHeader">
              <span>已变更 {fileChanges.length} 个文件</span>
              {onOpenReview && (
                <button type="button" className="changeReviewLink" onClick={onOpenReview}>
                  变更审阅
                </button>
              )}
            </div>
            <ul className="changeFileList">
              {visibleChanges.map((fc) => (
                <li key={fc.path}>
                  <button
                    type="button"
                    className="changeFileRow"
                    onClick={() =>
                      callbacks.onOpenFile?.({ path: fc.path, line: 1, label: fc.path })
                    }
                  >
                    <FileIcon path={fc.path} />
                    <span className="changeFilePath">{fc.path}</span>
                    <span className="changeStats">
                      {fc.added > 0 && <span className="statAdd">+{fc.added}</span>}
                      {fc.removed > 0 && <span className="statDel">-{fc.removed}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {fileChanges.length > 5 && (
              <button
                type="button"
                className="changeMoreBtn"
                onClick={() => setShowAllChanges((v) => !v)}
              >
                {showAllChanges ? "收起文件列表" : `查看其余 ${fileChanges.length - 5} 个文件`}
              </button>
            )}
          </div>
        )}

        {!turn.isGenerating && finalCopyText.trim().length > 0 && (
          <div className={`turnFooter ${isLatestTurn ? "alwaysVisible" : ""}`}>
            <TimedCopyIconButton
              label="复制本轮回复"
              className="msgCopyBtn turnFooterCopy"
              onCopy={() => writeClipboardText(finalCopyText, "text", callbacks.onCopyRecord)}
            />
            <time
              className="turnFooterTime"
              dateTime={new Date(turnEndMs).toISOString()}
              title={`${formatAbsoluteTime(turnEndMs)}${
                workDurationLabel ? ` · 用时 ${workDurationLabel}` : ""
              }`}
            >
              {formatRelativeTime(turnEndMs)}
            </time>
          </div>
        )}
      </div>
    </section>
  );
}
