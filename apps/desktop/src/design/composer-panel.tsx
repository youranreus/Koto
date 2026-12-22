import {
  Button,
  type Complete,
  ComposerEditor,
  DropdownMenu,
  FileIcon,
  Icon,
  Popover,
} from "@koto/design";
import { motion } from "motion/react";
import {
  type ComponentProps,
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ComposerInput, useComposerDock } from "./composer-input.tsx";
import {
  COMPOSER_DEFAULT_SINGLE_LINE_PX,
  type ContextUsageCategory,
  classifyComposerKey,
  computeContextUsage,
  evaluateComposerCompact,
  type SendShortcutMode,
} from "./composer-logic.ts";
import type { ActivityTurnItem } from "./conversation-engine.ts";
import { HarnessMark, harnessIdForTool } from "./harness-meta.tsx";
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

export interface ModelCatalogEntry {
  id: string;
  name: string;
  harness: string;
  harnessId?: string | undefined;
}

export const MODEL_CATALOG: readonly ModelCatalogEntry[] = [
  {
    id: "GPT-5.3 Codex",
    name: "GPT-5.3 Codex",
    harness: "Codex",
  },
  {
    id: "Claude Sonnet 4.6",
    name: "Claude Sonnet 4.6",
    harness: "Claude Code",
  },
  {
    id: "Claude Opus 4.6",
    name: "Claude Opus 4.6",
    harness: "Claude Code",
  },
] as const;

export const MODEL_OPTIONS = ["GPT-5.3 Codex", "Claude Sonnet 4.6", "Claude Opus 4.6"] as const;
export const EFFORT_OPTIONS = ["Default", "Low", "Medium", "High"] as const;

const MENTION_FILES = [
  { label: "src/chart.ts:18-24", detail: "潮位刻度配置" },
  { label: "src/scale.ts", detail: "24h 横轴格式化" },
  { label: "src/stations.ts", detail: "四站点潮汐预设" },
  { label: "preview/tide-card.html", detail: "HTML 潮位卡片" },
] as const;

const MENTION_SKILLS = [
  { name: "潮汐核对", detail: "校验高低潮极值与等宽对齐" },
  { name: "代码审查", detail: "按项目规范复核变更片段" },
  { name: "视觉验收", detail: "比对双主题组件细节" },
] as const;

export interface ComposerPanelProps {
  draftControls?: ReactNode;
  aboveComposer?: ReactNode;
  connected?:
    | {
        assistant?: boolean | undefined;
        targetKey?: string | undefined;
        projectId?: string | undefined;
        sessionId?: string | undefined;
        placeholder?: string | undefined;
        editorLabel?: string | undefined;
        editorPanelOpen?: boolean | undefined;
        attach: () => void;
        plusMenu?: ReactNode;
        chips?: ReactNode;
        problem?: string | undefined;
        pasteAttachment?: (() => void) | undefined;
        onPaste?: ComponentProps<typeof ComposerEditor>["onPaste"];
        onDragEnterFiles?: (() => void) | undefined;
        pastedTexts?: readonly string[] | undefined;
        removePastedText?: ((index: number) => void) | undefined;
        messageReferences?: readonly { seq: number; text: string }[] | undefined;
        removeMessageReference?: ((seq: number) => void) | undefined;
        maxAttachments?: number | undefined;
        removeAttachment: (id: string) => void;
        skillLabels: ReadonlyMap<string, string>;
        complete: Complete;
        completeEmptyMessages?:
          | { file?: string | undefined; skill?: string | undefined }
          | undefined;
        controls: ReactNode;
        branchControl: ReactNode;
        footerLeft?: ReactNode;
        hideUsage?: boolean | undefined;
        path: string;
        isWorktree?: boolean | undefined;
        canStop: boolean;
        disableQueue?: boolean | undefined;
        disableAttachments?: boolean | undefined;
        canSendOverride?: boolean | undefined;
        sendButtonLabel?: string | undefined;
        stopButtonLabel?: string | undefined;
        onPullBackQueued?: ((id: string) => void) | undefined;
      }
    | undefined;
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
  showScrollToBottom?: boolean | undefined;
  onScrollToBottom?: (() => void) | undefined;
  insertReferenceRef?: ComponentProps<typeof ComposerEditor>["insertReferenceRef"];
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

/**
 * Keeps floating trays/buttons mounted briefly during exit so Grok Build's
 * scale/opacity/height enter & exit transitions play smoothly before unmount.
 */
function AnimatedTray({
  visible,
  className = "",
  children,
}: {
  visible: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [rendered, setRendered] = useState(visible);
  const [phase, setPhase] = useState<"entering" | "open" | "exiting">(visible ? "open" : "exiting");
  const lastContentRef = useRef<ReactNode>(children);
  if (visible) {
    lastContentRef.current = children;
  }

  useEffect(() => {
    if (visible) {
      setRendered(true);
      setPhase("entering");
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setPhase("open"));
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    setPhase("exiting");
    const timer = setTimeout(() => setRendered(false), 180);
    return () => clearTimeout(timer);
  }, [visible]);

  if (!rendered) return null;

  return (
    <div
      className={`animatedTray ${className}`}
      data-tray-phase={phase}
      aria-hidden={!visible || undefined}
      inert={!visible ? true : undefined}
    >
      <div className="animatedTrayInner">{visible ? children : lastContentRef.current}</div>
    </div>
  );
}

export function CascadingModelPicker({
  deferred,
  catalog = MODEL_CATALOG,
  levels,
  disabled,
  sessionKind,
  tool,
  model,
  effort,
  onChangeModel,
  onChangeEffort,
}: {
  deferred?: boolean;
  catalog?: readonly ModelCatalogEntry[];
  levels?: { value: string; label: string }[];
  disabled?: boolean;
  sessionKind: "assistant" | "coding";
  tool?: Tool | undefined;
  model: string;
  effort: string;
  onChangeModel: (next: string, harnessId?: string) => void;
  onChangeEffort: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<"none" | "effort" | "model">("none");
  const [query, setQuery] = useState("");
  const [flipLeft, setFlipLeft] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setSubmenu("none");
      setQuery("");
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (submenu !== "none") {
          setSubmenu("none");
        } else {
          setOpen(false);
        }
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, submenu]);

  useLayoutEffect(() => {
    void submenu;
    if (!open || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const chatRect = rootRef.current.closest(".chat")?.getBoundingClientRect();
    const rightEdge = chatRect ? chatRect.right : window.innerWidth;
    // Flip submenu to left when there is less than 280px inside the chat column on the right
    setFlipLeft(rightEdge - rect.right < 280);
  }, [open, submenu]);

  useEffect(() => {
    if (submenu === "model") {
      requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    }
  }, [submenu]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredModels = useMemo(() => {
    if (!normalizedQuery) return catalog;
    return catalog.filter(
      (m) =>
        m.name.toLowerCase().includes(normalizedQuery) ||
        m.harness.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery, catalog]);
  const toolHarnessId = tool ? harnessIdForTool(tool) : undefined;
  const modelLabel =
    catalog.find(
      (m) =>
        m.id === model &&
        (!toolHarnessId ||
          (m.harnessId
            ? m.harnessId === toolHarnessId
            : harnessIdForTool(m.harness) === toolHarnessId)),
    )?.name ??
    catalog.find((m) => m.id === model)?.name ??
    model;
  const options = levels ?? EFFORT_OPTIONS.map((value) => ({ value, label: value }));
  const effortLabel = options.find((o) => o.value === effort)?.label ?? effort;

  const groupedModels = useMemo(() => {
    const groups = new Map<
      string,
      { harnessId?: string | undefined; harnessLabel: string; models: ModelCatalogEntry[] }
    >();
    for (const entry of filteredModels) {
      const key = entry.harnessId ?? entry.harness;
      const existing = groups.get(key);
      if (existing) {
        existing.models.push(entry);
      } else {
        groups.set(key, {
          harnessId: entry.harnessId,
          harnessLabel: entry.harness,
          models: [entry],
        });
      }
    }
    return [...groups.values()];
  }, [filteredModels]);

  return (
    <div ref={rootRef} className="modelPickerAnchor">
      <button
        type="button"
        className="composerModelTrigger"
        disabled={disabled}
        aria-label="选择模型与思考深度"
        aria-haspopup="menu"
        aria-expanded={open}
        data-model-picker-trigger="true"
        onClick={() => setOpen((v) => !v)}
      >
        {sessionKind === "coding" && tool && (
          <span className="composerToolBadge" title={`编码智能体：${tool}`}>
            <HarnessMark tool={tool} size={14} />
          </span>
        )}
        <span className="modelTriggerPrimary">{modelLabel}</span>
        <span className="modelTriggerMeta">
          {effortLabel}
          {deferred && " · 下轮生效"}
        </span>
        <Icon name="chevron-down" size="xs" />
      </button>

      {open && (
        <div
          className={`cascadePanel rootPanel ${flipLeft ? "subLeft" : "subRight"}`}
          role="menu"
          aria-label="模型与思考深度设置"
          data-cascade-model-picker="true"
        >
          <div className="cascadeRowAnchor">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              disabled={!options.length}
              aria-expanded={submenu === "effort"}
              className={`cascadeRow ${submenu === "effort" ? "active" : ""}`}
              onMouseEnter={() => options.length && setSubmenu("effort")}
              onClick={() => setSubmenu("effort")}
            >
              <span className="cascadeRowLabel">思考深度</span>
              <span className="cascadeRowValue">
                <span>{effortLabel}</span>
                <Icon name="chevron-right" size="xs" />
              </span>
            </button>

            {submenu === "effort" && (
              <div
                className="cascadePanel subPanel effortSubPanel"
                role="menu"
                aria-label="思考深度"
                data-cascade-submenu="effort"
              >
                {options.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={opt.value === effort}
                    className="cascadeRow"
                    onClick={() => {
                      onChangeEffort(opt.value);
                      setOpen(false);
                    }}
                  >
                    <span className="cascadeRowLabel">{opt.label}</span>
                    {opt.value === effort && <Icon name="check" size="xs" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          <hr className="cascadeDivider" />

          <div className="cascadeRowAnchor">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu === "model"}
              className={`cascadeRow ${submenu === "model" ? "active" : ""}`}
              onMouseEnter={() => setSubmenu("model")}
              onClick={() => setSubmenu("model")}
            >
              <span className="cascadeRowLabel">模型</span>
              <span className="cascadeRowValue">
                <span>{modelLabel}</span>
                <Icon name="chevron-right" size="xs" />
              </span>
            </button>

            {submenu === "model" && (
              <div
                className="cascadePanel subPanel modelSubPanel"
                role="menu"
                aria-label="选择模型"
                data-cascade-submenu="model"
              >
                <div className="cascadeSearchWrap">
                  <Icon name="search" size="xs" />
                  <input
                    ref={searchRef}
                    type="text"
                    className="cascadeSearchInput"
                    aria-label="搜索模型"
                    placeholder="搜索模型"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>

                <div className="cascadeModelList koto-scroll-area">
                  {groupedModels.map((group, groupIdx) => (
                    <Fragment key={group.harnessId ?? group.harnessLabel}>
                      {groupIdx > 0 && <hr className="cascadeDivider" />}
                      <div className="cascadeGroupHeader">
                        <span
                          className="cascadeHarnessTitle"
                          data-harness-group={group.harnessId ?? group.harnessLabel}
                        >
                          <HarnessMark
                            tool={group.harnessId ?? group.harnessLabel}
                            size={13}
                            decorative
                          />
                          <span>{group.harnessLabel}</span>
                        </span>
                      </div>
                      {group.models.map((opt) => {
                        const isSelected =
                          opt.id === model &&
                          (!toolHarnessId ||
                            (opt.harnessId
                              ? opt.harnessId === toolHarnessId
                              : harnessIdForTool(opt.harness) === toolHarnessId));
                        return (
                          <button
                            key={`${opt.harnessId ?? group.harnessLabel}:${opt.id}`}
                            type="button"
                            role="menuitemradio"
                            aria-checked={isSelected}
                            className="cascadeRow"
                            onClick={() => {
                              onChangeModel(opt.id, opt.harnessId);
                              setOpen(false);
                            }}
                          >
                            <span className="cascadeModelName">
                              <span>{opt.name}</span>
                            </span>
                            {isSelected && <Icon name="check" size="xs" />}
                          </button>
                        );
                      })}
                    </Fragment>
                  ))}

                  {filteredModels.length === 0 && <p className="cascadeEmpty">没有匹配的模型</p>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const composerTransition = { layout: { duration: 0.32, ease: [0.22, 1, 0.36, 1] as const } };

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
    showScrollToBottom = false,
    onScrollToBottom,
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

  const { connected } = props;
  const skillNames = useMemo(
    () => Array.from(connected?.skillLabels.keys() ?? []),
    [connected?.skillLabels],
  );
  const dockRef = useComposerDock();
  const boxRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLSpanElement>(null);
  const composingRef = useRef(false);
  const restoringSelectionRef = useRef(false);
  const [boxWidth, setBoxWidth] = useState(0);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState("");
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const attachSerial = useRef(0);

  // Inline @file / $skill trigger detection at caret
  const mentionTrigger = useMemo(() => {
    const caret = Math.max(0, Math.min(draft.length, selectionStart));
    const before = draft.slice(0, caret);
    const m = /(?:^|\s)([@$])([^\s@$]*)$/.exec(before);
    if (!m) return null;
    const triggerChar = m[1];
    const query = (m[2] ?? "").toLowerCase();
    const tokenStart = caret - (m[2]?.length ?? 0) - 1;
    return {
      kind: triggerChar === "@" ? ("file" as const) : ("skill" as const),
      query,
      tokenStart,
      caret,
    };
  }, [draft, selectionStart]);

  const mentionCandidates = useMemo(() => {
    if (connected || !mentionTrigger) return [];
    if (mentionTrigger.kind === "file") {
      return MENTION_FILES.filter(
        (f) =>
          !mentionTrigger.query ||
          f.label.toLowerCase().includes(mentionTrigger.query) ||
          f.detail.includes(mentionTrigger.query),
      ).map((f) => ({ kind: "file" as const, value: f.label, label: f.label, detail: f.detail }));
    }
    return MENTION_SKILLS.filter(
      (s) =>
        !mentionTrigger.query ||
        s.name.toLowerCase().includes(mentionTrigger.query) ||
        s.detail.includes(mentionTrigger.query),
    ).map((s) => ({
      kind: "skill" as const,
      value: `skill:${s.name}`,
      label: s.name,
      detail: s.detail,
    }));
  }, [mentionTrigger, connected]);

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
    const ta =
      draftRef.current ?? boxRef.current?.querySelector<HTMLElement>("[data-lexical-editor]");
    if (!ta) return;
    void [draft.length, boxWidth, expanded];
    const style = getComputedStyle(ta);
    const lh = Math.round(Number.parseFloat(style.lineHeight)) || COMPOSER_DEFAULT_SINGLE_LINE_PX;

    const padTop = Number.parseFloat(style.paddingTop) || 0;
    const padBottom = Number.parseFloat(style.paddingBottom) || 0;
    const prevHeight = ta.style.height;
    ta.style.height = "auto";
    const contentHeight = Math.max(0, Math.round(ta.scrollHeight - padTop - padBottom));
    ta.style.height = prevHeight;

    const mirrorWidth =
      ta instanceof HTMLTextAreaElement && mirrorRef.current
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

  const starting = Boolean(props.draftControls);
  // Only the surface resizes. Position-only children counteract its scale.
  const positionMotion = {
    layout: "position" as const,
    layoutDependency: starting,
    transition: composerTransition,
  };
  useEffect(() => {
    if (!starting || disabled) return;
    const editor = boxRef.current?.querySelector<HTMLElement>("[role=textbox], textarea");
    if (document.activeElement === document.body || document.activeElement?.closest(".navTools"))
      editor?.focus();
  }, [starting, disabled]);
  const pastedTexts = connected?.pastedTexts ?? [];
  const messageReferences = connected?.messageReferences ?? [];
  const totalAttachmentCount = attachments.length + pastedTexts.length;
  const attachmentLimitReached =
    connected?.maxAttachments !== undefined && totalAttachmentCount >= connected.maxAttachments;

  const isCompact =
    !starting &&
    evaluateComposerCompact({
      componentWidthPx: boxWidth,
      text: draft,
      attachmentCount: totalAttachmentCount + messageReferences.length + (connected?.chips ? 1 : 0),
      hasCodeBlock: draft.includes("```"),
      wasExpanded: expanded,
      contentHeightPx: measured.contentHeight,
      singleLineHeightPx: measured.singleLineHeight,
      scrollWidthPx: measured.scrollWidth,
      clientWidthPx: measured.clientWidth,
    });

  // Sync sticky expanded state back to workspace when transitioning compact -> expanded or empty -> compact
  useEffect(() => {
    if (starting) return;
    const shouldBeExpanded = !isCompact;
    if (shouldBeExpanded !== expanded) {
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
  }, [starting, isCompact, expanded, boxWidth, attachments.length, draft, onChangeExpanded]);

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

  const hasContent =
    draft.trim().length > 0 ||
    attachments.length > 0 ||
    pastedTexts.length > 0 ||
    references.length > 0 ||
    messageReferences.length > 0;
  const canSteerDraft = Boolean(
    canSteer &&
      attachments.length === 0 &&
      pastedTexts.length === 0 &&
      messageReferences.length === 0,
  );
  const usageSummary = computeContextUsage({
    reportedTotal: usage.reportedTotal,
    capacity: usage.capacity,
    categories: usage.categories,
  });

  const applyMentionCandidate = (value: string) => {
    if (!mentionTrigger) return;
    const nextDraft = `${draft.slice(0, mentionTrigger.tokenStart)}${draft.slice(mentionTrigger.caret)}`;
    onAddReference(value);
    onChangeDraft(nextDraft, mentionTrigger.tokenStart, mentionTrigger.tokenStart);
    requestAnimationFrame(() => draftRef.current?.focus());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionTrigger && mentionCandidates.length > 0 && e.key === "Tab") {
      e.preventDefault();
      const first = mentionCandidates[0];
      if (first) applyMentionCandidate(first.value);
      return;
    }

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

  const plusMenu = connected?.plusMenu ? (
    connected.plusMenu
  ) : connected ? (
    <button
      type="button"
      disabled={disabled || connected.disableAttachments || attachmentLimitReached}
      className="composerPlusBtn"
      data-attach-button=""
      aria-label="添加附件"
      title="添加图片或文件（也支持粘贴或拖拽）"
      onClick={connected.attach}
    >
      <Icon name="plus" size="base" />
    </button>
  ) : (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="composerPlusBtn"
          aria-label="添加附件或引用"
          title="添加附件或引用"
        >
          <Icon name="plus" size="base" />
        </button>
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
            <Icon name="code" size="sm" />
            引用代码行（src/chart.ts:18-24）
          </DropdownMenu.Item>
        )}
        <DropdownMenu.Item onSelect={() => onAddReference("skill:潮汐核对")}>
          <Icon name="zap" size="sm" />
          插入技能（潮汐核对）
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );

  const modelControls = connected ? (
    connected.controls
  ) : (
    <CascadingModelPicker
      sessionKind={sessionKind}
      tool={tool}
      model={model}
      effort={effort}
      onChangeModel={onChangeModel}
      onChangeEffort={onChangeEffort}
    />
  );

  const canSendNow =
    connected?.canSendOverride !== undefined ? connected.canSendOverride : hasContent && !disabled;
  const allowRunningSend = !connected?.disableQueue && hasContent;

  const primaryActions = (
    <div className="composerActionBtns">
      {isRunning && hasContent && canSteerDraft && !connected?.disableQueue && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || connected?.canSendOverride === false}
          onClick={() => onSteer()}
        >
          立即补充
        </Button>
      )}
      {isRunning && (
        <Button
          type="button"
          variant={allowRunningSend ? "secondary" : "primary"}
          shape="circle"
          disabled={connected && !connected.canStop}
          className="composerStopBtn"
          data-stop-button=""
          aria-label={connected?.stopButtonLabel ?? "停止生成"}
          title={connected?.stopButtonLabel ?? "停止生成"}
          onClick={onStop}
        >
          <Icon name="stop" size="sm" />
        </Button>
      )}
      {(!isRunning || allowRunningSend) && (
        <Button
          type="button"
          variant="primary"
          shape="circle"
          className="composerSendBtn"
          data-send-button=""
          aria-label={isRunning ? "加入队列" : (connected?.sendButtonLabel ?? "发送")}
          title={
            isRunning
              ? "加入队列"
              : sendShortcut === "enter"
                ? `${connected?.sendButtonLabel ?? "发送"}（Enter）`
                : `${connected?.sendButtonLabel ?? "发送"}（⌘/Ctrl+Enter）`
          }
          disabled={
            isRunning
              ? !hasContent || disabled || connected?.canSendOverride === false
              : !canSendNow
          }
          onClick={() => {
            if (composingRef.current) return;
            if (isRunning) onQueue();
            else onSend();
          }}
        >
          <Icon name={isRunning ? "undo-2" : "arrow-up"} size="sm" />
        </Button>
      )}
    </div>
  );

  const ringRadius = 6;
  const ringCirc = 2 * Math.PI * ringRadius;
  const ringDash = ringCirc * (1 - usageSummary.percent / 100);

  return (
    <div ref={dockRef} className="composerDock" data-composer-dock="true">
      <div className="composerRegion">
        {/* 1. Pending approval card surfaced ABOVE the header tray & composer — animated enter/exit */}
        <AnimatedTray visible={Boolean(pendingApproval)} className="dockTraySlot">
          {pendingApproval && (
            <section
              className="approvalCard"
              aria-label="待确认请求"
              data-pending-approval="current"
            >
              <div className="approvalCardHead">
                <span className="approvalBadge">
                  <Icon name="shield-alert" size="sm" />
                  <strong>{pendingApproval.approvalTitle ?? pendingApproval.label}</strong>
                </span>
                {queuedApprovalsBehind > 0 && (
                  <small className="approvalQueueCount">
                    还有 {queuedApprovalsBehind} 项待确认
                  </small>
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
        </AnimatedTray>

        {/* Queued follow-up messages tray — animated enter/exit */}
        <AnimatedTray visible={queue.length > 0} className="dockTraySlot">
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
                          {canSteer && isRunning && item.attachments.length === 0 && (
                            <button
                              type="button"
                              className="queueMiniBtn"
                              onClick={() => onSteerQueued(item.id)}
                            >
                              立即补充
                            </button>
                          )}
                          {connected?.onPullBackQueued && (
                            <button
                              type="button"
                              className="queueMiniBtn"
                              aria-label={`撤回第 ${idx + 1} 条排队消息到草稿`}
                              title="撤回草稿"
                              onClick={() => connected.onPullBackQueued?.(item.id)}
                            >
                              <Icon name="undo-2" size="xs" />
                            </button>
                          )}
                          {!connected && (
                            <>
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
                            </>
                          )}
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
        </AnimatedTray>

        <motion.div className="composerAnchor" {...positionMotion}>
          {props.draftControls}
          {props.aboveComposer}
          {/* 2. Header tray (scroll-to-bottom button) directly between approval card and composer — animated enter/exit */}
          <AnimatedTray
            visible={Boolean(showScrollToBottom && onScrollToBottom)}
            className="dockHeaderTraySlot"
          >
            <div className="composerHeaderTray" data-composer-header-tray="true">
              <button
                type="button"
                className="scrollToBottomBtn"
                aria-label="回到底部"
                title="回到底部"
                onClick={onScrollToBottom}
              >
                <Icon name="arrow-down" size="sm" />
              </button>
            </div>
          </AnimatedTray>

          {/* 3. Main Composer Capsule / Expanded Card */}
          <motion.div
            layout
            layoutDependency={starting}
            transition={composerTransition}
            ref={boxRef}
            className={`composer ${isCompact ? "isCompact" : "isExpanded"}`}
            data-composer={connected ? "" : undefined}
            data-assistant={connected?.assistant ? "" : undefined}
            data-target-key={connected?.targetKey}
            data-project-id={connected?.projectId}
            data-session-id={connected?.sessionId}
            data-composer-box="true"
            data-compact={isCompact ? "true" : "false"}
            data-drag-over={isDragOver ? "true" : undefined}
            data-width-px={boxWidth}
            onDragEnter={(event) => {
              if (!event.dataTransfer?.types.includes("Files")) return;
              dragDepthRef.current += 1;
              if (dragDepthRef.current === 1) {
                setIsDragOver(true);
                connected?.onDragEnterFiles?.();
              }
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer?.types.includes("Files")) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }}
            onDragLeave={() => {
              if (dragDepthRef.current <= 0) return;
              dragDepthRef.current -= 1;
              if (dragDepthRef.current === 0) setIsDragOver(false);
            }}
            onDrop={() => {
              dragDepthRef.current = 0;
              setIsDragOver(false);
            }}
          >
            {/* Inline @file / $skill completion popup */}
            {mentionTrigger && mentionCandidates.length > 0 && (
              <div className="composerMentionMenu" role="listbox" aria-label="插入引用">
                {mentionCandidates.map((cand) => (
                  <button
                    key={cand.value}
                    type="button"
                    role="option"
                    aria-selected="false"
                    className="composerMentionOption"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMentionCandidate(cand.value);
                    }}
                  >
                    <span className="mentionInlineIcon">
                      {cand.kind === "skill" ? (
                        <Icon name="zap" size="sm" />
                      ) : (
                        <FileIcon path={cand.label.replace(/:\d+(?:-\d+)?$/, "")} />
                      )}
                    </span>
                    <span className="composerMentionLabel">{cand.label}</span>
                    <span className="composerMentionDetail">{cand.detail}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Uploaded file / image attachments (design-preview textarea mode only; connected mode renders inline file chips inside the editor) */}
            {connected?.chips}
            {!connected && attachments.length > 0 && (
              <div className="composerAttachments" data-composer-attachments="true">
                {attachments.map((att) => (
                  <button
                    type="button"
                    key={att.id}
                    className="composerAttachPill"
                    aria-label={`移除附件 ${att.name}`}
                    disabled={disabled}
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
              <motion.div {...positionMotion} className="composerEditorLine">
                {references.length > 0 && (
                  <span className="composerInlineMentions" data-composer-mentions="true">
                    {references.map((refStr) => {
                      const isSkill = refStr.startsWith("skill:");
                      const display = isSkill ? refStr.slice(6) : refStr;
                      const path = display.replace(/:\d+(?:-\d+)?$/, "");
                      return (
                        <button
                          type="button"
                          key={`ref:${refStr}`}
                          className="inlineMentionTag composerMentionTag"
                          data-mention-kind={isSkill ? "skill" : "file"}
                          aria-label={`移除引用 ${display}`}
                          title={`点击移除 ${display}`}
                          onClick={() => onRemoveReference(refStr)}
                        >
                          {isSkill ? <Icon name="zap" size="sm" /> : <FileIcon path={path} />}
                          <span>{display}</span>
                          <span className="mentionRemoveIcon" aria-hidden="true">
                            <Icon name="x" size="xs" />
                          </span>
                        </button>
                      );
                    })}
                  </span>
                )}
                {connected ? (
                  <ComposerEditor
                    insertReferenceRef={props.insertReferenceRef}
                    label={connected.editorLabel ?? "消息"}
                    placeholder={
                      connected.placeholder ??
                      (sessionKind === "assistant"
                        ? `向${assistantName}提问，输入 @ 引用跨设备项目、会话、任务或设备…`
                        : "描述要修改的内容")
                    }
                    context={sessionId}
                    value={draft}
                    panel={Boolean(connected.editorPanelOpen)}
                    disabled={disabled}
                    inlineSkills={connected.skillLabels}
                    skillNames={skillNames}
                    complete={connected.complete}
                    completeEmptyMessages={connected.completeEmptyMessages}
                    {...(connected.onPaste ? { onPaste: connected.onPaste } : {})}
                    onChange={(value) => onChangeDraft(value, value.length, value.length)}
                    onSubmit={() => {
                      if (isRunning) {
                        if (
                          connected.disableQueue ||
                          !hasContent ||
                          disabled ||
                          connected.canSendOverride === false
                        )
                          return;
                        if (canSteerDraft) onSteer();
                        else onQueue();
                      } else {
                        if (!canSendNow) return;
                        onSend();
                      }
                    }}
                    modEnter={sendShortcut === "mod-enter"}
                    inline
                  />
                ) : (
                  <ComposerInput
                    {...{
                      draftRef,
                      isCompact,
                      sessionKind,
                      assistantName,
                      draft,
                      composingRef,
                      restoringSelectionRef,
                      onChangeDraft,
                      onChangeSelection,
                      handleKeyDown,
                    }}
                  />
                )}
              </motion.div>
              {connected?.problem && (
                <div className="m7InlineAlert" role="alert">
                  {connected.problem}
                </div>
              )}
              <div className={isCompact ? "composerInlineTools" : "composerToolbar"}>
                <motion.div {...positionMotion} className="composerToolbarLeft">
                  {plusMenu}
                </motion.div>
                <motion.div {...positionMotion} className="composerToolbarRight">
                  {modelControls}
                  {primaryActions}
                </motion.div>
              </div>
            </div>
          </motion.div>
        </motion.div>
        {/* Footer status bar below composer: branch, device, minimal ring-only usage */}
        <div className="composerFooter" data-composer-footer="true">
          <div className="composerEnvMeta">
            {connected?.footerLeft !== undefined ? (
              connected.footerLeft
            ) : (
              <>
                {connected
                  ? connected.branchControl
                  : sessionKind === "coding" &&
                    branch && (
                      <span className="envTag">
                        <Icon name="git-branch" size="xs" />
                        <span>{branch}</span>
                      </span>
                    )}
                <span className="envTag" title={connected?.path}>
                  <Icon name="laptop" size="xs" />
                  <span>{device}</span>
                </span>
              </>
            )}
          </div>

          {!connected?.hideUsage && (
            <div className="composerUsageArea">
              {usageSummary.showRing ? (
                <Popover.Root>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      className="usageRingTrigger"
                      aria-label={`上下文用量 ${usageSummary.percent}%`}
                      title={`上下文用量 ${usageSummary.percent}%`}
                      data-usage-ring="true"
                      data-usage-percent={usageSummary.percent}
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
          )}
        </div>
      </div>
    </div>
  );
}
