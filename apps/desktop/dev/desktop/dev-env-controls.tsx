import { Button, DropdownMenu, Icon, Input, Popover } from "@koto/design";
import {
  type HandoffBrief,
  type HandoffSourceSummary,
  type HarnessId,
  RUNTIME_MODES,
  type RuntimeMode,
} from "@koto/protocol";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { LocalView } from "../../src/onboarding-types.ts";
import { runtimeNames, type SessionOptions } from "../../src/session-actions.ts";
import { HarnessMark, toolForHarnessId } from "../design/harness-meta.tsx";
import { Modal } from "../design/shared.tsx";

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
  disabled,
  side = "top",
  onChange,
}: {
  value: RuntimeMode;
  ceiling?: RuntimeMode | undefined;
  disabled?: boolean | undefined;
  side?: "top" | "bottom";
  onChange: (mode: RuntimeMode) => void;
}) {
  const effective = clampRuntimeMode(value, ceiling);
  const allowed = new Set(allowedRuntimeModes(ceiling));
  const restricted = ceiling !== undefined && ceiling !== "full-access";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="envTag permissionPicker"
          data-permission-picker="true"
          data-runtime-mode={effective}
          data-runtime-ceiling={ceiling ?? "full-access"}
          disabled={disabled}
          aria-label={`执行权限：${runtimeNames[effective]}`}
          title={
            restricted
              ? `当前权限：${runtimeNames[effective]}（权限上限：${runtimeNames[ceiling]}）`
              : `当前权限：${runtimeNames[effective]}`
          }
        >
          <Icon name="shield" size="xs" />
          <span>{runtimeNames[effective]}</span>
          <Icon name="chevron-down" size="xs" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" side={side}>
        <DropdownMenu.Label>
          执行权限{restricted ? `（上限：${runtimeNames[ceiling]}）` : ""}
        </DropdownMenu.Label>
        {RUNTIME_MODES.map((mode) => {
          const permitted = allowed.has(mode);
          return (
            <DropdownMenu.Item
              key={mode}
              disabled={!permitted || disabled}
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

export function WorkspaceTargetPicker({
  projectPath,
  options,
  value,
  disabled,
  onRefresh,
  onChange,
  onRequestRemoveWorktree,
}: {
  projectPath: string;
  options: LocalView["workspaceOptions"];
  value: DraftWorkspaceChoice;
  disabled?: boolean | undefined;
  onRefresh: () => void;
  onChange: (next: DraftWorkspaceChoice) => void;
  onRequestRemoveWorktree?:
    | ((wt: { id: string; branch: string; path: string }) => void)
    | undefined;
}) {
  const [open, setOpen] = useState(false);
  const newBranchInputId = useId();
  const isGit = options?.git ?? false;
  const worktrees = options?.worktrees ?? [];
  const branches = options?.branches ?? [];
  const existingWt =
    value.kind === "existing" ? worktrees.find((w) => w.id === value.worktreeId) : undefined;

  const triggerLabel =
    value.kind === "existing" && existingWt
      ? `Worktree · ${existingWt.branch || "已选"}`
      : value.kind === "new"
        ? value.branch?.trim()
          ? `新建 Worktree · ${value.branch.trim()}`
          : value.baseBranch
            ? `新建 Worktree（基于 ${value.baseBranch}）`
            : "新建 Worktree"
        : isGit && options?.currentBranch
          ? `原目录 · ${options.currentBranch}`
          : "原目录";

  const resolvedPathTitle =
    value.kind === "existing" && existingWt
      ? existingWt.path
      : value.kind === "new"
        ? `将在 ${projectPath} 的新 Worktree 中执行`
        : projectPath;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onRefresh();
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className="envTag workspaceTargetTrigger"
          data-workspace-target-trigger="true"
          data-workspace-kind={value.kind}
          disabled={disabled}
          aria-label={`选择工作目录，当前为${triggerLabel}`}
          title={resolvedPathTitle}
        >
          <Icon name={value.kind === "main" ? "folder" : "git-fork"} size="xs" />
          <span>{triggerLabel}</span>
          <Icon name="chevron-down" size="xs" />
        </button>
      </Popover.Trigger>
      <Popover.Content align="start" side="bottom">
        <div className="workspacePopover" data-workspace-popover="true">
          <div className="workspacePopoverSection">
            <span className="workspacePopoverTitle">工作目录</span>
            <button
              type="button"
              className={`workspaceOptionRow ${value.kind === "main" ? "selected" : ""}`}
              data-workspace-option="main"
              onClick={() => {
                onChange({ kind: "main" });
                setOpen(false);
              }}
            >
              <Icon name="folder" size="sm" />
              <div className="workspaceOptionText">
                <strong>
                  项目原目录{isGit && options?.currentBranch ? ` · ${options.currentBranch}` : ""}
                </strong>
                <small>{projectPath}</small>
              </div>
              {value.kind === "main" && <Icon name="check" size="xs" />}
            </button>
            {options && !isGit && (
              <p className="workspaceNonGitNote" role="status">
                当前项目不是 Git 仓库，将直接使用项目原目录发起会话。
              </p>
            )}
          </div>

          {isGit && (
            <>
              {worktrees.length > 0 && (
                <div className="workspacePopoverSection">
                  <span className="workspacePopoverTitle">已有 Worktree</span>
                  {worktrees.map((wt) => {
                    const selected = value.kind === "existing" && value.worktreeId === wt.id;
                    return (
                      <div key={wt.id} className="workspaceWorktreeRow">
                        <button
                          type="button"
                          className={`workspaceOptionRow ${selected ? "selected" : ""}`}
                          data-workspace-option={`existing:${wt.id}`}
                          onClick={() => {
                            onChange({ kind: "existing", worktreeId: wt.id });
                            setOpen(false);
                          }}
                        >
                          <Icon name="git-fork" size="sm" />
                          <div className="workspaceOptionText">
                            <strong>{wt.branch || "Worktree"}</strong>
                            <small>{wt.path}</small>
                          </div>
                          {selected && <Icon name="check" size="xs" />}
                        </button>
                        {onRequestRemoveWorktree && (
                          <button
                            type="button"
                            className="workspaceRemoveBtn"
                            aria-label={`移除 Worktree ${wt.branch || wt.id}`}
                            title="移除此 Worktree…"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpen(false);
                              onRequestRemoveWorktree(wt);
                            }}
                          >
                            <Icon name="trash" size="xs" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="workspacePopoverSection">
                <span className="workspacePopoverTitle">新建 Worktree</span>
                <button
                  type="button"
                  className={`workspaceOptionRow ${value.kind === "new" ? "selected" : ""}`}
                  data-workspace-option="new"
                  onClick={() => {
                    if (value.kind !== "new") {
                      onChange({
                        kind: "new",
                        createBranch: true,
                        baseBranch: options?.currentBranch ?? branches[0],
                        runSetupCommand: true,
                      });
                    }
                  }}
                >
                  <Icon name="git-branch" size="sm" />
                  <div className="workspaceOptionText">
                    <strong>从指定分支新建独立 Worktree</strong>
                    <small>隔离改动，不影响项目原目录</small>
                  </div>
                  {value.kind === "new" && <Icon name="check" size="xs" />}
                </button>

                {value.kind === "new" && (
                  <div className="workspaceNewForm" data-new-worktree-form="true">
                    <div className="workspaceModeToggle">
                      <button
                        type="button"
                        aria-pressed={value.createBranch}
                        className={value.createBranch ? "active" : ""}
                        onClick={() =>
                          onChange({
                            ...value,
                            createBranch: true,
                            baseBranch: value.baseBranch ?? options?.currentBranch ?? branches[0],
                          })
                        }
                      >
                        新建分支
                      </button>
                      <button
                        type="button"
                        aria-pressed={!value.createBranch}
                        className={!value.createBranch ? "active" : ""}
                        onClick={() =>
                          onChange({
                            ...value,
                            createBranch: false,
                            branch: value.branch ?? branches[0],
                            baseBranch: undefined,
                          })
                        }
                      >
                        检出已有分支
                      </button>
                    </div>

                    {value.createBranch ? (
                      <>
                        {branches.length > 0 && (
                          <label className="workspaceField">
                            <span>基础分支</span>
                            <select
                              aria-label="基础分支"
                              value={
                                value.baseBranch ?? options?.currentBranch ?? branches[0] ?? ""
                              }
                              onChange={(e) =>
                                onChange({ ...value, baseBranch: e.currentTarget.value })
                              }
                            >
                              {branches.map((b) => (
                                <option key={b} value={b}>
                                  {b}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        <label className="workspaceField" htmlFor={newBranchInputId}>
                          <span>新分支名</span>
                          <Input
                            id={newBranchInputId}
                            aria-label="新分支名"
                            placeholder="留空自动命名"
                            value={value.branch ?? ""}
                            onChange={(e) =>
                              onChange({
                                ...value,
                                branch: e.currentTarget.value || undefined,
                              })
                            }
                          />
                        </label>
                      </>
                    ) : (
                      <label className="workspaceField">
                        <span>目标分支</span>
                        <select
                          aria-label="目标分支"
                          value={value.branch ?? branches[0] ?? ""}
                          onChange={(e) => onChange({ ...value, branch: e.currentTarget.value })}
                        >
                          {branches.map((b) => (
                            <option key={b} value={b}>
                              {b}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <label className="deleteWorktreeOption">
                      <input
                        type="checkbox"
                        checked={value.runSetupCommand}
                        onChange={(e) =>
                          onChange({ ...value, runSetupCommand: e.currentTarget.checked })
                        }
                      />
                      <span>创建后运行项目初始化命令</span>
                    </label>
                    <div className="dialogActions">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => setOpen(false)}
                      >
                        完成
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </>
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

export function HandoffLineageBanner({
  source,
  brief,
  downstream,
  onJumpSession,
}: {
  source?: HandoffSourceSummary | undefined;
  brief?: HandoffBrief | undefined;
  downstream?: readonly { sessionId: string; title: string; tool: string }[] | undefined;
  onJumpSession: (sessionId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!source && !brief && (!downstream || downstream.length === 0)) return null;

  return (
    <section className="handoffLineageCard" data-handoff-lineage="true" aria-label="交接来源与摘要">
      {source && (
        <div className="handoffLineageRow">
          <span className="handoffBadge">
            <Icon name="arrow-left-right" size="xs" />
            <span>
              交接自 · {source.title}（{toolForHarnessId(source.harnessId)}）
            </span>
          </span>
          <div className="handoffLineageActions">
            <Button
              size="sm"
              variant="quiet"
              data-handoff-jump-source={source.sessionId}
              onClick={() => onJumpSession(source.sessionId)}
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
      {downstream && downstream.length > 0 && (
        <div className="handoffDownstreamRow">
          <span className="handoffDownstreamLabel">下游交接：</span>
          {downstream.map((child) => (
            <Button
              key={child.sessionId}
              size="sm"
              variant="quiet"
              data-handoff-jump-child={child.sessionId}
              onClick={() => onJumpSession(child.sessionId)}
            >
              {child.title}（{child.tool}）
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
  const [modelId, setModelId] = useState<string>(
    initialModelId ?? selectedHarness?.defaultModel ?? selectedHarness?.models[0]?.id ?? "",
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(() =>
    clampRuntimeMode(defaultRuntimeMode, maxRuntimeMode),
  );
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
                  value={runtimeMode}
                  ceiling={maxRuntimeMode}
                  disabled={busy}
                  side="bottom"
                  onChange={setRuntimeMode}
                />
              </div>
            </div>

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

        <div className="dialogActions">
          <Button type="button" disabled={busy} onClick={onClose}>
            取消
          </Button>
          {mode === "blank" ? (
            <Button
              type="button"
              variant="primary"
              disabled={busy || !selectedHarness}
              data-confirm-blank-switch="true"
              onClick={() => onCreateBlank(targetHarnessId, modelId || undefined)}
            >
              新建空白会话
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              disabled={busy || !selectedHarness}
              data-confirm-handoff="true"
              onClick={() =>
                onConfirmHandoff({
                  targetHarnessId,
                  ...(modelId ? { model: modelId } : {}),
                  runtimeMode,
                  ...workspaceSpec,
                  ...(note.trim() ? { note: note.trim() } : {}),
                  autoStartTurn,
                })
              }
            >
              生成摘要并交接
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
