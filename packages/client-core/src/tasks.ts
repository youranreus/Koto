import { randomUUID } from "node:crypto";
import {
  formatKotoUri,
  type KanbanTask,
  kanbanBoardGetResultSchema,
  kanbanTaskDeleteResultSchema,
  kanbanTaskGetResultSchema,
  kanbanTaskPrioritySchema,
  kanbanTaskStatusSchema,
} from "@koto/protocol";
import { z } from "zod";
import type { HubServices } from "./hub-services.ts";
import type { MindClient } from "./mind.ts";

const scope = z.uuid();
const target = { scope, taskId: z.string().min(1).max(1024), updatedAt: z.iso.datetime() };
const fields = {
  title: z.string().trim().min(1).max(512),
  description: z.string().max(65536),
  labels: z.array(z.string().trim().min(1).max(128)).max(64),
  priority: kanbanTaskPrioritySchema,
};
const status = kanbanTaskStatusSchema.exclude(["scheduled"]);
const actionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("refresh") }),
  z.strictObject({ kind: z.literal("create"), scope, ...fields, status }),
  z.strictObject({ kind: z.literal("edit"), ...target, ...fields }),
  z.strictObject({ kind: z.literal("change"), ...target, status }),
  z.strictObject({
    kind: z.literal("comment"),
    ...target,
    body: z.string().trim().min(1).max(65536),
  }),
  z.strictObject({
    kind: z.literal("schedule"),
    ...target,
    until: z.iso.datetime(),
    reason: z.string().max(1024),
  }),
  z.strictObject({ kind: z.literal("clear"), ...target }),
  z.strictObject({ kind: z.literal("delete"), ...target, confirmed: z.literal(true) }),
  z.strictObject({ kind: z.literal("attach"), ...target }),
]);
export type TaskAction = z.infer<typeof actionSchema>;
export function parseTaskAction(raw: unknown): TaskAction {
  const parsed = actionSchema.safeParse(raw);
  if (!parsed.success) throw Error("请检查任务内容。");
  return parsed.data;
}
export type TaskItem = Pick<
  KanbanTask,
  | "taskId"
  | "uri"
  | "title"
  | "description"
  | "status"
  | "priority"
  | "labels"
  | "updatedAt"
  | "scheduledUntil"
  | "scheduleReason"
  | "comments"
>;
export interface TaskView {
  readOnly?: boolean;
  scope: string;
  connected: boolean;
  busy: boolean;
  stale: boolean;
  tasks: TaskItem[];
}
function taskItem(task: KanbanTask): TaskItem {
  const {
    taskId,
    title,
    description,
    priority,
    labels,
    status,
    comments,
    updatedAt,
    scheduledUntil,
    scheduleReason,
  } = task;
  return {
    taskId,
    title,
    description,
    priority,
    labels,
    status,
    comments,
    updatedAt,
    scheduledUntil,
    scheduleReason,
    uri: formatKotoUri({ kind: "kanban", taskId }),
  };
}

export class TaskClient {
  private hub: HubServices | undefined;
  private scope = "";
  private tasks: TaskItem[] = [];
  private stale = true;
  private busy = false;
  private pending: Promise<void> | undefined;
  private dirty = false;
  private listeners = new Set<() => void>();
  private off: (() => void)[] = [];
  private readonly mind: MindClient;
  constructor(mind: MindClient) {
    this.mind = mind;
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  private publish() {
    for (const fn of this.listeners) fn();
  }
  snapshot(): TaskView {
    return {
      scope: this.scope,
      connected: this.hub?.connected === true,
      busy: this.busy,
      stale: this.stale,
      tasks: structuredClone(this.tasks),
    };
  }
  disconnect() {
    this.hub = undefined;
    this.scope = "";
    this.tasks = [];
    this.busy = false;
    this.pending = undefined;
    this.stale = true;
    this.dirty = false;
    for (const cleanup of this.off.splice(0)) cleanup();
    this.publish();
  }
  async connect(hub: HubServices) {
    if (hub.hubId !== this.mind.hubId || hub.deviceId !== this.mind.deviceId || !hub.connected)
      throw Error("请重新连接 Hub。");
    this.disconnect();
    this.hub = hub;
    this.scope = randomUUID();
    const connection = this.scope;
    this.off.push(
      hub.onClose(() => {
        if (connection === this.scope) this.disconnect();
      }),
      hub.onEvent((frame) => {
        if (this.scope === connection && frame.event.startsWith("kanban."))
          void this.refresh().catch(() => {});
      }),
    );
    await this.refresh();
  }
  private current(connection: string) {
    if (!this.hub?.connected || connection !== this.scope)
      throw Error("连接已变化，请刷新任务看板。");
    return this.hub;
  }
  private refresh() {
    this.dirty = true;
    if (this.pending) return this.pending;
    const connection = this.scope;
    this.pending = this.readBoard(connection).finally(() => {
      if (connection === this.scope) this.pending = undefined;
    });
    return this.pending;
  }
  private async readBoard(connection: string) {
    try {
      while (this.dirty) {
        this.dirty = false;
        const result = await this.current(connection).request("kanban.board.get", {
          includeDone: true,
        });
        this.current(connection);
        const { board } = kanbanBoardGetResultSchema.parse(result);
        this.tasks = board.tasks.map(taskItem);
        this.stale = false;
        this.publish();
      }
    } catch {
      if (connection === this.scope) {
        this.stale = true;
        this.publish();
      }
      throw Error("无法刷新任务看板。");
    }
  }
  async run(input: TaskAction) {
    const action = parseTaskAction(input);
    if (action.kind === "refresh") return this.refresh();
    const hub = this.current(action.scope);
    if (this.busy || this.stale) throw Error("请等待任务看板刷新。");
    this.busy = true;
    this.publish();
    try {
      if (action.kind !== "create") {
        const { taskId, updatedAt } = action;
        const item = this.tasks.find((t) => t.taskId === taskId);
        if (!item || item.updatedAt !== updatedAt) throw Error("任务已变化。");
        const latest = kanbanTaskGetResultSchema.parse(
          await hub.request("kanban.task.get", { taskId }),
        ).task;
        this.current(action.scope);
        if (latest.taskId !== taskId || latest.updatedAt !== updatedAt) throw Error("任务已变化。");
        if (action.kind === "attach") {
          this.mind.addReference({ uri: item.uri, label: item.title });
          return;
        }
      }
      await this.write(action);
    } catch {
      if (this.scope === action.scope) await this.refresh().catch(() => {});
      throw Error("未能确认操作结果，请核对最新任务再试。");
    } finally {
      if (action.scope === this.scope) {
        this.busy = false;
        this.publish();
      }
    }
  }
  private async write(action: Exclude<TaskAction, { kind: "refresh" | "attach" }>) {
    const hub = this.current(action.scope);
    const id = randomUUID();
    const request = (method: string, params: Record<string, unknown>) =>
      hub.request(method, params, id);
    let reply: unknown;
    switch (action.kind) {
      case "create":
      case "edit": {
        const { title, description, priority, labels } = action;
        const fields = { title, description, priority, labels };
        reply =
          action.kind === "create"
            ? await request("kanban.task.create", { ...fields, status: action.status })
            : await request("kanban.task.update", { ...fields, taskId: action.taskId });
        break;
      }
      case "change":
        reply = await request("kanban.task.transition", {
          taskId: action.taskId,
          status: action.status,
        });
        break;
      case "comment":
        reply = await request("kanban.task.comment.add", {
          taskId: action.taskId,
          body: action.body,
        });
        break;
      case "schedule":
        if (Date.parse(action.until) <= Date.now()) throw Error("请设置未来时间。");
        reply = await request("kanban.task.schedule", {
          taskId: action.taskId,
          until: action.until,
          reason: action.reason,
        });
        break;
      case "clear":
        reply = await request("kanban.task.update", { taskId: action.taskId, clearSchedule: true });
        break;
      case "delete":
        reply = await request("kanban.task.delete", { taskId: action.taskId });
        break;
    }
    this.current(action.scope);
    if (action.kind === "delete") {
      const ack = kanbanTaskDeleteResultSchema.parse(reply);
      if (!ack.deleted || ack.taskId !== action.taskId) throw Error("未能确认删除。");
    } else {
      const { task } = kanbanTaskGetResultSchema.parse(reply);
      if (action.kind !== "create" && task.taskId !== action.taskId) throw Error("任务已变化。");
    }
    await this.refresh().catch(() => {});
    this.current(action.scope);
  }
}
