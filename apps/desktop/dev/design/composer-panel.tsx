import { Button, DropdownMenu, FileIcon, Icon, Popover } from "@koto/design";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import claudeIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-claude.png";
import codexIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-codex.png";
import {
  COMPOSER_DEFAULT_SINGLE_LINE_PX,
  type ContextUsageCategory,
  classifyComposerKey,
  computeContextUsage,
  evaluateComposerCompact,
  type SendShortcutMode,
} from "./composer-logic.ts";
import type { ActivityTurnItem } from "./conversation-engine.ts";
import type { Tool } from "./scenes.ts";

export interface ComposerAttachment {
  id: string;
  name: string;
  kind: "file" | "image";
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: ComposerAttachment[];
  references: string[];
}

export interface SessionUsageTelemetry {
  reportedTotal?: number | undefined;
  capacity?: number | undefined;
  categories: ContextUsageCategory[];
  cumulativeTokens?: number | undefined;
}

export const MODEL_OPTIONS = ["GPT-5.3 Codex", "Claude Sonnet 4.6", "Claude Opus 4.6"] as const;
export const EFFORT_OPTIONS = ["默认", "低", "中", "高"] as const;

export interface ComposerPanelProps {
  sessionId: string;
  sessionKind: "assistant" | "coding";
  assistantName: string;
  tool?: Tool | undefined;
  device: string;
  branch?: string | undefined;
  draft: string;
  selectionStart: number;
  selectionEnd: number;
  attachments: ComposerAttachment[];
  references: string[];
  expanded: boolean;
  model: string;
  effort: string;
  usage: SessionUsageTelemetry;
  isRunning: boolean;
  canSteer: boolean;
  disabled: boolean;
  sendShortcut: SendShortcutMode;
  queue: QueuedMessage[];
  pendingApproval: ActivityTurnItem | null;
  queuedApprovalsBehind: number;
  draftRef: RefObject<HTMLTextAreaElement | null>;
  onChangeDraft: (text: string, selectionStart: number, selectionEnd: number) => void;
  onChangeSelection: (selectionStart: number, selectionEnd: number) => void;
  onChangeExpanded: (expanded: boolean) => void;
  onAddAttachment: (att: ComposerAttachment) => void;
  onRemoveAttachment: (id: string) => void;
  onAddReference: (refStr: string) => void;
  onRemoveReference: (refStr: string) => void;
  onChangeModel: (model: string) => void;
  onChangeEffort: (effort: string) => void;
  onSend: () => void;
  onQueue: () => void;
  onSteer: (text?: string) => void;
  onStop: () => void;
  onEditQueued: (id: string, text: string) => void;
  onDeleteQueued: (id: string) => void;
  onMoveQueued: (id: string, direction: "up" | "down") => void;
  onSteerQueued: (id: string) => void;
  onRespondApproval: (decision: "once" | "session" | "reject") => void;
}

export function ComposerPanel(props: ComposerPanelProps) {
  const {
    sessionId,
    sessionKind,
    assistantName,
    tool,
    device,
    branch,
    draft,
    selectionStart,
    selectionEnd,
    attachments,
    references,
    expanded,
    model,
    effort,
    usage,
    isRunning,
    canSteer,
    disabled,
    sendShortcut,
    queue,
    pendingApproval,
    queuedApprovalsBehind,
    draftRef,
    onChangeDraft,
    onChangeSelection,
    onChangeExpanded,
    onAddAttachment,
    onRemoveAttachment,
    onAddReference,
    onRemoveReference,
    onChangeModel,
    onChangeEffort,
    onSend,
    onQueue,
    onSteer,
    onStop,
    onEditQueued,
    onDeleteQueued,
    onMoveQueued,
    onSteerQueued,
    onRespondApproval,
  } = props;

  const boxRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLSpanElement>(null);
  const composingRef = useRef(false);
  const restoringSelectionRef = useRef(false);
  const [boxWidth, setBoxWidth] = useState(0);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState("");
  const attachSerial = useRef(0);

  // Measure component width via ResizeObserver (Appendix A UOr: 0 < w < 500)
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const sync = () => setBoxWidth(Math.round(el.getBoundingClientRect().width));
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Measure single-line height & overflow, then compute compact vs expanded
  const [measured, setMeasured] = useState({
    contentHeight: COMPOSER_DEFAULT_SINGLE_LINE_PX,
    singleLineHeight: COMPOSER_DEFAULT_SINGLE_LINE_PX,
    scrollWidth: 0,
    clientWidth: 0,
  });

  useLayoutEffect(() => {
    const ta = draftRef.current;
    if (!ta) return;
    // Re-measure whenever draft text, container width, or expansion mode changes
    void [draft.length, boxWidth, expanded];
    const style = getComputedStyle(ta);
    const lh = Math.round(Number.parseFloat(style.lineHeight)) || COMPOSER_DEFAULT_SINGLE_LINE_PX;

    // Measure natural content height excluding textarea padding (Appendix A: measure bare prose height)
    const padTop = Number.parseFloat(style.paddingTop) || 0;
    const padBottom = Number.parseFloat(style.paddingBottom) || 0;
    const prevHeight = ta.style.height;
    ta.style.height = "auto";
    const contentHeight = Math.max(0, Math.round(ta.scrollHeight - padTop - padBottom));
    ta.style.height = prevHeight;

    const mirrorWidth = mirrorRef.current
      ? Math.ceil(mirrorRef.current.getBoundingClientRect().width)
      : 0;
    const clientWidth = Math.round(ta.clientWidth);

    setMeasured({
      contentHeight,
      singleLineHeight: lh,
      scrollWidth: mirrorWidth,
      clientWidth,
    });
  }, [draft, boxWidth, expanded, draftRef]);

  const isCompact = evaluateComposerCompact({
    componentWidthPx: boxWidth,
    text: draft,
    attachmentCount: attachments.length,
    hasCodeBlock: draft.includes("```"),
    wasExpanded: expanded,
    contentHeightPx: measured.contentHeight,
    singleLineHeightPx: measured.singleLineHeight,
    scrollWidthPx: measured.scrollWidth,
    clientWidthPx: measured.clientWidth,
  });

  // Sync sticky expanded state back to workspace when transitioning compact -> expanded or empty -> compact
  useEffect(() => {
    const shouldBeExpanded = !isCompact;
    if (shouldBeExpanded !== expanded) {
      // Only persist sticky expansion for content/attachments, not purely temporary narrow window width
      const isNarrowOnly =
        boxWidth > 0 &&
        boxWidth < 500 &&
        attachments.length === 0 &&
        !draft.includes("\n") &&
        draft.trim().length === 0;
      if (!isNarrowOnly) {
        onChangeExpanded(shouldBeExpanded);
      }
    }
  }, [isCompact, expanded, boxWidth, attachments.length, draft, onChangeExpanded]);

  // Restore saved cursor selection range on initial mount (reload) and when switching sessions
  const lastRestoredSessionRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const ta = draftRef.current;
    if (!ta) return;
    if (lastRestoredSessionRef.current === sessionId) return;
    lastRestoredSessionRef.current = sessionId;
    const max = draft.length;
    const start = Math.max(0, Math.min(max, selectionStart));
    const end = Math.max(start, Math.min(max, selectionEnd));
    restoringSelectionRef.current = true;
    try {
      ta.setSelectionRange(start, end);
    } catch {
      // Ignore if not selectable
    }
    requestAnimationFrame(() => {
      restoringSelectionRef.current = false;
    });
  }, [sessionId, draft.length, selectionStart, selectionEnd, draftRef]);

  // Listen to native select / keyup / mouseup so programmatic & keyboard selections always persist
  useEffect(() => {
    const ta = draftRef.current;
    if (!ta) return;
    const sync = () => {
      if (restoringSelectionRef.current) return;
      onChangeSelection(ta.selectionStart, ta.selectionEnd);
    };
    ta.addEventListener("select", sync);
    ta.addEventListener("keyup", sync);
    ta.addEventListener("mouseup", sync);
    return () => {
      ta.removeEventListener("select", sync);
      ta.removeEventListener("keyup", sync);
      ta.removeEventListener("mouseup", sync);
    };
  }, [draftRef, onChangeSelection]);

  const hasContent = draft.trim().length > 0 || attachments.length > 0;
  const usageSummary = computeContextUsage({
    reportedTotal: usage.reportedTotal,
    capacity: usage.capacity,
    categories: usage.categories,
  });

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const intent = classifyComposerKey({
      key: e.key,
      isComposing: composingRef.current || e.nativeEvent.isComposing,
      keyCode: e.keyCode,
      shiftKey: e.shiftKey,
      modKey: e.metaKey || e.ctrlKey,
      altKey: e.altKey,
      sendShortcut,
      isRunning,
      canSteer,
      hasContent,
    });

    if (intent === "ime" || intent === "newline" || intent === "ignore") return;
    if (disabled) return;

    e.preventDefault();
    if (intent === "submit") onSend();
    else if (intent === "queue") onQueue();
    else if (intent === "steer") onSteer();
  };

  const plusMenu = (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="ghost"
          shape="circle"
          size="sm"
          className="composerIconBtn"
          aria-label="添加附件或引用"
          title="添加附件或引用"
        >
          <Icon name="plus" size="base" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" side="top">
        <DropdownMenu.Item
          onSelect={() => {
            const idx = ++attachSerial.current;
            onAddAttachment({
              id: `file-${idx}`,
              name: idx % 2 === 1 ? "src/tide-scale.ts" : "docs/coast-notes.md",
              kind: "file",
            });
          }}
        >
          <Icon name="paperclip" size="sm" />
          添加文件
        </DropdownMenu.Item>
        <DropdownMenu.Item
          onSelect={() => {
            const idx = ++attachSerial.current;
            onAddAttachment({
              id: `img-${idx}`,
              name: `潮位截图-${idx}.png`,
              kind: "image",
            });
          }}
        >
          <Icon name="image" size="sm" />
          添加图片
        </DropdownMenu.Item>
        {sessionKind === "coding" && (
          <DropdownMenu.Item onSelect={() => onAddReference("src/chart.ts:18-24")}>
            <Icon name="text-quote" size="sm" />
            引用代码行（src/chart.ts:18-24）
          </DropdownMenu.Item>
        )}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );

  const modelControls = (
    <div className="composerModelGroup">
      {sessionKind === "coding" && tool && (
        <span className="composerToolBadge" title={`编码智能体：${tool}`}>
          <img src={tool === "Codex" ? codexIcon : claudeIcon} alt={tool} width="15" height="15" />
        </span>
      )}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="composerSelectBtn" aria-label="选择模型">
            <span>{model}</span>
            <Icon name="chevron-down" size="xs" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" side="top">
          {MODEL_OPTIONS.map((opt) => (
            <DropdownMenu.Item key={opt} onSelect={() => onChangeModel(opt)}>
              {opt === model && <Icon name="check" size="xs" />}
              <span>{opt}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>

      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="composerSelectBtn" aria-label="思考深度">
            <span>{effort}</span>
            <Icon name="chevron-down" size="xs" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" side="top">
          {EFFORT_OPTIONS.map((opt) => (
            <DropdownMenu.Item key={opt} onSelect={() => onChangeEffort(opt)}>
              {opt === effort && <Icon name="check" size="xs" />}
              <span>{opt}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
  );

  const primaryActions = (
    <div className="composerActionBtns">
      {isRunning && hasContent && canSteer && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() => onSteer()}
        >
          立即补充
        </Button>
      )}
      {isRunning && hasContent && (
        <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={onQueue}>
          加入队列
        </Button>
      )}
      {isRunning ? (
        <Button
          type="button"
          variant="primary"
          shape="circle"
          className="composerStopBtn"
          aria-label="停止生成"
          title="停止生成"
          onClick={onStop}
        >
          <Icon name="stop" size="sm" />
        </Button>
      ) : (
        <Button
          type="button"
          variant="primary"
          shape="circle"
          aria-label="发送"
          title={sendShortcut === "enter" ? "发送（Enter）" : "发送（⌘/Ctrl+Enter）"}
          disabled={!hasContent || disabled}
          onClick={onSend}
        >
          <Icon name="arrow-up" size="sm" />
        </Button>
      )}
    </div>
  );

  const ringRadius = 6;
  const ringCirc = 2 * Math.PI * ringRadius;
  const ringDash = ringCirc * (1 - usageSummary.percent / 100);

  return (
    <div className="composerRegion">
      {/* Pending approval card surfaced near composer — NEVER folded */}
      {pendingApproval && (
        <section className="approvalCard" aria-label="待确认请求" data-pending-approval="current">
          <div className="approvalCardHead">
            <span className="approvalBadge">
              <Icon name="shield-alert" size="sm" />
              <strong>{pendingApproval.approvalTitle ?? pendingApproval.label}</strong>
            </span>
            {queuedApprovalsBehind > 0 && (
              <small className="approvalQueueCount">还有 {queuedApprovalsBehind} 项待确认</small>
            )}
          </div>
          {pendingApproval.approvalDetail && (
            <p className="approvalDetail">{pendingApproval.approvalDetail}</p>
          )}
          <div className="approvalActions">
            <Button size="sm" variant="primary" onClick={() => onRespondApproval("once")}>
              仅允许这次
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onRespondApproval("session")}>
              本会话允许
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onRespondApproval("reject")}>
              拒绝
            </Button>
          </div>
        </section>
      )}

      {/* Queued follow-up messages tray */}
      {queue.length > 0 && (
        <section className="queueTray" aria-label="排队消息" data-queue-tray="true">
          <div className="queueTrayHead">
            <span>排队消息（{queue.length}）</span>
            <small>当前轮结束后按顺序发送</small>
          </div>
          <ul className="queueList">
            {queue.map((item, idx) => (
              <li key={item.id} className="queueItem" data-queue-item={item.id}>
                {editingQueueId === item.id ? (
                  <div className="queueEditRow">
                    <input
                      type="text"
                      aria-label="编辑排队消息"
                      value={editingQueueText}
                      onChange={(e) => setEditingQueueText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          if (editingQueueText.trim()) {
                            onEditQueued(item.id, editingQueueText.trim());
                            setEditingQueueId(null);
                          }
                        } else if (e.key === "Escape") {
                          setEditingQueueId(null);
                        }
                      }}
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        if (editingQueueText.trim()) {
                          onEditQueued(item.id, editingQueueText.trim());
                          setEditingQueueId(null);
                        }
                      }}
                    >
                      保存
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditingQueueId(null)}>
                      取消
                    </Button>
                  </div>
                ) : (
                  <>
                    <span className="queueText">
                      <span className="queueIndex">{idx + 1}.</span>
                      <span>{item.text}</span>
                    </span>
                    <div className="queueItemActions">
                      {canSteer && isRunning && (
                        <button
                          type="button"
                          className="queueMiniBtn"
                          onClick={() => onSteerQueued(item.id)}
                        >
                          立即补充
                        </button>
                      )}
                      <button
                        type="button"
                        className="queueMiniBtn"
                        aria-label={`上移第 ${idx + 1} 条排队消息`}
                        disabled={idx === 0}
                        onClick={() => onMoveQueued(item.id, "up")}
                      >
                        <Icon name="chevron-up" size="xs" />
                      </button>
                      <button
                        type="button"
                        className="queueMiniBtn"
                        aria-label={`下移第 ${idx + 1} 条排队消息`}
                        disabled={idx === queue.length - 1}
                        onClick={() => onMoveQueued(item.id, "down")}
                      >
                        <Icon name="chevron-down" size="xs" />
                      </button>
                      <button
                        type="button"
                        className="queueMiniBtn"
                        aria-label={`编辑第 ${idx + 1} 条排队消息`}
                        onClick={() => {
                          setEditingQueueId(item.id);
                          setEditingQueueText(item.text);
                        }}
                      >
                        <Icon name="pencil" size="xs" />
                      </button>
                      <button
                        type="button"
                        className="queueMiniBtn"
                        aria-label={`删除第 ${idx + 1} 条排队消息`}
                        onClick={() => onDeleteQueued(item.id)}
                      >
                        <Icon name="trash" size="xs" />
                      </button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Main Composer Capsule / Expanded Card */}
      <div
        ref={boxRef}
        className={`composer ${isCompact ? "isCompact" : "isExpanded"}`}
        data-composer-box="true"
        data-compact={isCompact ? "true" : "false"}
        data-width-px={boxWidth}
      >
        {/* Reference & Attachment Chips */}
        {(references.length > 0 || attachments.length > 0) && (
          <div className="composerChips" data-composer-chips="true">
            {references.map((refStr) => {
              const path = refStr.replace(/:\d+(?:-\d+)?$/, "");
              return (
                <button
                  type="button"
                  key={`ref:${refStr}`}
                  className="composerChip refChip"
                  aria-label={`移除引用 ${refStr}`}
                  onClick={() => onRemoveReference(refStr)}
                >
                  <FileIcon path={path} />
                  <span>{refStr}</span>
                  <Icon name="x" size="xs" />
                </button>
              );
            })}
            {attachments.map((att) => (
              <button
                type="button"
                key={att.id}
                className="composerChip attachChip"
                aria-label={`移除附件 ${att.name}`}
                onClick={() => onRemoveAttachment(att.id)}
              >
                {att.kind === "image" ? (
                  <Icon name="image" size="xs" />
                ) : (
                  <FileIcon path={att.name} />
                )}
                <span>{att.name}</span>
                <Icon name="x" size="xs" />
              </button>
            ))}
          </div>
        )}

        {/* Hidden mirror span to measure horizontal text width accurately */}
        <span ref={mirrorRef} className="composerMeasureMirror" aria-hidden="true">
          {draft || " "}
        </span>

        {/* Single persistent textarea node across compact & expanded layouts (preserves IME, focus & selection) */}
        <div className={isCompact ? "composerCompactRow" : "composerExpandedStack"}>
          <textarea
            ref={draftRef}
            rows={isCompact ? 1 : 2}
            className={isCompact ? "composerInput" : "composerInput expanded"}
            aria-label="消息"
            placeholder={sessionKind === "coding" ? "描述要修改的内容" : `给${assistantName}发消息`}
            value={draft}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              const el = e.currentTarget;
              onChangeDraft(el.value, el.selectionStart, el.selectionEnd);
            }}
            onChange={(e) => {
              const el = e.currentTarget;
              onChangeDraft(el.value, el.selectionStart, el.selectionEnd);
            }}
            onSelect={(e) => {
              if (restoringSelectionRef.current) return;
              const el = e.currentTarget;
              onChangeSelection(el.selectionStart, el.selectionEnd);
            }}
            onKeyDown={handleKeyDown}
          />
          <div className={isCompact ? "composerInlineTools" : "composerToolbar"}>
            <div className="composerToolbarLeft">{plusMenu}</div>
            <div className="composerToolbarRight">
              {modelControls}
              {primaryActions}
            </div>
          </div>
        </div>
      </div>

      {/* Footer status bar below composer: device, branch, read-only usage */}
      <div className="composerFooter" data-composer-footer="true">
        <div className="composerEnvMeta">
          <span className="envTag">
            <Icon name="laptop" size="xs" />
            <span>{device}</span>
          </span>
          {sessionKind === "coding" && branch && (
            <span className="envTag">
              <Icon name="git-branch" size="xs" />
              <span>{branch}</span>
            </span>
          )}
        </div>

        <div className="composerUsageArea">
          {usageSummary.showRing ? (
            <Popover.Root>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className="usageRingTrigger"
                  aria-label={`上下文用量 ${usageSummary.percent}%`}
                  data-usage-ring="true"
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="8" cy="8" r={ringRadius} className="usageRingTrack" />
                    <circle
                      cx="8"
                      cy="8"
                      r={ringRadius}
                      className="usageRingFill"
                      strokeDasharray={ringCirc}
                      strokeDashoffset={ringDash}
                    />
                  </svg>
                  <span>{usageSummary.percent}%</span>
                </button>
              </Popover.Trigger>
              <Popover.Content align="end" side="top">
                <div className="usagePopover">
                  <strong>上下文占用（只读）</strong>
                  <p className="usageSummaryLine">
                    {usageSummary.totalTokens.toLocaleString()} /{" "}
                    {usageSummary.capacityTokens.toLocaleString()}（{usageSummary.percent}%）
                  </p>
                  <ul className="usageBreakdown">
                    {usageSummary.categories.map((cat) => (
                      <li key={cat.id}>
                        <span>{cat.label}</span>
                        <span>{cat.tokens.toLocaleString()}</span>
                      </li>
                    ))}
                  </ul>
                  {usage.cumulativeTokens !== undefined && (
                    <div className="usageCumulative">
                      <span>本次会话累计用量</span>
                      <span>{usage.cumulativeTokens.toLocaleString()}</span>
                    </div>
                  )}
                </div>
              </Popover.Content>
            </Popover.Root>
          ) : (
            usage.cumulativeTokens !== undefined && (
              <span className="usageTextOnly" data-usage-ring="false">
                累计用量 {usage.cumulativeTokens.toLocaleString()}
              </span>
            )
          )}
        </div>
      </div>
    </div>
  );
}
