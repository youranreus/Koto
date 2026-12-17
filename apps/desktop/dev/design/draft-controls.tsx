import { DropdownMenu, Icon } from "@koto/design";
import type { SessionLocation } from "../../src/session-directory.ts";

type Root = SessionLocation["projects"][number];

export function DraftControls({
  locations,
  location,
  projectId,
  branch,
  disabled,
  choose,
  add,
  tool,
}: {
  locations: SessionLocation[];
  location: SessionLocation;
  projectId: string;
  branch?: string | undefined;
  disabled?: boolean;
  choose: (machine: SessionLocation, root: Root) => void;
  add?: (() => void) | undefined;
  tool?: { value: "Codex" | "Claude"; change: (value: "Codex" | "Claude") => void };
}) {
  const project = location.projects.find((p) => p.id === projectId);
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
        <DropdownMenu.Content align="start" side="bottom">
          {location.projects.map((p) => (
            <DropdownMenu.Item key={p.id} onSelect={() => choose(location, p)}>
              <span className="draftRoot">
                <span>{p.name}</span>
                <small className="draftPath">{p.path}</small>
              </span>
              {p.id === projectId && <Icon name="check" size="xs" />}
            </DropdownMenu.Item>
          ))}
          {add && (
            <DropdownMenu.Item onSelect={add}>
              <Icon name="folder-plus" size="sm" />
              添加项目文件夹
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {branch && (
        <span className="envTag" title={branch}>
          <Icon name="git-branch" size="xs" />
          <span className="draftLabel">{branch}</span>
        </span>
      )}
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
              disabled={!m.online || !m.projects.length}
              onSelect={() => {
                if (m.machineId === location.machineId) return;
                const root = m.projects.find((p) => p.path === project?.path) ?? m.projects[0];
                if (root) choose(m, root);
              }}
            >
              {m.machine}
              {!m.online ? " · 离线" : !m.projects.length ? " · 暂无项目" : ""}
              {m.machineId === location.machineId && <Icon name="check" size="xs" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {tool && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="envTag" type="button" aria-label="选择编码工具">
              {tool.value}
              <Icon name="chevron-down" size="xs" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="start">
            {(["Codex", "Claude"] as const).map((name) => (
              <DropdownMenu.Item key={name} onSelect={() => tool.change(name)}>
                {name}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      )}
    </div>
  );
}
