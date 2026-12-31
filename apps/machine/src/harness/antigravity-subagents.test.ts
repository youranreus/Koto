import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrateSubagents, projectChild, readSubagents } from "../subagents.ts";
import type { HarnessPromptCallbacks } from "./adapter.ts";
import {
  AntigravitySubagentTracker,
  antigravityChildToolSessionId,
} from "./antigravity-subagents.ts";

const ROOT_ID = "273f04e1-9e0a-43db-b33d-a0122563d67c";
const CHILD_ID = "a5dfc73b-97d2-4465-92cf-98444731f02b";
const GRANDCHILD_ID = "ad77b491-0800-4ef8-96a5-b524ef64f7a8";

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE coding_sessions (session_id TEXT PRIMARY KEY);
    CREATE TABLE session_turns (turn_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
    CREATE TABLE child_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      parent_id TEXT NOT NULL,
      event_json TEXT NOT NULL
    );
    INSERT INTO coding_sessions VALUES ('s1');
    INSERT INTO session_turns VALUES ('t1', '2026-12-31T03:33:50.000Z');
  `);
  migrateSubagents(db);
  return db;
}

function makeCallbacks(db: DatabaseSync): HarnessPromptCallbacks {
  const anchor = {
    sessionId: "s1",
    turnId: "t1",
    afterSeq: 1,
    firstChunk: 0,
    startedAt: "2026-12-31T03:33:52.000Z",
  };
  return {
    onTextDelta() {},
    onThinkingDelta() {},
    onToolCall() {},
    onToolCallUpdate() {},
    onChildEvent(threadId, parentId, event) {
      projectChild(db, anchor, threadId, parentId, event);
    },
  };
}

function writeJson(path: string, data: unknown) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(data), "utf8");
}

describe("AntigravitySubagentTracker", () => {
  it("parses forwarded child toolCallId prefixes and ignores own session or non-UUIDs", () => {
    expect(antigravityChildToolSessionId(`${CHILD_ID}:call_1`, ROOT_ID)).toEqual({
      childId: CHILD_ID,
      callId: "call_1",
    });
    expect(antigravityChildToolSessionId(`${ROOT_ID}:call_1`, ROOT_ID)).toBeUndefined();
    expect(antigravityChildToolSessionId("plain_call_1", ROOT_ID)).toBeUndefined();
  });

  it("intercepts invoke_subagent launches and forwarded child tool calls without leaking to parent", () => {
    const db = createDb();
    const brainRoot = mkdtempSync(join(tmpdir(), "koto-agy-brain-"));
    tempDirs.push(brainRoot);
    const tracker = new AntigravitySubagentTracker({
      sessionId: "s1",
      harnessSessionId: ROOT_ID,
      brainRoots: [brainRoot],
    });
    const callbacks = makeCallbacks(db);
    tracker.onTurnStart(callbacks);

    // 1. Launch starts -> intercepted
    expect(
      tracker.interceptUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: "launch_1",
          title: "Run invoke_subagent",
          kind: "other",
          rawInput: {
            TypeName: "research",
            Role: "Project Structure Researcher",
            Prompt: "Inspect the workspace tree and report findings.",
          },
        },
        callbacks,
      ),
    ).toBe(true);

    // 2. Launch completes with conversationId -> registers child as running
    expect(
      tracker.interceptUpdate(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "launch_1",
          status: "completed",
          rawOutput: `Created the following subagent:\n{"conversationId":"${CHILD_ID}"}`,
        },
        callbacks,
      ),
    ).toBe(true);

    // 3. Forwarded child tool call arrives even after parent turn ends -> intercepted & projected
    tracker.onTurnEnd();
    expect(
      tracker.interceptUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: `${CHILD_ID}:cmd_1`,
          kind: "execute",
          title: "ls -la",
          rawInput: { command: "ls -la" },
        },
        null,
      ),
    ).toBe(true);

    // Ordinary parent tool call is NOT intercepted
    expect(
      tracker.interceptUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: "parent_read_1",
          kind: "read",
          title: "Read package.json",
        },
        callbacks,
      ),
    ).toBe(false);

    const list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries).toMatchObject([
      {
        threadId: CHILD_ID,
        title: "Project Structure Researcher",
        status: "running",
        stepCount: 1,
      },
    ]);
    tracker.dispose();
  });

  it("discovers subagents, nested children, transcript steps, completion and stop notices from disk", () => {
    const db = createDb();
    const brainRoot = mkdtempSync(join(tmpdir(), "koto-agy-brain-"));
    tempDirs.push(brainRoot);

    // Seed parent -> child -> grandchild on disk
    writeJson(join(brainRoot, ROOT_ID, ".system_generated", "subagents", `${CHILD_ID}.json`), {
      conversationId: CHILD_ID,
      subagentDescriptor: { typeName: "self", role: "Frontend Flow Researcher" },
      state: "SUBAGENT_STATE_ALIVE",
    });
    writeJson(join(brainRoot, CHILD_ID, ".system_generated", "messages", "m1.json"), {
      id: "m1",
      sender: ROOT_ID,
      recipient: CHILD_ID,
      timestamp: "2026-12-31T03:33:52.000Z",
      content: "调研前端会话展示流程并汇报。",
    });
    mkdirSync(join(brainRoot, CHILD_ID, ".system_generated", "logs"), { recursive: true });
    writeFileSync(
      join(brainRoot, CHILD_ID, ".system_generated", "logs", "transcript.jsonl"),
      [
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          thinking: "先列出桌面端入口文件",
          tool_calls: [{ name: "run_command", args: { CommandLine: '"ls apps/desktop/src"' } }],
        }),
        JSON.stringify({
          step_index: 2,
          type: "GENERIC",
          status: "DONE",
          content: "children.tsx\nsession-info-popover.tsx",
        }),
        JSON.stringify({
          step_index: 3,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          tool_calls: [{ name: "send_message", args: { Message: '"已完成前端展示流程调研。"' } }],
        }),
        JSON.stringify({
          step_index: 4,
          type: "GENERIC",
          status: "DONE",
          content: `Message sent to "${ROOT_ID}".`,
        }),
      ].join("\n"),
      "utf8",
    );

    // Grandchild stopped by cancellation notice
    writeJson(
      join(brainRoot, CHILD_ID, ".system_generated", "subagents", `${GRANDCHILD_ID}.json`),
      {
        conversationId: GRANDCHILD_ID,
        subagentDescriptor: { typeName: "research", role: "CSS Auditor" },
        state: "SUBAGENT_STATE_ALIVE",
      },
    );
    writeJson(join(brainRoot, GRANDCHILD_ID, ".system_generated", "messages", "g1.json"), {
      id: "g1",
      sender: CHILD_ID,
      recipient: GRANDCHILD_ID,
      timestamp: "2026-12-31T03:33:55.000Z",
      content: "检查 style.css",
    });
    writeJson(join(brainRoot, CHILD_ID, ".system_generated", "messages", "stop.json"), {
      id: "stop",
      sender: "system",
      recipient: CHILD_ID,
      timestamp: "2026-12-31T03:34:40.000Z",
      content:
        "[Notice] All your subagents and background tasks have been stopped due to user force cancellation.",
    });

    const tracker = new AntigravitySubagentTracker({
      sessionId: "s1",
      harnessSessionId: ROOT_ID,
      brainRoots: [brainRoot],
    });
    tracker.onTurnStart(makeCallbacks(db));

    // Before parent inbox receives child report: child is running, grandchild is interrupted
    let list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries).toMatchObject([
      {
        threadId: CHILD_ID,
        title: "Frontend Flow Researcher",
        status: "running",
        stepCount: 1,
        childCount: 1,
      },
      {
        threadId: GRANDCHILD_ID,
        parentThreadId: CHILD_ID,
        title: "CSS Auditor",
        status: "interrupted",
      },
    ]);

    // Child reports back to parent inbox -> transitions to completed
    writeJson(join(brainRoot, ROOT_ID, ".system_generated", "messages", "reply.json"), {
      id: "reply",
      sender: CHILD_ID,
      recipient: ROOT_ID,
      timestamp: "2026-12-31T03:34:23.000Z",
      content: "已完成前端展示流程调研。",
    });
    tracker.syncFromDisk();

    list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    const childSummary =
      list && "summaries" in list ? list.summaries.find((s) => s.threadId === CHILD_ID) : undefined;
    expect(childSummary).toMatchObject({
      status: "completed",
      preview: "已完成前端展示流程调研。",
    });

    const detail = readSubagents(db, "ep1", { sessionId: "s1", threadId: CHILD_ID, after: 0 });
    expect(detail && "changes" in detail && detail.description).toBe(
      "调研前端会话展示流程并汇报。",
    );
    tracker.dispose();
  });
});
