import { DropdownMenu, Icon } from "@koto/design";
import type { ReactNode } from "react";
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
  branch?: ReactNode;
  disabled?: boolean;
  choose: (machine: SessionLocation, root: Root) => void;
  add?: (() => void) | undefined;
  tool?: { value: "Codex" | "Claude"; change: (value: "Codex" | "Claude") => void };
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
          {locations.map((machine) => (
            <DropdownMenu.Sub key={machine.machineId}>
              <DropdownMenu.SubTrigger disabled={!machine.online || !machine.projects.length}>
                <Icon name="laptop" size="sm" />
                <span className="draftLabel">{machine.machine}</span>
              </DropdownMenu.SubTrigger>
              <DropdownMenu.SubContent className="draftProjectMenu">
                {machine.projects.map((root) => projectItem(machine, root))}
              </DropdownMenu.SubContent>
            </DropdownMenu.Sub>
          ))}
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
