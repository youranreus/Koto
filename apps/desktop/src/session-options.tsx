import {
  Button,
  CascadeMenu,
  type CascadeMenuItem,
  ChoiceGroup,
  DropdownMenu,
  Icon,
  type IconName,
  Input,
  Select,
} from "@koto/design";
import { useOrderedHarnesses } from "./design/harness-order.ts";
import {
  canSwitchRuntimeModeForHarness,
  GROK_BUILD_MID_SESSION_LOCK_MESSAGE,
  resolveRuntimeModeForHarness,
} from "./harness-permissions.ts";
import styles from "./onboarding.module.css";
import type { LocalView, OnboardingProps } from "./onboarding-types.ts";
import { runtimeNames, type SessionOptions } from "./session-actions.ts";

export interface Draft extends SessionOptions {
  pastedTexts?: string[] | undefined;
  prompt: string;
  harnessId?: string | undefined;
  model?: string | undefined;
}

export function Choice({
  label,
  value,
  items,
  onChange,
  disabled = false,
  variant = "field",
}: {
  label: string;
  value: string;
  items: { id: string; name: string; icon?: IconName }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  variant?: "field" | "composer" | "settings";
}) {
  const compact = variant === "composer";
  return (
    <span className={compact ? styles.compactSelect : undefined}>
      {variant === "field" && `${label} `}
      <Select.Root disabled={disabled} value={value} onValueChange={onChange}>
        <Select.Trigger aria-label={label} className={compact ? styles.composerTrigger : undefined}>
          <Select.Value placeholder="请选择" />
          <Select.Icon asChild>
            <Icon name="chevron-down" size="xs" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Content
          align={variant === "settings" ? "end" : "start"}
          className={variant === "settings" ? "settingsSelectMenu" : ""}
        >
          {items.map((item) => (
            <Select.Item key={item.id} value={item.id}>
              {variant === "settings" ? (
                item.name
              ) : (
                <span className={styles.selectItemRow}>
                  {item.icon && <Icon name={item.icon} size="sm" />}
                  <span className={styles.triggerClip}>{item.name}</span>
                </span>
              )}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </span>
  );
}

const runtimeIcons = {
  "approval-required": "shield",
  "auto-accept-edits": "pencil",
  auto: "terminal",
  "full-access": "laugh",
} satisfies Record<keyof typeof runtimeNames, IconName>;

export function thinkingLevelName(id: string, label: string) {
  return label.trim() && !/\p{Script=Han}/u.test(label) ? label.trim() : id;
}

export function RuntimeModeSelect({
  variant = "composer",
  view,
  projectId,
  sessionId,
  draft,
  update,
  disabled,
  act,
}: {
  variant?: "composer" | "settings";
  view: LocalView;
  projectId: string;
  sessionId: string | undefined;
  draft: Draft;
  update: (next: Draft) => void;
  disabled: boolean;
  act: NonNullable<OnboardingProps["onSessionAction"]>;
}) {
  const strategy = sessionId ? view.strategy : undefined;
  const selected = strategy ?? draft;
  if (sessionId && !strategy) return null;
  const activeHarnessId = strategy?.harnessId ?? draft.harnessId;
  const catalogHarness = view.harnesses.find((h) => h.id === activeHarnessId);
  const caps = {
    harnessId: activeHarnessId,
    supportedRuntimeModes:
      strategy?.capabilities?.supportedRuntimeModes ??
      catalogHarness?.capabilities?.supportedRuntimeModes,
    canSwitchRuntimeMode:
      strategy?.capabilities?.canSwitchRuntimeMode ??
      catalogHarness?.capabilities?.canSwitchRuntimeMode,
  };
  const locked = Boolean(sessionId && !canSwitchRuntimeModeForHarness(caps));
  const resolution = resolveRuntimeModeForHarness(
    selected.runtimeMode ?? (activeHarnessId === "cursor" ? undefined : "approval-required"),
    view.maxRuntimeMode,
    caps,
  );
  const currentMode = selected.runtimeMode ?? resolution.mode ?? "approval-required";
  if (locked) {
    return (
      <span
        className={variant === "composer" ? styles.compactSelect : undefined}
        data-permission-locked="true"
        title={GROK_BUILD_MID_SESSION_LOCK_MESSAGE}
      >
        <Choice
          variant={variant}
          label="执行权限"
          disabled
          value={currentMode}
          items={[
            {
              id: currentMode,
              name: runtimeNames[currentMode],
              icon: runtimeIcons[currentMode],
            },
          ]}
          onChange={() => {}}
        />
        <small className={styles.contextHint}>{GROK_BUILD_MID_SESSION_LOCK_MESSAGE}</small>
      </span>
    );
  }
  if (!resolution.mode) {
    return (
      <span
        className={variant === "composer" ? styles.compactSelect : undefined}
        data-permission-blocked="true"
        title={resolution.blockedReason}
      >
        <Choice
          variant={variant}
          label="执行权限"
          disabled
          value={currentMode}
          items={[
            {
              id: currentMode,
              name: runtimeNames[currentMode],
              icon: runtimeIcons[currentMode],
            },
          ]}
          onChange={() => {}}
        />
        {resolution.blockedReason && (
          <small className={styles.contextHint} role="alert">
            {resolution.blockedReason}
          </small>
        )}
      </span>
    );
  }
  const allowedModes = resolution.allowed;
  const clampedMode = resolution.mode;
  return (
    <Choice
      variant={variant}
      label="执行权限"
      disabled={disabled}
      value={clampedMode}
      items={allowedModes.map((id) => ({
        id,
        name: runtimeNames[id],
        icon: runtimeIcons[id],
      }))}
      onChange={(id) => {
        if (!Object.hasOwn(runtimeNames, id)) return;
        const runtimeMode = id as keyof typeof runtimeNames;
        if (!allowedModes.includes(runtimeMode)) return;
        if (sessionId) act({ kind: "strategy", projectId, sessionId, runtimeMode });
        else update({ ...draft, runtimeMode });
      }}
    />
  );
}

export function ModelCascadeSelector({
  view,
  projectId,
  sessionId,
  draft,
  update,
  disabled,
  act,
}: {
  view: LocalView;
  projectId: string;
  sessionId: string | undefined;
  draft: Draft;
  update: (next: Draft) => void;
  disabled: boolean;
  act?: OnboardingProps["onSessionAction"];
}) {
  const orderedHarnesses = useOrderedHarnesses(view.harnesses);
  if (sessionId) {
    const strategy = view.strategy;
    if (!strategy || !act) return null;
    const tool = view.harnesses.find((h) => h.id === strategy.harnessId);
    if (!tool) return null;
    const currentModel = tool.models.find((m) => m.id === (strategy.model ?? tool.defaultModel));
    const activeLevels = strategy.levels.length ? strategy.levels : (currentModel?.levels ?? []);
    const levelObj = activeLevels.find((l) => l.value === strategy.thinkingLevel);
    const levelLabel = levelObj ? thinkingLevelName(levelObj.value, levelObj.label) : undefined;

    const items: CascadeMenuItem[] = tool.models.length
      ? tool.models.map((m) => {
          const isCurrentModel = m.id === currentModel?.id;
          const modelLevels =
            isCurrentModel && strategy.levels.length ? strategy.levels : (m.levels ?? []);
          const children: CascadeMenuItem[] | undefined = modelLevels.length
            ? modelLevels.map((level) => ({
                id: level.value,
                label: thinkingLevelName(level.value, level.label),
                mark: {
                  kind: "radio",
                  checked: isCurrentModel && strategy.thinkingLevel === level.value,
                },
                onSelect: () =>
                  act({
                    kind: "strategy",
                    projectId,
                    sessionId,
                    ...(isCurrentModel ? {} : { model: m.id }),
                    thinkingLevel: level.value,
                  }),
              }))
            : undefined;
          return {
            id: m.id,
            label: m.name,
            mark: { kind: "radio", checked: isCurrentModel },
            onSelect: () => act({ kind: "strategy", projectId, sessionId, model: m.id }),
            ...(children ? { children } : {}),
          };
        })
      : activeLevels.map((level) => ({
          id: level.value,
          label: thinkingLevelName(level.value, level.label),
          mark: { kind: "radio", checked: strategy.thinkingLevel === level.value },
          onSelect: () =>
            act({ kind: "strategy", projectId, sessionId, thinkingLevel: level.value }),
        }));

    if (items.length === 0) return null;
    const triggerText = [currentModel?.name ?? tool.name, levelLabel].filter(Boolean).join(" · ");
    return (
      <CascadeMenu
        label="模型与思考深度"
        side="top"
        align="end"
        disabled={disabled}
        triggerClassName={styles.cascadeTrigger}
        trigger={
          <>
            <Icon name="cpu" size="xs" />
            <span className={styles.cascadeLabel}>{triggerText}</span>
            <Icon name="chevron-down" size="xs" />
          </>
        }
        items={items}
      />
    );
  }

  // New session: 3-level CascadeMenu (智能体 → 模型 → 思考深度)
  const pastedTexts = draft.pastedTexts ?? [];
  const selectedHarness = view.harnesses.find(
    (item) => item.id === draft.harnessId && !item.unavailable,
  );
  const selectedModel = selectedHarness?.models.find(
    (m) => m.id === (draft.model ?? selectedHarness.defaultModel),
  );
  const selectedLevel = (selectedModel?.levels ?? []).find((l) => l.value === draft.thinkingLevel);
  const levelLabel = selectedLevel
    ? thinkingLevelName(selectedLevel.value, selectedLevel.label)
    : undefined;

  const items: CascadeMenuItem[] = orderedHarnesses.map((h) => {
    const isHarness = h.id === selectedHarness?.id;
    const resolvedMode = resolveRuntimeModeForHarness(draft.runtimeMode, view.maxRuntimeMode, {
      harnessId: h.id,
      supportedRuntimeModes: h.capabilities?.supportedRuntimeModes,
      canSwitchRuntimeMode: h.capabilities?.canSwitchRuntimeMode,
    }).mode;
    const runtimeModePatch =
      resolvedMode !== undefined &&
      (draft.runtimeMode !== undefined
        ? resolvedMode !== draft.runtimeMode
        : resolvedMode !== "approval-required")
        ? { runtimeMode: resolvedMode }
        : {};
    const modelChildren: CascadeMenuItem[] | undefined =
      !h.unavailable && h.models.length
        ? [
            {
              id: "__default__",
              label: "默认",
              mark: { kind: "radio" as const, checked: isHarness && !draft.model },
              onSelect: () =>
                update({
                  ...draft,
                  pastedTexts,
                  harnessId: h.id,
                  ...runtimeModePatch,
                  model: undefined,
                  thinkingLevel: undefined,
                }),
            },
            ...h.models.map((m) => {
              const isModel = isHarness && draft.model === m.id;
              const levels = m.levels ?? [];
              const levelChildren: CascadeMenuItem[] | undefined = levels.length
                ? [
                    {
                      id: "@default",
                      label: "默认",
                      mark: { kind: "radio" as const, checked: isModel && !draft.thinkingLevel },
                      onSelect: () =>
                        update({
                          ...draft,
                          pastedTexts,
                          harnessId: h.id,
                          ...runtimeModePatch,
                          model: m.id,
                          thinkingLevel: undefined,
                        }),
                    },
                    ...levels.map((level) => ({
                      id: level.value,
                      label: thinkingLevelName(level.value, level.label),
                      mark: {
                        kind: "radio" as const,
                        checked: isModel && draft.thinkingLevel === level.value,
                      },
                      onSelect: () =>
                        update({
                          ...draft,
                          pastedTexts,
                          harnessId: h.id,
                          ...runtimeModePatch,
                          model: m.id,
                          thinkingLevel: level.value,
                        }),
                    })),
                  ]
                : undefined;
              return {
                id: m.id,
                label: m.name,
                mark: { kind: "radio" as const, checked: isModel },
                onSelect: () =>
                  update({
                    ...draft,
                    pastedTexts,
                    harnessId: h.id,
                    ...runtimeModePatch,
                    model: m.id,
                    thinkingLevel: undefined,
                  }),
                ...(levelChildren ? { children: levelChildren } : {}),
              };
            }),
          ]
        : undefined;
    return {
      id: h.id,
      label: h.name,
      disabled: Boolean(h.unavailable),
      ...(h.unavailable ? { detail: h.unavailable } : {}),
      mark: { kind: "radio", checked: isHarness },
      onSelect: h.unavailable
        ? undefined
        : () =>
            update({
              ...draft,
              pastedTexts,
              harnessId: h.id,
              ...runtimeModePatch,
              model: undefined,
              thinkingLevel: undefined,
            }),
      ...(modelChildren ? { children: modelChildren } : {}),
    };
  });

  const triggerText = selectedHarness
    ? [
        selectedHarness.name,
        draft.model ? (selectedModel?.name ?? draft.model) : "默认",
        levelLabel,
      ]
        .filter(Boolean)
        .join(" · ")
    : view.harnesses.length === 0
      ? "暂无可用智能体"
      : "选择智能体";

  return (
    <CascadeMenu
      label="模型与思考深度"
      side="top"
      align="end"
      disabled={disabled || view.harnesses.length === 0}
      triggerClassName={styles.cascadeTrigger}
      trigger={
        <>
          <Icon name="cpu" size="xs" />
          <span className={styles.cascadeLabel}>{triggerText}</span>
          <Icon name="chevron-down" size="xs" />
        </>
      }
      items={items}
    />
  );
}

export function WorkspaceOptionsEditor({
  compact = false,
  cwd,
  draft,
  options,
  change,
  disabled,
  load,
}: {
  compact?: boolean;
  cwd?: string | undefined;
  draft: Draft;
  options: LocalView["workspaceOptions"];
  change: (patch: Partial<Draft>) => void;
  disabled: boolean;
  load: () => void;
}) {
  const create = draft.createWorktree;
  if (!compact) {
    const value = create ? "new" : draft.worktreeId ? "existing" : "main";
    return (
      <div className={styles.workspaceControls}>
        <ChoiceGroup.Root
          aria-label="工作目录"
          disabled={disabled}
          value={value}
          onValueChange={(kind) => {
            if (kind === "main") change({ worktreeId: undefined, createWorktree: undefined });
            if (kind === "new")
              change({ worktreeId: undefined, createWorktree: { createBranch: true } });
            if (kind === "existing" && options?.worktrees[0])
              change({ worktreeId: options.worktrees[0].id, createWorktree: undefined });
          }}
        >
          <ChoiceGroup.Item value="main">主目录</ChoiceGroup.Item>
          <ChoiceGroup.Item value="new">新建 Worktree</ChoiceGroup.Item>
          {(draft.worktreeId || !!options?.worktrees.length) && (
            <ChoiceGroup.Item value="existing">已有 Worktree</ChoiceGroup.Item>
          )}
        </ChoiceGroup.Root>
        {!options && (
          <Button size="sm" variant="quiet" disabled={disabled} onClick={load}>
            读取分支和 Worktree
          </Button>
        )}
        {draft.worktreeId && (
          <Choice
            label="已有 Worktree"
            disabled={disabled}
            value={draft.worktreeId}
            items={
              options?.worktrees.map((w) => ({ id: w.id, name: `${w.branch} · ${w.path}` })) ?? []
            }
            onChange={(worktreeId) => change({ worktreeId })}
          />
        )}
        {create && (
          <div className={styles.worktreeDetails}>
            {options && !options.git && (
              <p role="status">该项目不是 Git 仓库，无法创建 Worktree。请切换到主目录。</p>
            )}
            <ChoiceGroup.Root
              aria-label="分支"
              disabled={disabled}
              value={create.createBranch === false ? "existing" : "new"}
              onValueChange={(kind) =>
                change({
                  createWorktree: {
                    createBranch: kind === "new",
                    runSetupCommand: create.runSetupCommand,
                  },
                })
              }
            >
              <ChoiceGroup.Item value="new">新建分支</ChoiceGroup.Item>
              <ChoiceGroup.Item value="existing">已有分支</ChoiceGroup.Item>
            </ChoiceGroup.Root>
            {create.createBranch !== false && options?.branches.length ? (
              <Choice
                label="基准分支"
                value={create.baseBranch ?? ""}
                items={options.branches.map((id) => ({ id, name: id }))}
                disabled={disabled}
                onChange={(baseBranch) => change({ createWorktree: { ...create, baseBranch } })}
              />
            ) : null}
            {create.createBranch === false && options?.branches.length ? (
              <Choice
                label="分支名"
                value={create.branch ?? ""}
                items={options.branches.map((id) => ({ id, name: id }))}
                disabled={disabled}
                onChange={(branch) => change({ createWorktree: { ...create, branch } })}
              />
            ) : (
              <Input
                aria-label="分支名"
                disabled={disabled}
                value={create.branch ?? ""}
                placeholder={create.createBranch === false ? "分支名" : "留空自动命名"}
                onChange={(e) =>
                  change({
                    createWorktree: {
                      ...create,
                      branch: e.currentTarget.value.trim() ? e.currentTarget.value : undefined,
                    },
                  })
                }
              />
            )}
            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={create.runSetupCommand !== false}
                onChange={(e) =>
                  change({
                    createWorktree: { ...create, runSetupCommand: e.currentTarget.checked },
                  })
                }
              />
              运行项目初始化命令
            </label>
          </div>
        )}
      </div>
    );
  }
  const selectedWorktree = draft.worktreeId
    ? options?.worktrees.find((w) => w.id === draft.worktreeId)
    : undefined;
  const isWorktree = Boolean(create || draft.worktreeId);
  const workspaceLabel = create
    ? "新建 Worktree"
    : draft.worktreeId
      ? selectedWorktree?.branch
        ? `Worktree · ${selectedWorktree.branch}`
        : "已有 Worktree"
      : "主工作区";
  const activePath = selectedWorktree?.path ?? cwd ?? options?.path;
  const defaultBranch = options?.branches[0];

  return (
    <>
      <DropdownMenu.Root
        onOpenChange={(open) => {
          if (open && !options && !disabled) load();
        }}
      >
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className={styles.contextButton}
            data-workspace-trigger=""
            data-workspace-kind=""
            aria-label="工作区"
            title={activePath}
            disabled={disabled}
          >
            <Icon name={isWorktree ? "git-fork" : "folder"} size="xs" />
            <span className={styles.contextClip}>{workspaceLabel}</span>
            <Icon name="chevron-down" size="xs" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content side="top" align="start">
          <DropdownMenu.Item
            onSelect={() => change({ worktreeId: undefined, createWorktree: undefined })}
          >
            <Icon name="folder" size="sm" />
            <span>主工作区</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() =>
              change({ worktreeId: undefined, createWorktree: { createBranch: true } })
            }
          >
            <Icon name="git-fork" size="sm" />
            <span>新建 Worktree</span>
          </DropdownMenu.Item>
          {options?.worktrees.length ? (
            <>
              <DropdownMenu.Separator />
              {options.worktrees.map((w) => (
                <DropdownMenu.Item
                  key={w.id}
                  title={w.path}
                  onSelect={() => change({ worktreeId: w.id, createWorktree: undefined })}
                >
                  <Icon name="git-fork" size="sm" />
                  <span>{w.branch || w.path}</span>
                </DropdownMenu.Item>
              ))}
            </>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Root>

      {create ? (
        <>
          <span className={styles.contextBranchEdit}>
            <Icon name="git-branch" size="xs" />
            <input
              type="text"
              className={styles.contextBranchInput}
              aria-label="分支名"
              disabled={disabled}
              value={create.branch ?? ""}
              placeholder={create.createBranch === false ? "分支名" : "自动命名分支"}
              onChange={(e) =>
                change({
                  createWorktree: {
                    ...create,
                    branch: e.currentTarget.value.trim() ? e.currentTarget.value : undefined,
                  },
                })
              }
            />
          </span>
          <DropdownMenu.Root
            onOpenChange={(open) => {
              if (open && !options && !disabled) load();
            }}
          >
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className={styles.contextButton}
                aria-label="分支选项"
                disabled={disabled}
              >
                <span className={styles.contextClip}>
                  {create.createBranch === false
                    ? "已有分支"
                    : create.baseBranch
                      ? `基于 ${create.baseBranch}`
                      : "新建分支"}
                </span>
                <Icon name="chevron-down" size="xs" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content side="top" align="start">
              <DropdownMenu.Item
                onSelect={() =>
                  change({
                    createWorktree: {
                      ...create,
                      createBranch: true,
                    },
                  })
                }
              >
                <span>新建分支</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() =>
                  change({
                    createWorktree: {
                      ...create,
                      createBranch: false,
                      baseBranch: undefined,
                    },
                  })
                }
              >
                <span>已有分支</span>
              </DropdownMenu.Item>
              {options?.branches.length ? (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Label>
                    {create.createBranch === false ? "选择已有分支" : "基准分支"}
                  </DropdownMenu.Label>
                  {options.branches.map((branch) => (
                    <DropdownMenu.Item
                      key={branch}
                      onSelect={() =>
                        change({
                          createWorktree:
                            create.createBranch === false
                              ? { ...create, branch }
                              : { ...create, baseBranch: branch },
                        })
                      }
                    >
                      <Icon name="git-branch" size="sm" />
                      <span>{branch}</span>
                    </DropdownMenu.Item>
                  ))}
                </>
              ) : null}
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onSelect={() =>
                  change({
                    createWorktree: {
                      ...create,
                      runSetupCommand: create.runSetupCommand === false,
                    },
                  })
                }
              >
                <span>{create.runSetupCommand !== false ? "✓ " : ""}运行项目初始化命令</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          {options && !options.git && (
            <span role="status" className={styles.contextHint}>
              该项目不是 Git 仓库，无法创建 Worktree
            </span>
          )}
        </>
      ) : selectedWorktree?.branch ? (
        <span className={styles.contextItem} data-session-branch="">
          <Icon name="git-branch" size="xs" />
          <span className={styles.contextClip}>{selectedWorktree.branch}</span>
        </span>
      ) : defaultBranch ? (
        <span className={styles.contextItem} data-session-branch="">
          <Icon name="git-branch" size="xs" />
          <span className={styles.contextClip}>{defaultBranch}</span>
        </span>
      ) : null}
    </>
  );
}
