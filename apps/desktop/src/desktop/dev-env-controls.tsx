import { Button, DropdownMenu, Icon, Input, Popover } from "@koto/design";
import {
  type HandoffBrief,
  type HandoffSourceSummary,
  type HarnessId,
  RUNTIME_MODES,
  type RuntimeMode,
} from "@koto/protocol";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { copyText } from "../clipboard.ts";
import { HarnessMark, toolForHarnessId } from "../design/harness-meta.tsx";
import { Modal } from "../design/shared.tsx";
import {
  GROK_BUILD_MID_SESSION_LOCK_MESSAGE,
  resolveRuntimeModeForHarness,
  supportedRuntimeModesForHarness,
} from "../harness-permissions.ts";
import type { LocalView } from "../onboarding-types.ts";
import { runtimeNames, type SessionOptions } from "../session-actions.ts";
import { useCopyFeedback } from "../use-copy-feedback.ts";

export type DraftWorkspaceChoice =
  | { kind: "main" }
  | { kind: "existing"; worktreeId: string }
  | {
      kind: "new";
      createBranch: boolean;
      branch?: string | undefined;
      baseBranch?: string | undefined;
      runSetupCommand: boolean;
    };

export function workspaceChoiceFromDraft(
  composer?: Pick<NonNullable<LocalView["composer"]>, "worktreeId" | "createWorktree">,
): DraftWorkspaceChoice {
  if (composer?.worktreeId) {
    return { kind: "existing", worktreeId: composer.worktreeId };
  }
  if (composer?.createWorktree) {
    return {
      kind: "new",
      createBranch: composer.createWorktree.createBranch ?? true,
      branch: composer.createWorktree.branch,
      baseBranch: composer.createWorktree.baseBranch,
      runSetupCommand: composer.createWorktree.runSetupCommand ?? true,
    };
  }
  return { kind: "main" };
}

export function workspaceChoiceToPatch(
  choice: DraftWorkspaceChoice,
): Pick<SessionOptions, "worktreeId" | "createWorktree"> {
  if (choice.kind === "existing") {
    return { worktreeId: choice.worktreeId };
  }
  if (choice.kind === "new") {
    return {
      createWorktree: {
        createBranch: choice.createBranch,
        ...(choice.branch?.trim() ? { branch: choice.branch.trim() } : {}),
        ...(choice.createBranch && choice.baseBranch ? { baseBranch: choice.baseBranch } : {}),
        runSetupCommand: choice.runSetupCommand,
      },
    };
  }
  return {};
}

export function allowedRuntimeModes(ceiling?: RuntimeMode): readonly RuntimeMode[] {
  if (!ceiling) return RUNTIME_MODES;
  const maxIdx = RUNTIME_MODES.indexOf(ceiling);
  if (maxIdx < 0) return RUNTIME_MODES;
  return RUNTIME_MODES.slice(0, maxIdx + 1);
}

export function clampRuntimeMode(mode: RuntimeMode, ceiling?: RuntimeMode): RuntimeMode {
  const allowed = allowedRuntimeModes(ceiling);
  if (allowed.includes(mode)) return mode;
  return allowed.at(-1) ?? "approval-required";
}

export function PermissionPicker({
  value,
  ceiling,
  supportedModes,
  locked,
  lockedReason,
  blockedReason,
  disabled,
  side = "top",
  onChange,
}: {
  value: RuntimeMode;
  ceiling?: RuntimeMode | undefined;
  supportedModes?: readonly RuntimeMode[] | undefined;
  locked?: boolean | undefined;
  lockedReason?: string | undefined;
  blockedReason?: string | undefined;
  disabled?: boolean | undefined;
  side?: "top" | "bottom";
  onChange: (mode: RuntimeMode) => void;
}) {
  const modes = supportedModes && supportedModes.length > 0 ? supportedModes : RUNTIME_MODES;
  const resolution = resolveRuntimeModeForHarness(value, ceiling, {
    supportedRuntimeModes: modes,
  });
  const effective = resolution.mode ?? value;
  const allowed = new Set(resolution.allowed);
  const restricted = ceiling !== undefined && ceiling !== "full-access";
  const isBlocked = Boolean(blockedReason || !resolution.mode);
  const effectiveBlockedReason = blockedReason ?? resolution.blockedReason;
  const isLocked = Boolean(locked);
  const triggerDisabled = Boolean(disabled || isLocked || isBlocked);
  const triggerTitle = isLocked
    ? (lockedReason ?? GROK_BUILD_MID_SESSION_LOCK_MESSAGE)
    : isBlocked
      ? effectiveBlockedReason
      : restricted
        ? `当前权限：${runtimeNames[effective]}（权限上限：${runtimeNames[ceiling]}）`
        : `当前权限：${runtimeNames[effective]}`;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="envTag permissionPicker"
          data-permission-picker="true"
          data-runtime-mode={effective}
          data-runtime-ceiling={ceiling ?? "full-access"}
          data-permission-locked={isLocked ? "true" : undefined}
          data-permission-blocked={isBlocked ? "true" : undefined}
          disabled={triggerDisabled}
          aria-label={`执行权限：${isBlocked ? "权限上限不足" : runtimeNames[effective]}`}
          title={triggerTitle}
        >
          <Icon name={isLocked ? "lock" : "shield"} size="xs" />
          <span>{isBlocked ? "权限上限不足" : runtimeNames[effective]}</span>
          <Icon name="chevron-down" size="xs" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" side={side}>
        <DropdownMenu.Label>
          执行权限{restricted ? `（上限：${runtimeNames[ceiling]}）` : ""}
        </DropdownMenu.Label>
        {modes.map((mode) => {
          const permitted = allowed.has(mode);
          return (
            <DropdownMenu.Item
              key={mode}
              disabled={!permitted || triggerDisabled}
              onSelect={() => {
                if (permitted) onChange(mode);
              }}
            >
              <span>{runtimeNames[mode]}</span>
              {!permitted && <small className="deviceStatus">超出上限</small>}
              {mode === effective && <Icon name="check" size="xs" />}
            </DropdownMenu.Item>
          );
        })}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

const BRANCH_PAGE_SIZE = 10;

function isValidNewBranchName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith("-") || trimmed.endsWith("/") || trimmed.endsWith(".")) {
    return false;
  }
  return !/[\s~^:?*[\]\\]|\.\.|@\{/.test(trimmed);
}

function renderHighlightedBranch(name: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed) return name;
  const idx = name.toLowerCase().indexOf(trimmed.toLowerCase());
  if (idx < 0) return name;
  return (
    <>
      {name.slice(0, idx)}
      <mark className="branchMatchHighlight">{name.slice(idx, idx + trimmed.length)}</mark>
      {name.slice(idx + trimmed.length)}
    </>
  );
}

export function BranchSwitcher({
  branch,
  branches,
  checkouts = [],
  rootPath,
  isWorktree,
  inSession,
  side = "bottom",
  disabled,
  busy,
  onRefresh,
  onSelectBranch,
  onCreateBranch,
}: {
  branch: string;
  branches: readonly string[];
  checkouts?: readonly { branch: string; path: string }[];
  rootPath?: string;
  isWorktree?: boolean;
  inSession?: boolean;
  side?: "top" | "bottom";
  disabled?: boolean | undefined;
  busy?: boolean | undefined;
  onRefresh: () => void;
  onSelectBranch: (name: string) => void;
  onCreateBranch?: ((name: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [visibleCount, setVisibleCount] = useState(BRANCH_PAGE_SIZE);
  const [activeIndex, setActiveIndex] = useState(0);
  const confirmCopy = useCopyFeedback();
  const [creating, setCreating] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const createInputRef = useRef<HTMLInputElement>(null);
  const allBranches = useMemo(() => {
    const occupied = new Set(checkouts.map((c) => c.branch));
    return Array.from(new Set([branch, ...branches].filter((b) => b.trim().length > 0))).sort(
      (a, b) => Number(occupied.has(b)) - Number(occupied.has(a)),
    );
  }, [branch, branches, checkouts]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredBranches = useMemo(() => {
    if (!normalizedQuery) return allBranches;
    return allBranches.filter((name) => name.toLowerCase().includes(normalizedQuery));
  }, [allBranches, normalizedQuery]);

  const visibleBranches = filteredBranches.slice(0, visibleCount);
  const hasMore = filteredBranches.length > visibleBranches.length;
  const clampedIndex =
    visibleBranches.length > 0 ? Math.min(activeIndex, visibleBranches.length - 1) : -1;

  useEffect(() => {
    if (open && filteredBranches[clampedIndex])
      searchRef.current
        ?.closest(".branchMenu")
        ?.querySelectorAll<HTMLElement>(".branchMenuRow")
        [clampedIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [open, clampedIndex, filteredBranches]);
  const trimmedQuery = query.trim();
  const canQuickCreateFromQuery =
    Boolean(onCreateBranch) &&
    trimmedQuery.length > 0 &&
    isValidNewBranchName(trimmedQuery) &&
    !allBranches.some((b) => b.toLowerCase() === trimmedQuery.toLowerCase());

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    setLoadingMore(false);
    if (next) {
      setQuery("");
      setVisibleCount(BRANCH_PAGE_SIZE);
      setActiveIndex(0);
      setCreating(false);
      setNewBranchName("");
      onRefresh();
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  };

  const handleCopyBranch = (name: string) => {
    void confirmCopy(() => copyText(name));
  };

  const commitCreateBranch = (rawName: string) => {
    const trimmed = rawName.trim();
    if (!onCreateBranch || !isValidNewBranchName(trimmed)) return;
    onCreateBranch(trimmed);
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="envTag branchPicker"
          data-branch-picker="true"
          aria-label={`切换分支，当前为${branch}`}
          title={branch}
          disabled={disabled}
        >
          <Icon name="git-branch" size="sm" motion="parent" />
          <span>{branch}</span>
          {isWorktree && <small>工作树</small>}
          <Icon name="chevron-down" size="xs" motion="parent" />
        </button>
      </Popover.Trigger>
      <Popover.Content align="start" side={side} className="branchMenuPopover">
        <div className="branchMenu" data-branch-menu="true">
          <div className="branchMenuSearch">
            <Icon name="search" size="sm" />
            <input
              ref={searchRef}
              type="search"
              aria-label="搜索分支"
              placeholder="搜索分支..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLoadingMore(false);
                setVisibleCount(BRANCH_PAGE_SIZE);
                setActiveIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && visibleBranches.length > 0) {
                  e.preventDefault();
                  setActiveIndex((idx) => (idx + 1) % visibleBranches.length);
                } else if (e.key === "ArrowUp" && visibleBranches.length > 0) {
                  e.preventDefault();
                  setActiveIndex(
                    (idx) => (idx - 1 + visibleBranches.length) % visibleBranches.length,
                  );
                } else if (e.key === "Enter") {
                  if (clampedIndex >= 0) {
                    const target = visibleBranches[clampedIndex];
                    if (target && !busy) {
                      e.preventDefault();
                      if (target !== branch) onSelectBranch(target);
                      setOpen(false);
                    }
                  } else if (canQuickCreateFromQuery && !busy) {
                    e.preventDefault();
                    commitCreateBranch(trimmedQuery);
                  }
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="branchMenuSearchClear"
                aria-label="清除分支搜索"
                onClick={() => {
                  setQuery("");
                  setLoadingMore(false);
                  setVisibleCount(BRANCH_PAGE_SIZE);
                  setActiveIndex(0);
                  searchRef.current?.focus();
                }}
              >
                <Icon name="x" size="xs" />
              </button>
            )}
          </div>

          <div className="branchMenuList koto-scroll-area" role="listbox" aria-label="分支列表">
            {visibleBranches.length === 0 ? (
              <p className="branchMenuEmpty" role="status">
                无匹配分支
              </p>
            ) : (
              visibleBranches.map((name, idx) => {
                const isCurrent = name === branch;
                const tree = checkouts.find((c) => c.branch === name);
                const newSession = tree && !isCurrent && inSession;
                const prev = visibleBranches[idx - 1];
                const group = tree
                  ? idx === 0
                    ? "已有工作目录"
                    : undefined
                  : idx === 0 || checkouts.some((c) => c.branch === prev)
                    ? "其他分支"
                    : undefined;
                const isActive = idx === clampedIndex;
                return (
                  <div key={name}>
                    {group && checkouts.length > 0 && (
                      <div className="branchMenuHeading">{group}</div>
                    )}
                    <div
                      className={`branchMenuRow${isCurrent ? " isCurrent" : ""}${isActive ? " isActive" : ""}`}
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        className="branchMenuOption"
                        disabled={busy}
                        title={tree?.path ?? name}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => {
                          if (name !== branch) onSelectBranch(name);
                          setOpen(false);
                        }}
                      >
                        <span className="branchMenuName">
                          {renderHighlightedBranch(name, query)}
                        </span>
                        {tree && (
                          <small>
                            {newSession ? "新建对话" : tree.path === rootPath ? "主目录" : "工作树"}
                          </small>
                        )}
                      </button>
                      <button
                        type="button"
                        className="branchMenuCopyBtn"
                        aria-label={`复制分支名 ${name}`}
                        title="复制分支名"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCopyBranch(name);
                        }}
                      >
                        <Icon name="copy" size="xs" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {(hasMore || loadingMore || onCreateBranch) && (
            <div className="branchMenuFooter">
              {(hasMore || loadingMore) && (
                <button
                  type="button"
                  className="branchMenuFooterBtn isMuted"
                  aria-busy={loadingMore}
                  aria-disabled={loadingMore}
                  onClick={() => {
                    if (loadingMore || !hasMore) return;
                    setLoadingMore(true);
                    setActiveIndex(visibleBranches.length);
                    setVisibleCount((n) => n + BRANCH_PAGE_SIZE);
                  }}
                >
                  <span className="branchPageIcon" onAnimationEnd={() => setLoadingMore(false)}>
                    <Icon name="rotate-cw" size="sm" />
                  </span>
                  <span>加载更多</span>
                </button>
              )}
              {onCreateBranch &&
                (creating ? (
                  <form
                    className="branchCreateForm"
                    onSubmit={(e) => {
                      e.preventDefault();
                      commitCreateBranch(newBranchName);
                    }}
                  >
                    <Input
                      ref={createInputRef}
                      aria-label="新分支名"
                      placeholder="输入新分支名…"
                      value={newBranchName}
                      disabled={busy}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setCreating(false);
                          setNewBranchName("");
                          searchRef.current?.focus();
                        }
                      }}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      disabled={busy || !isValidNewBranchName(newBranchName)}
                    >
                      创建
                    </Button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="branchMenuFooterBtn"
                    disabled={busy}
                    onClick={() => {
                      if (canQuickCreateFromQuery) {
                        commitCreateBranch(trimmedQuery);
                      } else {
                        setCreating(true);
                        setNewBranchName(trimmedQuery);
                        requestAnimationFrame(() => createInputRef.current?.focus());
                      }
                    }}
                  >
                    <Icon name="plus" size="base" />
                    <span>
                      {canQuickCreateFromQuery ? `创建分支 “${trimmedQuery}”` : "创建分支"}
                    </span>
                  </button>
                ))}
            </div>
          )}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

export function RemoveWorktreeModal({
  worktree,
  projectId,
  targetKey,
  busy,
  conflictError,
  onCancel,
  onConfirm,
}: {
  worktree: { id: string; branch: string; path: string };
  projectId: string;
  targetKey: string | undefined;
  busy: boolean;
  conflictError?: string | undefined;
  onCancel: () => void;
  onConfirm: (force: boolean) => void;
}) {
  const [force, setForce] = useState(false);

  return (
    <Modal title="移除 Worktree" close={onCancel}>
      <div className="sessionDialogForm" data-remove-worktree-dialog="true">
        <p>
          确定要移除 Git Worktree「<strong>{worktree.branch || worktree.id}</strong>」吗？
        </p>
        <p className="note workspacePathMono">{worktree.path}</p>
        {conflictError && (
          <div className="warning" role="alert">
            {conflictError}
          </div>
        )}
        <label className="deleteWorktreeOption">
          <input
            type="checkbox"
            checked={force}
            disabled={busy}
            onChange={(e) => setForce(e.currentTarget.checked)}
          />
          <span>强制移除（即使包含未提交更改也继续删除目录）</span>
        </label>
        <div className="dialogActions">
          <Button type="button" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={busy}
            data-remove-worktree={worktree.id}
            data-project-id={projectId}
            data-target-key={targetKey}
            data-force-remove-worktree={force ? "true" : "false"}
            onClick={() => onConfirm(force)}
          >
            {force ? "确认强制移除" : "确认移除 Worktree"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export interface HandoffLineageTarget {
  readonly machineId: string;
  readonly projectId?: string | undefined;
  readonly sessionId: string;
  readonly title: string;
  readonly tool?: string | undefined;
  readonly machineName?: string | undefined;
}

export function HandoffLineageBanner({
  source,
  brief,
  downstream,
  parentEntry,
  downstreamEntries,
  dispatchedAssistantName,
  onJumpSession,
  onJumpTarget,
  onJumpAssistant,
}: {
  source?: HandoffSourceSummary | undefined;
  brief?: HandoffBrief | undefined;
  downstream?: readonly { sessionId: string; title: string; tool: string }[] | undefined;
  parentEntry?: HandoffLineageTarget | undefined;
  downstreamEntries?: readonly HandoffLineageTarget[] | undefined;
  dispatchedAssistantName?: string | undefined;
  onJumpSession: (sessionId: string) => void;
  onJumpTarget?: ((target: HandoffLineageTarget) => void) | undefined;
  onJumpAssistant?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const resolvedParent: HandoffLineageTarget | undefined =
    parentEntry ??
    (source
      ? {
          machineId: source.machineId ?? "",
          projectId: source.projectId,
          sessionId: source.sessionId,
          title: source.title,
          tool: toolForHarnessId(source.harnessId),
          machineName: source.machineName,
        }
      : undefined);
  const resolvedDownstream: readonly HandoffLineageTarget[] =
    downstreamEntries ??
    downstream?.map((child) => ({
      machineId: "",
      sessionId: child.sessionId,
      title: child.title,
      tool: child.tool,
    })) ??
    [];

  if (!resolvedParent && !brief && resolvedDownstream.length === 0 && !dispatchedAssistantName) {
    return null;
  }

  function jump(target: HandoffLineageTarget) {
    if (onJumpTarget && target.machineId) onJumpTarget(target);
    else onJumpSession(target.sessionId);
  }

  return (
    <section
      className="handoffLineageCard"
      data-handoff-lineage="true"
      aria-label="会话来源与交接摘要"
    >
      {dispatchedAssistantName && (
        <div className="handoffLineageRow" data-dispatched-origin="true">
          <span className="handoffBadge">
            <Icon name="sparkles" size="xs" />
            <span>{dispatchedAssistantName}派发</span>
          </span>
          {onJumpAssistant && (
            <div className="handoffLineageActions">
              <Button
                size="sm"
                variant="quiet"
                data-jump-assistant-origin="true"
                onClick={onJumpAssistant}
              >
                前往{dispatchedAssistantName}会话
              </Button>
            </div>
          )}
        </div>
      )}
      {resolvedParent && (
        <div className="handoffLineageRow">
          <span className="handoffBadge">
            <Icon name="arrow-left-right" size="xs" />
            <span>
              交接自 · {resolvedParent.machineName ? `${resolvedParent.machineName} / ` : ""}
              {resolvedParent.title}
              {resolvedParent.tool ? `（${resolvedParent.tool}）` : ""}
            </span>
          </span>
          <div className="handoffLineageActions">
            <Button
              size="sm"
              variant="quiet"
              data-handoff-jump-source={resolvedParent.sessionId}
              onClick={() => jump(resolvedParent)}
            >
              查看原历史
            </Button>
            {brief && (
              <Button
                size="sm"
                variant="quiet"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                {expanded ? "收起交接摘要" : "核对交接摘要"}
              </Button>
            )}
          </div>
        </div>
      )}
      {brief && expanded && (
        <div className="handoffBriefBody" data-handoff-brief-body="true">
          <div className="handoffBriefMeta">
            <span>来源目录：{brief.sourceCwd}</span>
            {brief.sourceBranch && <span>来源分支：{brief.sourceBranch}</span>}
            <span>
              工作区状态：
              {brief.workspace.isDirty
                ? `有 ${brief.workspace.changedFilesCount} 个未提交改动`
                : "工作区干净"}
            </span>
          </div>
          {brief.note && <p className="handoffBriefNote">交接备注：{brief.note}</p>}
          <pre className="handoffBriefPrompt koto-scroll-area">{brief.renderedPrompt}</pre>
        </div>
      )}
      {resolvedDownstream.length > 0 && (
        <div className="handoffDownstreamRow">
          <span className="handoffDownstreamLabel">下游交接：</span>
          {resolvedDownstream.map((child) => (
            <Button
              key={`${child.machineId}:${child.sessionId}`}
              size="sm"
              variant="quiet"
              data-handoff-jump-child={child.sessionId}
              onClick={() => jump(child)}
            >
              {child.machineName ? `${child.machineName} / ` : ""}
              {child.title}
              {child.tool ? `（${child.tool}）` : ""}
            </Button>
          ))}
        </div>
      )}
    </section>
  );
}

export function HarnessSwitchHandoffModal({
  sourceTitle,
  sourceHarnessId,
  sourceCwd,
  sourceBranch,
  harnesses,
  initialTargetHarnessId,
  initialModelId,
  workspaceOptions,
  maxRuntimeMode,
  defaultRuntimeMode,
  preview,
  busy,
  onClose,
  onCreateBlank,
  onRequestPreview,
  onConfirmHandoff,
}: {
  sourceTitle: string;
  sourceHarnessId: string;
  sourceCwd: string;
  sourceBranch?: string | undefined;
  harnesses: LocalView["harnesses"];
  initialTargetHarnessId?: HarnessId | undefined;
  initialModelId?: string | undefined;
  workspaceOptions: LocalView["workspaceOptions"];
  maxRuntimeMode?: RuntimeMode | undefined;
  defaultRuntimeMode: RuntimeMode;
  preview?: HandoffBrief | undefined;
  busy: boolean;
  onClose: () => void;
  onCreateBlank: (targetHarnessId: HarnessId, modelId?: string) => void;
  onRequestPreview: (input: {
    targetHarnessId: HarnessId;
    useMainWorkspace?: boolean;
    worktreeId?: string;
    createWorktree?: SessionOptions["createWorktree"];
    note?: string;
  }) => void;
  onConfirmHandoff: (input: {
    targetHarnessId: HarnessId;
    model?: string;
    runtimeMode: RuntimeMode;
    useMainWorkspace?: boolean;
    worktreeId?: string;
    createWorktree?: SessionOptions["createWorktree"];
    note?: string;
    autoStartTurn: boolean;
  }) => void;
}) {
  const readyHarnesses = useMemo(
    () => harnesses.filter((h) => h.id !== "acp" && !h.unavailable && h.models.length > 0),
    [harnesses],
  );
  const fallbackTarget =
    readyHarnesses.find((h) => h.id === initialTargetHarnessId) ??
    readyHarnesses.find((h) => h.id !== sourceHarnessId) ??
    readyHarnesses[0];

  const [mode, setMode] = useState<"handoff" | "blank">("handoff");
  const [targetHarnessId, setTargetHarnessId] = useState<HarnessId>(
    (fallbackTarget?.id as HarnessId | undefined) ?? "codex",
  );
  const selectedHarness = readyHarnesses.find((h) => h.id === targetHarnessId);
  const targetCaps = useMemo(
    () => ({
      harnessId: targetHarnessId,
      supportedRuntimeModes: selectedHarness?.capabilities?.supportedRuntimeModes,
      canSwitchRuntimeMode: selectedHarness?.capabilities?.canSwitchRuntimeMode,
    }),
    [
      targetHarnessId,
      selectedHarness?.capabilities?.supportedRuntimeModes,
      selectedHarness?.capabilities?.canSwitchRuntimeMode,
    ],
  );
  const supportedTargetModes = useMemo(
    () => supportedRuntimeModesForHarness(targetCaps),
    [targetCaps],
  );
  const [modelId, setModelId] = useState<string>(
    initialModelId ?? selectedHarness?.defaultModel ?? selectedHarness?.models[0]?.id ?? "",
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(() => {
    const initial = resolveRuntimeModeForHarness(defaultRuntimeMode, maxRuntimeMode, targetCaps);
    return initial.mode ?? clampRuntimeMode(defaultRuntimeMode, maxRuntimeMode);
  });
  const permissionResolution = useMemo(
    () => resolveRuntimeModeForHarness(runtimeMode, maxRuntimeMode, targetCaps),
    [runtimeMode, maxRuntimeMode, targetCaps],
  );
  const effectiveRuntimeMode = permissionResolution.mode ?? runtimeMode;
  const permissionBlockedReason = permissionResolution.blockedReason;
  useEffect(() => {
    if (permissionResolution.mode && permissionResolution.mode !== runtimeMode) {
      setRuntimeMode(permissionResolution.mode);
    }
  }, [permissionResolution.mode, runtimeMode]);
  const [workspaceMode, setWorkspaceMode] = useState<"inherit" | "main" | "existing" | "new">(
    "inherit",
  );
  const [worktreeId, setWorktreeId] = useState<string>(workspaceOptions?.worktrees[0]?.id ?? "");
  const [newBranch, setNewBranch] = useState("");
  const [baseBranch, setBaseBranch] = useState(
    workspaceOptions?.currentBranch ?? workspaceOptions?.branches[0] ?? "",
  );
  const handoffBranchInputId = useId();
  const handoffNoteInputId = useId();
  const [note, setNote] = useState("");
  const [autoStartTurn, setAutoStartTurn] = useState(true);
  const onRequestPreviewRef = useRef(onRequestPreview);
  onRequestPreviewRef.current = onRequestPreview;

  const workspaceSpec = useMemo(() => {
    if (workspaceMode === "main") return { useMainWorkspace: true as const };
    if (workspaceMode === "existing" && worktreeId) return { worktreeId };
    if (workspaceMode === "new") {
      return {
        createWorktree: {
          createBranch: true,
          ...(newBranch.trim() ? { branch: newBranch.trim() } : {}),
          ...(baseBranch ? { baseBranch } : {}),
          runSetupCommand: true,
        },
      };
    }
    return {};
  }, [workspaceMode, worktreeId, newBranch, baseBranch]);

  useEffect(() => {
    if (mode !== "handoff") return;
    onRequestPreviewRef.current({
      targetHarnessId,
      ...workspaceSpec,
    });
  }, [mode, targetHarnessId, workspaceSpec]);

  return (
    <Modal title="切换智能体或交接会话" close={onClose} wide>
      <div className="handoffDialog" data-handoff-dialog="true">
        <div className="handoffModeTabs" role="tablist" aria-label="切换方式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "handoff"}
            className={`handoffModeTab ${mode === "handoff" ? "active" : ""}`}
            onClick={() => setMode("handoff")}
          >
            <Icon name="arrow-left-right" size="sm" />
            <span>携带上下文交接</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "blank"}
            className={`handoffModeTab ${mode === "blank" ? "active" : ""}`}
            onClick={() => setMode("blank")}
          >
            <Icon name="plus" size="sm" />
            <span>新建空白会话</span>
          </button>
        </div>

        <p className="note">
          当前会话「<strong>{sourceTitle}</strong>」（{toolForHarnessId(sourceHarnessId)}
          ）的原历史将完整保留。
          {mode === "handoff"
            ? "交接会生成结构化摘要并在目标智能体开启派生会话，附带来源血缘链接。"
            : "将以目标智能体新建一条空白会话，不携带当前对话历史。"}
        </p>

        <div className="handoffFormGrid">
          <label className="workspaceField">
            <span>目标智能体</span>
            <select
              aria-label="目标智能体"
              value={targetHarnessId}
              disabled={busy}
              onChange={(e) => {
                const nextId = e.currentTarget.value as HarnessId;
                setTargetHarnessId(nextId);
                const nextH = readyHarnesses.find((h) => h.id === nextId);
                setModelId(nextH?.defaultModel ?? nextH?.models[0]?.id ?? "");
              }}
            >
              {readyHarnesses.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                  {h.id === sourceHarnessId ? "（当前）" : ""}
                </option>
              ))}
            </select>
          </label>

          {selectedHarness && selectedHarness.models.length > 0 && (
            <label className="workspaceField">
              <span>目标模型</span>
              <select
                aria-label="目标模型"
                value={modelId}
                disabled={busy}
                onChange={(e) => setModelId(e.currentTarget.value)}
              >
                {selectedHarness.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {mode === "handoff" && (
          <>
            <div className="handoffFormGrid">
              <label className="workspaceField">
                <span>目标工作目录</span>
                <select
                  aria-label="目标工作目录"
                  value={workspaceMode}
                  disabled={busy}
                  onChange={(e) =>
                    setWorkspaceMode(
                      e.currentTarget.value as "inherit" | "main" | "existing" | "new",
                    )
                  }
                >
                  <option value="inherit">沿用当前目录（{sourceBranch || sourceCwd}）</option>
                  <option value="main">项目原目录</option>
                  {workspaceOptions?.git && workspaceOptions.worktrees.length > 0 && (
                    <option value="existing">选择已有 Worktree</option>
                  )}
                  {workspaceOptions?.git && <option value="new">新建独立 Worktree</option>}
                </select>
              </label>

              <div className="workspaceField">
                <span>执行权限</span>
                <PermissionPicker
                  value={effectiveRuntimeMode}
                  ceiling={maxRuntimeMode}
                  supportedModes={supportedTargetModes}
                  blockedReason={permissionBlockedReason}
                  disabled={busy}
                  side="bottom"
                  onChange={setRuntimeMode}
                />
              </div>
            </div>
            {permissionBlockedReason && (
              <p className="warning" role="alert" data-handoff-ceiling-blocked="true">
                {permissionBlockedReason}
              </p>
            )}

            {workspaceMode === "existing" && workspaceOptions?.worktrees.length ? (
              <label className="workspaceField">
                <span>已有 Worktree</span>
                <select
                  aria-label="选择已有 Worktree"
                  value={worktreeId}
                  disabled={busy}
                  onChange={(e) => setWorktreeId(e.currentTarget.value)}
                >
                  {workspaceOptions.worktrees.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.branch} · {w.path}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {workspaceMode === "new" && workspaceOptions?.git ? (
              <div className="handoffFormGrid">
                <label className="workspaceField">
                  <span>基础分支</span>
                  <select
                    aria-label="交接基础分支"
                    value={baseBranch}
                    disabled={busy}
                    onChange={(e) => setBaseBranch(e.currentTarget.value)}
                  >
                    {workspaceOptions.branches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="workspaceField" htmlFor={handoffBranchInputId}>
                  <span>新分支名</span>
                  <Input
                    id={handoffBranchInputId}
                    aria-label="交接新分支名"
                    placeholder="留空自动命名"
                    value={newBranch}
                    disabled={busy}
                    onChange={(e) => setNewBranch(e.currentTarget.value)}
                  />
                </label>
              </div>
            ) : null}

            <label className="workspaceField" htmlFor={handoffNoteInputId}>
              <span>交接备注（可选）</span>
              <Input
                id={handoffNoteInputId}
                aria-label="交接备注"
                placeholder="补充希望下一个智能体重点关注的事项…"
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.currentTarget.value)}
              />
            </label>

            <label className="deleteWorktreeOption">
              <input
                type="checkbox"
                checked={autoStartTurn}
                disabled={busy}
                onChange={(e) => setAutoStartTurn(e.currentTarget.checked)}
              />
              <span>交接后立即让目标智能体读取摘要并继续</span>
            </label>

            <div className="handoffPreviewBox" data-handoff-preview="true">
              <div className="handoffPreviewHead">
                <strong>
                  <HarnessMark tool={targetHarnessId} size={14} decorative /> 交接摘要预览
                </strong>
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={busy}
                  onClick={() =>
                    onRequestPreview({
                      targetHarnessId,
                      ...workspaceSpec,
                      ...(note.trim() ? { note: note.trim() } : {}),
                    })
                  }
                >
                  刷新摘要
                </Button>
              </div>
              {preview ? (
                <>
                  <div className="handoffBriefMeta">
                    <span>来源：{preview.sourceTitle}</span>
                    <span>目录：{preview.sourceCwd}</span>
                    <span>
                      {preview.workspace.isDirty
                        ? `未提交更改：${preview.workspace.changedFilesCount} 个文件`
                        : "工作区干净"}
                    </span>
                  </div>
                  <pre className="handoffBriefPrompt koto-scroll-area">
                    {preview.renderedPrompt}
                  </pre>
                </>
              ) : (
                <p className="note">正在生成交接摘要预览…</p>
              )}
            </div>
          </>
        )}

        {mode === "blank" && permissionBlockedReason && (
          <p className="warning" role="alert" data-handoff-ceiling-blocked="true">
            {permissionBlockedReason}
          </p>
        )}

        <div className="dialogActions">
          <Button type="button" disabled={busy} onClick={onClose}>
            取消
          </Button>
          {mode === "blank" ? (
            <Button
              type="button"
              variant="primary"
              disabled={busy || !selectedHarness || Boolean(permissionBlockedReason)}
              data-confirm-blank-switch="true"
              onClick={() => onCreateBlank(targetHarnessId, modelId || undefined)}
            >
              新建空白会话
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              disabled={
                busy ||
                !selectedHarness ||
                Boolean(permissionBlockedReason) ||
                !permissionResolution.mode
              }
              data-confirm-handoff="true"
              onClick={() => {
                if (!permissionResolution.mode) return;
                onConfirmHandoff({
                  targetHarnessId,
                  ...(modelId ? { model: modelId } : {}),
                  runtimeMode: permissionResolution.mode,
                  ...workspaceSpec,
                  ...(note.trim() ? { note: note.trim() } : {}),
                  autoStartTurn,
                });
              }}
            >
              生成摘要并交接
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
