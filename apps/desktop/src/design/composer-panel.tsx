import {
  Button,
  type Complete,
  type ComposerCommand,
  ComposerEditor,
  DropdownMenu,
  FileIcon,
  Icon,
  MachineIcon,
  Popover,
} from "@koto/design";
import { motion } from "motion/react";
import {
  type ComponentProps,
  createContext,
  Fragment,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ComposerInput, useComposerDock } from "./composer-input.tsx";
import {
  COMPOSER_DEFAULT_SINGLE_LINE_PX,
  classifyComposerKey,
  computeContextUsage,
  evaluateComposerCompact,
  formatCompactTokens,
  type SendShortcutMode,
  type SessionUsageTelemetry,
} from "./composer-logic.ts";
import type { ActivityTurnItem } from "./conversation-engine.ts";
import { HarnessMark, harnessIdForTool } from "./harness-meta.tsx";
import type { Tool } from "./scenes.ts";
import type { UsageSource } from "./subscription-usage.tsx";
import { useCascadeHover } from "./use-cascade-hover.ts";

export const OpenSessionUsage = createContext<((source: UsageSource) => void) | undefined>(
  undefined,
);

export type { SessionUsageTelemetry } from "./composer-logic.ts";

export interface ComposerAttachment {
  id: string;
  name: string;
  kind: "file" | "image";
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
        picker?: ModelPickerProps | undefined;
        activeHarnessId?: string;
        subscription?: UsageSource | undefined;
        compact?: (() => void) | undefined;
        skillCatalog?: ComponentProps<typeof ComposerEditor>["skillCatalog"];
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
        onSupplement?: (() => void) | undefined;
        disableRunningSend?: boolean | undefined;
        disableAttachments?: boolean | undefined;
        canSendOverride?: boolean | undefined;
        sendButtonLabel?: string | undefined;
        stopButtonLabel?: string | undefined;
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
  disabled: boolean;
  sendShortcut: SendShortcutMode;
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
  waitingOffscreen?: boolean;
  onSend: () => void;
  onSteer: () => void;
  onStop: () => void;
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

export interface ModelPickerProps {
  contextWindows?: import("@koto/protocol").ContextWindowOption[];
  contextWindow?: string;
  defaultEffort?: string | undefined;
  onChangeContextWindow?: (value: string) => void;
  deferred?: boolean;
  fastMode?: boolean;
  onChangeFastMode?: (enabled: boolean) => void;
  catalog?: readonly ModelCatalogEntry[];
  levels?: { value: string; label: string }[];
  disabled?: boolean;
  sessionKind: "assistant" | "coding";
  tool?: Tool | undefined;
  model: string;
  effort: string;
  onChangeModel: (next: string, harnessId?: string) => void;
  onChangeEffort: (next: string) => void;
}
export function CascadingModelPicker({
  deferred,
  contextWindow = "default",
  contextWindows,
  onChangeContextWindow,
  defaultEffort,
  fastMode,
  onChangeFastMode,
  catalog = MODEL_CATALOG,
  levels,
  disabled,
  sessionKind,
  tool,
  model,
  effort,
  onChangeModel,
  onChangeEffort,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<"none" | "effort" | "context" | "fast" | "model">("none");
  const [query, setQuery] = useState("");
  const [flipLeft, setFlipLeft] = useState(false);
  const rootRef = useRef<HTMLFieldSetElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const hover = useCascadeHover(rootRef, open, setSubmenu);
  function activate(branch: "model" | "effort" | "context" | "fast") {
    hover.cancel();
    setSubmenu(branch);
    requestAnimationFrame(() => {
      if (branch === "model") searchRef.current?.focus({ preventScroll: true });
      else
        rootRef.current
          ?.querySelector<HTMLElement>(".effortSubPanel button:not(:disabled)")
          ?.focus();
    });
  }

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
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        hover.cancel();
        if (submenu !== "none") {
          rootRef.current?.querySelector<HTMLElement>(".cascadeRow.active")?.focus();
          setSubmenu("none");
        } else {
          rootRef.current?.querySelector<HTMLElement>(".composerModelTrigger")?.focus();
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
  }, [open, submenu, hover.cancel]);

  useLayoutEffect(() => {
    if (!open || !rootRef.current) return;
    const root = rootRef.current;
    const parent = root.querySelector<HTMLElement>(".rootPanel");
    const chat = root.closest(".chat");
    if (!parent) return;
    function place() {
      const rect = parent?.getBoundingClientRect();
      if (!rect) return;
      const chatRect = chat?.getBoundingClientRect();
      const right = (chatRect?.right ?? window.innerWidth) - rect.right;
      const left = rect.left - (chatRect?.left ?? 0);
      const flip = right < 280 && left > right;
      setFlipLeft(flip);
      const panel = root.querySelector<HTMLElement>(`[data-cascade-submenu="${submenu}"]`);
      if (!panel) return;
      const room = flip ? left : right;
      const stacked = room < 200;
      panel.dataset.stacked = String(stacked);
      const bottom = panel.getBoundingClientRect().bottom;
      panel.style.maxHeight = Math.max(80, bottom - (chatRect?.top ?? 0) - 12) + "px";
      panel.style.maxWidth = (stacked ? rect.width : Math.max(0, room - 12)) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(chat ?? root);
    observer.observe(parent);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      observer.disconnect();
    };
  }, [open, submenu]);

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

  const activeWindow = contextWindows?.find((w) => w.value === contextWindow);
  function compatible(value: string, level: string, fast: boolean) {
    const combos = contextWindows?.find((w) => w.value === value)?.combinations;
    return (
      !combos ||
      combos.some(
        (c) =>
          (c.fast === undefined || c.fast === fast) &&
          (!c.effort || c.effort === (!level || level === "Default" ? defaultEffort : level)),
      )
    );
  }
  function choiceRow(
    branch: "fast" | "effort" | "context",
    label: string,
    currentLabel: string,
    selected: string,
    choices: readonly { value: string; label: string }[],
    select: (value: string) => void,
  ) {
    return (
      <div className="cascadeRowAnchor">
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          disabled={!choices.length}
          aria-expanded={submenu === branch}
          className={`cascadeRow ${submenu === branch ? "active" : ""}`}
          onPointerEnter={(e) => {
            if (e.pointerType === "mouse" && !e.currentTarget.disabled) hover.enter(branch);
          }}
          onPointerLeave={hover.cancel}
          onClick={() => activate(branch)}
        >
          <span className="cascadeRowLabel">{label}</span>
          <span className="cascadeRowValue">
            <span>{currentLabel}</span>
            <Icon name="chevron-right" size="xs" />
          </span>
        </button>

        {submenu === branch && (
          <div
            className="cascadePanel subPanel effortSubPanel"
            role="menu"
            aria-label={label}
            onPointerEnter={hover.cancel}
            data-cascade-submenu={branch}
          >
            {choices.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="menuitemradio"
                disabled={
                  !compatible(
                    branch === "context" ? opt.value : contextWindow,
                    branch === "effort" ? opt.value : effort,
                    branch === "fast" ? opt.value === "true" : !!fastMode,
                  )
                }
                aria-checked={opt.value === selected}
                className="cascadeRow"
                onClick={() => {
                  select(opt.value);
                  setOpen(false);
                }}
              >
                <span className="cascadeRowLabel">{opt.label}</span>
                {opt.value === selected && <Icon name="check" size="xs" />}
              </button>
            ))}
            {branch === "context" && (
              <div className="contextWindowHint">较长的上下文可能增加用量</div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <fieldset
      ref={rootRef}
      className="modelPickerAnchor"
      onPointerEnter={hover.cancel}
      onPointerLeave={(e) => {
        if (open && e.pointerType === "mouse") hover.leave();
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        const el = e.target as HTMLElement;
        const sub = el.closest<HTMLElement>(".subPanel");
        const editing = el.tagName === "INPUT";
        if (!open && e.key === "ArrowDown") {
          e.preventDefault();
          setOpen(true);
          requestAnimationFrame(() =>
            rootRef.current?.querySelector<HTMLElement>(".cascadeRow:not(:disabled)")?.focus(),
          );
          return;
        }
        if (!open) return;
        if (e.key === "ArrowLeft" && sub && !editing) {
          e.preventDefault();
          hover.cancel();
          rootRef.current?.querySelector<HTMLElement>(".cascadeRow.active")?.focus();
          setSubmenu("none");
          return;
        }
        if (e.key === "ArrowRight" && !sub && el.matches(".cascadeRow")) {
          e.preventDefault();
          el.click();
          return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        hover.cancel();
        const rows = Array.from(
          (sub ?? rootRef.current)?.querySelectorAll<HTMLElement>(
            sub
              ? "input,[role=menuitemradio]:not(:disabled)"
              : ".cascadeRowAnchor > button:not(:disabled)",
          ) ?? [],
        );
        const index = rows.indexOf(el);
        rows[
          index < 0 ? 0 : (index + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
        ]?.focus();
      }}
    >
      <button
        type="button"
        className="composerModelTrigger"
        disabled={disabled}
        aria-label={fastMode ? "选择模型与思考深度，快速模式已开启" : "选择模型与思考深度"}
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
          {activeWindow && !activeWindow.isDefault && " · " + activeWindow.label}
          {deferred && " · 下轮生效"}
        </span>
        {fastMode && <Icon name="zap" size="base" variant="fill" />}
        <Icon name="chevron-down" size="xs" />
      </button>

      {open && (
        <div
          className={`cascadePanel rootPanel ${flipLeft ? "subLeft" : "subRight"}`}
          role="menu"
          aria-label="模型与思考深度设置"
          data-cascade-model-picker="true"
        >
          {fastMode !== undefined &&
            onChangeFastMode &&
            choiceRow(
              "fast",
              "快速模式",
              fastMode ? "开启" : "关闭",
              String(fastMode),
              [
                { value: "false", label: "关闭" },
                { value: "true", label: "开启" },
              ],
              (value) => onChangeFastMode(value === "true"),
            )}
          {choiceRow("effort", "思考深度", effortLabel, effort, options, onChangeEffort)}
          {contextWindows &&
            contextWindows.length > 1 &&
            onChangeContextWindow &&
            choiceRow(
              "context",
              "上下文长度",
              activeWindow?.label ?? "不可用",
              contextWindow,
              contextWindows.map((w) => ({
                value: w.value,
                label: w.isDefault ? "默认 · " + w.label : w.label,
              })),
              onChangeContextWindow,
            )}
          <hr className="cascadeDivider" />
          <div className="cascadeRowAnchor">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu === "model"}
              className={`cascadeRow ${submenu === "model" ? "active" : ""}`}
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse" && !e.currentTarget.disabled) hover.enter("model");
              }}
              onPointerLeave={hover.cancel}
              onClick={() => activate("model")}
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
                onPointerEnter={hover.cancel}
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
                  {query && (
                    <button
                      type="button"
                      aria-label="清空模型搜索"
                      onClick={() => {
                        setQuery("");
                        searchRef.current?.focus();
                      }}
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  )}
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
    </fieldset>
  );
}

const composerTransition = { layout: { duration: 0.32, ease: [0.22, 1, 0.36, 1] as const } };

const commandNames = ["compact", "context", "usage", "model", "fast"] as const;

function command(label: (typeof commandNames)[number]) {
  return { kind: "command" as const, label, token: `/${label}` };
}

function sessionCommands(
  connected: NonNullable<ComposerPanelProps["connected"]>,
  isRunning: boolean,
  showRing: boolean,
  openContext: () => void,
  openUsage: ((source: UsageSource) => void) | undefined,
) {
  const commands: ComposerCommand[] = [];
  const subscription = connected.subscription;
  if (connected.compact)
    commands.push({
      ...command("compact"),
      detail: isRunning ? "压缩上下文 · 请等待当前任务结束" : "压缩上下文",
      disabled: isRunning,
      execute: connected.compact,
    });
  if (showRing)
    commands.push({
      ...command("context"),
      detail: "查看上下文用量",
      execute: openContext,
    });
  if (subscription && openUsage)
    commands.push({
      ...command("usage"),
      detail: "查看订阅用量",
      execute: () => openUsage(subscription),
    });
  const picker = connected.picker;
  if (picker && !picker.disabled && picker.catalog?.length) {
    const toggle = picker.onChangeFastMode;
    const choices = [];
    if (picker.fastMode !== undefined && toggle)
      choices.push({
        label: "快速模式",
        token: "fast",
        detail: picker.fastMode ? "开启" : "关闭",
        choices: [false, true].map((value) => ({
          token: String(value),
          label: value ? "开启" : "关闭",
          current: picker.fastMode === value,
          execute: () => toggle(value),
        })),
      });
    const labels: Record<string, string> = {
      default: "默认",
      minimal: "极低",
      low: "低",
      medium: "中",
      high: "高",
      xhigh: "极高",
      max: "最高",
      none: "关闭",
    };
    const efforts = picker.levels?.map((l) => ({ ...l, label: labels[l.value] ?? l.label }));
    if (efforts?.length)
      choices.push({
        label: "思考深度",
        token: "effort",
        detail: efforts.find((l) => l.value === picker.effort)?.label ?? "默认",
        choices: efforts.map((l) => ({
          token: l.value,
          label: l.label,
          current: l.value === picker.effort,
          execute: () => picker.onChangeEffort(l.value),
        })),
      });
    for (const entry of picker.catalog)
      choices.push({
        label: entry.name,
        token: `${entry.harnessId}/${entry.id}`,
        detail: entry.harness,
        current: entry.id === picker.model && entry.harnessId === connected.activeHarnessId,
        execute: () => picker.onChangeModel(entry.id, entry.harnessId),
      });
    commands.push({
      ...command("model"),
      detail: "选择模型和思考深度",
      choices,
    });
  }
  if (picker && !picker.disabled && picker.fastMode !== undefined && picker.onChangeFastMode) {
    const toggle = picker.onChangeFastMode;
    commands.push({
      ...command("fast"),
      detail: picker.fastMode ? "快速模式 · 已开启" : "快速模式 · 已关闭",
      execute: () => toggle(!picker.fastMode),
    });
  }
  return commands;
}

function GenerationSpeedPopover({ speed }: { speed: import("@koto/protocol").GenerationSpeed }) {
  const rounded = Math.round(speed.tps);
  if (!rounded) return null;
  const rate = `${rounded} TPS`;
  const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} 秒`;
  const row = (label: string, value: string) => (
    <span className="usageRow">
      <span>{label}</span>
      <span>{value}</span>
    </span>
  );
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="generationSpeedTrigger" title="生成统计">
          <Icon name="gauge" size="sm" motion="parent" />
          {rate}
        </button>
      </Popover.Trigger>
      <Popover.Content
        align="end"
        side="top"
        aria-label="生成统计"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <div className="usagePopover generationStats">
          {row("生成速度", rate)}
          {speed.ttftMs !== undefined && row("首次输出", seconds(speed.ttftMs))}
          {row("生成耗时", seconds(speed.generationMs))}
          {row("输出 Token", speed.outputTokens.toLocaleString("zh-CN"))}
          {speed.estimated && <span className="usageSummaryLine">根据流式输出估算</span>}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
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
    disabled,
    sendShortcut,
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
    onSteer,
    onStop,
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
  const openUsage = useContext(OpenSessionUsage);
  const [contextOpen, setContextOpen] = useState(false);
  const [showExactUsage, setShowExactUsage] = useState(false);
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
  const usageSummary = computeContextUsage({
    reportedTotal: usage.reportedTotal,
    capacity: usage.capacity,
  });
  const formatUsageTokens = (tokens: number) =>
    showExactUsage ? tokens.toLocaleString() : formatCompactTokens(tokens);

  const details = usage.details;
  const usageRow = (label: string, value: number | undefined, nested = false) =>
    value !== undefined && (
      <span className={nested ? "usageRow usageNested" : "usageRow"}>
        <span>{label}</span>
        <span>{formatUsageTokens(value)}</span>
      </span>
    );
  const usageDetails = details && (
    <>
      {usageRow("输入", details.inputTokens)}
      {usageRow("缓存读取", details.cachedInputTokens, true)}
      {usageRow("缓存写入", details.cacheWriteTokens, true)}
      {usageRow("输出", details.outputTokens)}
      {usageRow("推理", details.reasoningOutputTokens, true)}
    </>
  );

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
      hasContent,
    });

    if (intent === "ime" || intent === "newline" || intent === "ignore") return;
    if (disabled) return;

    e.preventDefault();
    sendMessage();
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
  const allowRunningSend = !connected?.disableRunningSend && hasContent;

  const sendMessage = () => {
    if (composingRef.current) return;
    if (isRunning) {
      if (allowRunningSend && !disabled && connected?.canSendOverride !== false) {
        if (connected?.assistant) onSend();
        else onSteer();
      }
    } else if (canSendNow) onSend();
  };

  const primaryActions = (
    <div className="composerActionBtns">
      {isRunning && connected?.onSupplement && (
        <Button type="button" variant="secondary" size="sm" onClick={connected.onSupplement}>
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
      {isRunning && allowRunningSend && connected?.assistant ? (
        <Button
          type="button"
          size="sm"
          variant="primary"
          data-send-button=""
          disabled={!canSendNow || disabled}
          onClick={sendMessage}
        >
          排队发送
        </Button>
      ) : (
        (!isRunning || allowRunningSend) && (
          <Button
            type="button"
            variant="primary"
            shape="circle"
            className="composerSendBtn"
            data-send-button=""
            aria-label={connected?.sendButtonLabel ?? "发送"}
            title={`${connected?.sendButtonLabel ?? "发送"}（${sendShortcut === "enter" ? "Enter" : "⌘/Ctrl+Enter"}）`}
            disabled={
              isRunning
                ? !hasContent || disabled || connected?.canSendOverride === false
                : !canSendNow
            }
            onClick={sendMessage}
          >
            <Icon name={isRunning && !connected?.assistant ? "undo-2" : "arrow-up"} size="sm" />
          </Button>
        )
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

        <motion.div className="composerAnchor" {...positionMotion}>
          {props.draftControls}
          {props.aboveComposer}
          {/* One waiting indicator, with no overlap during the handoff to the inline row. */}
          {showScrollToBottom && onScrollToBottom && (
            <div className="dockHeaderTraySlot composerHeaderTray" data-composer-header-tray="true">
              <button
                type="button"
                className="scrollToBottomBtn"
                aria-label="回到底部"
                title="回到底部"
                onClick={onScrollToBottom}
              >
                {props.waitingOffscreen ? (
                  <span className="threeDots typing" aria-hidden="true">
                    <span className="dot" />
                    <span className="dot" />
                    <span className="dot" />
                  </span>
                ) : (
                  <Icon name="arrow-down" size="sm" />
                )}
              </button>
            </div>
          )}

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
                    commands={
                      sessionKind === "coding"
                        ? () =>
                            sessionCommands(
                              connected,
                              isRunning,
                              usageSummary.showRing,
                              () => setContextOpen(true),
                              openUsage,
                            )
                        : undefined
                    }
                    reservedCommands={sessionKind === "coding" ? commandNames : undefined}
                    complete={connected.complete}
                    skillCatalog={connected.skillCatalog}
                    completeEmptyMessages={connected.completeEmptyMessages}
                    {...(connected.onPaste ? { onPaste: connected.onPaste } : {})}
                    onChange={(value) => onChangeDraft(value, value.length, value.length)}
                    onSubmit={sendMessage}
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
        {/* Footer status bar below composer: branch, device, generation speed and usage */}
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
                        <Icon name="git-branch" size="sm" motion="parent" />
                        <span>{branch}</span>
                      </span>
                    )}
                <span className="envTag" title={connected?.path}>
                  <MachineIcon target="current" size="sm" motion="parent" />
                  <span>{device}</span>
                </span>
              </>
            )}
          </div>

          {!connected?.hideUsage && (
            <div className="composerUsageArea">
              {sessionKind === "coding" && usage.generationSpeed && (
                <GenerationSpeedPopover speed={usage.generationSpeed} />
              )}
              {usageSummary.showRing || details ? (
                <Popover.Root
                  open={contextOpen}
                  onOpenChange={(open) => {
                    setContextOpen(open);
                    if (!open) setShowExactUsage(false);
                  }}
                >
                  <Popover.Trigger asChild>
                    {!usageSummary.showRing && details ? (
                      <button type="button" className="usageTextOnly" data-usage-ring="false">
                        {details.scope === "turn" ? "本轮用量" : "累计用量"}{" "}
                        {formatCompactTokens(details.totalTokens)}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="usageRingTrigger"
                        aria-label={`上下文用量 ${usageSummary.percent}%`}
                        title={`上下文用量 ${usageSummary.percent}%`}
                        data-usage-ring="true"
                        data-usage-percent={usageSummary.percent}
                        data-usage-tone={usageSummary.tone}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                          <circle cx="8" cy="8" r={ringRadius} className="usageRingTrack" />
                          <circle
                            cx="8"
                            cy="8"
                            r={ringRadius}
                            className="usageRingFill"
                            data-tone={usageSummary.tone}
                            strokeDasharray={ringCirc}
                            strokeDashoffset={ringDash}
                          />
                        </svg>
                      </button>
                    )}
                  </Popover.Trigger>
                  <Popover.Content
                    align="end"
                    side="top"
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onCloseAutoFocus={(e) => e.preventDefault()}
                  >
                    <button
                      type="button"
                      className="usagePopover"
                      data-usage-exact={showExactUsage ? "true" : "false"}
                      aria-pressed={showExactUsage}
                      title={showExactUsage ? "点击切换为简写单位" : "点击查看完整数值"}
                      onClick={() => setShowExactUsage((prev) => !prev)}
                    >
                      {usageSummary.showRing && (
                        <>
                          <strong>{usage.estimated ? "上下文占用（估算）" : "上下文占用"}</strong>
                          <span className="usageSummaryLine">
                            {formatUsageTokens(usageSummary.totalTokens)} /{" "}
                            {formatUsageTokens(usageSummary.capacityTokens)}（{usageSummary.percent}
                            %）
                          </span>
                        </>
                      )}
                      {usage.turnTokens !== undefined && (
                        <span className="usageCumulative">
                          {usageRow("本轮用量", usage.turnTokens)}
                          {details?.scope === "turn" && usageDetails}
                        </span>
                      )}
                      {usage.cumulativeTokens !== undefined && (
                        <span className="usageCumulative">
                          {usageRow("本次会话累计用量", usage.cumulativeTokens)}
                          {details?.scope === "session" && usageDetails}
                        </span>
                      )}
                    </button>
                  </Popover.Content>
                </Popover.Root>
              ) : (
                usage.cumulativeTokens !== undefined && (
                  <span className="usageTextOnly" data-usage-ring="false">
                    累计用量 {formatCompactTokens(usage.cumulativeTokens)}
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
