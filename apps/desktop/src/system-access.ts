import { StatusDenied, trusted } from "./access.ts";
import type { DesktopCommand, SystemIntent } from "./system-types.ts";

export const systemChannel = "desktop:system";
export const systemEvent = "desktop:system-event";
export const commands = {
  settings: ["设置…", "Command+,"],
  newSession: ["新建会话", "Command+N"],
  search: ["搜索会话…", "Command+K"],
  assistant: ["切换到", "Command+1"],
  kanban: ["切换全屏任务看板", "Command+Shift+K"],
  info: ["项目与会话信息", "Command+I"],
  files: ["文件", "Command+Shift+E"],
  terminal: ["终端", "Command+J"],
  diff: ["变更审阅", "Command+Shift+D"],
  refresh: ["刷新工作台", "Command+R"],
} as const satisfies Record<DesktopCommand, readonly [string, string]>;
export const terminalCommands = {
  codex: { login: "codex login", install: "npm install -g @openai/codex" },
  claude: { login: "claude login", install: "npm install -g @anthropic-ai/claude-code" },
  antigravity: { login: "agy login", check: "agy --version" },
  acp: { start: "opencode acp" },
} as const;
export const validText = (s: unknown): s is string =>
  typeof s === "string" && !!s.trim() && s.length <= 8192 && !/[\p{Cc}]/u.test(s);
export const validBrowser = (id: unknown): id is string =>
  typeof id === "string" && (id === "" || /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/.test(id));
export function systemIntent(
  owner: Parameters<typeof trusted>[0],
  event: Parameters<typeof trusted>[1],
  args: readonly unknown[],
) {
  if (!trusted(owner, event) || args.length !== 1) throw new StatusDenied("拒绝访问");
  return parseSystemIntent(args[0]);
}
const validSessionFilePath = (value: unknown) => {
  if (!validText(value) || value.includes("\\")) return false;
  if (value.startsWith("/")) {
    const rest = value.slice(1);
    return !!rest && rest.split("/").every((p) => !!p && p !== ".." && p !== ".");
  }
  if (value.startsWith("~/")) {
    const rest = value.slice(2);
    return !!rest && rest.split("/").every((p) => !!p && p !== ".." && p !== ".");
  }
  return value.split("/").every((p) => !!p && p !== ".." && p !== ".");
};
const validScopedPath = (
  v: {
    scope: unknown;
    targetKey: unknown;
    sessionId: unknown;
    path: unknown;
  },
  allowRoot = false,
) =>
  validText(v.scope) &&
  /^[a-f0-9]{64}$/.test(v.scope) &&
  validText(v.targetKey) &&
  validText(v.sessionId) &&
  ((allowRoot && v.path === ".") || validSessionFilePath(v.path));

export function parseSystemIntent(value: unknown): SystemIntent {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new StatusDenied("拒绝访问");
  const v = value as SystemIntent;
  const size = Object.keys(value).length;
  switch (v.kind) {
    case "menu":
      if (
        ((size === 4 && !("assistantName" in v)) || (size === 5 && validText(v.assistantName))) &&
        typeof v.activeSession === "boolean" &&
        typeof v.modal === "boolean" &&
        Array.isArray(v.enabled) &&
        v.enabled.length <= 10 &&
        Array.from(v.enabled).every((c) => typeof c === "string" && Object.hasOwn(commands, c))
      )
        return v;
      break;
    case "browsers":
    case "metrics":
      if (size === 1) return v;
      break;
    case "browser":
      if (size === 2 && validBrowser(v.browserId)) return v;
      break;
    case "privacy":
      if (size === 2 && v.pane === "disk") return v;
      break;
    case "terminal":
      if (
        size === 3 &&
        typeof v.harness === "string" &&
        Object.hasOwn(terminalCommands, v.harness) &&
        typeof v.action === "string" &&
        Object.hasOwn(terminalCommands[v.harness], v.action)
      )
        return v;
      break;
    case "web":
      if (
        size === 3 + Number(v.assistant === true) + Number(validBrowser(v.browserId)) &&
        validText(v.targetKey) &&
        validText(v.url)
      )
        return v;
      break;
    case "file":
      if (
        size === 6 &&
        validScopedPath(v) &&
        ["system", "finder", "vscode", "cursor", "zed", "xcode"].includes(v.editor)
      )
        return v;
      break;
    case "reveal":
      if (size === 5 && validScopedPath(v, true)) return v;
      break;
    case "directory":
      if (
        size === 5 &&
        validText(v.scope) &&
        /^[a-f0-9]{64}$/.test(v.scope) &&
        validText(v.targetKey) &&
        validText(v.sessionId) &&
        ["system", "finder", "vscode", "cursor", "zed", "xcode"].includes(v.editor)
      )
        return v;
      break;
  }
  throw new StatusDenied("拒绝访问");
}
