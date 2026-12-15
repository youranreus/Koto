import { Button, ChoiceGroup, Icon, type IconName, Input, Select } from "@koto/design";
import styles from "./onboarding.module.css";
import type { LocalView, OnboardingProps } from "./onboarding-types.ts";
import { runtimeNames, type SessionOptions } from "./session-actions.ts";

export interface Draft extends SessionOptions {
  pastedTexts?: string[] | undefined;
  prompt: string;
  harnessId?: string | undefined;
  model?: string | undefined;
}

function Choice({
  label,
  value,
  items,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  items: { id: string; name: string; icon?: IconName }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <span>
      {label}{" "}
      <Select.Root disabled={disabled} value={value} onValueChange={onChange}>
        <Select.Trigger aria-label={label}>
          <Select.Value placeholder="请选择" />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content>
          {items.map((item) => (
            <Select.Item key={item.id} value={item.id}>
              {item.icon && <Icon name={item.icon} size="sm" />} {item.name}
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
const levelNames = new Map([
  ["low", "低"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "极高"],
  ["minimal", "最低"],
  ["max", "最高"],
  ["default", "默认"],
  ["adaptive", "自适应"],
  ["none", "关闭"],
]);
export function thinkingLevelName(id: string, label: string) {
  return levelNames.get(id) ?? (label.trim() && label !== id ? label : "其他档位");
}
export function SessionOptionsEditor({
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
  act: NonNullable<OnboardingProps["onSessionAction"]>;
}) {
  const strategy = sessionId ? view.strategy : undefined;
  const selected = strategy ?? draft;
  const tool = view.harnesses.find((h) => h.id === selected.harnessId);
  const model = tool?.models.find((m) => m.id === (selected.model ?? tool.defaultModel));
  const levels = strategy?.levels.length ? strategy.levels : (model?.levels ?? []);
  const mode = selected.runtimeMode ?? "approval-required";
  const options = view.workspaceOptions;
  const change = (patch: Partial<Draft>) => update({ ...draft, runtimeMode: mode, ...patch });
  if (sessionId && !strategy) return null;
  return (
    <>
      {tool && (
        <div className={styles.actions}>
          {strategy && sessionId && tool.models.length > 0 && (
            <Choice
              label="模型"
              disabled={disabled}
              value={model?.id ?? ""}
              items={tool.models.map(({ id, name }) => ({ id, name }))}
              onChange={(model) => act({ kind: "strategy", projectId, sessionId, model })}
            />
          )}
          {!!levels.length && (
            <Choice
              label="思考深度"
              disabled={disabled}
              value={selected.thinkingLevel ?? (strategy ? "" : "@default")}
              items={[
                ...(!strategy ? [{ id: "@default", name: "默认" }] : []),
                ...levels.map(({ value: id, label }) => ({
                  id,
                  name: thinkingLevelName(id, label),
                })),
              ]}
              onChange={(thinkingLevel) =>
                sessionId
                  ? act({ kind: "strategy", projectId, sessionId, thinkingLevel })
                  : change({
                      thinkingLevel: thinkingLevel === "@default" ? undefined : thinkingLevel,
                    })
              }
            />
          )}
          <Choice
            label="执行权限"
            disabled={disabled}
            value={mode}
            items={Object.entries(runtimeNames).map(([id, name]) => ({
              id,
              name,
              icon: runtimeIcons[id as keyof typeof runtimeNames],
            }))}
            onChange={(id) => {
              if (!Object.hasOwn(runtimeNames, id)) return;
              const runtimeMode = id as keyof typeof runtimeNames;
              if (sessionId) act({ kind: "strategy", projectId, sessionId, runtimeMode });
              else change({ runtimeMode });
            }}
          />
        </div>
      )}
      {strategy?.settled && <p>会话已完成，发送消息后将重新打开。</p>}
      {!sessionId && (
        <WorkspaceOptionsEditor
          draft={draft}
          options={options}
          change={change}
          disabled={disabled}
          load={() => act({ kind: "workspaceOptions", projectId })}
        />
      )}
    </>
  );
}

export function WorkspaceOptionsEditor({
  draft,
  options,
  change,
  disabled,
  load,
}: {
  draft: Draft;
  options: LocalView["workspaceOptions"];
  change: (patch: Partial<Draft>) => void;
  disabled: boolean;
  load: () => void;
}) {
  const create = draft.createWorktree;
  const value = create ? "new" : draft.worktreeId ? "existing" : "main";
  return (
    <div className={styles.actions}>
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
        <Button size="sm" disabled={disabled} onClick={load}>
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
        <>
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
          <label>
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
        </>
      )}
    </div>
  );
}
