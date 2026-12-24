import { DropdownMenu, Icon, MachineIcon } from "@koto/design";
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
  connecting,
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
  connecting?: boolean | undefined;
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
  const projectLabel = project?.name ?? (connecting ? "加载项目中…" : "选择项目");
  return (
    <div className="draftControls">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className="envTag" type="button" disabled={disabled} aria-label="选择设备">
            <MachineIcon target={location} size="sm" />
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
                const root =
                  m.projects.find((p) => p.path === project?.path) ??
                  (project?.name ? m.projects.find((p) => p.name === project.name) : undefined) ??
                  m.projects[0];
                if (root) choose(m, root);
              }}
            >
              <MachineIcon target={m} size="sm" />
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
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            className="envTag"
            type="button"
            disabled={disabled || connecting || (!location.projects.length && !add)}
            aria-label="选择项目"
            title={project?.path}
          >
            <span className="draftLabel">{projectLabel}</span>
            <Icon name="chevron-down" size="xs" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" side="bottom" className="draftProjectMenu">
          <DropdownMenu.Label className="draftSection">项目</DropdownMenu.Label>
          {location.projects.length ? (
            location.projects.map((root) => projectItem(location, root))
          ) : (
            <DropdownMenu.Item disabled>暂无项目</DropdownMenu.Item>
          )}
          {add && (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={add}>
                <Icon name="folder-plus" size="sm" />
                添加项目文件夹
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {branch}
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
                { id: "cursor", label: "Grok Build", tool: "Grok Build" as Tool },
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
