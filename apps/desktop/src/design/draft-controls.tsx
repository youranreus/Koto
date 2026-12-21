import { DropdownMenu, Icon } from "@koto/design";
import type { ReactNode } from "react";
import type { SessionLocation } from "../session-directory.ts";
import { HarnessMark } from "./harness-meta.tsx";
import type { Tool } from "./scenes.ts";

type Root = SessionLocation["projects"][number];

export interface DraftToolOption {
  readonly id: string;
  readonly label: string;
  readonly tool: Tool;
  readonly disabled?: boolean | undefined;
  readonly note?: string | undefined;
}

export function DraftControls({
  locations,
  location,
  projectId,
  branch,
  extra,
  disabled,
  choose,
  reconnect,
  add,
  tool,
}: {
  locations: SessionLocation[];
  location: SessionLocation;
  projectId: string;
  branch?: ReactNode;
  extra?: ReactNode;
  disabled?: boolean;
  reconnect?: (() => void) | undefined;
  choose: (machine: SessionLocation, root?: Root) => void;
  add?: (() => void) | undefined;
  tool?: {
    value: Tool;
    change: (value: Tool) => void;
    options?: readonly DraftToolOption[] | undefined;
  };
}) {
  const project = location.projects.find((p) => p.id === projectId);
  function projectItem(machine: SessionLocation, root: Root) {
    return (
      <DropdownMenu.Item key={root.id} title={root.path} onSelect={() => choose(machine, root)}>
        <Icon name="folder" size="sm" />
        <span className="draftLabel">{root.name}</span>
        {machine.machineId === location.machineId && root.id === projectId && (
          <Icon name="check" size="xs" />
        )}
      </DropdownMenu.Item>
    );
  }
  return (
    <div className="draftControls">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            className="envTag"
            type="button"
            disabled={disabled}
            aria-label="选择项目"
            title={project?.path}
          >
            <span className="draftLabel">{project?.name ?? "选择项目"}</span>
            <Icon name="chevron-down" size="xs" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" side="bottom" className="draftProjectMenu">
          <DropdownMenu.Label className="draftSection">项目</DropdownMenu.Label>
          {location.projects.map((root) => projectItem(location, root))}
          <DropdownMenu.Separator />
          <DropdownMenu.Label className="draftSection">工作区</DropdownMenu.Label>
          {locations.map((machine) =>
            machine.needsConnection ? (
              <DropdownMenu.Item key={machine.machineId} onSelect={() => choose(machine)}>
                {machine.machine} · 连接并加载项目
              </DropdownMenu.Item>
            ) : (
              <DropdownMenu.Sub key={machine.machineId}>
                <DropdownMenu.SubTrigger disabled={!machine.online || !machine.projects.length}>
                  <Icon name="laptop" size="sm" />
                  <span className="draftLabel">{machine.machine}</span>
                </DropdownMenu.SubTrigger>
                <DropdownMenu.SubContent className="draftProjectMenu">
                  {machine.projects.map((root) => projectItem(machine, root))}
                </DropdownMenu.SubContent>
              </DropdownMenu.Sub>
            ),
          )}
          {add && (
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger>
                <Icon name="folder-open" size="sm" />
                使用现有项目…
              </DropdownMenu.SubTrigger>
              <DropdownMenu.SubContent className="draftProjectMenu">
                <DropdownMenu.Item onSelect={add}>
                  <Icon name="folder-plus" size="sm" />
                  添加现有文件夹
                </DropdownMenu.Item>
              </DropdownMenu.SubContent>
            </DropdownMenu.Sub>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {branch}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className="envTag" type="button" disabled={disabled} aria-label="选择机器">
            <Icon name="laptop" size="sm" />
            <span className="draftLabel">{location.machine}</span>
            <Icon name="chevron-down" size="xs" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" side="bottom">
          {locations.map((m) => (
            <DropdownMenu.Item
              key={m.machineId}
              disabled={!m.online || (!m.needsConnection && !m.projects.length)}
              onSelect={() => {
                if (m.machineId === location.machineId) return;
                if (m.needsConnection) return choose(m);
                const root = m.projects.find((p) => p.path === project?.path) ?? m.projects[0];
                if (root) choose(m, root);
              }}
            >
              <span className="draftLabel">
                {m.machine}
                {!m.online
                  ? ` · ${m.unavailable ?? "离线"}`
                  : !m.needsConnection && !m.projects.length
                    ? " · 暂无项目"
                    : ""}
              </span>
              {m.machineId === location.machineId && <Icon name="check" size="xs" />}
            </DropdownMenu.Item>
          ))}
          {reconnect && <DropdownMenu.Item onSelect={reconnect}>重连 Hub</DropdownMenu.Item>}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {tool && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              className="envTag"
              type="button"
              disabled={disabled}
              aria-label="选择编码智能体"
            >
              <HarnessMark tool={tool.value} size={13} decorative />
              <span>
                {tool.options?.find((opt) => opt.tool === tool.value)?.label ?? tool.value}
              </span>
              <Icon name="chevron-down" size="xs" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="start">
            {(
              tool.options ?? [
                { id: "codex", label: "Codex", tool: "Codex" as Tool },
                { id: "claude", label: "Claude Code", tool: "Claude" as Tool },
                { id: "antigravity", label: "Antigravity", tool: "Antigravity" as Tool },
              ]
            ).map((opt) => (
              <DropdownMenu.Item
                key={opt.id}
                disabled={opt.disabled}
                onSelect={() => tool.change(opt.tool)}
              >
                <HarnessMark tool={opt.tool} size={14} decorative />
                <span className="draftLabel">{opt.label}</span>
                {opt.note && <small className="deviceStatus">{opt.note}</small>}
                {opt.tool === tool.value && <Icon name="check" size="xs" />}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      )}
      {extra}
    </div>
  );
}
