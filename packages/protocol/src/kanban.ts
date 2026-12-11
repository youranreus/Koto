import { z } from "zod";
import { mindSessionSchema, mindTaskLinkSchema } from "./mind.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const KANBAN_TASK_STATUSES = [
  "triage",
  "todo",
  "ready",
  "in_progress",
  "review",
  "scheduled",
  "blocked",
  "done",
  "cancelled",
] as const;
export const kanbanTaskStatusSchema = z.enum(KANBAN_TASK_STATUSES);
export type KanbanTaskStatus = z.infer<typeof kanbanTaskStatusSchema>;

export const KANBAN_TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const kanbanTaskPrioritySchema = z.enum(KANBAN_TASK_PRIORITIES);
export type KanbanTaskPriority = z.infer<typeof kanbanTaskPrioritySchema>;

export const KANBAN_EVENT_TYPES = [
  "kanban.task.created",
  "kanban.task.updated",
  "kanban.task.deleted",
  "kanban.task.commented",
  "kanban.task.unblocked",
  "kanban.board.synced",
] as const;
export const kanbanEventTypeSchema = z.enum(KANBAN_EVENT_TYPES);
export type KanbanEventType = z.infer<typeof kanbanEventTypeSchema>;

export const kanbanTaskCommentSchema = z.object({
  commentId: nonEmptyString,
  taskId: nonEmptyString,
  author: nonEmptyString,
  body: z.string(),
  createdAt: isoTimestamp,
});
export type KanbanTaskComment = z.infer<typeof kanbanTaskCommentSchema>;

export const kanbanTaskSchema = z.object({
  taskId: nonEmptyString,
  uri: nonEmptyString,
  title: nonEmptyString,
  description: z.string(),
  status: kanbanTaskStatusSchema,
  priority: kanbanTaskPrioritySchema,
  labels: z.array(nonEmptyString),
  parentIds: z.array(nonEmptyString),
  assignee: nonEmptyString.optional(),
  scheduledUntil: isoTimestamp.optional(),
  scheduleReason: z.string().optional(),
  comments: z.array(kanbanTaskCommentSchema),
  linkedMindSessionIds: z.array(nonEmptyString),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type KanbanTask = z.infer<typeof kanbanTaskSchema>;

export const kanbanBoardColumnSchema = z.object({
  status: kanbanTaskStatusSchema,
  title: nonEmptyString,
  taskCount: nonNegativeInt,
});
export type KanbanBoardColumn = z.infer<typeof kanbanBoardColumnSchema>;

export const kanbanBoardSnapshotSchema = z.object({
  boardId: nonEmptyString,
  columns: z.array(kanbanBoardColumnSchema),
  tasks: z.array(kanbanTaskSchema),
  latestKanbanEventId: nonNegativeInt,
  unreadCount: nonNegativeInt,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  updatedAt: isoTimestamp,
});
export type KanbanBoardSnapshot = z.infer<typeof kanbanBoardSnapshotSchema>;

export const kanbanBoardGetParamsSchema = z.object({
  includeDone: z.boolean().optional(),
  status: kanbanTaskStatusSchema.optional(),
});
export type KanbanBoardGetParams = z.infer<typeof kanbanBoardGetParamsSchema>;

export const kanbanBoardGetResultSchema = z.object({
  board: kanbanBoardSnapshotSchema,
});
export type KanbanBoardGetResult = z.infer<typeof kanbanBoardGetResultSchema>;

export const kanbanTaskGetParamsSchema = z.object({
  taskId: nonEmptyString,
});
export type KanbanTaskGetParams = z.infer<typeof kanbanTaskGetParamsSchema>;

export const kanbanTaskGetResultSchema = z.object({
  task: kanbanTaskSchema,
});
export type KanbanTaskGetResult = z.infer<typeof kanbanTaskGetResultSchema>;

export const kanbanTaskCreateParamsSchema = z.object({
  title: nonEmptyString,
  description: z.string().optional(),
  status: kanbanTaskStatusSchema.optional(),
  priority: kanbanTaskPrioritySchema.optional(),
  labels: z.array(nonEmptyString).optional(),
  parentIds: z.array(nonEmptyString).optional(),
  scheduledUntil: isoTimestamp.optional(),
  scheduleReason: z.string().optional(),
});
export type KanbanTaskCreateParams = z.infer<typeof kanbanTaskCreateParamsSchema>;

export const kanbanTaskCreateResultSchema = z.object({
  task: kanbanTaskSchema,
});
export type KanbanTaskCreateResult = z.infer<typeof kanbanTaskCreateResultSchema>;

export const kanbanTaskUpdateParamsSchema = z.object({
  taskId: nonEmptyString,
  title: nonEmptyString.optional(),
  description: z.string().optional(),
  status: kanbanTaskStatusSchema.optional(),
  priority: kanbanTaskPrioritySchema.optional(),
  labels: z.array(nonEmptyString).optional(),
  scheduledUntil: isoTimestamp.optional(),
  scheduleReason: z.string().optional(),
  clearSchedule: z.boolean().optional(),
});
export type KanbanTaskUpdateParams = z.infer<typeof kanbanTaskUpdateParamsSchema>;

export const kanbanTaskUpdateResultSchema = z.object({
  task: kanbanTaskSchema,
});
export type KanbanTaskUpdateResult = z.infer<typeof kanbanTaskUpdateResultSchema>;

export const kanbanTaskTransitionParamsSchema = z.object({
  taskId: nonEmptyString,
  status: kanbanTaskStatusSchema,
  until: isoTimestamp.optional(),
  reason: z.string().optional(),
});
export type KanbanTaskTransitionParams = z.infer<typeof kanbanTaskTransitionParamsSchema>;

export const kanbanTaskTransitionResultSchema = z.object({
  task: kanbanTaskSchema,
});
export type KanbanTaskTransitionResult = z.infer<typeof kanbanTaskTransitionResultSchema>;

export const kanbanTaskScheduleParamsSchema = z.object({
  taskId: nonEmptyString,
  until: isoTimestamp.optional(),
  reason: z.string().optional(),
});
export type KanbanTaskScheduleParams = z.infer<typeof kanbanTaskScheduleParamsSchema>;

export const kanbanTaskScheduleResultSchema = z.object({
  task: kanbanTaskSchema,
});
export type KanbanTaskScheduleResult = z.infer<typeof kanbanTaskScheduleResultSchema>;

export const kanbanTaskCommentAddParamsSchema = z.object({
  taskId: nonEmptyString,
  body: nonEmptyString,
});
export type KanbanTaskCommentAddParams = z.infer<typeof kanbanTaskCommentAddParamsSchema>;

export const kanbanTaskCommentAddResultSchema = z.object({
  task: kanbanTaskSchema,
  comment: kanbanTaskCommentSchema,
});
export type KanbanTaskCommentAddResult = z.infer<typeof kanbanTaskCommentAddResultSchema>;

export const kanbanTaskDeleteParamsSchema = z.object({
  taskId: nonEmptyString,
});
export type KanbanTaskDeleteParams = z.infer<typeof kanbanTaskDeleteParamsSchema>;

export const kanbanTaskDeleteResultSchema = z.object({
  taskId: nonEmptyString,
  deleted: z.boolean(),
});
export type KanbanTaskDeleteResult = z.infer<typeof kanbanTaskDeleteResultSchema>;

export const kanbanTaskOpenMindSessionParamsSchema = z.object({
  taskId: nonEmptyString,
  mindSessionId: nonEmptyString.optional(),
  createNew: z.boolean().optional(),
  initialPrompt: nonEmptyString.optional(),
});
export type KanbanTaskOpenMindSessionParams = z.infer<typeof kanbanTaskOpenMindSessionParamsSchema>;

export const kanbanTaskOpenMindSessionResultSchema = z.object({
  task: kanbanTaskSchema,
  session: mindSessionSchema,
  injectedReference: nonEmptyString,
  created: z.boolean(),
  link: mindTaskLinkSchema,
});
export type KanbanTaskOpenMindSessionResult = z.infer<typeof kanbanTaskOpenMindSessionResultSchema>;

export const kanbanTaskEventPayloadSchema = z.object({
  task: kanbanTaskSchema,
  kanbanEventId: nonNegativeInt.optional(),
  reason: z.string().optional(),
  unreadCount: nonNegativeInt.optional(),
});
export type KanbanTaskEventPayload = z.infer<typeof kanbanTaskEventPayloadSchema>;

export const kanbanTaskDeletedPayloadSchema = z.object({
  taskId: nonEmptyString,
  kanbanEventId: nonNegativeInt.optional(),
  unreadCount: nonNegativeInt.optional(),
});
export type KanbanTaskDeletedPayload = z.infer<typeof kanbanTaskDeletedPayloadSchema>;
