import { expect, onTestFinished, vi } from "vitest";
import type { HubServices } from "../packages/client-core/src/hub-services.ts";
import { mindBindingPairResultSchema, mindHubFrameSchema } from "../packages/protocol/src/index.ts";

export async function pairAssistant(httpUrl: string, client: HubServices) {
  const { code } = mindBindingPairResultSchema.parse(await client.request("mind.binding.pair", {}));
  const ws = new WebSocket(`${httpUrl.replace(/^http/, "ws")}/mind`);
  onTestFinished(() => ws.close());
  const send = (frame: object) => ws.send(JSON.stringify(frame));
  ws.onopen = () =>
    send({
      type: "pair",
      code,
      adapter: "test",
      capabilities: ["streaming", "kanban", "interrupt", "context"],
    });
  let revision = 0;
  function board(title: string) {
    const updatedAt = new Date().toISOString();
    send({
      type: "board",
      board: {
        boardId: "primary",
        columns: [],
        tasks: ["item", "example", "source"].map((taskId) => ({
          taskId,
          title,
          uri: `koto://kanban/${taskId}`,
          description: "",
          priority: "normal",
          status: "todo",
          labels: [],
          parentIds: [],
          comments: [],
          linkedMindSessionIds: [],
          createdAt: updatedAt,
          updatedAt,
        })),
        updatedAt,
        latestKanbanEventId: ++revision,
        unreadCount: 0,
        epochId: "test",
        hubSeq: revision,
      },
    });
  }
  ws.onmessage = (e) => {
    const f = mindHubFrameSchema.parse(JSON.parse(e.data));
    if (f.type === "ready") return board("调试任务");
    if (f.type !== "prompt" && f.type !== "interrupt") return;
    const { sessionId, turnId } = f;
    const result = (status: string, text: string) =>
      send({ type: "result", status, text, sessionId, turnId, eventId: "2" });
    if (f.type === "interrupt") return result("interrupted", "部分");
    if (f.text === "[TRIGGER_UNKNOWN]") return result("unknown", "");
    send({ type: "delta", text: "部分", sessionId, turnId, eventId: "1" });
    if (!f.text.startsWith("[SLOW_TURN]"))
      setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) result("complete", "总结");
      }, 50);
  };
  await vi.waitFor(async () =>
    expect(await client.request("kanban.board.get", {})).toHaveProperty("board"),
  );
  return board;
}
