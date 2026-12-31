import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HarnessPromptCallbacks } from "./adapter.ts";
import { asRecord } from "./shared.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONVERSATION_ID_RE =
  /["']?conversationId["']?\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']?/i;

const LAUNCH_TITLES = new Set([
  "Running start_subagent",
  "Run start_subagent?",
  "Run start_subagent",
  "Running invoke_subagent",
  "Run invoke_subagent?",
  "Run invoke_subagent",
]);

const SWARM_TITLES = new Set(["Running swarm", "Run swarm?", "Run swarm"]);

const STOP_NOTICE_REASONS = [
  "stopped due to server restart",
  "stopped due to user force cancellation",
] as const;

const MAX_DESCENDANT_DEPTH = 4;
const POLL_INTERVAL_MS = 1000;

type ChildSink = NonNullable<HarnessPromptCallbacks["onChildEvent"]>;

type LaunchMeta = {
  role?: string | undefined;
  prompt?: string | undefined;
};

type SubagentFileRecord = {
  conversationId?: string;
  subagentDescriptor?: {
    typeName?: string;
    role?: string;
  };
  state?: string;
};

type InboxMessage = {
  id?: string;
  sender?: string;
  recipient?: string;
  timestamp?: string;
  content?: string;
  sourceMetadata?: {
    conversationId?: string;
  };
};

type TranscriptToolCall = {
  name?: string;
  args?: Record<string, unknown>;
};

type TranscriptStep = {
  step_index?: number;
  type?: string;
  status?: string;
  created_at?: string;
  thinking?: string;
  content?: string;
  tool_calls?: TranscriptToolCall[];
};

type TrackedChild = {
  parentId: string;
  emittedRole: boolean;
  emittedPrompt: boolean;
  transcriptRead: boolean;
  emittedSteps: Set<string>;
  lastStatus?: "running" | "completed" | "interrupted" | "failed" | undefined;
};

export function antigravityChildToolSessionId(
  toolCallId: unknown,
  sessionId: string,
): { childId: string; callId: string } | undefined {
  if (typeof toolCallId !== "string") return undefined;
  const sep = toolCallId.indexOf(":");
  if (sep <= 0) return undefined;
  const prefix = toolCallId.slice(0, sep);
  const suffix = toolCallId.slice(sep + 1);
  if (!suffix.trim() || !UUID_RE.test(prefix)) return undefined;
  if (prefix.toLowerCase() === sessionId.trim().toLowerCase()) return undefined;
  return { childId: prefix, callId: suffix };
}

function isLaunchToolCall(update: Record<string, unknown>): boolean {
  const kind = update.kind;
  if (kind !== undefined && kind !== null && kind !== "other") return false;
  const meta = asRecord(update._meta);
  if (meta?.is_mcp_tool_call === true) return false;
  const title = typeof update.title === "string" ? update.title.trim() : "";
  if (LAUNCH_TITLES.has(title)) return true;
  if (SWARM_TITLES.has(title)) {
    const rawInput = asRecord(update.rawInput);
    const action = typeof rawInput?.action === "string" ? rawInput.action.toLowerCase() : "";
    return action === "add";
  }
  return false;
}

function extractLaunchMeta(rawInput: unknown): LaunchMeta {
  const rec = asRecord(rawInput);
  if (!rec) return {};
  if (Array.isArray(rec.Subagents) && rec.Subagents.length > 0) {
    const first = asRecord(rec.Subagents[0]);
    const role = typeof first?.Role === "string" ? first.Role.trim() : undefined;
    const prompt = typeof first?.Prompt === "string" ? first.Prompt.trim() : undefined;
    return { ...(role ? { role } : {}), ...(prompt ? { prompt } : {}) };
  }
  const role =
    (typeof rec.Role === "string" ? rec.Role.trim() : undefined) ??
    (typeof rec.role === "string" ? rec.role.trim() : undefined) ??
    (typeof rec.name === "string" ? rec.name.trim() : undefined);
  const prompt =
    (typeof rec.Prompt === "string" ? rec.Prompt.trim() : undefined) ??
    (typeof rec.prompt === "string" ? rec.prompt.trim() : undefined) ??
    (typeof rec.brief === "string" ? rec.brief.trim() : undefined);
  return { ...(role ? { role } : {}), ...(prompt ? { prompt } : {}) };
}

function extractOutputText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => extractOutputText(item))
      .filter(Boolean)
      .join("\n");
  }
  const rec = asRecord(value);
  if (!rec) return "";
  if (typeof rec.text === "string") return rec.text;
  if (rec.content !== undefined) return extractOutputText(rec.content);
  if (typeof rec.conversationId === "string")
    return JSON.stringify({ conversationId: rec.conversationId });
  try {
    return JSON.stringify(rec);
  } catch {
    return "";
  }
}

function extractSpawnedConversationId(update: Record<string, unknown>): string | undefined {
  for (const candidate of [update.rawOutput, update.content, update.output, update.result]) {
    if (candidate === undefined) continue;
    const rec = asRecord(candidate);
    if (typeof rec?.conversationId === "string" && UUID_RE.test(rec.conversationId)) {
      return rec.conversationId;
    }
    const text = extractOutputText(candidate);
    const match = CONVERSATION_ID_RE.exec(text);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function parseJsonStringValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Fall through to raw string.
    }
  }
  return trimmed;
}

function parseToolCallInput(args: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!args) return {};
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    normalized[key] = parseJsonStringValue(value) ?? value;
  }
  return normalized;
}

function readJsonFile<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function readInboxMessages(brainRoot: string, conversationId: string): InboxMessage[] {
  const dir = join(brainRoot, conversationId, ".system_generated", "messages");
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const messages: InboxMessage[] = [];
  for (const name of entries) {
    if (!name.endsWith(".json") || name === "read.json") continue;
    const parsed = readJsonFile<InboxMessage>(join(dir, name));
    if (parsed) messages.push(parsed);
  }
  return messages;
}

function parseTimestampMs(raw: string | undefined): number {
  if (!raw) return Number.NaN;
  return Date.parse(raw);
}

function isStopNotice(msg: InboxMessage): boolean {
  if (msg.sender !== "system" || msg.sourceMetadata?.conversationId !== undefined) return false;
  const content = msg.content ?? "";
  return (
    content.startsWith("[Notice]") && STOP_NOTICE_REASONS.some((reason) => content.includes(reason))
  );
}

export class AntigravitySubagentTracker {
  private readonly sessionId: string;
  private readonly harnessSessionId: string;
  private readonly profileDirs: readonly string[];
  private sink: ChildSink | undefined;
  private turnActive = false;
  private resolvedBrainRoot: string | undefined;
  private readonly launchToolCalls = new Map<string, LaunchMeta>();
  private readonly children = new Map<string, TrackedChild>();
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(options: {
    sessionId: string;
    harnessSessionId: string;
    env?: NodeJS.ProcessEnv;
    brainRoots?: readonly string[];
  }) {
    this.sessionId = options.sessionId;
    this.harnessSessionId = options.harnessSessionId;
    if (options.brainRoots && options.brainRoots.length > 0) {
      this.profileDirs = options.brainRoots;
    } else {
      const geminiHome = options.env?.GEMINI_HOME?.trim() || join(homedir(), ".gemini");
      this.profileDirs = [
        join(geminiHome, "antigravity-cli", "brain"),
        join(geminiHome, "antigravity-acp", "brain"),
        join(geminiHome, "brain"),
      ];
    }
  }

  onTurnStart(callbacks: HarnessPromptCallbacks): void {
    if (this.disposed) return;
    if (callbacks.onChildEvent) this.sink = callbacks.onChildEvent;
    this.turnActive = true;
    this.syncFromDisk();
    if (this.hasActiveChildren()) this.schedulePoll();
  }

  onTurnEnd(): void {
    this.turnActive = false;
    this.syncFromDisk();
    if (this.hasActiveChildren()) {
      this.schedulePoll();
    } else {
      this.clearPoll();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.turnActive = false;
    this.clearPoll();
    this.launchToolCalls.clear();
    this.children.clear();
  }

  interceptUpdate(
    update: Record<string, unknown>,
    callbacks: HarnessPromptCallbacks | null,
  ): boolean {
    if (this.disposed) return false;
    if (callbacks?.onChildEvent) this.sink = callbacks.onChildEvent;

    const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
    if (kind !== "tool_call" && kind !== "tool_call_update" && kind !== "tool_call_content_chunk") {
      return false;
    }

    // 1. Forwarded child-conversation tool calls: toolCallId = "<childUUID>:<callId>"
    const forwarded = antigravityChildToolSessionId(update.toolCallId, this.harnessSessionId);
    if (forwarded) {
      const child = this.ensureChild(forwarded.childId, this.harnessSessionId);
      // Sync disk first so Role/Prompt and transcript.jsonl populate when available.
      this.syncFromDisk();
      if (!child.transcriptRead && kind !== "tool_call_content_chunk") {
        const title = typeof update.title === "string" ? update.title : undefined;
        this.emit(forwarded.childId, child.parentId, {
          toolCallId: forwarded.callId,
          kind: update.kind ?? "other",
          toolCall: {
            type: update.kind ?? "other",
            ...(title ? { title } : {}),
            ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
            ...(update.rawOutput !== undefined ? { output: update.rawOutput } : {}),
            ...(update.content !== undefined ? { content: update.content } : {}),
          },
        });
      }
      this.schedulePoll();
      return true;
    }

    // 2. Native subagent launch calls (invoke_subagent / start_subagent / swarm add)
    const callId = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
    const matchedLaunch =
      isLaunchToolCall(update) || (callId !== undefined && this.launchToolCalls.has(callId));
    if (!matchedLaunch) return false;

    const existingMeta = (callId ? this.launchToolCalls.get(callId) : undefined) ?? {};
    const nextMeta = extractLaunchMeta(update.rawInput);
    const mergedMeta: LaunchMeta = {
      ...(existingMeta.role || nextMeta.role ? { role: nextMeta.role ?? existingMeta.role } : {}),
      ...(existingMeta.prompt || nextMeta.prompt
        ? { prompt: nextMeta.prompt ?? existingMeta.prompt }
        : {}),
    };
    if (callId) this.launchToolCalls.set(callId, mergedMeta);

    const childId = extractSpawnedConversationId(update);
    if (childId) {
      const child = this.ensureChild(childId, this.harnessSessionId);
      const shouldEmitRole = Boolean(mergedMeta.role && !child.emittedRole);
      const shouldEmitPrompt = Boolean(mergedMeta.prompt && !child.emittedPrompt);
      if (shouldEmitRole || shouldEmitPrompt) {
        if (shouldEmitRole) child.emittedRole = true;
        if (shouldEmitPrompt) child.emittedPrompt = true;
        child.lastStatus = "running";
        this.emit(childId, child.parentId, {
          type: "delegate",
          status: "running",
          ...(mergedMeta.role ? { Role: mergedMeta.role } : {}),
          ...(mergedMeta.prompt ? { prompt: mergedMeta.prompt } : {}),
        });
      }
      this.syncFromDisk();
      this.schedulePoll();
    } else if (update.status === "completed") {
      // Output may omit conversationId in some agy versions; discover from disk right away.
      this.syncFromDisk();
      this.schedulePoll();
    }

    if (callId && (update.status === "completed" || update.status === "failed")) {
      this.launchToolCalls.delete(callId);
    }
    return true;
  }

  private ensureChild(childId: string, parentId: string): TrackedChild {
    let tracked = this.children.get(childId);
    if (!tracked) {
      tracked = {
        parentId,
        emittedRole: false,
        emittedPrompt: false,
        transcriptRead: false,
        emittedSteps: new Set(),
      };
      this.children.set(childId, tracked);
    }
    return tracked;
  }

  private emit(childId: string, parentId: string, event: unknown): void {
    this.sink?.(childId, parentId, event);
  }

  private findBrainRoot(): string | undefined {
    if (this.resolvedBrainRoot && existsSync(join(this.resolvedBrainRoot, this.harnessSessionId))) {
      return this.resolvedBrainRoot;
    }
    for (const root of this.profileDirs) {
      if (existsSync(join(root, this.harnessSessionId))) {
        this.resolvedBrainRoot = root;
        return root;
      }
    }
    return undefined;
  }

  private hasActiveChildren(): boolean {
    if (this.launchToolCalls.size > 0) return true;
    for (const child of this.children.values()) {
      if (!child.lastStatus || child.lastStatus === "running") return true;
    }
    return false;
  }

  private schedulePoll(): void {
    if (this.disposed || this.pollTimer !== undefined) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined;
      if (this.disposed) return;
      this.syncFromDisk();
      if (this.turnActive || this.hasActiveChildren()) {
        this.schedulePoll();
      }
    }, POLL_INTERVAL_MS);
  }

  private clearPoll(): void {
    if (this.pollTimer !== undefined) {
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  syncFromDisk(): void {
    if (this.disposed || !this.sink) return;
    const brainRoot = this.findBrainRoot();
    if (!brainRoot) return;
    this.syncBranch(brainRoot, this.harnessSessionId, 0, new Set([this.harnessSessionId]));
  }

  private syncBranch(
    brainRoot: string,
    parentId: string,
    depth: number,
    visited: Set<string>,
  ): void {
    if (depth >= MAX_DESCENDANT_DEPTH) return;
    const subagentsDir = join(brainRoot, parentId, ".system_generated", "subagents");
    let entries: string[];
    try {
      entries = readdirSync(subagentsDir);
    } catch {
      return;
    }
    const parentInbox = readInboxMessages(brainRoot, parentId);
    let parentStoppedAt = Number.NEGATIVE_INFINITY;
    const latestReportByChild = new Map<string, number>();
    for (const msg of parentInbox) {
      const ts = parseTimestampMs(msg.timestamp);
      const effectiveTs = Number.isNaN(ts) ? Number.POSITIVE_INFINITY : ts;
      if (isStopNotice(msg) && !Number.isNaN(ts)) {
        parentStoppedAt = Math.max(parentStoppedAt, ts);
      }
      const reporter = msg.sender === "system" ? msg.sourceMetadata?.conversationId : msg.sender;
      if (reporter && UUID_RE.test(reporter)) {
        latestReportByChild.set(
          reporter,
          Math.max(latestReportByChild.get(reporter) ?? Number.NEGATIVE_INFINITY, effectiveTs),
        );
      }
    }

    for (const name of entries) {
      if (!name.endsWith(".json")) continue;
      const childId = name.slice(0, -5);
      if (!UUID_RE.test(childId) || visited.has(childId)) continue;
      visited.add(childId);

      const record = readJsonFile<SubagentFileRecord>(join(subagentsDir, name));
      if (!record) continue;

      const tracked = this.ensureChild(childId, parentId);
      tracked.parentId = parentId;

      const childInbox = readInboxMessages(brainRoot, childId);
      let firstPrompt: string | undefined;
      let firstPromptTs = Number.POSITIVE_INFINITY;
      let lastInstructedAt = Number.NEGATIVE_INFINITY;
      for (const msg of childInbox) {
        if (msg.sender !== parentId) continue;
        const ts = parseTimestampMs(msg.timestamp);
        if (!Number.isNaN(ts)) {
          lastInstructedAt = Math.max(lastInstructedAt, ts);
        }
        const content = msg.content?.trim();
        if (content && (Number.isNaN(ts) ? firstPrompt === undefined : ts < firstPromptTs)) {
          firstPrompt = content;
          if (!Number.isNaN(ts)) firstPromptTs = ts;
        }
      }

      const role = record.subagentDescriptor?.role?.trim();
      const shouldEmitRole = Boolean(role && !tracked.emittedRole);
      const shouldEmitPrompt = Boolean(firstPrompt && !tracked.emittedPrompt);
      const needsInitial = !tracked.emittedRole && !tracked.emittedPrompt;
      if (shouldEmitRole || shouldEmitPrompt || needsInitial) {
        if (role) tracked.emittedRole = true;
        if (firstPrompt) tracked.emittedPrompt = true;
        this.emit(childId, parentId, {
          type: "delegate",
          status: "running",
          ...(role ? { Role: role } : {}),
          ...(firstPrompt ? { prompt: firstPrompt } : {}),
        });
      }

      this.syncTranscript(brainRoot, childId, tracked);

      const state = record.state?.trim().toUpperCase();
      const reportedAt = latestReportByChild.get(childId) ?? Number.NEGATIVE_INFINITY;
      const hasReported =
        reportedAt > Number.NEGATIVE_INFINITY &&
        (lastInstructedAt === Number.NEGATIVE_INFINITY || reportedAt >= lastInstructedAt);
      const stoppedByNotice =
        parentStoppedAt > Number.NEGATIVE_INFINITY &&
        (lastInstructedAt === Number.NEGATIVE_INFINITY || parentStoppedAt >= lastInstructedAt) &&
        parentStoppedAt > reportedAt;

      let nextStatus: "running" | "completed" | "interrupted" = "running";
      if (state === "SUBAGENT_STATE_KILLED" || state === "SUBAGENT_STATE_STOPPED") {
        nextStatus = hasReported ? "completed" : "interrupted";
      } else if (hasReported) {
        nextStatus = "completed";
      } else if (stoppedByNotice) {
        nextStatus = "interrupted";
      }

      if (tracked.lastStatus !== nextStatus) {
        const previousStatus = tracked.lastStatus;
        tracked.lastStatus = nextStatus;
        if (nextStatus === "completed" || nextStatus === "interrupted") {
          this.emit(childId, parentId, { type: nextStatus });
        } else if (previousStatus !== undefined) {
          this.emit(childId, parentId, { method: "turn/started", params: {} });
        }
      }

      this.syncBranch(brainRoot, childId, depth + 1, visited);
    }
  }

  private syncTranscript(brainRoot: string, childId: string, tracked: TrackedChild): void {
    const transcriptPath = join(
      brainRoot,
      childId,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    let raw: string;
    try {
      raw = readFileSync(transcriptPath, "utf8");
    } catch {
      return;
    }
    tracked.transcriptRead = true;
    let pendingToolIds: string[] = [];
    let pendingToolCursor = 0;
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim();
      if (!line) continue;
      let step: TranscriptStep;
      try {
        step = JSON.parse(line) as TranscriptStep;
      } catch {
        continue;
      }
      const stepIndex = typeof step.step_index === "number" ? step.step_index : i;
      const stepKey = `${stepIndex}:${step.type ?? ""}:${step.status ?? ""}:${step.content?.length ?? 0}:${step.thinking?.length ?? 0}:${step.tool_calls?.length ?? 0}`;

      if (step.type === "PLANNER_RESPONSE") {
        const blocks: Array<Record<string, unknown>> = [];
        pendingToolIds = [];
        pendingToolCursor = 0;
        if (typeof step.thinking === "string" && step.thinking.trim()) {
          blocks.push({ type: "thinking", thinking: step.thinking });
        }
        if (Array.isArray(step.tool_calls)) {
          for (let tcIndex = 0; tcIndex < step.tool_calls.length; tcIndex += 1) {
            const tc = step.tool_calls[tcIndex];
            const name = tc?.name?.trim();
            if (!name) continue;
            const input = parseToolCallInput(tc?.args);
            const toolId = `agy:${stepIndex}:${tcIndex}`;
            if (name === "send_message") {
              pendingToolIds.push("");
              const msg = typeof input.Message === "string" ? input.Message.trim() : "";
              if (msg) blocks.push({ type: "text", text: msg });
              continue;
            }
            if (name === "invoke_subagent" || name === "start_subagent") {
              pendingToolIds.push("");
              continue;
            }
            pendingToolIds.push(toolId);
            blocks.push({
              type: "tool_use",
              id: toolId,
              name,
              input,
            });
          }
        }
        if (typeof step.content === "string" && step.content.trim()) {
          blocks.push({ type: "text", text: step.content });
        }
        if (tracked.emittedSteps.has(stepKey)) continue;
        tracked.emittedSteps.add(stepKey);
        if (blocks.length > 0) {
          this.emit(childId, tracked.parentId, {
            type: "assistant",
            uuid: `agy:planner:${stepIndex}:${blocks.length}`,
            message: {
              id: `agy:${stepIndex}`,
              content: blocks,
            },
          });
        }
      } else if (step.type === "GENERIC") {
        const toolId =
          pendingToolCursor < pendingToolIds.length
            ? pendingToolIds[pendingToolCursor]
            : `agy:out:${stepIndex}`;
        pendingToolCursor += 1;
        if (!toolId) continue;
        if (tracked.emittedSteps.has(stepKey)) continue;
        tracked.emittedSteps.add(stepKey);
        const content = typeof step.content === "string" ? step.content.trim() : "";
        if (content) {
          this.emit(childId, tracked.parentId, {
            type: "assistant",
            uuid: `agy:result:${stepIndex}:${content.length}`,
            message: {
              id: `agy:res:${stepIndex}`,
              content: [{ type: "tool_result", tool_use_id: toolId, content }],
            },
          });
        }
      }
    }
  }
}
