import { describe, expect, test } from "vitest";
import {
  type ActivityTurnItem,
  aggregateFileChanges,
  buildTurnRows,
  computeWorkDurationMs,
  extractPendingApprovals,
  formatWorkDuration,
  groupActivities,
  resolveFoldOpen,
  summarizeActivities,
  type TurnItem,
} from "./conversation-engine.ts";

function read(
  id: string,
  path = "src/chart.ts",
  startMs = 1000,
  completedAtMs = 1200,
): ActivityTurnItem {
  return {
    id,
    kind: "read",
    label: `读取 ${path}`,
    path,
    status: "done",
    startMs,
    completedAtMs,
  };
}

function edit(
  id: string,
  path: string,
  added: number,
  removed: number,
  opts?: { created?: boolean; deleted?: boolean; status?: "done" | "error" | "running" },
): ActivityTurnItem {
  return {
    id,
    kind: "edit",
    label: `编辑 ${path}`,
    path,
    added,
    removed,
    created: opts?.created,
    deleted: opts?.deleted,
    status: opts?.status ?? "done",
    startMs: 1200,
    completedAtMs: 1500,
  };
}

function cmd(
  id: string,
  label = "pnpm test",
  status: "done" | "running" | "error" = "done",
): ActivityTurnItem {
  return {
    id,
    kind: "command",
    label,
    status,
    startMs: 1500,
    completedAtMs: 2000,
  };
}

function think(id: string, text = "分析刻度与边界"): TurnItem {
  return {
    id,
    kind: "thinking",
    label: "思考",
    detail: text,
    status: "done",
    startMs: 900,
    completedAtMs: 1000,
  };
}

function prose(id: string, text: string, startMs = 2000): TurnItem {
  return {
    id,
    kind: "markdown",
    text,
    startMs,
  };
}

function browser(id: string): TurnItem {
  return {
    id,
    kind: "browser",
    label: "浏览页面",
    status: "done",
    startMs: 1100,
    completedAtMs: 1400,
  };
}

function ask(id: string): TurnItem {
  return {
    id,
    kind: "askQuestion",
    label: "确认时间范围",
    status: "done",
    startMs: 1300,
    completedAtMs: 1400,
  };
}

function approval(id: string, title = "允许更新图表样式吗？"): TurnItem {
  return {
    id,
    kind: "approval",
    label: title,
    status: "pending",
    approvalTitle: title,
    approvalDetail: "修改 src/chart.ts 第 18-24 行",
    startMs: 1400,
  };
}

describe("conversation-engine: inner activity grouping (Appendix B)", () => {
  test("groups two consecutive reads and keeps single read standalone", () => {
    expect(groupActivities([read("r1")]).map((r) => `${r.type}:${r.count}`)).toEqual([
      "activity:1",
    ]);
    expect(groupActivities([read("r1"), read("r2")]).map((r) => `${r.type}:${r.count}`)).toEqual([
      "activityGroup:2",
    ]);
  });

  test("groups read + thinking, single thinking as activityGroup, and breaks on public prose or askQuestion", () => {
    expect(groupActivities([read("r1"), think("t1")]).map((r) => `${r.type}:${r.count}`)).toEqual([
      "activityGroup:2",
    ]);
    expect(groupActivities([think("t1")]).map((r) => `${r.type}:${r.count}`)).toEqual([
      "activityGroup:1",
    ]);
    expect(
      groupActivities([
        read("r1"),
        read("r2"),
        prose("m1", "中间说明"),
        read("r3"),
        read("r4"),
      ]).map((r) => `${r.type}:${r.count}`),
    ).toEqual(["activityGroup:2", "markdown:1", "activityGroup:2"]);
    expect(
      groupActivities([read("r1"), edit("e1", "a.ts", 2, 0), ask("q1"), read("r2"), cmd("c1")]).map(
        (r) => `${r.type}:${r.count}`,
      ),
    ).toEqual(["activityGroup:2", "activity:1", "activityGroup:2"]);
  });

  test("respects detailed density (shell & fileChange standalone) and 200-item split", () => {
    const seq = [read("r1"), edit("e1", "a.ts", 1, 0), cmd("c1")];
    expect(groupActivities(seq, "compact-all-grouped").map((r) => `${r.type}:${r.count}`)).toEqual([
      "activityGroup:3",
    ]);
    expect(groupActivities(seq, "detailed").map((r) => `${r.type}:${r.count}`)).toEqual([
      "activity:1",
      "activity:1",
      "activity:1",
    ]);

    const manyReads = Array.from({ length: 201 }, (_, i) => read(`r${i}`));
    expect(groupActivities(manyReads).map((r) => `${r.type}:${r.count}`)).toEqual([
      "activityGroup:200",
      "activity:1",
    ]);
  });

  test("handles browser runs requiring >= 2 browser items while keeping embedded thinking", () => {
    expect(
      groupActivities([browser("b1"), think("t1"), read("r1")]).map((r) => `${r.type}:${r.count}`),
    ).toEqual(["activity:1", "activityGroup:1", "activity:1"]);
    expect(
      groupActivities([browser("b1"), think("t1"), browser("b2")]).map(
        (r) => `${r.type}:${r.count}`,
      ),
    ).toEqual(["activityGroup:3"]);
  });

  test("summarizes activity slots in strict canonical order with path dedup on edits only", () => {
    const summary = summarizeActivities([
      read("r1", "src/a.ts"),
      read("r2", "src/a.ts"),
      edit("e1", "src/a.ts", 4, 1),
      edit("e2", "src/a.ts", 2, 0),
      edit("e3", "src/b.ts", 1, 0),
      cmd("c1"),
      {
        id: "s1",
        kind: "search",
        label: "搜索 tide",
        status: "done",
        startMs: 1,
        completedAtMs: 2,
      },
    ]);
    expect(summary).toBe("编辑 2 个文件, 读取 2 个文件, 搜索 1 次, 执行 1 条命令");
  });
});

describe("conversation-engine: outer WorkGroup folding, persistence, approvals & summary", () => {
  test("compares generating vs completed for R R M, R M R M, M R M, R M, and settled thinking tail", () => {
    const rrm = [read("r1"), read("r2"), prose("m1", "完成")];
    expect(buildTurnRows(rrm, { isGenerating: true }).map((r) => r.type)).toEqual([
      "activityGroup",
      "markdown",
    ]);
    expect(buildTurnRows(rrm, { isGenerating: false }).map((r) => r.type)).toEqual([
      "workGroup",
      "markdown",
    ]);

    const rmrm = [read("r1"), prose("m1", "先看刻度"), read("r2"), prose("m2", "已调整")];
    expect(buildTurnRows(rmrm, { isGenerating: true }).map((r) => r.type)).toEqual([
      "activity",
      "markdown",
      "activity",
      "markdown",
    ]);
    expect(buildTurnRows(rmrm, { isGenerating: false }).map((r) => r.type)).toEqual([
      "workGroup",
      "markdown",
    ]);

    // Q46: showPublicProseAlways keeps public intermediate prose visible outside WorkGroup
    expect(
      buildTurnRows(rmrm, { isGenerating: false, showPublicProseAlways: true }).map((r) => r.type),
    ).toEqual(["activity", "markdown", "activity", "markdown"]);

    // Single activity before final markdown stays unwrapped (R M -> R M)
    const rm = [read("r1"), prose("m1", "完成")];
    expect(buildTurnRows(rm, { isGenerating: false }).map((r) => r.type)).toEqual([
      "activity",
      "markdown",
    ]);

    // Trailing pure thinking trimmed on completion (R M T -> R M; T T -> empty)
    expect(
      buildTurnRows([read("r1"), prose("m1", "结论"), think("t1")], { isGenerating: false }).map(
        (r) => r.type,
      ),
    ).toEqual(["activity", "markdown"]);
    expect(buildTurnRows([think("t1"), think("t2")], { isGenerating: false })).toEqual([]);

    // Failed step inside completed workGroup surfaces hasError + errorSummary
    const failedRows = buildTurnRows(
      [read("r1"), cmd("c-err", "pnpm test src/cache.test.ts", "error"), prose("m1", "已定位")],
      { isGenerating: false },
    );
    expect(failedRows[0]).toMatchObject({
      type: "workGroup",
      hasError: true,
      errorSummary: "pnpm test src/cache.test.ts",
    });
  });

  test("manual expand/collapse override wins over defaultOpen (R5 semantics)", () => {
    expect(resolveFoldOpen({ overrides: [true, false], defaultOpen: false })).toBe(true);
    expect(resolveFoldOpen({ overrides: [false, true], defaultOpen: false })).toBe(true);
    expect(resolveFoldOpen({ overrides: [false, false], defaultOpen: true })).toBe(false);
    expect(resolveFoldOpen({ overrides: [], groupOverride: undefined, defaultOpen: true })).toBe(
      true,
    );
    expect(resolveFoldOpen({ overrides: [], groupOverride: false, defaultOpen: true })).toBe(false);
  });

  test("extracts pending approvals independently without swallowing them into folds", () => {
    const items = [
      read("r1"),
      approval("a1", "允许更新图表样式吗？"),
      approval("a2", "允许运行测试吗？"),
    ];
    const extracted = extractPendingApprovals(items);
    expect(extracted.current?.id).toBe("a1");
    expect(extracted.queuedBehind).toBe(1);
    expect(extracted.all.map((a) => a.id)).toEqual(["a1", "a2"]);
  });

  test("computes work duration with ceil-to-second formatting and aggregates file changes", () => {
    // Appendix B verified example: work 1..9, final prose 5..12 -> duration 8ms
    expect(
      computeWorkDurationMs([
        { id: "w1", kind: "read", label: "read", status: "done", startMs: 1, completedAtMs: 9 },
        { id: "m1", kind: "markdown", text: "done", startMs: 5, completedAtMs: 12 },
      ]),
    ).toBe(8);

    expect(formatWorkDuration(1)).toBe("1 秒");
    expect(formatWorkDuration(59001)).toBe("1 分");
    expect(formatWorkDuration(3599001)).toBe("1 小时");
    expect(formatWorkDuration(75000)).toBe("1 分 15 秒");

    // Appendix B verified file change aggregation:
    // new file a: +10 then +2/-4 -> +8/-0 (added)
    // modified file b: +4/-2 then +1/-3 -> +5/-5 (modified)
    const changes = aggregateFileChanges([
      edit("e1", "a", 10, 0, { created: true }),
      edit("e2", "a", 2, 4),
      edit("e3", "b", 4, 2),
      edit("e4", "b", 1, 3),
    ]);
    expect(changes).toEqual([
      { path: "a", added: 8, removed: 0, status: "added" },
      { path: "b", added: 5, removed: 5, status: "modified" },
    ]);
  });
});
