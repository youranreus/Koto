import { Button, FileIcon, Icon, skillDisplayName } from "@koto/design";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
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
  type InlineDiffLine,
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
  SyntaxHighlightedLine,
  TIDE_COAST_IMAGE,
  TimedCopyIconButton,
  writeClipboardText,
} from "./rich-content.tsx";
import { getLongMessageMetrics, parseInlineMentions } from "./rich-content-utils.ts";

export interface CodingTurn {
  id: string;
  userText: string;
  skillLabels?: ReadonlyMap<string, string>;
  steered?: boolean;
  userTimestampMs: number;
  userAttachments?: readonly { id: string; name: string; kind: "file" | "image" }[] | undefined;
  userReferences?: readonly string[] | undefined;
  items: TurnItem[];
  isGenerating: boolean;
  awaitingInput?: boolean;
  stoppedByUser?: boolean | undefined;
  errorKind?: "business" | "technical" | undefined;
  errorMessage?: string | undefined;
  completedAtMs?: number | undefined;
}

function formatAbsoluteTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${formatTimeHm(timestampMs)}`;
}

function TimestampWithTooltip({
  timestampMs,
  className,
  workDurationLabel,
}: {
  timestampMs: number;
  className: string;
  workDurationLabel?: string | undefined;
}) {
  return (
    <span className="timestampTooltipAnchor">
      <time className={className} dateTime={new Date(timestampMs).toISOString()}>
        {formatRelativeTime(timestampMs)}
      </time>
      <span className="timestampTooltipCard" role="tooltip" data-timestamp-tooltip="true">
        <span className="timestampTooltipDate">{formatAbsoluteTime(timestampMs)}</span>
        {workDurationLabel && (
          <span className="timestampTooltipWork">已工作 {workDurationLabel}</span>
        )}
      </span>
    </span>
  );
}

function inferLangFromPath(path?: string): string {
  if (!path) return "ts";
  if (path.endsWith(".html") || path.endsWith(".xml")) return "html";
  if (path.endsWith(".css")) return "css";
  if (
    path.endsWith(".ts") ||
    path.endsWith(".tsx") ||
    path.endsWith(".js") ||
    path.endsWith(".jsx")
  )
    return "ts";
  return "plain";
}

function InlineDiffView({
  lines,
  path,
}: {
  lines: readonly InlineDiffLine[];
  path?: string | undefined;
}) {
  const lang = inferLangFromPath(path);
  return (
    <div className="inlineDiffCard koto-scroll-area" data-inline-diff="true">
      <div className="inlineDiffLines">
        {lines.map((line) => {
          const marker = line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
          const hl = line.highlight;
          return (
            <div
              key={`${line.lineNumber}-${line.kind}-${line.text.slice(0, 16)}`}
              className={`inlineDiffRow ${line.kind}`}
            >
              <span className="inlineDiffNo" aria-hidden="true">
                {line.lineNumber}
              </span>
              <span className="inlineDiffMarker" aria-hidden="true">
                {marker}
              </span>
              <span className="inlineDiffCode">
                {hl && hl[1] > hl[0] ? (
                  <>
                    <SyntaxHighlightedLine text={line.text.slice(0, hl[0])} lang={lang} />
                    <mark className={`inlineDiffHighlight ${line.kind}`}>
                      <SyntaxHighlightedLine text={line.text.slice(hl[0], hl[1])} lang={lang} />
                    </mark>
                    <SyntaxHighlightedLine text={line.text.slice(hl[1])} lang={lang} />
                  </>
                ) : (
                  <SyntaxHighlightedLine text={line.text} lang={lang} />
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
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
  skillLabels,
  steered,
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
  skillLabels?: ReadonlyMap<string, string> | undefined;
  steered?: boolean | undefined;
  compactCorners?: { prev: boolean; next: boolean } | undefined;
  extraTopMarginPx?: number | undefined;
  onCopyRecord?: ((record: CopyRecord) => void) | undefined;
  onOpenFile?: ((payload: FileOpenPayload) => void) | undefined;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [clampedPx, setClampedPx] = useState(288);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    void text.length;
    const measure = () => {
      const style = getComputedStyle(el);
      const lh = Number.parseFloat(style.lineHeight) || 24;
      // Inline icons can make a single line taller than its computed line-height.
      el.dataset.singleLine = String(el.scrollHeight < lh * 1.75);
      const m = getLongMessageMetrics(lh);
      // Align clamped height to a whole integer multiple of line-height so no line is sliced mid-glyph
      const wholeLines = Math.max(4, Math.floor(m.clampedHeightPx / lh));
      setClampedPx(Math.round(wholeLines * lh));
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
  const segments = (() => {
    let offset = 0;
    return parseInlineMentions(text, references).map((seg) => {
      const len = seg.kind === "text" ? seg.text.length : seg.label.length;
      const key = `${offset}:${seg.kind}:${seg.kind === "text" ? seg.text.slice(0, 10) : seg.label}`;
      offset += len;
      return { seg, key };
    });
  })();

  return (
    <div
      className="userMessageWrap"
      style={extraTopMarginPx ? { marginTop: `${extraTopMarginPx}px` } : undefined}
      data-user-message="true"
    >
      <div
        className={`userBubble message ${cornerClasses} ${overflows ? "isLong" : ""}`}
        data-collapsed={isCollapsed ? "true" : "false"}
      >
        {attachments && attachments.length > 0 && (
          <div className="userAttachRow">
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
          style={isCollapsed ? { maxHeight: `${clampedPx}px` } : undefined}
        >
          {segments.map(({ seg, key }) => {
            if (seg.kind === "file") {
              return (
                <button
                  key={key}
                  type="button"
                  className="inlineMentionTag"
                  data-mention-kind="file"
                  onClick={() => onOpenFile?.({ path: seg.path, line: seg.line, label: seg.label })}
                >
                  <FileIcon path={seg.path} />
                  <span>{seg.label}</span>
                </button>
              );
            }
            if (seg.kind === "skill") {
              return (
                <span key={key} className="inlineMentionTag" data-mention-kind="skill">
                  <Icon name="zap" size="sm" />
                  <span>{skillLabels?.get(seg.name) ?? skillDisplayName(seg.label)}</span>
                </span>
              );
            }
            return <Fragment key={key}>{seg.text}</Fragment>;
          })}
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
            <span>{expanded ? "收起" : "展开"}</span>
            <Icon name={expanded ? "chevron-up" : "chevron-down"} size="xs" />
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
      <div className="userMeta">
        {steered && <span className="steerBadge">引导</span>}
        <TimestampWithTooltip timestampMs={timestampMs} className="userTimestamp" />
      </div>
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

function ThinkingStepView({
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
  const hasBody = Boolean(item.detail);
  const open = foldOverrides[stepFoldKey] ?? hasBody;
  const durationLabel =
    item.completedAtMs && item.completedAtMs - item.startMs >= 500
      ? formatWorkDuration(item.completedAtMs - item.startMs)
      : "片刻";

  return (
    <div
      className="thinkingRow"
      data-thinking-step="true"
      data-open={open ? "true" : "false"}
      style={{ fontSize: `${agentFontSize}px` }}
    >
      <button
        type="button"
        className="stepRowTrigger thinkingTrigger"
        aria-expanded={hasBody ? open : undefined}
        disabled={!hasBody}
        onClick={() => hasBody && onToggleFold(stepFoldKey, !open)}
      >
        {item.status === "running" ? (
          <span className="stepVerb shimmerText" role="status">
            思考中
          </span>
        ) : (
          <>
            <span className="stepVerb">思考了</span>
            <span className="stepMutedTarget">{durationLabel}</span>
          </>
        )}
        {hasBody && (
          <span className={`stepChevron ${open ? "open" : ""}`} aria-hidden="true">
            <Icon name="chevron-down" size="xs" />
          </span>
        )}
      </button>
      {open && hasBody && (
        <div className="thinkingBody" data-thinking-body="true">
          {item.detail}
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
  if (item.kind === "thinking") {
    return (
      <ThinkingStepView
        item={item}
        stepFoldKey={stepFoldKey}
        foldOverrides={foldOverrides}
        onToggleFold={onToggleFold}
        agentFontSize={agentFontSize}
      />
    );
  }

  const open = foldOverrides[stepFoldKey] ?? false;
  const isRunning = item.status === "running";
  const isError = item.status === "error";
  const isAborted = item.status === "aborted";
  const isPendingApproval = item.kind === "approval" && item.status === "pending";
  const hasDiff = Boolean(item.diffLines && item.diffLines.length > 0);
  const hasDetail = Boolean(hasDiff || item.detail || item.approvalDetail);

  // Concise Grok Build phrasing: "已读取 src/chart.ts", "已编辑 src/chart.ts +24 -8"
  const renderLabelContent = () => {
    if (isPendingApproval) {
      return <span>待确认：{item.approvalTitle ?? item.label}</span>;
    }
    if (item.kind === "read" && item.path) {
      return (
        <>
          <span className="stepVerb">{isRunning ? "正在读取" : "已读取"}</span>
          <span className="stepMutedTarget">{item.path}</span>
        </>
      );
    }
    if ((item.kind === "edit" || item.kind === "delete") && item.path) {
      const verb =
        item.kind === "delete"
          ? isRunning
            ? "正在删除"
            : "已删除"
          : isRunning
            ? "正在编辑"
            : "已编辑";
      return (
        <>
          <span className="stepVerb">{verb}</span>
          <span className="stepMutedTarget">{item.path}</span>
          {(item.added || item.removed) && (
            <span className="stepDiffCounts">
              {item.added ? <span className="statAdd">+{item.added}</span> : null}
              {item.removed ? <span className="statDel">-{item.removed}</span> : null}
            </span>
          )}
        </>
      );
    }
    return (
      <>
        <span className="stepVerb">{item.label}</span>
        {item.path && <span className="stepMutedTarget">{item.path}</span>}
      </>
    );
  };

  return (
    <div
      className={`stepRow ${isPendingApproval ? "dimmed" : ""} ${isError ? "error" : ""} ${
        isAborted ? "aborted" : ""
      }`}
      data-step-status={item.status}
      data-step-kind={item.kind}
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
        {isRunning && <span role="status" aria-label="执行中" className="toolProgress" />}
        <span className={`stepLabelInline ${isRunning ? "shimmerText" : ""}`}>
          {renderLabelContent()}
        </span>
        {hasDetail && (
          <span className={`stepChevron ${open ? "open" : ""}`} aria-hidden="true">
            <Icon name="chevron-down" size="xs" />
          </span>
        )}
      </button>
      {open &&
        hasDetail &&
        (hasDiff && item.diffLines ? (
          <InlineDiffView lines={item.diffLines} path={item.path} />
        ) : (
          <div className="stepDetail koto-scroll-area" data-step-detail="true">
            {item.detail ?? item.approvalDetail ?? item.path}
          </div>
        ))}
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
  // Single thinking item renders directly in Grok Build's flush-left thinking style
  if (row.channel === "thinking" && row.items.length === 1 && row.items[0]) {
    return (
      <ThinkingStepView
        item={row.items[0]}
        stepFoldKey={`${sessionId}::${turnId}::step:${row.items[0].id}`}
        foldOverrides={foldOverrides}
        onToggleFold={onToggleFold}
        agentFontSize={agentFontSize}
      />
    );
  }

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
        {isRunning && !isOpen && (
          <span role="status" aria-label="执行中" className="toolProgress" />
        )}
        <span className={isRunning ? "shimmerText" : ""}>
          {isRunning ? `正在执行 · ${summary}` : summary}
        </span>
        <span className={`stepChevron ${isOpen ? "open" : ""}`} aria-hidden="true">
          <Icon name="chevron-down" size="xs" />
        </span>
      </button>

      {row.activeTail && isRunning && !isOpen && (
        <div className="stepPeek koto-scroll-area" data-step-peek="true">
          {row.items
            .filter((item) => item.status === "running")
            .map((item) => (
              <div key={item.id} className="stepPeekLine">
                <span className={item.status === "running" ? "shimmerText" : ""}>
                  {item.label}
                  {item.path && ` ${item.path}`}
                </span>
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

  const tail = turn.items.at(-1);
  const showThinking =
    turn.isGenerating &&
    !turn.awaitingInput &&
    !turn.stoppedByUser &&
    !turn.errorKind &&
    !(tail?.kind === "markdown" && tail.streaming && tail.text) &&
    !turn.items.some(
      (item) =>
        item.kind !== "markdown" && (item.status === "pending" || item.status === "running"),
    );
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
        skillLabels={turn.skillLabels}
        steered={turn.steered}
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
                    <Icon name="chevron-down" size="xs" />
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

        {showThinking && (
          <div
            className="thinkingRow stepVerb shimmerText"
            role="status"
            style={{ fontSize: agentFontSize }}
          >
            思考中
          </div>
        )}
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
              <span>{fileChanges.length} 个文件已更改</span>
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
                <span>
                  {showAllChanges ? "收起文件列表" : `查看其余 ${fileChanges.length - 5} 个文件`}
                </span>
                <Icon name={showAllChanges ? "chevron-up" : "chevron-down"} size="xs" />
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
            <TimestampWithTooltip
              timestampMs={turnEndMs}
              className="turnFooterTime"
              workDurationLabel={workDurationLabel || undefined}
            />
          </div>
        )}
      </div>
    </section>
  );
}
