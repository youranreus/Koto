import { isDeepStrictEqual } from "node:util";
import {
  type MindHubFrame,
  type MindSkill,
  mindSkillSchema,
  parseMindCommand,
} from "@koto/protocol";
import { display } from "./approvals.ts";
import type { HermesGatewayClient } from "./gateway-client.ts";

export class CommandError extends Error {}

export function checkedCommand(frame: Extract<MindHubFrame, { type: "prompt" }>) {
  if (!frame.command && (!frame.text.trimStart().startsWith("/") || frame.questionResponse)) return;
  const parsed = parseMindCommand(frame.text);
  if (
    !parsed ||
    frame.attachments?.length ||
    frame.questionResponse ||
    frame.linkedTaskId ||
    !isDeepStrictEqual(parsed, frame.command)
  )
    throw new CommandError("暂不支持这条指令或参数。");
  return parsed;
}

export async function query(
  gateway: HermesGatewayClient,
  session_id: string,
  name: "status" | "usage" | "context",
) {
  const params = { session_id };
  if (name === "status") {
    const { output } = await gateway.call("session.status", params);
    return display(output) || "暂无会话状态。";
  }
  if (name === "context") {
    const data = await gateway.call("session.context_breakdown", params);
    return `上下文已用 ${data.context_used ?? 0} / ${data.context_max ?? 0} 个词元`;
  }
  const usage = await gateway.call("session.usage", params);
  return `本次会话共用 ${usage.total ?? 0} 个词元，输入 ${usage.input ?? 0}，输出 ${usage.output ?? 0}，共调用 ${usage.calls ?? 0} 次。`;
}

// commands.catalog includes quick-command executable text in pairs. Only
// export descriptions for skill keys that no other dispatcher owns.
export async function skills(
  gateway: HermesGatewayClient,
  profile: string,
  live?: string,
): Promise<MindSkill[]> {
  const catalog = await gateway.call("commands.catalog", live ? { session_id: live } : { profile });
  if (!catalog.skills || typeof catalog.skills !== "object" || catalog.plugin_discovery_error)
    return [];
  const reserved = new Set(
    [catalog.canon, catalog.commands, catalog.plugin_commands, catalog.retired]
      .flatMap((group) => (group && typeof group === "object" ? Object.keys(group) : []))
      .map((key) => key.replace(/^\//, "").toLowerCase()),
  );
  const descriptions = new Map<string, string>();
  if (Array.isArray(catalog.pairs))
    for (const row of catalog.pairs) {
      if (Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string")
        descriptions.set(row[0], row[1]);
    }
  const list: MindSkill[] = [];
  for (const key of Object.keys(catalog.skills)) {
    const name = key.slice(1);
    if (!key.startsWith("/") || reserved.has(name.toLowerCase())) continue;
    const item = mindSkillSchema.safeParse({
      name,
      description: display(descriptions.get(key)) || undefined,
    });
    if (item.success) list.push(item.data);
  }
  return list;
}
