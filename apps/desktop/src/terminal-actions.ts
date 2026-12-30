import { createHash } from "node:crypto";
import { join } from "node:path";
import { type LocalClient, PrivateJsonFile } from "@koto/client-core";
import { workspacePath } from "./file-access.ts";
import {
  type RunAction,
  type Script,
  type TerminalRequest,
  validAction,
} from "./terminal-access.ts";

function digest(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
export function manifestActions(text: string): RunAction[] {
  const { scripts, packageManager } = JSON.parse(text);
  const manager = typeof packageManager === "string" ? packageManager.split("@")[0] : "";
  const tool = manager && ["pnpm", "yarn", "bun", "npm"].includes(manager) ? manager : "npm";
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return [];
  return Object.keys(scripts)
    .sort()
    .filter(
      (name) =>
        /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,254}$/.test(name) && typeof scripts[name] === "string",
    )
    .map((name) => ({ name, command: `${tool} run ${name}`, directory: "" }));
}
export function runOptions(action: RunAction) {
  const dir = action.directory.replace(/^\.\//, "");
  if (!dir || dir === ".") return { runCommand: action.command };
  if (!workspacePath(dir)) throw Error("invalid_directory");
  return { cwd: dir, runCommand: action.command };
}
export async function terminalAction(
  client: LocalClient,
  root: string,
  pairing: string | undefined,
  r: TerminalRequest,
  current: () => boolean,
): Promise<Script[] | undefined> {
  const { sessionId: sid } = r;
  const term = client.terminals;
  const panel = term.list(sid);
  const size = { cols: 80, rows: 24 };
  if (!current()) throw Error("obsolete");
  switch (r.kind) {
    case "link":
      throw Error("wrong_channel");
    case "toggle":
      if (panel.items.length) term.layout(sid, { collapsed: !panel.collapsed });
      else await term.open(sid, size);
      return;
    case "open":
      await term.open(sid, size);
      return;
    case "select":
      term.layout(sid, { activeId: r.id, collapsed: false });
      return;
    case "dock":
      term.layout(sid, { dock: r.dock });
      return;
    case "close":
      await term.close(sid, r.id);
      return;
    case "restore":
      if (panel.activeId === r.id && !panel.collapsed) await term.restore(sid, r.id);
      return;
    case "restart": {
      const targetItem = panel.items.find((item) => item.id === r.id);
      if (
        !targetItem ||
        (targetItem.status !== "expired" &&
          targetItem.status !== "offline" &&
          targetItem.status !== "unavailable")
      )
        throw Error("not_expired");
      if (targetItem.status === "expired") {
        await term.restart(sid, r.id);
        return;
      }
      if (!current()) throw Error("obsolete");
      await term.open(sid, size);
      return;
    }
    case "resize": {
      // The menu can collapse or switch a drawer before its last measured size
      // crosses IPC. Ignore that measurement only for a known tab on this target.
      const item = panel.items.find((item) => item.id === r.id);
      if (!item) throw Error("wrong_terminal");
      if (panel.collapsed || panel.activeId !== r.id || item.status !== "live") return;
      await term.resize(sid, r.id, r.cols, r.rows);
      return;
    }
    case "input":
      if (panel.collapsed || panel.activeId !== r.id) throw Error("inactive");
      await term.input(sid, r.id, Buffer.from(r.data, r.binary ? "latin1" : "utf8"));
      return;
    case "custom":
      await term.open(sid, { ...size, ...runOptions(r.action) });
      return;
  }
  const { project, machineId } = client.snapshot();
  if (!project || project.machineId !== machineId) throw Error("obsolete");
  const file = new PrivateJsonFile(
    join(root, "actions"),
    `${digest(pairing, machineId, project.projectId, project.rootPath)}.json`,
    (value): RunAction[] => {
      if (!Array.isArray(value) || !value.every(validAction)) throw Error("invalid_actions");
      return value;
    },
  );
  let saved = file.load() ?? [];
  const key = (item: RunAction) => digest("saved", item);
  if (r.kind === "save") {
    runOptions(r.action);
    saved = [...saved.filter((action) => action.name !== r.action.name), r.action];
    file.save(saved);
  } else if (r.kind === "remove") {
    saved = saved.filter((item) => key(item) !== r.id);
    file.save(saved);
  }
  const scripts: Script[] = saved.map((item) => ({ ...item, id: key(item), custom: true }));
  for (const { name, command, workingDirectory } of project.quickScripts ?? []) {
    const item = { name, command, directory: workingDirectory ?? "" };
    if (validAction(item)) scripts.push({ ...item, id: digest("project", item), custom: false });
  }
  try {
    const manifest = await client.workspaceFiles(sid).read("package.json");
    if (manifest.kind === "text") {
      for (const item of manifestActions(manifest.text))
        scripts.push({ ...item, id: digest(manifest.revision, item), custom: false });
    }
  } catch {
    /* No readable manifest. Configured and saved actions remain available. */
  }
  if (!current()) throw Error("obsolete");
  if (r.kind === "run") {
    const script = scripts.find((item) => item.id === r.id);
    if (!script) throw Error("obsolete");
    await term.open(sid, { ...size, ...runOptions(script) });
    return;
  }
  return scripts;
}
