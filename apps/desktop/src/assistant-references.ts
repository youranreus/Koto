import type { MindCapability } from "@koto/protocol";

export function assistantReferences(
  name: string,
  capabilities: readonly MindCapability[] | undefined,
) {
  const context = capabilities?.includes("context") ?? true;
  const kanban = capabilities?.includes("kanban") ?? true;
  const sources = context
    ? kanban
      ? "跨设备项目、会话、任务或设备"
      : "跨设备项目、会话或设备"
    : kanban
      ? "任务"
      : "";
  return {
    context,
    kanban,
    placeholder: sources ? `向${name}提问，输入 @ 引用${sources}…` : `向${name}提问…`,
    accepts: ({ uri }: { uri: string }) => (uri.startsWith("koto://kanban/") ? kanban : context),
  };
}
