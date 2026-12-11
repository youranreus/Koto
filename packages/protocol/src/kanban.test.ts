import { describe, expect, it } from "vitest";
import {
  buildProtocolJsonSchema,
  KANBAN_EVENT_TYPES,
  KANBAN_TASK_STATUSES,
  kanbanBoardSnapshotSchema,
  kanbanTaskCreateParamsSchema,
  kanbanTaskOpenMindSessionResultSchema,
  kanbanTaskScheduleParamsSchema,
  kanbanTaskSchema,
  kanbanTaskTransitionParamsSchema,
} from "./index.ts";

describe("kanban protocol schemas", () => {
  it("validates primary Task board snapshot, Task CRUD, and scheduled until contracts", () => {
    const task = kanbanTaskSchema.parse({
      taskId: "task-001",
      uri: "koto://kanban/task-001",
      title: "Review Hermes v1.0.0 kanban wake-up",
      description: "Ensure scheduled tasks wake via native dispatcher",
      status: "scheduled",
      priority: "high",
      labels: ["research", "mind"],
      parentIds: [],
      assignee: "default",
      scheduledUntil: "2026-04-02T09:00:00.000Z",
      scheduleReason: "wait for nightly run SCHEDULED_UNTIL=2026-04-02T09:00:00.000Z",
      comments: [
        {
          commentId: "cmt-1",
          taskId: "task-001",
          author: "user",
          body: "Check logs tomorrow morning",
          createdAt: "2026-04-01T21:00:00.000Z",
        },
      ],
      linkedMindSessionIds: ["mind-sess-7"],
      createdAt: "2026-04-01T20:00:00.000Z",
      updatedAt: "2026-04-01T21:00:00.000Z",
    });
    expect(task.uri).toBe("koto://kanban/task-001");
    expect(task.scheduledUntil).toBe("2026-04-02T09:00:00.000Z");

    const board = kanbanBoardSnapshotSchema.parse({
      boardId: "primary",
      columns: [
        { status: "todo", title: "Todo", taskCount: 0 },
        { status: "scheduled", title: "Scheduled", taskCount: 1 },
      ],
      tasks: [task],
      latestKanbanEventId: 12,
      unreadCount: 1,
      epochId: "epoch-hub-1",
      hubSeq: 42,
      updatedAt: "2026-04-01T21:00:00.000Z",
    });
    expect(board.boardId).toBe("primary");
    expect(board.tasks).toHaveLength(1);

    expect(
      kanbanTaskCreateParamsSchema.parse({
        title: "Follow up on PR",
        priority: "normal",
        scheduledUntil: "2026-04-03T10:00:00.000Z",
      }).title,
    ).toBe("Follow up on PR");

    expect(
      kanbanTaskScheduleParamsSchema.parse({
        taskId: "task-001",
        until: "2026-04-03T10:00:00.000Z",
        reason: "defer until tomorrow",
      }).until,
    ).toBe("2026-04-03T10:00:00.000Z");

    expect(
      kanbanTaskTransitionParamsSchema.parse({
        taskId: "task-001",
        status: "scheduled",
        until: "2026-04-03T10:00:00.000Z",
      }).status,
    ).toBe("scheduled");

    expect(
      kanbanTaskScheduleParamsSchema.safeParse({
        taskId: "task-001",
        until: "not-a-timestamp",
      }).success,
    ).toBe(false);
  });

  it("validates Task -> Mind Session bidirectional handoff result", () => {
    const result = kanbanTaskOpenMindSessionResultSchema.parse({
      task: {
        taskId: "task-001",
        uri: "koto://kanban/task-001",
        title: "Audit deployment",
        description: "Check TLS proxy limits",
        status: "todo",
        priority: "high",
        labels: [],
        parentIds: [],
        comments: [],
        linkedMindSessionIds: ["mind-sess-99"],
        createdAt: "2026-04-01T10:00:00.000Z",
        updatedAt: "2026-04-01T10:05:00.000Z",
      },
      session: {
        sessionId: "mind-sess-99",
        title: "Task: Audit deployment",
        status: "idle",
        messageCount: 1,
        linkedTaskIds: ["task-001"],
        createdAt: "2026-04-01T10:05:00.000Z",
        updatedAt: "2026-04-01T10:05:00.000Z",
      },
      injectedReference: "Reference: koto://kanban/task-001\nTitle: Audit deployment",
      created: true,
      link: {
        taskId: "task-001",
        taskUri: "koto://kanban/task-001",
        mindSessionId: "mind-sess-99",
        linkedAt: "2026-04-01T10:05:00.000Z",
        taskTitle: "Audit deployment",
      },
    });
    expect(result.created).toBe(true);
    expect(result.link.taskUri).toBe("koto://kanban/task-001");
    expect(result.session.linkedTaskIds).toContain("task-001");
    expect(result.task.linkedMindSessionIds).toContain("mind-sess-99");
  });

  it("registers all Kanban definitions in exported protocol JSON schema", () => {
    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    expect(defs.KanbanTask).toBeDefined();
    expect(defs.KanbanBoardSnapshot).toBeDefined();
    expect(defs.KanbanTaskOpenMindSessionResult).toBeDefined();
    expect(KANBAN_TASK_STATUSES).toContain("scheduled");
    expect(KANBAN_EVENT_TYPES).toContain("kanban.task.unblocked");
  });
});
