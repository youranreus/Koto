import type { View } from "../access.ts";
import {
  type ActivityStatus,
  type ActivityTurnItem,
  parseUnifiedDiffLines,
  stripAnsi,
  type ToolFileChange,
} from "../design/conversation-engine.ts";
import { stripShellWrapper } from "../design/shell-highlight.tsx";

type ViewRow = View["rows"][number];

function formatJson(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function resolveActivityStatus(row: ViewRow, hasPendingApproval: boolean): ActivityStatus {
  if (hasPendingApproval) return "pending";
  const raw = row.toolStatus ?? row.rawStatus;
  if (raw === "aborted" || raw === "cancelled" || raw === "canceled") return "aborted";
  if (raw === "declined" || row.toolData?.declined === true) return "skipped";
  if (raw === "in_progress" || row.status === "running") return "running";
  if (raw === "pending" || row.status === "pending") return "pending";
  if (
    raw === "failed" ||
    row.status === "failed" ||
    (row.toolData?.exitCode !== undefined && row.toolData.exitCode !== 0)
  ) {
    return "error";
  }
  return "done";
}

function localizeFallbackTitle(title: string): string {
  switch (title) {
    case "Apply file changes":
      return "文件更改";
    case "Run command":
    case "Run shell command":
      return "运行命令";
    case "Web search":
      return "网页搜索";
    case "View image":
      return "查看图片";
    case "MCP tool":
      return "MCP 工具";
    case "agent":
      return "子任务";
    default:
      return title;
  }
}

export function toolActivity(
  row: ViewRow,
): Omit<ActivityTurnItem, "id" | "status" | "startMs" | "completedAtMs"> {
  if (row.toolKind === "plan" && row.title)
    return {
      kind: "plan",
      standalone: true,
      label: row.title,
      detail: row.text,
      planKind: row.title === "计划" ? "prose" : "checklist",
    };
  if (!row.toolTitle) {
    const isThinking = row.title === "思考过程";
    return {
      kind: isThinking ? "thinking" : "other",
      label: isThinking ? "思考" : (row.title ?? row.text),
      detail: row.title ? row.text : undefined,
      ...(isThinking ? { parseHeaders: true } : {}),
    };
  }

  const data = row.toolData;
  const rawTitle = row.toolTitle;
  const title = localizeFallbackTitle(rawTitle);
  const kind = row.toolKind;
  const output = data?.output !== undefined ? stripAnsi(data.output) : undefined;
  const common = {
    ...(row.toolCallId ? { toolCallId: row.toolCallId } : {}),
    ...(data?.cwd ? { cwd: data.cwd } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(data?.exitCode !== undefined ? { exitCode: data.exitCode } : {}),
    ...(data?.progress ? { progressMessage: data.progress } : {}),
    ...(data?.error ? { errorMessage: data.error } : {}),
  };

  if (
    kind === "browser" ||
    (kind === "mcp" && /^(browser_|playwright)/i.test(data?.tool ?? rawTitle))
  )
    return { ...common, kind: "browser", label: title, detail: output ?? title };
  if (kind === "plan" || kind === "askQuestion" || kind === "ask_question")
    return {
      ...common,
      kind: kind === "plan" ? "task" : "askQuestion",
      label: title,
      detail: output ?? title,
      standalone: true,
    };
  // 1. Codex / shell commandExecution
  if (kind === "execute") {
    const rawCmd = data?.command ?? title;
    const cleanCmd = stripShellWrapper(rawCmd);
    const firstLine = (cleanCmd.split(/<<|[\r\n]/u)[0] ?? "").trim().slice(0, 96);
    const actions = data?.commandActions;

    if (actions && actions.length === 1 && actions[0]) {
      const action = actions[0];
      if (action.type === "read" && action.path) {
        return {
          ...common,
          kind: "read",
          label: action.path,
          path: action.path,
          command: cleanCmd,
          detail: output || cleanCmd,
        };
      }
      if (action.type === "listFiles") {
        const target = action.path || ".";
        return {
          ...common,
          kind: "ls",
          label: target,
          path: target,
          command: cleanCmd,
          detail: output || cleanCmd,
        };
      }
      if (action.type === "search") {
        const query = action.query || firstLine;
        return {
          ...common,
          kind: "search",
          label: query,
          subLabel: query,
          ...(action.path ? { path: action.path } : {}),
          command: cleanCmd,
          detail: output || cleanCmd,
        };
      }
    }

    // Fallback heuristics when commandActions isn't present
    if (/^cat\s+[^;&|><]+$/u.test(firstLine)) {
      const readPath = firstLine.replace(/^cat\s+|['"]$/gu, "").trim();
      return {
        ...common,
        kind: "read",
        label: readPath,
        path: readPath,
        command: cleanCmd,
        detail: output || title,
      };
    }
    if (/^(?:rg|grep|find)\s/u.test(firstLine)) {
      return {
        ...common,
        kind: "search",
        label: firstLine,
        subLabel: firstLine,
        command: cleanCmd,
        detail: output || title,
      };
    }
    if (/^ls(?:\s|$)/u.test(firstLine)) {
      const lsPath = firstLine.replace(/^ls\s*(?:-[^\s]+\s*)*/u, "").trim() || ".";
      return {
        ...common,
        kind: "ls",
        label: lsPath,
        path: lsPath,
        command: cleanCmd,
        detail: output || title,
      };
    }

    return {
      ...common,
      kind: "command",
      label: firstLine || title,
      subLabel: firstLine || title,
      command: cleanCmd,
      detail: title,
    };
  }

  // 2. File change (edit / create / delete)
  if (kind === "edit" || kind === "delete") {
    const rawChanges = data?.changes;
    if (rawChanges && rawChanges.length > 0) {
      const parsedChanges: ToolFileChange[] = [];
      let singleDiffLines: ActivityTurnItem["diffLines"];
      let totalAdded = 0;
      let totalRemoved = 0;
      for (const change of rawChanges) {
        const parsed = change.diff ? parseUnifiedDiffLines(change.diff) : undefined;
        if (rawChanges.length === 1 && parsed && parsed.lines.length > 0) {
          singleDiffLines = parsed.lines;
        }
        const added = parsed?.additions ?? 0;
        const removed = parsed?.deletions ?? 0;
        totalAdded += added;
        totalRemoved += removed;
        parsedChanges.push({
          path: change.path,
          kind: change.kind,
          added,
          removed,
          ...(change.diff ? { diff: change.diff } : {}),
        });
      }
      const single = parsedChanges.length === 1 ? parsedChanges[0] : undefined;
      return {
        ...common,
        kind: kind === "delete" || single?.kind === "delete" ? "delete" : "edit",
        label: single?.path ?? `${parsedChanges.length} 个文件`,
        path: single?.path ?? parsedChanges[0]?.path,
        added: totalAdded,
        removed: totalRemoved,
        created: single?.kind === "add",
        deleted: single?.kind === "delete",
        fileChanges: parsedChanges,
        ...(single?.diff ? { diffText: single.diff } : {}),
        ...(singleDiffLines ? { diffLines: singleDiffLines } : {}),
        detail: title,
      };
    }
    const targetPath = data?.path;
    return {
      ...common,
      kind: kind === "delete" ? "delete" : "edit",
      label: targetPath || title,
      ...(targetPath ? { path: targetPath } : {}),
      detail: title,
    };
  }

  // 3. MCP tool call
  if (kind === "mcp") {
    const [fallbackServer, fallbackTool] = title.includes("/")
      ? [title.slice(0, title.indexOf("/")), title.slice(title.indexOf("/") + 1)]
      : [undefined, title];
    const mcpServer = data?.server ?? fallbackServer;
    const mcpTool = data?.tool ?? fallbackTool;
    const rawInputText = formatJson(data?.arguments);
    const rawOutputText = formatJson(data?.result) ?? output;
    return {
      ...common,
      kind: "mcp",
      label: mcpTool || title,
      ...(mcpServer ? { mcpServer } : {}),
      ...(mcpTool ? { mcpTool } : {}),
      ...(rawInputText ? { rawInputText } : {}),
      ...(rawOutputText ? { rawOutputText } : {}),
      detail: title,
    };
  }

  // 4. Read / Search / List / Fetch / Task / Other
  if (kind === "read") {
    const targetPath = data?.path ?? title;
    return {
      ...common,
      kind: "read",
      label: targetPath,
      path: targetPath,
      detail: output || title,
    };
  }
  if (kind === "search") {
    const query = data?.query ?? title;
    return {
      ...common,
      kind: "search",
      label: query,
      subLabel: query,
      ...(data?.path ? { path: data.path } : {}),
      detail: output || formatJson(data?.result) || title,
    };
  }
  if (kind === "ls") {
    const target = data?.path ?? title;
    return {
      ...common,
      kind: "ls",
      label: target,
      path: target,
      detail: output || title,
    };
  }
  if (kind === "fetch") {
    return {
      ...common,
      kind: "fetch",
      label: title,
      subLabel: data?.query ?? title,
      detail: output || formatJson(data?.result) || title,
    };
  }
  if (kind === "thinking" || kind === "think") {
    return {
      ...common,
      kind: "thinking",
      label: title || "思考",
      detail: output || title,
      parseHeaders: true,
    };
  }
  if (kind === "task") {
    const taskTitle = data?.prompt ?? title;
    return {
      ...common,
      kind: "task",
      label: taskTitle,
      subLabel: taskTitle,
      rawOutputText: formatJson(data?.result) ?? output,
      detail: taskTitle,
    };
  }

  return {
    ...common,
    kind: "other",
    label: title,
    ...(data?.path ? { path: data.path } : {}),
    ...(data?.arguments !== undefined ? { rawInputText: formatJson(data.arguments) } : {}),
    ...(data?.result !== undefined ? { rawOutputText: formatJson(data.result) } : {}),
    detail: output || title,
  };
}
