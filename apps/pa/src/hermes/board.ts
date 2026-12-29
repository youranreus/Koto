import {
  formatKotoUri,
  type KanbanBoardSnapshot,
  type KanbanTask,
  kanbanTaskStatusSchema,
} from "@koto/protocol";
import { dialLoopbackRawWebSocket, type RawWebSocketClient } from "@koto/transport";
import type { discover } from "./adapter.ts";

type Candidate = Awaited<ReturnType<typeof discover>>;
const timestamp = (value: unknown) => new Date(Number(value) * 1000 || Date.now()).toISOString();

function strings(value: unknown) {
  return Array.isArray(value)
    ? value.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];
}
function comments(value: unknown, taskId: string) {
  if (!Array.isArray(value)) return [];
  return value.map((comment, index) => ({
    taskId,
    commentId: String(comment.id ?? `${taskId}-${index}`),
    author: String(comment.author || "Hermes"),
    body: String(comment.body ?? ""),
    createdAt: timestamp(comment.created_at),
  }));
}
function snapshot(data: {
  columns: { name: string; tasks: Record<string, unknown>[] }[];
  latest_event_id: number;
}): KanbanBoardSnapshot {
  const tasks: KanbanTask[] = [];
  const columns = data.columns.map((column) => {
    const status = kanbanTaskStatusSchema.catch("todo").parse(column.name);
    for (const row of column.tasks) {
      const taskId = String(row.id);
      const priority = Number(row.priority);
      tasks.push({
        taskId,
        uri: formatKotoUri({ kind: "kanban", taskId }),
        title: String(row.title || taskId),
        description: String(row.body ?? ""),
        status,
        priority:
          priority >= 3 ? "urgent" : priority > 0 ? "high" : priority < 0 ? "low" : "normal",
        ...(row.assignee ? { assignee: String(row.assignee) } : {}),
        labels: strings(row.labels),
        parentIds: strings(row.parents ?? row.parent_ids),
        comments: comments(row.comments, taskId),
        linkedMindSessionIds: [],
        createdAt: timestamp(row.created_at),
        updatedAt: timestamp(row.updated_at ?? row.completed_at ?? row.created_at),
      });
    }
    return { status, title: column.name, taskCount: column.tasks.length };
  });
  return {
    boardId: "default",
    columns,
    tasks,
    latestKanbanEventId: data.latest_event_id,
    unreadCount: 0,
    epochId: "local",
    hubSeq: 0,
    updatedAt: new Date().toISOString(),
  };
}

export function watchBoard(
  { control, endpoint }: Candidate,
  publish: (board: KanbanBoardSnapshot) => void,
) {
  let closed = false;
  let events: RawWebSocketClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  let loading = false;
  let dirty = false;
  async function headers() {
    const { ticket } = await control.mintSessionTicket({
      profileId: endpoint.profileId,
      instanceId: endpoint.instanceId,
      purpose: "native-http",
    });
    return { "X-Hermes-Gateway-Ticket": ticket };
  }
  function retry() {
    if (!closed && !timer)
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 3000);
  }
  async function refresh() {
    if (closed) return;
    if (loading) {
      dirty = true;
      return;
    }
    loading = true;
    try {
      const url = new URL("/api/plugins/kanban/board?board=default", endpoint.apiOrigin);
      async function get(path: URL) {
        const response = await fetch(path, {
          headers: await headers(),
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw Error();
        return response.json();
      }
      const data = (await get(url)) as Parameters<typeof snapshot>[0];
      // A board card reports counts only. Load details with separate native
      // tickets, retaining the snapshot cursor for changes during hydration.
      const rows = data.columns.flatMap((column) => column.tasks);
      for (let i = 0; i < rows.length; i += 4) {
        if (closed) return;
        await Promise.all(
          rows.slice(i, i + 4).map(async (row) => {
            const detail = (await get(
              new URL(
                `/api/plugins/kanban/tasks/${encodeURIComponent(String(row.id))}?board=default`,
                url,
              ),
            )) as {
              task?: Record<string, unknown>;
              links?: { parents?: string[] };
              comments?: unknown[];
            };
            Object.assign(row, detail.task);
            if (detail.links?.parents) row.parents = detail.links.parents;
            if (detail.comments) row.comments = detail.comments;
          }),
        );
      }
      const board = snapshot(data);
      if (closed) return;
      publish(board);
      if (!events) {
        // Tail from the snapshot cursor so a concurrent task creation is not lost.
        const socket = await dialLoopbackRawWebSocket({
          url: `ws://${url.host}/api/plugins/kanban/events?board=default&since=${board.latestKanbanEventId}`,
          headers: await headers(),
          connectTimeoutMs: 10000,
        });
        if (closed) {
          socket.close(1000, "closed");
          return;
        }
        events = socket;
        socket.onMessage(() => void refresh());
        socket.onError(() => {});
        socket.onClose(() => {
          events = undefined;
          retry();
        });
      }
    } catch {
      retry();
    } finally {
      loading = false;
      if (dirty) {
        dirty = false;
        void refresh();
      }
    }
  }
  void refresh();
  return () => {
    closed = true;
    clearTimeout(timer);
    events?.close(1000, "closed");
  };
}
