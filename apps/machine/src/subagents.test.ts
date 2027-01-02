import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  applySubagentAutoTitle,
  interruptRunningSubagents,
  migrateSubagents,
  projectChild,
  readSubagents,
} from "./subagents.ts";

function createTestDb() {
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
    INSERT INTO session_turns VALUES ('t1', '2026-12-31T00:00:00.000Z');
  `);
  migrateSubagents(db);
  return db;
}

const anchor = {
  sessionId: "s1",
  turnId: "t1",
  afterSeq: 1,
  firstChunk: 0,
  startedAt: "2026-12-31T00:00:00.000Z",
};

describe("subagents title extraction, preview and auto-title eligibility", () => {
  it("prioritizes task description/prompt over random native nickname and upgrades late arrivals", () => {
    const db = createTestDb();

    // First arrives a Codex agentPath / nickname without prompt.
    projectChild(db, anchor, "th1", "root", {
      params: { thread: { agentNickname: "Fermat", agentPath: "/root/review_example" } },
    });
    let list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries[0]?.title).toBe("Fermat");
    expect(list && "summaries" in list && list.summaries[0]?.origin).toBe("native");

    // Later arrives the real delegation prompt (short single line -> no LLM needed).
    const candidates = projectChild(db, anchor, "th1", "root", {
      type: "delegate",
      prompt: "## Inspect **session info** width",
    });
    expect(candidates).toEqual([]);
    list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries[0]?.title).toBe(
      "Inspect session info width",
    );
  });

  it("extracts Antigravity Role as concise structured title and skips LLM refinement", () => {
    const db = createTestDb();
    const candidates = projectChild(db, anchor, "th-agy", "root", {
      type: "tool_use",
      input: {
        Role: "Codebase Researcher",
        Prompt:
          "Please thoroughly read all files in apps/desktop and apps/machine and produce a long detailed architectural report.",
      },
    });
    expect(candidates).toEqual([]);
    const list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries[0]?.title).toBe("Codebase Researcher");
    // Concise structured title must not be overwritten by auto-title.
    expect(applySubagentAutoTitle(db, "s1", "th-agy", "代码库调研")).toBe(false);
  });

  it("emits an auto-title candidate once for long/multiline prompts and applies refined title", () => {
    const db = createTestDb();
    const longPrompt =
      "请帮我全面排查会话信息面板在窄屏模式下出现横向滚动条的具体原因，并给出符合设计规范的修复方案。\n顺便检查子会话卡片。";

    const first = projectChild(db, anchor, "th-long", "root", {
      type: "delegate",
      prompt: longPrompt,
    });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ sessionId: "s1", threadId: "th-long", question: longPrompt });

    // Subsequent events must not re-enqueue auto-title.
    const second = projectChild(db, anchor, "th-long", "root", {
      method: "item/agentMessage/delta",
      params: { itemId: "m1", delta: "正在读取 apps/desktop/src/design/style.css" },
    });
    expect(second).toEqual([]);

    let list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries[0]?.title.endsWith("…")).toBe(true);

    // Applying LLM-refined title updates summary cleanly.
    expect(applySubagentAutoTitle(db, "s1", "th-long", "排查会话信息面板横向滚动")).toBe(true);
    list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries[0]?.title).toBe(
      "排查会话信息面板横向滚动",
    );
  });

  it("does not treat Codex thread metadata as lost transcript content", () => {
    const db = createTestDb();
    for (const method of ["thread/started", "thread/status/changed", "thread/tokenUsage/updated"])
      projectChild(db, anchor, "child", "root", { method, params: { threadId: "child" } });
    projectChild(db, anchor, "child", "root", {
      method: "item/completed",
      params: { item: { type: "agentMessage", id: "reply", text: "完成" } },
    });
    const read = () => readSubagents(db, "ep1", { sessionId: "s1", threadId: "child", after: 0 });
    expect(read()).toMatchObject({ partial: false });
    projectChild(db, anchor, "child", "root", { method: "unknown/content" });
    expect(read()).toMatchObject({ partial: true });
  });

  it("halts at missing records and resumes from the same cursor after recovery", () => {
    const db = createTestDb();
    for (const id of ["a", "b", "c"])
      projectChild(db, anchor, "child", "root", {
        method: "item/completed",
        params: { item: { id, type: "agentMessage", text: id } },
      });
    const read = (after: number) =>
      readSubagents(db, "ep1", { sessionId: "s1", threadId: "child", epochId: "ep1", after });
    db.exec("SAVEPOINT missing; DELETE FROM subagent_changes WHERE seq = 2");
    expect(read(0)).toMatchObject({ gap: true, partial: true, cursor: 1, more: false });
    expect(read(1)).toMatchObject({ gap: true, cursor: 1, changes: [] });
    db.exec("ROLLBACK TO missing");
    expect(read(1)).toMatchObject({ partial: false, cursor: 3, more: false });
  });

  it("tracks stepCount, childCount and live/final preview without duplicating title", () => {
    const db = createTestDb();
    projectChild(db, anchor, "parent", "root", {
      type: "tool_use",
      input: { description: "排查样式", prompt: "Inspect CSS" },
    });
    projectChild(db, anchor, "parent", "root", {
      method: "item/completed",
      params: {
        item: { id: "cmd1", type: "commandExecution", command: "rg sessionChildren" },
      },
    });
    projectChild(db, anchor, "nested", "parent", {
      type: "delegate",
      prompt: "检查子项",
    });

    let list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    const parentSummary =
      list && "summaries" in list ? list.summaries.find((s) => s.threadId === "parent") : undefined;
    expect(parentSummary).toMatchObject({
      title: "排查样式",
      stepCount: 1,
      childCount: 1,
      preview: "执行命令 · rg sessionChildren",
    });

    // Final assistant text replaces preview after completion.
    projectChild(db, anchor, "parent", "root", {
      method: "item/completed",
      params: { item: { id: "msg1", type: "agentMessage", text: "已定位到残留宽度规则" } },
    });
    projectChild(db, anchor, "parent", "root", {
      method: "turn/completed",
      params: { turn: { status: "completed" } },
    });
    list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    const finished =
      list && "summaries" in list ? list.summaries.find((s) => s.threadId === "parent") : undefined;
    expect(finished).toMatchObject({
      status: "completed",
      preview: "已定位到残留宽度规则",
    });
  });

  it("does not split emoji grapheme clusters when truncating long titles", () => {
    const db = createTestDb();
    const text = `${"a".repeat(38)}🇺🇸 trailing words here`;
    projectChild(db, anchor, "th-emoji", "root", { type: "delegate", prompt: text });
    const list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    const title = list && "summaries" in list ? list.summaries[0]?.title : "";
    expect(title).toBe(`${"a".repeat(38)}🇺🇸…`);
  });

  it("formats Codex subAgentActivity agentPath and refines via first message when prompt is encrypted", () => {
    const db = createTestDb();
    // Codex subAgentActivity arrives with agentPath and no unencrypted prompt.
    const onSpawn = projectChild(db, anchor, "th-codex", "root", {
      type: "delegate",
      status: "running",
      agentPath: "/root/session_test_1",
    });
    expect(onSpawn).toEqual([]);

    let list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries[0]?.title).toBe("Session test 1");

    // Once the child emits its first substantive message, auto-title triggers using it.
    const onFirstMessage = projectChild(db, anchor, "th-codex", "root", {
      method: "item/completed",
      params: {
        item: {
          id: "msg1",
          type: "agentMessage",
          text: "测试子会话 1 已启动，正在核对支付回调签名逻辑。",
        },
      },
    });
    expect(onFirstMessage).toHaveLength(1);
    expect(onFirstMessage[0]?.question).toContain("Session test 1");
    expect(onFirstMessage[0]?.question).toContain("核对支付回调签名逻辑");

    // Sleep tool renders readable title and duration.
    projectChild(db, anchor, "th-codex", "root", {
      method: "item/completed",
      params: {
        item: { id: "slp1", type: "sleep", durationMs: 60000 },
      },
    });
    list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    expect(list && "summaries" in list && list.summaries[0]?.preview).toBe("等待 · 60 秒");
  });

  it("reconciles stale running subagents to interrupted on restart or process exit", () => {
    const db = createTestDb();
    projectChild(db, anchor, "th-run", "root", {
      type: "delegate",
      status: "running",
      agentPath: "/root/session_test_2",
    });
    projectChild(db, anchor, "th-done", "root", {
      type: "delegate",
      status: "completed",
      agentPath: "/root/session_test_1",
    });

    const count = interruptRunningSubagents(db, "2026-12-31T04:00:00.000Z");
    expect(count).toBe(1);
    const list = readSubagents(db, "ep1", { sessionId: "s1", after: 0 });
    const summaries = list && "summaries" in list ? list.summaries : [];
    expect(summaries.find((s) => s.threadId === "th-run")).toMatchObject({
      status: "interrupted",
      endedAt: "2026-12-31T04:00:00.000Z",
    });
    expect(summaries.find((s) => s.threadId === "th-done")).toMatchObject({
      status: "completed",
    });
  });

  it("does not emit stray duration text from Cursor/Grok task result metadata", () => {
    const db = createTestDb();
    projectChild(db, anchor, "th-grok", "root", {
      type: "tool-call-completed",
      toolCall: {
        type: "task",
        args: { description: "核对术语表子会话", prompt: "检查 GLOSSARY" },
        result: {
          status: "success",
          value: { isBackground: false, durationMs: 16000 },
        },
      },
    });
    const detail = readSubagents(db, "ep1", { sessionId: "s1", threadId: "th-grok", after: 0 });
    expect(detail && "changes" in detail && detail.changes).toEqual([]);
  });
});
