import { request as httpRequest } from "node:http";
import {
  formatKotoUri,
  type KanbanTask,
  type KanbanTaskComment,
  type KanbanTaskCommentAddParams,
  type KanbanTaskCreateParams,
  type KanbanTaskPriority,
  type KanbanTaskScheduleParams,
  type KanbanTaskStatus,
  type KanbanTaskTransitionParams,
  type KanbanTaskUpdateParams,
  kanbanTaskPrioritySchema,
  kanbanTaskSchema,
  kanbanTaskStatusSchema,
} from "@koto/protocol";
import {
  createKotoError,
  dialLoopbackRawWebSocket,
  isLoopbackHostname,
  KotoTransportError,
  type RawWebSocketClient,
} from "@koto/transport";
import type { HermesControlSocketClient, HermesResolvedEndpoint } from "./control-socket.ts";

export interface HermesRawKanbanEvent {
  readonly id?: number;
  readonly taskId: string;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt?: string;
}

export interface HermesRawBoardResponse {
  readonly columns: ReadonlyArray<{ readonly status: KanbanTaskStatus; readonly title: string }>;
  readonly tasks: readonly KanbanTask[];
  readonly latestEventId: number;
}

export interface HermesKanbanBridgeOptions {
  readonly controlSocket: HermesControlSocketClient;
  readonly endpoint: HermesResolvedEndpoint;
  readonly requestTimeoutMs?: number;
  readonly onKanbanEvent?: (event: HermesRawKanbanEvent) => void;
  readonly onEventsConnected?: () => void;
  readonly onEventsDisconnect?: (reason: string) => void;
}

const DEFAULT_KANBAN_COLUMNS: ReadonlyArray<{
  readonly status: KanbanTaskStatus;
  readonly title: string;
}> = [
  { status: "triage", title: "Triage" },
  { status: "todo", title: "Todo" },
  { status: "ready", title: "Ready" },
  { status: "in_progress", title: "In Progress" },
  { status: "review", title: "Review" },
  { status: "scheduled", title: "Scheduled" },
  { status: "blocked", title: "Blocked" },
  { status: "done", title: "Done" },
];

export function formatScheduledReasonWithUntil(
  until: string | undefined,
  reason: string | undefined,
): string {
  const baseReason = reason?.trim() ?? "";
  if (until === undefined || until.length === 0) {
    return baseReason;
  }
  const marker = `SCHEDULED_UNTIL=${until}`;
  if (baseReason.includes("SCHEDULED_UNTIL=")) {
    return baseReason;
  }
  return baseReason.length > 0 ? `${baseReason} ${marker}` : marker;
}

function normalizeTimestamp(raw: unknown, fallbackIso: string): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // Hermes kanban stores epoch seconds (or ms if > 1e12)
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

function normalizeOptionalTimestamp(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return undefined;
}

function normalizeStatus(raw: unknown): KanbanTaskStatus {
  const parsed = kanbanTaskStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : "todo";
}

function normalizePriority(raw: unknown): KanbanTaskPriority {
  if (typeof raw === "string") {
    const lower = raw.toLowerCase();
    const mapped =
      lower === "medium" || lower === "p2"
        ? "normal"
        : lower === "p1"
          ? "high"
          : lower === "p0"
            ? "urgent"
            : lower === "p3"
              ? "low"
              : lower;
    const parsed = kanbanTaskPrioritySchema.safeParse(mapped);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return "normal";
}

export function normalizeHermesKanbanTask(
  raw: Record<string, unknown>,
  linkedMindSessionIds: readonly string[] = [],
  nowIso: string = new Date().toISOString(),
): KanbanTask {
  const taskId = String(raw.id ?? raw.task_id ?? raw.taskId ?? "");
  const rawComments = Array.isArray(raw.comments) ? raw.comments : [];
  const comments: KanbanTaskComment[] = rawComments
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item, idx) => ({
      commentId: String(item.id ?? item.comment_id ?? `${taskId}-cmt-${idx + 1}`),
      taskId,
      author: String(item.author ?? item.created_by ?? "mind"),
      body: String(item.body ?? item.text ?? item.content ?? ""),
      createdAt: normalizeTimestamp(item.created_at ?? item.createdAt, nowIso),
    }));

  const labels = Array.isArray(raw.labels)
    ? raw.labels.filter((l): l is string => typeof l === "string" && l.length > 0)
    : [];
  const parentIds = Array.isArray(raw.parents)
    ? raw.parents.filter((p): p is string => typeof p === "string" && p.length > 0)
    : Array.isArray(raw.parent_ids)
      ? raw.parent_ids.filter((p): p is string => typeof p === "string" && p.length > 0)
      : [];

  const scheduledUntil = normalizeOptionalTimestamp(raw.scheduled_until ?? raw.scheduledUntil);
  const scheduleReason =
    typeof raw.schedule_reason === "string"
      ? raw.schedule_reason
      : typeof raw.reason === "string"
        ? raw.reason
        : undefined;
  const assignee =
    typeof raw.assignee === "string" && raw.assignee.trim().length > 0 ? raw.assignee : undefined;

  return kanbanTaskSchema.parse({
    taskId,
    uri: formatKotoUri({ kind: "kanban", taskId }),
    title: String(raw.title ?? "(untitled)"),
    description: typeof raw.description === "string" ? raw.description : "",
    status: normalizeStatus(raw.status),
    priority: normalizePriority(raw.priority),
    labels,
    parentIds,
    ...(assignee !== undefined ? { assignee } : {}),
    ...(scheduledUntil !== undefined ? { scheduledUntil } : {}),
    ...(scheduleReason !== undefined && scheduleReason.length > 0 ? { scheduleReason } : {}),
    comments,
    linkedMindSessionIds: [...linkedMindSessionIds],
    createdAt: normalizeTimestamp(raw.created_at ?? raw.createdAt, nowIso),
    updatedAt: normalizeTimestamp(raw.updated_at ?? raw.updatedAt ?? raw.created_at, nowIso),
  });
}

export class HermesKanbanBridge {
  private readonly controlSocket: HermesControlSocketClient;
  private readonly endpoint: HermesResolvedEndpoint;
  private readonly requestTimeoutMs: number;
  private readonly onKanbanEvent?: (event: HermesRawKanbanEvent) => void;
  private readonly onEventsConnected?: () => void;
  private readonly onEventsDisconnect?: (reason: string) => void;

  private eventsWs: RawWebSocketClient | null = null;
  private closing = false;

  constructor(options: HermesKanbanBridgeOptions) {
    this.controlSocket = options.controlSocket;
    this.endpoint = options.endpoint;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    if (options.onKanbanEvent !== undefined) {
      this.onKanbanEvent = options.onKanbanEvent;
    }
    if (options.onEventsConnected !== undefined) {
      this.onEventsConnected = options.onEventsConnected;
    }
    if (options.onEventsDisconnect !== undefined) {
      this.onEventsDisconnect = options.onEventsDisconnect;
    }
  }

  get eventsConnected(): boolean {
    return this.eventsWs !== null && this.eventsWs.readyState === "open";
  }

  async connectEvents(): Promise<void> {
    this.closing = false;

    // Strictly mint `native-http` ticket via gateway.sock and carry via X-Hermes-Gateway-Ticket
    // header over loopback with NO Origin header (#21 PoC matrix).
    const ticket = await this.controlSocket.mintSessionTicket({
      profileId: this.endpoint.profileId,
      instanceId: this.endpoint.instanceId,
      purpose: "native-http",
    });

    const parsedOrigin = new URL(this.endpoint.apiOrigin);
    if (!isLoopbackHostname(parsedOrigin.hostname)) {
      throw new KotoTransportError(
        createKotoError("forbidden", "Hermes Kanban events endpoint must be loopback", false),
      );
    }
    const wsUrl = `ws://${parsedOrigin.host}/api/plugins/kanban/events`;

    const ws = await dialLoopbackRawWebSocket({
      url: wsUrl,
      headers: {
        "X-Hermes-Gateway-Ticket": ticket.ticket,
      },
      connectTimeoutMs: this.requestTimeoutMs,
    });

    this.eventsWs = ws;

    ws.onMessage((raw) => {
      this.handleRawEventsMessage(raw);
    });

    ws.onClose((ev) => {
      this.eventsWs = null;
      if (!this.closing) {
        this.onEventsDisconnect?.(`code=${ev.code} reason=${ev.reason}`);
      }
    });

    ws.onError(() => {
      // Handled on close
    });

    try {
      this.onEventsConnected?.();
    } catch {
      // Non-fatal callback error
    }
  }

  closeEvents(): void {
    this.closing = true;
    const ws = this.eventsWs;
    this.eventsWs = null;
    if (ws !== null) {
      ws.close(1000, "hub_shutdown");
    }
  }

  async getBoard(
    resolveLinks?: (taskId: string) => readonly string[],
  ): Promise<HermesRawBoardResponse> {
    const raw = await this.restJson("GET", "/api/plugins/kanban/board");
    const tasks: KanbanTask[] = [];
    const seenIds = new Set<string>();
    const columns: Array<{ readonly status: KanbanTaskStatus; readonly title: string }> = [];

    const rawColumns = raw.columns;
    if (Array.isArray(rawColumns)) {
      for (const col of rawColumns) {
        if (typeof col !== "object" || col === null) {
          continue;
        }
        const colObj = col as Record<string, unknown>;
        const status = normalizeStatus(colObj.status ?? colObj.key ?? colObj.id);
        const title = String(colObj.title ?? colObj.label ?? status);
        columns.push({ status, title });
        const colTasks = Array.isArray(colObj.tasks) ? colObj.tasks : [];
        for (const item of colTasks) {
          if (typeof item !== "object" || item === null) {
            continue;
          }
          const rec = item as Record<string, unknown>;
          const id = String(rec.id ?? rec.task_id ?? "");
          if (id.length === 0 || seenIds.has(id)) {
            continue;
          }
          seenIds.add(id);
          tasks.push(normalizeHermesKanbanTask({ status, ...rec }, resolveLinks?.(id) ?? []));
        }
      }
    } else if (typeof rawColumns === "object" && rawColumns !== null) {
      for (const [colKey, colVal] of Object.entries(rawColumns as Record<string, unknown>)) {
        const status = normalizeStatus(colKey);
        columns.push({
          status,
          title: DEFAULT_KANBAN_COLUMNS.find((c) => c.status === status)?.title ?? colKey,
        });
        const colTasks = Array.isArray(colVal)
          ? colVal
          : typeof colVal === "object" &&
              colVal !== null &&
              Array.isArray((colVal as Record<string, unknown>).tasks)
            ? ((colVal as Record<string, unknown>).tasks as unknown[])
            : [];
        for (const item of colTasks) {
          if (typeof item !== "object" || item === null) {
            continue;
          }
          const rec = item as Record<string, unknown>;
          const id = String(rec.id ?? rec.task_id ?? "");
          if (id.length === 0 || seenIds.has(id)) {
            continue;
          }
          seenIds.add(id);
          tasks.push(normalizeHermesKanbanTask({ status, ...rec }, resolveLinks?.(id) ?? []));
        }
      }
    }

    if (Array.isArray(raw.tasks)) {
      for (const item of raw.tasks) {
        if (typeof item !== "object" || item === null) {
          continue;
        }
        const rec = item as Record<string, unknown>;
        const id = String(rec.id ?? rec.task_id ?? "");
        if (id.length === 0 || seenIds.has(id)) {
          continue;
        }
        seenIds.add(id);
        tasks.push(normalizeHermesKanbanTask(rec, resolveLinks?.(id) ?? []));
      }
    }

    const latestEventId =
      typeof raw.latest_event_id === "number" && Number.isFinite(raw.latest_event_id)
        ? Math.max(0, Math.floor(raw.latest_event_id))
        : 0;

    return {
      columns: columns.length > 0 ? columns : [...DEFAULT_KANBAN_COLUMNS],
      tasks,
      latestEventId,
    };
  }

  async getTask(taskId: string, linkedMindSessionIds: readonly string[] = []): Promise<KanbanTask> {
    const raw = await this.restJson(
      "GET",
      `/api/plugins/kanban/tasks/${encodeURIComponent(taskId)}`,
    );
    const taskObj =
      typeof raw.task === "object" && raw.task !== null
        ? (raw.task as Record<string, unknown>)
        : raw;
    const comments = Array.isArray(raw.comments) ? raw.comments : taskObj.comments;
    return normalizeHermesKanbanTask(
      { ...taskObj, ...(comments !== undefined ? { comments } : {}) },
      linkedMindSessionIds,
    );
  }

  async createTask(
    params: KanbanTaskCreateParams,
    linkedMindSessionIds: readonly string[] = [],
  ): Promise<KanbanTask> {
    const body: Record<string, unknown> = {
      title: params.title,
      ...(params.description !== undefined ? { description: params.description } : {}),
      ...(params.status === "triage" ? { triage: true } : {}),
      ...(params.status !== undefined && params.status !== "scheduled"
        ? { status: params.status }
        : {}),
      ...(params.priority !== undefined ? { priority: params.priority } : {}),
      ...(params.labels !== undefined ? { labels: params.labels } : {}),
      ...(params.parentIds !== undefined ? { parents: params.parentIds } : {}),
    };

    const raw = await this.restJson("POST", "/api/plugins/kanban/tasks", body);
    const taskObj =
      typeof raw.task === "object" && raw.task !== null
        ? (raw.task as Record<string, unknown>)
        : raw;
    const created = normalizeHermesKanbanTask(taskObj, linkedMindSessionIds);

    if (params.status === "scheduled" || params.scheduledUntil !== undefined) {
      return await this.scheduleTask(
        {
          taskId: created.taskId,
          ...(params.scheduledUntil !== undefined ? { until: params.scheduledUntil } : {}),
          ...(params.scheduleReason !== undefined ? { reason: params.scheduleReason } : {}),
        },
        linkedMindSessionIds,
      );
    }

    return created;
  }

  async updateTask(
    params: KanbanTaskUpdateParams,
    linkedMindSessionIds: readonly string[] = [],
  ): Promise<KanbanTask> {
    if (params.clearSchedule === true) {
      await this.restJson(
        "POST",
        `/api/plugins/kanban/tasks/${encodeURIComponent(params.taskId)}/unblock`,
        {
          ...(params.scheduleReason !== undefined ? { reason: params.scheduleReason } : {}),
        },
      );
    }

    const patchBody: Record<string, unknown> = {};
    if (params.title !== undefined) {
      patchBody.title = params.title;
    }
    if (params.description !== undefined) {
      patchBody.description = params.description;
    }
    if (params.priority !== undefined) {
      patchBody.priority = params.priority;
    }
    if (params.labels !== undefined) {
      patchBody.labels = params.labels;
    }
    if (params.status !== undefined && params.status !== "scheduled") {
      patchBody.status = params.status;
    }

    let updated: KanbanTask | null = null;
    if (Object.keys(patchBody).length > 0) {
      const raw = await this.restJson(
        "PATCH",
        `/api/plugins/kanban/tasks/${encodeURIComponent(params.taskId)}`,
        patchBody,
      );
      const taskObj =
        typeof raw.task === "object" && raw.task !== null
          ? (raw.task as Record<string, unknown>)
          : raw;
      updated = normalizeHermesKanbanTask(taskObj, linkedMindSessionIds);
    }

    if (params.status === "scheduled" || params.scheduledUntil !== undefined) {
      return await this.scheduleTask(
        {
          taskId: params.taskId,
          ...(params.scheduledUntil !== undefined ? { until: params.scheduledUntil } : {}),
          ...(params.scheduleReason !== undefined ? { reason: params.scheduleReason } : {}),
        },
        linkedMindSessionIds,
      );
    }

    return updated ?? (await this.getTask(params.taskId, linkedMindSessionIds));
  }

  async transitionTask(
    params: KanbanTaskTransitionParams,
    linkedMindSessionIds: readonly string[] = [],
  ): Promise<KanbanTask> {
    if (params.status === "scheduled") {
      return await this.scheduleTask(
        {
          taskId: params.taskId,
          ...(params.until !== undefined ? { until: params.until } : {}),
          ...(params.reason !== undefined ? { reason: params.reason } : {}),
        },
        linkedMindSessionIds,
      );
    }

    const raw = await this.restJson(
      "PATCH",
      `/api/plugins/kanban/tasks/${encodeURIComponent(params.taskId)}`,
      {
        status: params.status,
        ...(params.reason !== undefined ? { reason: params.reason } : {}),
      },
    );
    const taskObj =
      typeof raw.task === "object" && raw.task !== null
        ? (raw.task as Record<string, unknown>)
        : raw;
    return normalizeHermesKanbanTask(taskObj, linkedMindSessionIds);
  }

  async scheduleTask(
    params: KanbanTaskScheduleParams,
    linkedMindSessionIds: readonly string[] = [],
  ): Promise<KanbanTask> {
    // Pass BOTH explicit `until` and `SCHEDULED_UNTIL=<ISO8601>` marker per #21 PoC findings so
    // Hermes v1.0.0 native dispatcher (`kanban.dispatch_in_gateway: true`) auto-wakes the Task.
    const reason = formatScheduledReasonWithUntil(params.until, params.reason);
    const body: Record<string, unknown> = {
      ...(params.until !== undefined ? { until: params.until } : {}),
      ...(reason.length > 0 ? { reason } : {}),
    };

    const raw = await this.restJson(
      "POST",
      `/api/plugins/kanban/tasks/${encodeURIComponent(params.taskId)}/schedule`,
      body,
    );
    const taskObj =
      typeof raw.task === "object" && raw.task !== null
        ? (raw.task as Record<string, unknown>)
        : raw;
    return normalizeHermesKanbanTask(taskObj, linkedMindSessionIds);
  }

  async addComment(
    params: KanbanTaskCommentAddParams,
    linkedMindSessionIds: readonly string[] = [],
  ): Promise<{ readonly task: KanbanTask; readonly comment: KanbanTaskComment }> {
    const raw = await this.restJson(
      "POST",
      `/api/plugins/kanban/tasks/${encodeURIComponent(params.taskId)}/comments`,
      { body: params.body },
    );
    const task = await this.getTask(params.taskId, linkedMindSessionIds);
    const rawCmt =
      typeof raw.comment === "object" && raw.comment !== null
        ? (raw.comment as Record<string, unknown>)
        : raw;
    const comment: KanbanTaskComment = {
      commentId: String(
        rawCmt.id ??
          rawCmt.comment_id ??
          task.comments[task.comments.length - 1]?.commentId ??
          "cmt-1",
      ),
      taskId: params.taskId,
      author: String(rawCmt.author ?? "user"),
      body: String(rawCmt.body ?? params.body),
      createdAt: normalizeTimestamp(
        rawCmt.created_at ?? rawCmt.createdAt,
        new Date().toISOString(),
      ),
    };
    return { task, comment };
  }

  async deleteTask(taskId: string): Promise<void> {
    await this.restJson("DELETE", `/api/plugins/kanban/tasks/${encodeURIComponent(taskId)}`);
  }

  private async restJson(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    // Fresh one-time `native-http` ticket per REST request over loopback WITHOUT Origin header (#21 PoC).
    const ticket = await this.controlSocket.mintSessionTicket({
      profileId: this.endpoint.profileId,
      instanceId: this.endpoint.instanceId,
      purpose: "native-http",
    });

    const parsed = new URL(path, this.endpoint.apiOrigin);
    if (parsed.protocol !== "http:" || !isLoopbackHostname(parsed.hostname)) {
      throw new KotoTransportError(
        createKotoError("forbidden", "Hermes Kanban REST calls must target loopback only", false),
      );
    }

    const encodedBody = body !== undefined ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {
      "X-Hermes-Gateway-Ticket": ticket.ticket,
      Accept: "application/json",
    };
    if (encodedBody !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(encodedBody, "utf8"));
    }

    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      let settled = false;
      const resolveOnce = (value: Record<string, unknown>): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(value);
      };
      const rejectOnce = (err: unknown): void => {
        if (settled) {
          return;
        }
        settled = true;
        reject(err);
      };

      const req = httpRequest(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port,
          path: `${parsed.pathname}${parsed.search}`,
          method,
          headers,
          timeout: this.requestTimeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer | string) => {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
          });
          res.on("error", (err) => {
            rejectOnce(
              new KotoTransportError(
                createKotoError(
                  "machine_disconnected",
                  `Hermes Kanban ${method} ${path} response stream error: ${err.message}`,
                  true,
                ),
                { cause: err },
              ),
            );
          });
          res.on("aborted", () => {
            rejectOnce(
              new KotoTransportError(
                createKotoError(
                  "machine_disconnected",
                  `Hermes Kanban ${method} ${path} response stream aborted`,
                  true,
                ),
              ),
            );
          });
          res.on("end", () => {
            const rawText = Buffer.concat(chunks).toString("utf8").trim();
            const statusCode = res.statusCode ?? 500;
            let parsedBody: unknown = {};
            if (rawText.length > 0) {
              try {
                parsedBody = JSON.parse(rawText);
              } catch {
                parsedBody = { message: rawText };
              }
            }
            if (statusCode < 200 || statusCode >= 300) {
              const errMsg =
                typeof parsedBody === "object" &&
                parsedBody !== null &&
                typeof (parsedBody as Record<string, unknown>).error === "string"
                  ? String((parsedBody as Record<string, unknown>).error)
                  : typeof parsedBody === "object" &&
                      parsedBody !== null &&
                      typeof (parsedBody as Record<string, unknown>).detail === "string"
                    ? String((parsedBody as Record<string, unknown>).detail)
                    : `Hermes Kanban ${method} ${path} failed with HTTP ${statusCode}`;
              const code =
                statusCode === 400
                  ? "invalid_request"
                  : statusCode === 401
                    ? "unauthorized"
                    : statusCode === 403
                      ? "forbidden"
                      : statusCode === 404
                        ? "not_found"
                        : statusCode === 409
                          ? "conflict"
                          : "internal_error";
              rejectOnce(
                new KotoTransportError(
                  createKotoError(code, errMsg, statusCode >= 500, {
                    httpStatus: statusCode,
                    method,
                    path,
                  }),
                ),
              );
              return;
            }
            resolveOnce(
              typeof parsedBody === "object" && parsedBody !== null
                ? (parsedBody as Record<string, unknown>)
                : {},
            );
          });
        },
      );

      req.on("timeout", () => {
        req.destroy();
        rejectOnce(
          new KotoTransportError(
            createKotoError(
              "timeout",
              `Hermes Kanban ${method} ${path} timed out after ${this.requestTimeoutMs}ms`,
              true,
            ),
          ),
        );
      });

      req.on("error", (err) => {
        rejectOnce(
          new KotoTransportError(
            createKotoError(
              "machine_disconnected",
              `Hermes Kanban ${method} ${path} network error: ${err.message}`,
              true,
            ),
            { cause: err },
          ),
        );
      });

      if (encodedBody !== undefined) {
        req.write(encodedBody, "utf8");
      }
      req.end();
    });
  }

  private handleRawEventsMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const obj = parsed as Record<string, unknown>;
    const rawList = Array.isArray(obj.events) ? obj.events : [obj];
    for (const item of rawList) {
      if (typeof item !== "object" || item === null) {
        continue;
      }
      const ev = item as Record<string, unknown>;
      const taskId = String(ev.task_id ?? ev.taskId ?? "");
      const kind = String(ev.kind ?? ev.type ?? "");
      if (taskId.length === 0 || kind.length === 0) {
        continue;
      }
      let payload: Record<string, unknown> = {};
      if (typeof ev.payload === "string") {
        try {
          const decoded = JSON.parse(ev.payload) as unknown;
          if (typeof decoded === "object" && decoded !== null) {
            payload = decoded as Record<string, unknown>;
          }
        } catch {
          payload = { raw: ev.payload };
        }
      } else if (typeof ev.payload === "object" && ev.payload !== null) {
        payload = ev.payload as Record<string, unknown>;
      }

      const id = typeof ev.id === "number" && Number.isFinite(ev.id) ? ev.id : undefined;
      const createdAt =
        typeof ev.created_at === "string"
          ? ev.created_at
          : typeof ev.created_at === "number"
            ? new Date(ev.created_at > 1e12 ? ev.created_at : ev.created_at * 1000).toISOString()
            : undefined;

      try {
        this.onKanbanEvent?.({
          ...(id !== undefined ? { id } : {}),
          taskId,
          kind,
          payload,
          ...(createdAt !== undefined ? { createdAt } : {}),
        });
      } catch {
        // Isolate consumer errors from the WS frame reader
      }
    }
  }
}
