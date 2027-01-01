import {
  AlertDialog,
  Button,
  ContextMenu,
  FileIcon,
  Icon,
  type IconName,
  type KotoReferenceKind,
  kotoReferenceKind,
  MachineIcon,
  skillDisplayName,
  Tooltip,
} from "@koto/design";
import { expandSelections } from "@koto/protocol/message-quote";
import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChildCards } from "../desktop/children.tsx";
import { QuoteNavigation } from "../desktop/quote-navigation.tsx";
import {
  type AssistantMessage,
  type AssistantWaitingVariant,
  computeAssistantBubbleLayout,
  type FailedUserDelivery,
  formatAbsoluteTime,
  formatDayDivider,
  formatRelativeTime,
  formatTimeHm,
} from "./assistant-bubble.ts";
import { AttachmentFile, AttachmentImage, type BubbleAttachment } from "./attachment-image.tsx";
import { formatCompactTokens } from "./composer-logic.ts";
import {
  type ActivityTurnItem,
  aggregateFileChanges,
  buildTurnRows,
  computeActivityGroupSummary,
  computeTailStatus,
  computeWorkDurationMs,
  createTailStatusHysteresisState,
  estimateChangeSummaryHeight,
  type FileChangeEntry,
  formatThinkingDuration,
  formatWorkDuration,
  type GroupedRow,
  getTailStatusKey,
  getToolVerbAndTarget,
  type InlineDiffLine,
  type MarkdownTurnItem,
  parseThinkingHeader,
  parseUnifiedDiffLines,
  reconcileTailStatusHysteresis,
  resolveFoldOpen,
  type TailStatusHysteresisState,
  type TailStatusResult,
  type TurnItem,
} from "./conversation-engine.ts";
import {
  type CopyRecord,
  FileLinkContextMenu,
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
import { isSimpleLsCommand, ShellCommandLine } from "./shell-highlight.tsx";

export interface CodingTurn {
  id: string;
  userSeq?: number | undefined;
  assistantSeq?: number | undefined;
  userText: string;
  skillLabels?: ReadonlyMap<string, string>;
  steered?: boolean;
  userTimestampMs: number;
  userAttachments?: readonly BubbleAttachment[] | undefined;
  userReferences?: readonly string[] | undefined;
  items: TurnItem[];
  isGenerating: boolean;
  isStopping?: boolean | undefined;
  isReconnecting?: boolean | undefined;
  startingLabel?: string | undefined;
  awaitingInput?: boolean;
  unfoldOnComplete?: boolean | undefined;
  pendingApprovalTitle?: string | undefined;
  pendingQuestionTitle?: string | undefined;
  diffFileChanges?: readonly FileChangeEntry[] | undefined;
  stoppedByUser?: boolean | undefined;
  interruptedBySystem?: boolean | undefined;
  interruptionMessage?: string | undefined;
  errorKind?: "business" | "technical" | "unresumable" | undefined;
  errorMessage?: string | undefined;
  returnUnconfirmed?: (() => void) | undefined;
  checkReceipt?: (() => void) | undefined;
  failedDelivery?: FailedUserDelivery | undefined;
  completedAtMs?: number | undefined;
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

export function InlineDiffView({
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

function kotoRefIcon(kind: KotoReferenceKind | undefined): IconName {
  if (kind === "project") return "folder";
  if (kind === "session") return "messages";
  if (kind === "task") return "columns-2";
  return "link";
}

function MessageSourceChips({
  uris,
  onOpenSource,
  resolveSourceLabel,
}: {
  uris: readonly string[];
  onOpenSource?: ((uri: string) => void) | undefined;
  resolveSourceLabel?: ((uri: string) => string | undefined) | undefined;
}) {
  if (uris.length === 0) return null;
  return (
    <div className="m7MessageSources">
      {uris.map((uri) => {
        const refKind = kotoReferenceKind(uri);
        return (
          <button
            key={uri}
            type="button"
            className="inlineMentionTag"
            data-mention-kind={refKind ?? "koto"}
            onClick={() => onOpenSource?.(uri)}
          >
            {refKind === "machine" ? (
              <MachineIcon target={{ uri }} size="sm" />
            ) : (
              <Icon name={kotoRefIcon(refKind)} size="sm" />
            )}
            <span>{resolveSourceLabel?.(uri) ?? "来源不可用"}</span>
          </button>
        );
      })}
    </div>
  );
}

export function UserMessageBubble({
  quoteRow,
  skillLabels,
  steered,
  text,
  timestampMs,
  attachments,
  references,
  returnUnconfirmed,
  checkReceipt,
  failedDelivery,
  compactCorners,
  extraTopMarginPx = 0,
  animateEnter = false,
  onCopyRecord,
  renderMedia,
  onOpenFile,
  onOpenSource,
  onOpenLink,
  resolveSourceLabel,
  onQuote,
  onRetryFailed,
  onEditFailed,
  onDiscardFailed,
}: {
  text: string;
  timestampMs?: number;
  attachments?: readonly BubbleAttachment[] | undefined;
  quoteRow?: string;
  references?: readonly string[] | undefined;
  skillLabels?: ReadonlyMap<string, string> | undefined;
  steered?: boolean | undefined;
  returnUnconfirmed?: (() => void) | undefined;
  checkReceipt?: (() => void) | undefined;
  failedDelivery?: FailedUserDelivery | undefined;
  compactCorners?: { prev: boolean; next: boolean } | undefined;
  extraTopMarginPx?: number | undefined;
  animateEnter?: boolean | undefined;
  onCopyRecord?: ((record: CopyRecord) => void) | undefined;
  renderMedia?: RichContentCallbacks["renderMedia"];
  onOpenFile?: ((payload: FileOpenPayload) => void) | undefined;
  onOpenSource?: ((uri: string) => void) | undefined;
  resolveSourceLabel?: ((uri: string) => string | undefined) | undefined;
  onOpenLink?: RichContentCallbacks["onOpenLink"];
  onQuote?: (() => void) | undefined;
  onRetryFailed?: ((id: string) => void) | undefined;
  onEditFailed?: ((id: string) => void) | undefined;
  onDiscardFailed?: ((id: string) => void) | undefined;
}) {
  const navigation = useContext(QuoteNavigation);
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
  const kotoSources = references?.filter((uri) => uri.startsWith("koto://")) ?? [];
  const nonKotoReferences = references?.filter((uri) => !uri.startsWith("koto://"));
  const decorate = (parts: string[]) => {
    let offset = 0;
    const claimed = new Set<string>();
    const groups = [
      parseInlineMentions("", nonKotoReferences),
      ...parts.map((value) =>
        parseInlineMentions(value, undefined, skillLabels ?? new Map()).filter((seg) => {
          if (seg.kind !== "attachment") return true;
          if (claimed.has(seg.id)) return false;
          claimed.add(seg.id);
          return true;
        }),
      ),
    ].map((group) => group.map((seg) => ({ seg, key: String(offset++) })));
    const segments = groups.flat();
    // Older Finder image chips used absolute paths without receipt IDs.
    // Never claim workspace links, line references or plain file attachments.
    const remaining = new Map(attachments?.map((att) => [att.id, att]));
    const inline = new Map<string, BubbleAttachment>();
    for (const { seg, key } of segments) {
      if (seg.kind !== "attachment") continue;
      const att = remaining.get(seg.id);
      if (att) {
        inline.set(key, att);
        remaining.delete(att.id);
      }
    }
    const byName = new Map<string, BubbleAttachment[]>();
    for (const att of Array.from(remaining.values()).reverse()) {
      if (onOpenFile && att.kind !== "image") continue;
      const name = att.name.replace(/（已过期）$/, "");
      const group = byName.get(name);
      if (group) group.push(att);
      else byName.set(name, [att]);
    }
    for (const { seg, key } of segments) {
      if (!remaining.size) break;
      if (
        seg.kind !== "file" ||
        seg.line ||
        (onOpenFile && !seg.path.startsWith("/")) ||
        /[#:]/.test(seg.path) ||
        seg.path.endsWith("/")
      )
        continue;
      const name = seg.path.split("/").at(-1);
      if (!name || name !== seg.label.split("/").at(-1)) continue;
      const att = byName.get(name)?.pop();
      if (att) {
        inline.set(key, att);
        remaining.delete(att.id);
      }
    }
    const inlineKotoUris = new Set(
      segments
        .filter(
          (
            item,
          ): item is {
            seg: { kind: "koto"; refKind: KotoReferenceKind; uri: string; label: string };
            key: string;
          } => item.seg.kind === "koto",
        )
        .map((item) => item.seg.uri),
    );
    const separateKotoSources = kotoSources.filter((uri) => !inlineKotoUris.has(uri));
    const separateAttachments = Array.from(remaining.values());

    const gallery = [...segments.map(({ key }) => inline.get(key)), ...separateAttachments].filter(
      (file): file is BubbleAttachment => !!file?.image,
    );
    function openTag(att: BubbleAttachment, key: string) {
      return (
        <button
          type="button"
          key={key}
          className="inlineMentionTag"
          data-mention-kind="file"
          onClick={att.open}
        >
          <FileIcon path={att.name} />
          <span>{att.name}</span>
        </button>
      );
    }
    function render(group: typeof segments) {
      return group.map(({ seg, key }) => {
        const att = inline.get(key);
        if (att?.renderPreview) return att.renderPreview(att.name);
        if (att?.open) return openTag(att, key);
        if (att?.image) return <AttachmentImage gallery={gallery} key={key} attachment={att} />;
        if (att?.download && seg.kind === "attachment")
          return <AttachmentFile key={key} attachment={att} />;
        if (seg.kind === "file") {
          const isDir = seg.label.endsWith("/") || seg.path.endsWith("/");
          const displayLabel =
            isDir && seg.label.length > 1 ? seg.label.replace(/\/+$/, "") : seg.label;
          return (
            <button
              key={key}
              type="button"
              className="inlineMentionTag"
              data-mention-kind={isDir ? "directory" : "file"}
              onClick={() =>
                onOpenFile?.({
                  path: seg.path,
                  line: seg.line,
                  label: seg.label,
                  ...(seg.line && seg.label.startsWith(seg.path + ":") ? { href: seg.label } : {}),
                })
              }
            >
              {isDir ? <Icon name="folder" size="sm" /> : <FileIcon path={seg.path} />}
              <span>{displayLabel}</span>
            </button>
          );
        }
        if (seg.kind === "attachment") {
          const name = att?.name ?? seg.label;
          return (
            <span key={key} className="inlineMentionTag" data-mention-kind="file">
              <FileIcon path={name} />
              <span>{name}</span>
            </span>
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
        if (seg.kind === "koto") {
          return (
            <button
              key={key}
              type="button"
              className="inlineMentionTag"
              data-mention-kind={seg.refKind}
              onClick={() =>
                onOpenSource ? onOpenSource(seg.uri) : onOpenLink?.(seg.uri, seg.label)
              }
            >
              {seg.refKind === "machine" ? (
                <MachineIcon target={{ uri: seg.uri }} size="sm" />
              ) : (
                <Icon name={kotoRefIcon(seg.refKind)} size="sm" />
              )}
              <span>{seg.label || resolveSourceLabel?.(seg.uri) || "来源不可用"}</span>
            </button>
          );
        }
        if (seg.kind === "selection" && navigation) {
          return (
            <Tooltip.Root key={key} delayDuration={250}>
              <Tooltip.Trigger asChild>
                <button
                  type="button"
                  className="inlineMentionTag"
                  data-mention-kind="quote"
                  onClick={() => navigation.jump(seg.quote)}
                >
                  <Icon name="undo-2" size="xs" />
                  <span>{seg.label}</span>
                </button>
              </Tooltip.Trigger>
              <Tooltip.Content className="quotePreview">{seg.quote.text}</Tooltip.Content>
            </Tooltip.Root>
          );
        }
        if (seg.kind === "quote" || seg.kind === "selection") {
          return (
            <span key={key} className="inlineMentionTag" data-mention-kind="quote">
              <Icon name="undo-2" size="xs" />
              <span>{seg.label}</span>
            </span>
          );
        }
        return seg.text;
      });
    }
    return {
      before: render(groups[0] ?? []),
      parts: groups.slice(1).map(render),
      after: (
        <>
          {separateAttachments.map((att, idx) => (
            <Fragment key={att.id}>
              {idx > 0 || segments.length > 0 ? " " : null}
              {att.renderPreview ? (
                att.renderPreview(att.name)
              ) : att.download ? (
                <AttachmentFile attachment={att} />
              ) : att.open ? (
                openTag(att, att.id)
              ) : att.image ? (
                <AttachmentImage gallery={gallery} attachment={att} />
              ) : (
                <span className="inlineMentionTag" data-mention-kind="file">
                  <FileIcon path={att.name.replace(/（已过期）$/, "")} />
                  <span>{att.name}</span>
                </span>
              )}
            </Fragment>
          ))}
          <MessageSourceChips
            uris={separateKotoSources}
            onOpenSource={onOpenSource}
            resolveSourceLabel={resolveSourceLabel}
          />
        </>
      ),
    };
  };
  const content = (
    <div
      className={`userMessageWrap${animateEnter ? " messageEnter" : ""}`}
      style={extraTopMarginPx ? { marginTop: `${extraTopMarginPx}px` } : undefined}
      data-user-message="true"
    >
      <div
        className={`userBubble message ${cornerClasses} ${overflows ? "isLong" : ""}`}
        data-collapsed={isCollapsed ? "true" : "false"}
      >
        <div
          ref={bodyRef}
          data-quote-row={quoteRow}
          className={`userBubbleBody ${isCollapsed ? "isClamped" : ""}`}
          style={isCollapsed ? { maxHeight: `${clampedPx}px` } : undefined}
        >
          <RichMarkdown
            text={text}
            decorate={decorate}
            skillNames={skillLabels && text.includes("$") ? [...skillLabels.keys()] : undefined}
            attachmentNames={attachments
              ?.filter((a) => !onOpenFile || a.kind === "image")
              .map((a) => a.name.replace(/（已过期）$/, ""))}
            callbacks={{
              sessionKind: "coding",
              renderMedia,
              onOpenFile,
              onOpenLink: onOpenLink ?? onOpenSource,
              onCopyRecord,
            }}
          />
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
          {onQuote && (
            <button
              type="button"
              className="richIconBtn msgCopyBtn"
              aria-label="引用此消息"
              title="引用此消息"
              onClick={onQuote}
            >
              <Icon name="undo-2" size="sm" />
            </button>
          )}
          <TimedCopyIconButton
            label="复制用户消息"
            className="msgCopyBtn"
            onCopy={() => writeClipboardText(expandSelections(text), "text", onCopyRecord)}
          />
        </div>
      </div>
      {failedDelivery ? (
        <div className="userDeliveryFailed" role="alert" data-failed-delivery={failedDelivery.id}>
          <span className="userDeliveryFailedText">
            <Icon name="circle-alert" size="xs" />
            <span>{failedDelivery.errorMessage}</span>
          </span>
          <div className="userDeliveryFailedActions">
            {onRetryFailed && (
              <button
                type="button"
                className="userDeliveryFailedBtn"
                disabled={!failedDelivery.canRetry || failedDelivery.busy}
                onClick={() => onRetryFailed(failedDelivery.id)}
              >
                重试
              </button>
            )}
            {onEditFailed && failedDelivery.canEdit && (
              <button
                type="button"
                className="userDeliveryFailedBtn"
                disabled={failedDelivery.busy}
                onClick={() => onEditFailed(failedDelivery.id)}
              >
                退回编辑
              </button>
            )}
            {onDiscardFailed && failedDelivery.canDiscard && (
              <button
                type="button"
                className="userDeliveryFailedBtn"
                disabled={failedDelivery.busy}
                onClick={() => onDiscardFailed(failedDelivery.id)}
              >
                放弃
              </button>
            )}
          </div>
        </div>
      ) : steered || timestampMs !== undefined ? (
        <div className="userMeta">
          {steered && <span className="steerBadge">引导</span>}
          {timestampMs !== undefined && (
            <TimestampWithTooltip timestampMs={timestampMs} className="userTimestamp" />
          )}
        </div>
      ) : null}
    </div>
  );
  const [confirmReturn, setConfirmReturn] = useState(false);
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild disabled={!checkReceipt}>
          {content}
        </ContextMenu.Trigger>
        {checkReceipt && (
          <ContextMenu.Content>
            <ContextMenu.Item onSelect={checkReceipt}>核对发送结果</ContextMenu.Item>
            {returnUnconfirmed && (
              <ContextMenu.Item onSelect={() => setConfirmReturn(true)}>退回编辑</ContextMenu.Item>
            )}
          </ContextMenu.Content>
        )}
      </ContextMenu.Root>
      {returnUnconfirmed && (
        <AlertDialog.Root open={confirmReturn} onOpenChange={setConfirmReturn}>
          <AlertDialog.Content className="sheet wbDiscardDialog">
            <AlertDialog.Title>确认退回编辑？</AlertDialog.Title>
            <AlertDialog.Description className="wbDiscardBody">
              如果原消息已在后台执行，再次发送可能导致重复执行。
            </AlertDialog.Description>
            <div className="sheetActions">
              <AlertDialog.Cancel asChild>
                <Button variant="secondary">取消</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button onClick={returnUnconfirmed}>确认退回编辑</Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Root>
      )}
    </>
  );
}

import { type ApprovalHandler, CommandApproval } from "./compact-approval.tsx";
export function AssistantTranscriptView({
  renderDispatch,
  onApproval,
  messages,
  messageKey,
  waitingVariant,
  assistantName = "助理",
  callbacks,
  onRetry,
  onRetryFailed,
  onEditFailed,
  onOpenSource,
  resolveSourceLabel,
  nowMs = Date.now(),
}: {
  renderDispatch?: ((id: string) => import("react").ReactNode) | undefined;
  onApproval?: ApprovalHandler | undefined;
  messages: readonly AssistantMessage[];
  messageKey?: (id: string) => string;
  waitingVariant: AssistantWaitingVariant;
  assistantName?: string;
  callbacks: RichContentCallbacks;
  onRetry?: (() => void) | undefined;
  onRetryFailed?: ((id: string) => void) | undefined;
  onEditFailed?: ((id: string) => void) | undefined;
  onOpenSource?: ((uri: string) => void) | undefined;
  resolveSourceLabel?: ((uri: string) => string | undefined) | undefined;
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

        if (msg.proposalId)
          return (
            <div className="assistantRowGroup" key={msg.id} data-rail-item={msg.id}>
              {renderDispatch?.(msg.proposalId)}
            </div>
          );
        if (msg.approval)
          return (
            <div className="assistantRowGroup" key={msg.id} data-rail-item={msg.id}>
              <CommandApproval approval={msg.approval} onApproval={onApproval} />
            </div>
          );
        if (msg.role === "user") {
          return (
            <div
              key={messageKey?.(msg.id) ?? msg.id}
              className="assistantRowGroup"
              data-rail-item={msg.id}
            >
              {showSep && (
                <div className="timeSeparator">
                  <span>{formatDayDivider(msg.timestampMs, nowMs)}</span>
                </div>
              )}
              <UserMessageBubble
                text={msg.text}
                attachments={msg.attachments}
                references={msg.references}
                returnUnconfirmed={msg.returnUnconfirmed}
                checkReceipt={msg.checkReceipt}
                failedDelivery={msg.failedDelivery}
                compactCorners={{
                  prev: msg.contPrev ?? Boolean(meta?.isContinuedFromPrev),
                  next: msg.contNext ?? Boolean(meta?.isContinuedToNext),
                }}
                extraTopMarginPx={meta?.extraTopMarginPx ?? 0}
                onCopyRecord={callbacks.onCopyRecord}
                renderMedia={callbacks.renderMedia}
                onOpenFile={callbacks.onOpenFile}
                onOpenLink={callbacks.onOpenLink}
                onOpenSource={onOpenSource}
                resolveSourceLabel={resolveSourceLabel}
                onRetryFailed={onRetryFailed}
                onEditFailed={onEditFailed}
              />
              {msg.delivery && (
                <div className="approvalImpact" style={{ textAlign: "right" }}>
                  {msg.delivery}
                </div>
              )}
            </div>
          );
        }

        if (msg.systemNote) {
          return (
            <div key={msg.id} className="assistantRowGroup" data-rail-item={msg.id}>
              {showSep && (
                <div className="timeSeparator">
                  <span>{formatDayDivider(msg.timestampMs, nowMs)}</span>
                </div>
              )}
              <div className="m7SystemNote" role="status">
                <span>{msg.text}</span>
              </div>
            </div>
          );
        }

        const isMediaOnly = Boolean(msg.mediaOnly);
        const isContPrev = msg.contPrev ?? Boolean(meta?.isContinuedFromPrev);
        const isContNext = msg.contNext ?? Boolean(meta?.isContinuedToNext);
        const splitMedia = msg.text.includes("![") || msg.text.includes("|");
        const cornerClasses = `${isContPrev ? "contPrev" : ""} ${isContNext ? "contNext" : ""}`;

        return (
          <div key={msg.id} className="assistantRowGroup" data-rail-item={msg.id}>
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
              data-cont-prev={isContPrev ? "true" : "false"}
              data-cont-next={isContNext ? "true" : "false"}
              data-media-only={isMediaOnly ? "true" : "false"}
            >
              {msg.htmlSnapshot && callbacks.renderHTML ? (
                callbacks.renderHTML(msg.htmlSnapshot, callbacks.onOpenHtml)
              ) : isMediaOnly ? (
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
                <div
                  className={
                    splitMedia
                      ? `assistantReply richMarkdown message ${cornerClasses}`
                      : `assistantBubble richMarkdown message assistant ${cornerClasses}`
                  }
                >
                  {msg.text.trim() && (
                    <RichMarkdown
                      proseClassName={splitMedia ? "assistantBubble assistant" : undefined}
                      text={msg.text}
                      streaming={msg.streaming}
                      callbacks={callbacks}
                    />
                  )}
                  {msg.questionHistory && (
                    <details>
                      <summary>补充提问</summary>
                      <div style={{ whiteSpace: "pre-wrap" }}>{msg.questionHistory}</div>
                    </details>
                  )}
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div
                      className={
                        splitMedia ? "m7MessageAttachments assistantBubble" : "m7MessageAttachments"
                      }
                    >
                      {msg.attachments.map((att) => {
                        if (att.renderPreview)
                          return <Fragment key={att.id}>{att.renderPreview(att.name)}</Fragment>;
                        if (att.image) return <AttachmentImage key={att.id} attachment={att} />;
                        if (att.download) return <AttachmentFile key={att.id} attachment={att} />;
                        const label = (
                          <>
                            <FileIcon path={att.name} />
                            <span>{att.name}</span>
                          </>
                        );
                        return att.open ? (
                          <button
                            key={att.id}
                            type="button"
                            className="inlineMentionTag"
                            data-mention-kind="file"
                            onClick={att.open}
                          >
                            {label}
                          </button>
                        ) : (
                          <span key={att.id} className="inlineMentionTag" data-mention-kind="file">
                            {label}
                          </span>
                        );
                      })}
                    </div>
                  )}
                  {msg.references && msg.references.length > 0 && (
                    <MessageSourceChips
                      uris={msg.references}
                      onOpenSource={onOpenSource}
                      resolveSourceLabel={resolveSourceLabel}
                    />
                  )}
                  {msg.stopped && (
                    <div className="tailStatusRow" role="status">
                      已停止生成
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

function DotGridLoader() {
  return (
    <span className="dotGridLoader" aria-hidden="true">
      <span className="dotGridCell" />
      <span className="dotGridCell" />
      <span className="dotGridCell" />
      <span className="dotGridCell" />
      <span className="dotGridCell" />
      <span className="dotGridCell" />
      <span className="dotGridCell" />
      <span className="dotGridCell" />
      <span className="dotGridCell" />
    </span>
  );
}

function ThinkingStepView({
  callbacks,
  item,
  stepFoldKey,
  foldOverrides,
  onToggleFold,
  agentFontSize,
}: {
  item: ActivityTurnItem;
  stepFoldKey: string;
  callbacks: RichContentCallbacks;
  foldOverrides: Record<string, boolean>;
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void;
  agentFontSize: number;
}) {
  const isRunning = item.status === "running";
  const parsed = parseThinkingHeader(item.detail ?? "");
  const hasRawText = Boolean(item.detail && item.detail.trim().length > 0);
  const headerOnly = parsed.title.length > 0 && !parsed.hasBodyContent;
  const useHeader = headerOnly || (Boolean(item.parseHeaders) && parsed.title.length > 0);
  const expandable = isRunning ? hasRawText : !headerOnly && hasRawText;
  const bodyText = isRunning || !useHeader ? (item.detail ?? "") : parsed.body;

  // Grok Build CL: separate open states for streaming (default OPEN) vs completed (default CLOSED -> auto-collapse!)
  const streamingFoldKey = `${stepFoldKey}:streaming`;
  const open = isRunning
    ? expandable && (foldOverrides[streamingFoldKey] ?? true)
    : expandable && (foldOverrides[stepFoldKey] ?? false);

  const durationMs =
    item.completedAtMs !== undefined && item.completedAtMs > item.startMs
      ? item.completedAtMs - item.startMs
      : undefined;
  const durationLabel = formatThinkingDuration(durationMs, useHeader);

  return (
    <div
      className="thinkingRow"
      data-thinking-step="true"
      data-open={open ? "true" : "false"}
      data-status={item.status}
      style={{ fontSize: `${agentFontSize}px` }}
    >
      <button
        type="button"
        className="stepRowTrigger thinkingTrigger"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() =>
          expandable && onToggleFold(isRunning ? streamingFoldKey : stepFoldKey, !open)
        }
      >
        {isRunning ? (
          <span className="stepVerb shimmerText" role="status">
            思考中
          </span>
        ) : (
          <>
            <span className="stepVerb">{useHeader ? parsed.title : "思考了"}</span>
            {durationLabel && <span className="stepMutedTarget">{durationLabel}</span>}
          </>
        )}
        {expandable && (
          <span className={`stepChevron ${open ? "open" : ""}`} aria-hidden="true">
            <Icon name="chevron-right" size="xs" />
          </span>
        )}
      </button>
      {open && bodyText && (
        <div className="thinkingBody" data-thinking-body="true">
          <RichMarkdown text={bodyText} callbacks={callbacks} />
        </div>
      )}
    </div>
  );
}

function ShellDetailPanel({
  item,
  callbacks,
}: {
  item: ActivityTurnItem;
  callbacks: RichContentCallbacks;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const commandText = item.command || item.detail || item.label;
  const outputText = item.output || item.errorMessage || "";
  const isRunning = item.status === "running";

  useEffect(() => {
    void outputText;
    const el = scrollRef.current;
    if (!el || !isRunning || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [outputText, isRunning]);

  return (
    <div className="stepAccordionBody" data-step-detail="true">
      <div className="stepAccordionFloating">
        <TimedCopyIconButton
          label="复制命令"
          className="stepFloatingBtn"
          onCopy={() =>
            writeClipboardText(
              outputText ? `$ ${commandText}\n${outputText}` : commandText,
              "text",
              callbacks.onCopyRecord,
            )
          }
        />
      </div>
      <div
        ref={scrollRef}
        className="stepAccordionScroll koto-scroll-area"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
        }}
      >
        <ShellCommandLine command={commandText} />
        {outputText && <pre className="stepShellOutput">{outputText}</pre>}
      </div>
    </div>
  );
}

function McpDetailPanel({
  item,
  callbacks,
}: {
  item: ActivityTurnItem;
  callbacks: RichContentCallbacks;
}) {
  const hasArgs = Boolean(item.rawInputText);
  const hasOutput = Boolean(item.rawOutputText);
  const [showArgs, setShowArgs] = useState(true);

  const combinedText = (() => {
    if (!hasOutput) return item.rawInputText ?? item.detail ?? "";
    if (showArgs && hasArgs) return `${item.rawInputText}\n\n${item.rawOutputText}`;
    return item.rawOutputText ?? "";
  })();

  return (
    <div className="stepAccordionBody" data-step-detail="true">
      {(hasArgs || hasOutput) && (
        <div className="stepAccordionFloating">
          {hasArgs && hasOutput && (
            <button
              type="button"
              className="stepFloatingTextBtn"
              onClick={() => setShowArgs((v) => !v)}
            >
              {showArgs ? "仅结果" : "含参数"}
            </button>
          )}
          {combinedText && (
            <TimedCopyIconButton
              label="复制输出"
              className="stepFloatingBtn"
              onCopy={() => writeClipboardText(combinedText, "text", callbacks.onCopyRecord)}
            />
          )}
        </div>
      )}
      <div className="stepAccordionScroll koto-scroll-area">
        {item.errorMessage && <div className="stepErrorNote">{item.errorMessage}</div>}
        {combinedText && <pre className="stepShellOutput">{combinedText}</pre>}
      </div>
    </div>
  );
}

function EditDetailPanel({
  item,
  callbacks,
}: {
  item: ActivityTurnItem;
  callbacks: RichContentCallbacks;
}) {
  if (item.fileChanges && item.fileChanges.length > 1) {
    return (
      <div className="stepMultiEdit" data-step-detail="true">
        {item.fileChanges.map((fc) => {
          const parsed = fc.diff ? parseUnifiedDiffLines(fc.diff) : undefined;
          return (
            <div key={fc.path} className="stepMultiEditItem">
              <button
                type="button"
                className="stepMultiEditFile"
                onClick={() => callbacks.onOpenFile?.({ path: fc.path, line: 1, label: fc.path })}
              >
                <FileIcon path={fc.path} />
                <span className="stepMultiEditPath">{fc.path}</span>
                {(fc.added > 0 || fc.removed > 0) && (
                  <span className="stepDiffCounts">
                    {fc.added > 0 && <span className="statAdd">+{fc.added}</span>}
                    {fc.removed > 0 && <span className="statDel">-{fc.removed}</span>}
                  </span>
                )}
              </button>
              {parsed && parsed.lines.length > 0 && (
                <InlineDiffView lines={parsed.lines} path={fc.path} />
              )}
            </div>
          );
        })}
      </div>
    );
  }
  const diffLines =
    item.diffLines && item.diffLines.length > 0
      ? item.diffLines
      : item.diffText
        ? parseUnifiedDiffLines(item.diffText).lines
        : undefined;
  if (diffLines && diffLines.length > 0) {
    return <InlineDiffView lines={diffLines} path={item.path} />;
  }
  return (
    <div className="stepDetail koto-scroll-area" data-step-detail="true">
      {item.errorMessage ?? item.detail ?? item.path}
    </div>
  );
}

function ContextCompactionRow({
  item,
  agentFontSize,
}: {
  item: ActivityTurnItem;
  agentFontSize: number;
}) {
  const isRunning = item.status === "running";
  const isError = item.status === "error";
  const isAborted = item.status === "aborted";
  const label = isRunning
    ? "正在压缩上下文"
    : isError
      ? "上下文压缩失败"
      : isAborted
        ? "上下文压缩已中断"
        : item.label || "已压缩上下文";
  const tokenDelta =
    !isRunning &&
    !isError &&
    !isAborted &&
    item.beforeTokens !== undefined &&
    item.afterTokens !== undefined
      ? `${formatCompactTokens(item.beforeTokens)} → ${formatCompactTokens(item.afterTokens)}`
      : undefined;

  return (
    <div
      className={`compactionRow ${isError ? "error" : ""} ${isAborted ? "aborted" : ""}`}
      role={isError ? "alert" : "status"}
      data-compaction-status={item.status}
      style={{ fontSize: `${agentFontSize}px` }}
    >
      <span className="compactionIcon" aria-hidden="true">
        <Icon name={isError ? "circle-alert" : "minimize"} size="sm" />
      </span>
      <span className={`compactionText ${isRunning ? "shimmerText" : ""}`}>
        <span className="compactionLabel">{label}</span>
        {tokenDelta && (
          <span className="compactionTokens">
            {" · "}
            {tokenDelta}
          </span>
        )}
        {isError && item.errorMessage && (
          <span className="compactionError">
            {" · "}
            {item.errorMessage}
          </span>
        )}
      </span>
    </div>
  );
}

function ActivityStepRow({
  item,
  stepFoldKey,
  foldOverrides,
  onToggleFold,
  onNestedExpand,
  agentFontSize,
  callbacks,
}: {
  item: ActivityTurnItem;
  stepFoldKey: string;
  foldOverrides: Record<string, boolean>;
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void;
  onNestedExpand?: ((stepFoldKey: string) => void) | undefined;
  agentFontSize: number;
  callbacks: RichContentCallbacks;
}) {
  if (item.kind === "thinking") {
    return (
      <ThinkingStepView
        callbacks={callbacks}
        item={item}
        stepFoldKey={stepFoldKey}
        foldOverrides={foldOverrides}
        onToggleFold={onToggleFold}
        agentFontSize={agentFontSize}
      />
    );
  }
  if (item.kind === "compaction") {
    return <ContextCompactionRow item={item} agentFontSize={agentFontSize} />;
  }

  const isRunning = item.status === "running";
  const isError = item.status === "error";
  const isAborted = item.status === "aborted";
  const isSkipped = item.status === "skipped";
  const isPendingApproval = item.kind === "approval" && item.status === "pending";
  const isTask = item.kind === "task" || item.kind === "agent";

  const isInlineOnly =
    (item.kind === "ls" && isSimpleLsCommand(item.command)) ||
    (item.kind === "command" && isSkipped);
  const hasDiff = Boolean(
    (item.diffLines && item.diffLines.length > 0) ||
      item.diffText ||
      (item.fileChanges && item.fileChanges.length > 0),
  );
  const hasShell = item.kind === "command" && Boolean(item.command || item.output || item.detail);
  const hasMcp =
    item.kind === "mcp" &&
    Boolean(item.rawInputText || item.rawOutputText || item.errorMessage || item.detail);
  const hasDetail =
    !isInlineOnly &&
    Boolean(
      hasDiff ||
        hasShell ||
        hasMcp ||
        item.output ||
        item.errorMessage ||
        item.detail ||
        item.approvalDetail,
    );

  // Preserve failed step detail when errored so failure diagnostics stay immediately visible (user can still collapse)
  const open = foldOverrides[stepFoldKey] ?? isError;
  const { verb, target, secondary } = getToolVerbAndTarget(item);

  const handleToggle = () => {
    if (!hasDetail) return;
    if (onNestedExpand) {
      onNestedExpand(stepFoldKey);
      return;
    }
    onToggleFold(stepFoldKey, !open);
  };

  return (
    <div
      className={`stepRow ${isPendingApproval || isSkipped ? "dimmed" : ""} ${
        isError ? "error" : ""
      } ${isAborted ? "aborted" : ""}`}
      data-step-status={item.status}
      data-step-kind={item.kind}
      style={{ fontSize: `${agentFontSize}px` }}
    >
      <button
        type="button"
        className="stepRowTrigger"
        aria-expanded={hasDetail ? open : undefined}
        disabled={!hasDetail}
        onClick={handleToggle}
      >
        <span className={`stepLabelInline ${isRunning ? "shimmerText" : ""}`}>
          <span className="stepVerb">{verb}</span>
          {target && (
            <span className="stepMutedTarget" title={item.path || target}>
              {target}
            </span>
          )}
          {secondary && <span className="stepSecondaryTag">{secondary}</span>}
          {isRunning && item.progressMessage && (
            <span className="stepProgressNote">{item.progressMessage}</span>
          )}
          {!isRunning &&
            (item.kind === "edit" || item.kind === "delete") &&
            ((item.added ?? 0) > 0 || (item.removed ?? 0) > 0) && (
              <span className="stepDiffCounts">
                {item.added ? <span className="statAdd">+{item.added}</span> : null}
                {item.removed ? <span className="statDel">-{item.removed}</span> : null}
              </span>
            )}
        </span>
        {isTask && isRunning && <DotGridLoader />}
        {hasDetail && (
          <span className={`stepChevron ${open ? "open" : ""}`} aria-hidden="true">
            <Icon name="chevron-right" size="xs" />
          </span>
        )}
      </button>

      {open &&
        hasDetail &&
        (hasShell ? (
          <ShellDetailPanel item={item} callbacks={callbacks} />
        ) : item.kind === "edit" || item.kind === "delete" ? (
          <EditDetailPanel item={item} callbacks={callbacks} />
        ) : hasMcp ? (
          <McpDetailPanel item={item} callbacks={callbacks} />
        ) : (
          <div className="stepDetail koto-scroll-area" data-step-detail="true">
            {item.errorMessage && <div className="stepErrorNote">{item.errorMessage}</div>}
            {item.output ?? item.detail ?? item.approvalDetail ?? item.path}
          </div>
        ))}
    </div>
  );
}

const STEP_PEEK_MAX_HEIGHT = 144;

function resolveActivityGroupVisibility(params: {
  row: Extract<GroupedRow, { type: "activityGroup" }>;
  foldKey: string;
  foldOverrides: Record<string, boolean>;
  collapseToolCalls?: boolean | undefined;
}) {
  const { row, foldKey, foldOverrides, collapseToolCalls } = params;
  const isSingleThinking =
    row.channel === "thinking" && row.items.length === 1 && Boolean(row.items[0]);
  const sourceIds = row.items.map((item) => item.id);
  const sourceOverrides = sourceIds.map((sid) => foldOverrides[`src:${sid}`]);
  const hasError = row.items.some((item) => item.status === "error");
  const isRunning = row.items.some(
    (item) => item.status === "running" || item.status === "pending",
  );
  const isActiveTail = Boolean(row.activeTail);
  const isOpen = resolveFoldOpen({
    overrides: sourceOverrides,
    groupOverride: foldOverrides[foldKey],
    defaultOpen: hasError,
  });
  const manuallyCollapsed = foldOverrides[foldKey] === false;

  // Grok Build zL: keep 144px auto-scrolling live preview open while tools are running OR while
  // this group remains the active tail of an in-progress turn, avoiding collapse/expand flapping
  // during brief inter-tool pauses.
  const showLoadingPreview =
    !(collapseToolCalls && row.channel !== "thinking") &&
    !isSingleThinking &&
    (isRunning || isActiveTail) &&
    !isOpen &&
    !manuallyCollapsed;

  return {
    isSingleThinking,
    sourceIds,
    isRunning,
    isActiveTail,
    isOpen,
    showLoadingPreview,
  };
}

function useSmoothedTailStatus(
  raw: TailStatusResult | null,
  resetKey: string,
): TailStatusResult | null {
  const rawKey = getTailStatusKey(raw);
  const [state, setState] = useState<{
    resetKey: string;
    rawKey: string;
    hysteresis: TailStatusHysteresisState;
    nextWakeMs: number | null;
  }>(() => ({
    resetKey,
    rawKey,
    hysteresis: createTailStatusHysteresisState(raw, Date.now()),
    nextWakeMs: null,
  }));

  const rawRef = useRef(raw);

  if (state.resetKey !== resetKey) {
    setState({
      resetKey,
      rawKey,
      hysteresis: createTailStatusHysteresisState(raw, Date.now()),
      nextWakeMs: null,
    });
  } else if (state.rawKey !== rawKey) {
    const res = reconcileTailStatusHysteresis(state.hysteresis, raw, Date.now());
    setState({
      resetKey,
      rawKey,
      hysteresis: res.state,
      nextWakeMs: res.nextWakeMs,
    });
  }

  useEffect(() => {
    rawRef.current = raw;
  }, [raw]);

  useEffect(() => {
    if (state.nextWakeMs === null) return;
    const wakeAt = state.nextWakeMs;
    const delay = Math.max(0, wakeAt - Date.now());
    const timer = window.setTimeout(() => {
      setState((curr) => {
        if (curr.nextWakeMs !== wakeAt) return curr;
        const now = Math.max(Date.now(), wakeAt);
        const res = reconcileTailStatusHysteresis(curr.hysteresis, rawRef.current, now);
        return {
          ...curr,
          hysteresis: res.state,
          nextWakeMs: res.nextWakeMs,
        };
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [state.nextWakeMs]);

  return state.hysteresis.displayed;
}

function ActivityGroupView({
  row,
  sessionId,
  turnId,
  foldKey,
  foldOverrides,
  onToggleFold,
  agentFontSize,
  callbacks,
  trailingPlanningLabel,
}: {
  row: Extract<GroupedRow, { type: "activityGroup" }>;
  sessionId: string;
  turnId: string;
  foldKey: string;
  foldOverrides: Record<string, boolean>;
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void;
  agentFontSize: number;
  callbacks: RichContentCallbacks;
  trailingPlanningLabel?: string | undefined;
}) {
  const peekRef = useRef<HTMLElement>(null);
  const [peekOverflow, setPeekOverflow] = useState(false);

  const summary = computeActivityGroupSummary(row.items);
  const { isSingleThinking, sourceIds, isRunning, isActiveTail, isOpen, showLoadingPreview } =
    resolveActivityGroupVisibility({
      row,
      foldKey,
      foldOverrides,
      collapseToolCalls: callbacks.collapseToolCalls,
    });
  // ADR 0027 (2026-12-31): once at least one tool item in the group has settled, keep the header
  // as a static cumulative ledger instead of flashing back to shimmering "正在探索" on each new tool.
  const showRunningHeader = isRunning && (!summary.hasSettledTools || summary.isPureThinking);
  const scrollTrigger = row.items.reduce(
    (acc, it) => acc + 1 + (it.output?.length ?? 0) + (it.detail?.length ?? 0),
    trailingPlanningLabel ? 1 : 0,
  );

  useEffect(() => {
    void scrollTrigger;
    const el = peekRef.current;
    if (!el || !showLoadingPreview) {
      setPeekOverflow(false);
      return;
    }
    const sync = () => {
      setPeekOverflow(el.scrollHeight > STEP_PEEK_MAX_HEIGHT);
      el.scrollTop = el.scrollHeight;
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showLoadingPreview, scrollTrigger]);

  // Single thinking item renders directly in Grok Build's flush-left thinking style
  if (isSingleThinking && row.items[0]) {
    return (
      <ThinkingStepView
        callbacks={callbacks}
        item={row.items[0]}
        stepFoldKey={`${sessionId}::${turnId}::step:${row.items[0].id}`}
        foldOverrides={foldOverrides}
        onToggleFold={onToggleFold}
        agentFontSize={agentFontSize}
      />
    );
  }

  const handleNestedExpand = (nestedStepKey: string) => {
    onToggleFold(foldKey, true, sourceIds);
    onToggleFold(nestedStepKey, true);
  };

  return (
    <div
      className="activityGroup"
      data-activity-group="true"
      data-open={isOpen ? "true" : "false"}
      data-loading={showRunningHeader ? "true" : "false"}
      data-active-tail={isActiveTail ? "true" : "false"}
      style={{ fontSize: `${agentFontSize}px` }}
    >
      <button
        type="button"
        className="activityGroupHeader"
        aria-expanded={summary.expandable || isRunning || isActiveTail ? isOpen : undefined}
        disabled={!summary.expandable && !isRunning && !isActiveTail}
        onClick={() => onToggleFold(foldKey, !isOpen, sourceIds)}
      >
        <span className={`stepLabelInline ${showRunningHeader ? "shimmerText" : ""}`}>
          <span className="stepVerb">
            {showRunningHeader ? summary.loadingAction : summary.completedAction}
          </span>
          {!showRunningHeader && summary.completedDetails && (
            <span className="stepMutedTarget">{summary.completedDetails}</span>
          )}
          {!showRunningHeader && summary.completedFileChangeStats && (
            <span className="stepDiffCounts">
              {summary.completedFileChangeStats.additions > 0 && (
                <span className="statAdd">+{summary.completedFileChangeStats.additions}</span>
              )}
              {summary.completedFileChangeStats.deletions > 0 && (
                <span className="statDel">-{summary.completedFileChangeStats.deletions}</span>
              )}
            </span>
          )}
        </span>
        {(summary.expandable || isRunning || isActiveTail) && (
          <span className={`stepChevron ${isOpen ? "open" : ""}`} aria-hidden="true">
            <Icon name="chevron-right" size="xs" />
          </span>
        )}
      </button>

      {showLoadingPreview && (
        <section
          ref={peekRef}
          aria-label="执行中步骤实时预览"
          className={`stepPeek koto-scroll-area ${peekOverflow ? "hasOverflow" : ""}`}
          data-step-peek="true"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("button")) return;
            onToggleFold(foldKey, true, sourceIds);
          }}
          onKeyDown={(e) => {
            if ((e.target as HTMLElement).closest("button")) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onToggleFold(foldKey, true, sourceIds);
            }
          }}
        >
          {row.items.map((item) => (
            <ActivityStepRow
              key={item.id}
              item={item}
              stepFoldKey={`${sessionId}::${turnId}::step:${item.id}`}
              foldOverrides={foldOverrides}
              onToggleFold={onToggleFold}
              onNestedExpand={handleNestedExpand}
              agentFontSize={agentFontSize}
              callbacks={callbacks}
            />
          ))}
          {trailingPlanningLabel && (
            <div className="tailStatusRow shimmerText" role="status" data-tail-status="in-group">
              {trailingPlanningLabel}
            </div>
          )}
        </section>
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
              callbacks={callbacks}
            />
          ))}
          {trailingPlanningLabel && (
            <div className="tailStatusRow shimmerText" role="status" data-tail-status="in-group">
              {trailingPlanningLabel}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function nextPrefix(text: string, from: number, stride: number) {
  // Advance by whole graphemes. Large bursts drain in at most twelve frames.
  const target = from + stride;
  if (target >= text.length) return text;
  const part = graphemes.segment(text.slice(from)).containing(target - from - 1);
  return part ? text.slice(0, from + part.index + part.segment.length) : text;
}

function StreamingMarkdown({
  item,
  callbacks,
  entering,
}: {
  item: MarkdownTurnItem;
  callbacks: RichContentCallbacks;
  entering: boolean;
}) {
  const { text, streaming } = item;
  const [prefix, setPrefix] = useState(text);
  const entered = useRef(false);
  const reduced =
    typeof document !== "undefined" &&
    (document.documentElement.dataset.reducedMotion === "reduce" ||
      (document.documentElement.dataset.reducedMotion !== "no-preference" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches));
  // A hidden iOS row may already have been measured at full height. Only the
  // first visible placement of this specific reply can start at its beginning.
  const first = entering && !entered.current;
  const shown =
    !streaming || reduced || !text.startsWith(prefix)
      ? text
      : first
        ? nextPrefix(text, 0, Math.max(1, Math.ceil(text.length / 12)))
        : prefix;
  const target = useRef({ text, stride: 1 });
  useLayoutEffect(() => {
    if (entering) entered.current = true;
    if (first || text !== target.current.text) {
      target.current = { text, stride: Math.max(1, Math.ceil((text.length - shown.length) / 12)) };
    }
    if (shown !== prefix) setPrefix(shown);
  }, [text, shown, prefix, first, entering]);
  const pending = shown.length < text.length;
  useEffect(() => {
    if (!pending) return;
    // A stream of fresh snapshots must not keep restarting the display clock.
    const timer = setInterval(() => {
      const { text, stride } = target.current;
      setPrefix((before) => nextPrefix(text, before.length, stride));
    }, 38);
    return () => clearInterval(timer);
  }, [pending]);
  return (
    <RichMarkdown images={item.images} text={shown} streaming={streaming} callbacks={callbacks} />
  );
}

export function renderGroupedRow(
  row: GroupedRow,
  sessionId: string,
  turnId: string,
  foldOverrides: Record<string, boolean>,
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void,
  agentFontSize: number,
  callbacks: RichContentCallbacks,
  planningInGroup?: { groupKey: string; label: string } | undefined,
  entering = false,
) {
  if (row.type === "markdown") {
    if (!row.item.text.trim()) return null;
    return (
      <div
        key={row.id}
        data-quote-row={row.item.id}
        className="codingProseBlock richMarkdown message"
      >
        {row.item.htmlSnapshot && callbacks.renderHTML ? (
          callbacks.renderHTML(row.item.htmlSnapshot, callbacks.onOpenHtml)
        ) : (
          <StreamingMarkdown item={row.item} callbacks={callbacks} entering={entering} />
        )}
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
        callbacks={callbacks}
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
      callbacks={callbacks}
      trailingPlanningLabel={
        planningInGroup?.groupKey === row.id ? planningInGroup.label : undefined
      }
    />
  );
}

export function CodingTurnView({
  sessionId,
  turn,
  foldOverrides,
  onToggleFold,
  agentFontSize,
  callbacks,
  onOpenReview,
  onRetry,
  onEditTurn,
  onRetryFailed,
  onEditFailed,
  onDiscardFailed,
  onQuoteMessage,
  animateEnter = false,
  firstReply = false,
}: {
  sessionId: string;
  turn: CodingTurn;
  foldOverrides: Record<string, boolean>;
  onToggleFold: (key: string, next: boolean, sourceIds?: readonly string[]) => void;
  agentFontSize: number;
  callbacks: RichContentCallbacks;
  onOpenReview?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
  onEditTurn?: (() => void) | undefined;
  onRetryFailed?: ((id: string) => void) | undefined;
  onEditFailed?: ((id: string) => void) | undefined;
  onDiscardFailed?: ((id: string) => void) | undefined;
  onQuoteMessage?: ((seq: number) => void) | undefined;
  animateEnter?: boolean | undefined;
  firstReply?: boolean | undefined;
}) {
  const [initialItems] = useState(() => new Set(turn.items.map((item) => item.id)));
  const [showAllChanges, setShowAllChanges] = useState(false);

  const rows = buildTurnRows(turn.items, {
    isGenerating: turn.isGenerating,
  });

  // Compute which top-level ActivityGroups are currently visible (manually expanded OR live stepPeek)
  // so running/thinking steps already shown inside stepPeek are not duplicated in the tail status row.
  const expandedGroupKeys = new Set<string>();
  for (const row of rows) {
    if (row.type === "activityGroup") {
      const foldKey = `${sessionId}::${turn.id}::${row.id}`;
      const { isOpen, showLoadingPreview } = resolveActivityGroupVisibility({
        row,
        foldKey,
        foldOverrides,
        collapseToolCalls: callbacks.collapseToolCalls,
      });
      if (isOpen || showLoadingPreview) expandedGroupKeys.add(row.id);
    }
  }

  const rawTailStatus = computeTailStatus({
    isGenerating:
      turn.isGenerating && !turn.stoppedByUser && !turn.errorKind && !turn.failedDelivery,
    isStopping: turn.isStopping,
    isReconnecting: turn.isReconnecting,
    startingLabel: turn.startingLabel,
    rows,
    pendingApprovalTitle: turn.pendingApprovalTitle,
    pendingQuestionTitle: turn.pendingQuestionTitle,
    hasVisibleBlockingCard: Boolean(turn.pendingApprovalTitle || turn.pendingQuestionTitle),
    expandedGroupKeys,
  });

  const tailStatus = useSmoothedTailStatus(rawTailStatus, `${sessionId}::${turn.id}`);

  const planningInGroup =
    tailStatus?.placement === "in-group" && tailStatus.targetGroupKey
      ? { groupKey: tailStatus.targetGroupKey, label: tailStatus.label }
      : undefined;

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
  const aggregatedChanges = !turn.isGenerating ? aggregateFileChanges(turn.items) : [];
  const fileChanges =
    aggregatedChanges.length > 0
      ? aggregatedChanges
      : !turn.isGenerating && turn.diffFileChanges
        ? [...turn.diffFileChanges]
        : [];
  const visibleChanges = showAllChanges ? fileChanges : fileChanges.slice(0, 5);
  const turnEndMs = turn.completedAtMs ?? turn.userTimestampMs;

  const userSeq = turn.userSeq;
  const assistantSeq = turn.assistantSeq;

  return (
    <section
      className="codingTurn"
      data-coding-turn={turn.id}
      data-rail-item={turn.id}
      data-generating={turn.isGenerating ? "true" : "false"}
    >
      {turn.userText || turn.userAttachments?.length || turn.userReferences?.length ? (
        <UserMessageBubble
          quoteRow={turn.id}
          skillLabels={turn.skillLabels}
          steered={turn.steered}
          text={turn.userText}
          timestampMs={turn.userTimestampMs}
          attachments={turn.userAttachments}
          references={turn.userReferences}
          returnUnconfirmed={turn.returnUnconfirmed}
          checkReceipt={turn.checkReceipt}
          failedDelivery={turn.failedDelivery}
          animateEnter={animateEnter}
          onCopyRecord={callbacks.onCopyRecord}
          renderMedia={callbacks.renderMedia}
          onOpenFile={callbacks.onOpenFile}
          onOpenLink={callbacks.onOpenLink}
          onRetryFailed={onRetryFailed}
          onEditFailed={onEditFailed}
          onDiscardFailed={onDiscardFailed}
          onQuote={
            onQuoteMessage && userSeq !== undefined ? () => onQuoteMessage(userSeq) : undefined
          }
        />
      ) : null}

      <div className="codingReplyLane">
        <ChildCards turn={turn.id} />
        {rows.map((row) => {
          return (
            <Fragment key={row.id}>
              {renderGroupedRow(
                row,
                sessionId,
                turn.id,
                foldOverrides,
                onToggleFold,
                agentFontSize,
                callbacks,
                planningInGroup,
                row.type === "markdown" && (firstReply || !initialItems.has(row.item.id)),
              )}
              <ChildCards
                turn={turn.id}
                items={row.type === "activityGroup" ? row.items : [row.item]}
              />
            </Fragment>
          );
        })}

        {tailStatus && tailStatus.placement === "tail" && (
          <button
            type="button"
            className={`tailStatusRow ${tailStatus.activatesGroupKey ? "tailStatusInteractive" : ""}`}
            data-tail-status={tailStatus.priority}
            disabled={!tailStatus.activatesGroupKey}
            style={{ fontSize: `${agentFontSize}px` }}
            onClick={() => {
              const targetId = tailStatus.activatesGroupKey;
              if (!targetId) return;
              const matched = rows.find((r) => r.type === "activityGroup" && r.id === targetId);
              const sids =
                matched?.type === "activityGroup" ? matched.items.map((it) => it.id) : undefined;
              onToggleFold(`${sessionId}::${turn.id}::${targetId}`, true, sids);
            }}
          >
            <span role="status" className="tailStatusText shimmerText" title={tailStatus.label}>
              {tailStatus.label}
            </span>
          </button>
        )}

        {turn.stoppedByUser && (
          <div
            className="tailStatusRow"
            role="status"
            data-turn-status="stopped"
            style={{ fontSize: `${agentFontSize}px` }}
          >
            已停止生成
          </div>
        )}

        {turn.interruptedBySystem && (
          <div className="turnStatusTag business" role="status" data-turn-status="interrupted">
            <Icon name="circle-alert" size="xs" />
            <span>{turn.interruptionMessage ?? "后台服务重启，执行已中断，已保留已输出内容"}</span>
          </div>
        )}

        {turn.errorKind && (
          <div
            className={`turnStatusTag ${turn.errorKind === "business" ? "business" : "technical"}`}
            role="alert"
            data-turn-status={turn.errorKind}
          >
            <Icon name="circle-alert" size="xs" />
            <span>
              {turn.errorKind === "business"
                ? `业务校验未通过：${turn.errorMessage}`
                : turn.errorKind === "unresumable"
                  ? turn.errorMessage
                  : `技术异常中断：${turn.errorMessage}`}
            </span>
            {onRetry && (
              <Button size="sm" variant="secondary" onClick={onRetry}>
                重试
              </Button>
            )}
            {onEditTurn && (
              <Button size="sm" variant="secondary" onClick={onEditTurn}>
                退回编辑
              </Button>
            )}
          </div>
        )}

        {fileChanges.length > 0 && (
          <div
            className={`changeSummaryCard${animateEnter || turn.unfoldOnComplete ? " messageEnter" : ""}`}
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
                <li key={fc.path} className="changeFileItem">
                  <FileLinkContextMenu
                    payload={{ path: fc.path, line: 1, label: fc.path }}
                    callbacks={callbacks}
                  >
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
                  </FileLinkContextMenu>
                  {callbacks.onQuoteReference && (
                    <button
                      type="button"
                      className="richIconBtn changeFileQuoteBtn"
                      aria-label={`引用文件 ${fc.path}`}
                      title="引用文件到输入框"
                      onClick={() => {
                        const base = fc.path.split("/").pop() ?? fc.path;
                        callbacks.onQuoteReference?.(
                          `[${base.replaceAll("]", "\\]")}](${fc.path.replaceAll(" ", "%20")})`,
                        );
                      }}
                    >
                      <Icon name="undo-2" size="xs" />
                    </button>
                  )}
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
          <ContextMenu.Root>
            <ContextMenu.Trigger asChild>
              <div className="turnFooter">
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
            </ContextMenu.Trigger>
            {onQuoteMessage && assistantSeq !== undefined && (
              <ContextMenu.Content>
                <ContextMenu.Item onSelect={() => onQuoteMessage(assistantSeq)}>
                  <Icon name="undo-2" size="sm" />
                  <span>引用此回复</span>
                </ContextMenu.Item>
              </ContextMenu.Content>
            )}
          </ContextMenu.Root>
        )}
      </div>
    </section>
  );
}
