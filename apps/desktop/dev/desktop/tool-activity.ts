import type { View } from "../../src/access.ts";
import type { ActivityTurnItem } from "../design/conversation-engine.ts";

// Command titles can contain a complete shell script or a document in a heredoc.
// Keep the original available on demand, never put the payload in a summary.
export function toolActivity(
  row: View["rows"][number],
): Pick<ActivityTurnItem, "kind" | "label" | "path" | "detail"> {
  if (!row.toolTitle)
    return {
      kind: row.title === "思考过程" ? "thinking" : "other",
      label: row.title ?? row.text,
      detail: row.title ? row.text : undefined,
    };
  const title = row.toolTitle;
  const command = title.replace(/^(?:\S*\/)?(?:ba|z|fi)?sh\s+-[a-z]*c\s+['"]?/u, "").trim();
  const first = (command.split(/<<|[\r\n]/u)[0] ?? "").trim().slice(0, 96);
  const running = row.status === "running" || row.status === "pending";
  const write = first.match(/(?:^|\s)>>?\s*(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))/u);
  const target = write?.[1] ?? write?.[2] ?? write?.[3];
  const detail = title;
  const kind = row.toolKind;
  if (row.status === "failed") return { kind: "other", label: "执行失败", path: first, detail };
  // A redirection target is only a display hint, not a verified workspace diff.
  if (kind === "execute" && target && !target.startsWith("/dev/"))
    return { kind: "command", label: running ? "正在编辑" : "已编辑", path: target, detail };
  if (kind === "edit")
    return { kind: "edit", label: running ? "正在编辑文件" : "已编辑文件", detail };
  if (kind === "read" || (kind === "execute" && /^cat [^;&|><]+$/u.test(first)))
    return {
      kind: "read",
      label: running ? "正在读取" : "已读取",
      path: first.replace(/^cat\s+|['"]$/gu, ""),
      detail,
    };
  if (kind === "search" || (kind === "execute" && /^(?:rg|grep|find)\s/u.test(first)))
    return { kind: "search", label: running ? "正在搜索" : "已搜索", path: first, detail };
  if (kind === "execute")
    return { kind: "command", label: running ? "正在运行" : "已运行", path: first, detail };
  return {
    kind: kind === "mcp" ? "mcp" : "other",
    label: running ? "正在使用" : "已使用",
    path: first,
    detail,
  };
}
