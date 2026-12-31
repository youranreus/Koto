import { describe, expect, test } from "vitest";
import {
  type ActivityTurnItem,
  aggregateFileChanges,
  buildTurnRows,
  computeActivityGroupSummary,
  computeTailStatus,
  computeWorkDurationMs,
  createTailStatusHysteresisState,
  extractPendingApprovals,
  formatThinkingDuration,
  formatWorkDuration,
  getToolVerbAndTarget,
  groupActivities,
  parseThinkingHeader,
  parseUnifiedDiffLines,
  reconcileTailStatusHysteresis,
  resolveFoldOpen,
  stripAnsi,
  summarizeActivities,
  TAIL_STATUS_ENTER_DELAY_MS,
  TAIL_STATUS_MIN_DWELL_MS,
  type TailStatusResult,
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

function think(id: string, text = "分析刻度与边界"): ActivityTurnItem {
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
    ).toEqual(["activity:1", "activity:1", "activity:1", "activityGroup:2"]);
  });

  test("respects detailed density (shell & fileChange standalone) and 200-item split", () => {
    const seq = [read("r1"), edit("e1", "a.ts", 1, 0), cmd("c1")];
    expect(groupActivities(seq, "compact-all-grouped").map((r) => `${r.type}:${r.count}`)).toEqual([
      "activity:1",
      "activity:1",
      "activity:1",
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
      "activityGroup",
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
      "activity",
      "markdown",
      "activity",
      "markdown",
    ]);

    // Single activity before final markdown stays unwrapped (R M -> R M)
    const rm = [read("r1"), prose("m1", "完成")];
    expect(buildTurnRows(rm, { isGenerating: false }).map((r) => r.type)).toEqual([
      "activity",
      "markdown",
    ]);

    expect(
      buildTurnRows([read("r1"), prose("m1", "结论"), think("t1")], { isGenerating: false }).map(
        (r) => r.type,
      ),
    ).toEqual(["activity", "markdown", "activityGroup"]);
    const service = (id: string, mcpServer: string) => ({
      ...read(id),
      kind: "mcp" as const,
      mcpServer,
    });
    expect(
      groupActivities([service("1", "a"), service("2", "a"), service("3", "b")]).map(
        (r) => r.count,
      ),
    ).toEqual([2, 1]);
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

describe("conversation-engine: Grok Build thinking headers, kL summaries, tool verbs & tail status", () => {
  test("parses Codex bold and markdown thinking headers and strips single leading header", () => {
    const bold = parseThinkingHeader(
      "**Inspecting chart scales**\n\nChecking tick interval logic.",
    );
    expect(bold).toEqual({
      title: "Inspecting chart scales",
      hasBodyContent: true,
      headerCount: 1,
      body: "Checking tick interval logic.",
    });

    const multi = parseThinkingHeader("**First step**\nDetails\n**Final check**\nDone");
    expect(multi.title).toBe("Final check");
    expect(multi.headerCount).toBe(2);
    expect(multi.body).toContain("**First step**");

    const headerOnly = parseThinkingHeader("## Planning refactor");
    expect(headerOnly).toEqual({
      title: "Planning refactor",
      hasBodyContent: false,
      headerCount: 1,
      body: "",
    });

    expect(formatThinkingDuration(200, false)).toBe("片刻");
    expect(formatThinkingDuration(200, true)).toBe("");
    expect(formatThinkingDuration(3200, false)).toBe("3 秒");
  });

  test("computes Grok Build kL ActivityGroup summaries for thinking, shell, edit-led, and exploration", () => {
    // 1. Pure thinking with Codex header
    const thinkingSummary = computeActivityGroupSummary([
      {
        id: "t1",
        kind: "thinking",
        label: "思考",
        detail: "**分析构建脚本**\n检查 package.json",
        parseHeaders: true,
        status: "done",
        startMs: 1000,
        completedAtMs: 4200,
      },
    ]);
    expect(thinkingSummary.loadingAction).toBe("思考中");
    expect(thinkingSummary.completedAction).toBe("分析构建脚本");
    expect(thinkingSummary.completedDetails).toBe("3 秒");
    expect(thinkingSummary.isPureThinking).toBe(true);

    // 2. Shell-only (single command vs multi commands vs aborted vs skipped)
    const singleShell = computeActivityGroupSummary([cmd("c1", "pnpm test")]);
    expect(singleShell.loadingAction).toBe("正在运行");
    expect(singleShell.completedAction).toBe("已运行");
    expect(singleShell.completedDetails).toBe("pnpm test");

    const multiShell = computeActivityGroupSummary([
      cmd("c1", "pnpm lint"),
      cmd("c2", "pnpm test"),
    ]);
    expect(multiShell.completedAction).toBe("已运行");
    expect(multiShell.completedDetails).toBe("2 条命令");

    const abortedShell = computeActivityGroupSummary([
      { ...cmd("c1", "pnpm test"), status: "aborted" },
    ]);
    expect(abortedShell.completedAction).toBe("已中止");

    const skippedShell = computeActivityGroupSummary([
      { ...cmd("c1", "rm -rf /tmp/x"), status: "skipped" },
    ]);
    expect(skippedShell.completedAction).toBe("已跳过");

    // 3. Edit-led (single created file vs edited + explored + commands with stats)
    const createSummary = computeActivityGroupSummary([
      edit("e1", "src/new-file.ts", 12, 0, { created: true }),
    ]);
    expect(createSummary.loadingAction).toBe("正在创建");
    expect(createSummary.completedAction).toBe("已创建");
    expect(createSummary.completedDetails).toBe("new-file.ts");
    expect(createSummary.completedFileChangeStats).toEqual({ additions: 12, deletions: 0 });

    const editMixed = computeActivityGroupSummary([
      read("r1", "src/a.ts"),
      edit("e1", "src/a.ts", 5, 2),
      cmd("c1", "pnpm test"),
    ]);
    expect(editMixed.loadingAction).toBe("正在编辑");
    expect(editMixed.completedAction).toBe("已编辑");
    expect(editMixed.completedDetails).toContain("a.ts");
    expect(editMixed.completedDetails).toContain("已运行 1 条命令");
    expect(editMixed.completedFileChangeStats).toEqual({ additions: 5, deletions: 2 });

    // 4. Exploration-led
    const exploreSummary = computeActivityGroupSummary([
      read("r1", "src/a.ts"),
      read("r2", "src/b.ts"),
      { id: "s1", kind: "search", label: "搜索 foo", status: "done", startMs: 1, completedAtMs: 2 },
    ]);
    expect(exploreSummary.loadingAction).toBe("正在探索");
    expect(exploreSummary.completedAction).toBe("已探索");
    expect(exploreSummary.completedDetails).toBe("2 个文件, 1 次搜索");
  });

  test("computes Grok Build tool verbs for loading, completed, error, aborted, and skipped", () => {
    expect(getToolVerbAndTarget({ ...read("r1", "src/app.ts"), status: "running" })).toMatchObject({
      verb: "正在读取",
      target: "app.ts",
    });
    expect(getToolVerbAndTarget(read("r1", "src/app.ts"))).toMatchObject({
      verb: "已读取",
      target: "app.ts",
    });
    expect(
      getToolVerbAndTarget({ ...read("r1", "docs/agents/SKILL.md"), path: "skills/tdd/SKILL.md" }),
    ).toMatchObject({
      verb: "已使用",
      target: "tdd",
    });
    expect(
      getToolVerbAndTarget({ ...cmd("c1", "pnpm test"), status: "error", exitCode: 1 }),
    ).toMatchObject({
      verb: "运行失败",
      target: "pnpm test",
    });
    expect(getToolVerbAndTarget({ ...cmd("c1", "pnpm test"), status: "aborted" })).toMatchObject({
      verb: "已中止",
      target: "pnpm test",
    });
    expect(getToolVerbAndTarget({ ...cmd("c1", "pnpm test"), status: "skipped" })).toMatchObject({
      verb: "已跳过",
      target: "pnpm test",
    });
  });

  test("computes Grok Build TailStatus priority ladder, Mit/Pit suppression, and IY planningInGroup", () => {
    // Planning fallback when generating with no rows
    const emptyPlan = computeTailStatus({
      isGenerating: true,
      rows: [],
      expandedGroupKeys: new Set(),
    });
    expect(emptyPlan).toMatchObject({
      priority: "planning",
      label: "正在规划下一步",
      placement: "tail",
    });

    // Mit: suppressed when streaming non-empty assistant markdown
    const mdRows = buildTurnRows(
      [{ id: "m1", kind: "markdown", text: "正在输出正文", streaming: true, startMs: 1 }],
      { isGenerating: true },
    );
    expect(
      computeTailStatus({ isGenerating: true, rows: mdRows, expandedGroupKeys: new Set() }),
    ).toMatchObject({ placement: "suppressed" });

    // Pit: suppressed when standalone running activity is already visible inline
    const singleRunningRows = buildTurnRows([{ ...cmd("c1", "pnpm test"), status: "running" }], {
      isGenerating: true,
    });
    expect(
      computeTailStatus({
        isGenerating: true,
        rows: singleRunningRows,
        expandedGroupKeys: new Set(),
      }),
    ).toMatchObject({ priority: "running", placement: "suppressed" });

    // Collapsed activityGroup with running tool -> tail status with activatesGroupKey
    const groupRunningRows = buildTurnRows(
      [read("r1", "src/a.ts"), { ...cmd("c1", "pnpm test"), status: "running" }],
      { isGenerating: true },
    );
    const groupId = groupRunningRows[0]?.id ?? "";
    expect(
      computeTailStatus({
        isGenerating: true,
        rows: groupRunningRows,
        expandedGroupKeys: new Set(),
      }),
    ).toMatchObject({
      priority: "running",
      label: "正在运行 pnpm test",
      placement: "tail",
      activatesGroupKey: groupId,
    });

    // Expanded activityGroup with running tool -> Pit suppresses tail
    expect(
      computeTailStatus({
        isGenerating: true,
        rows: groupRunningRows,
        expandedGroupKeys: new Set([groupId]),
      }),
    ).toMatchObject({ priority: "running", placement: "suppressed" });

    // IY: Expanded activityGroup where all tools finished -> planningInGroup!
    const groupDoneRows = buildTurnRows([read("r1", "src/a.ts"), read("r2", "src/b.ts")], {
      isGenerating: true,
    });
    const doneGroupId = groupDoneRows[0]?.id ?? "";
    expect(
      computeTailStatus({
        isGenerating: true,
        rows: groupDoneRows,
        expandedGroupKeys: new Set([doneGroupId]),
      }),
    ).toMatchObject({
      priority: "planning",
      label: "正在规划下一步",
      placement: "in-group",
      targetGroupKey: doneGroupId,
    });

    // Blocking priority beats running & planning
    expect(
      computeTailStatus({
        isGenerating: true,
        rows: groupRunningRows,
        pendingApprovalTitle: "允许写入 src/demo.ts？",
        expandedGroupKeys: new Set(),
      }),
    ).toMatchObject({
      priority: "blocking",
      label: "等待审批",
      placement: "tail",
    });

    // Stopping overrides non-blocking running
    expect(
      computeTailStatus({
        isGenerating: true,
        isStopping: true,
        rows: groupRunningRows,
        expandedGroupKeys: new Set(),
      }),
    ).toMatchObject({
      priority: "planning",
      label: "正在停止…",
      placement: "tail",
    });

    // Harness CLI cold-start label takes over when rows are empty, and yields once rows arrive
    expect(
      computeTailStatus({
        isGenerating: true,
        startingLabel: "正在启动反重力",
        rows: [],
        expandedGroupKeys: new Set(),
      }),
    ).toMatchObject({
      priority: "planning",
      label: "正在启动反重力",
      placement: "tail",
    });
    expect(
      computeTailStatus({
        isGenerating: true,
        startingLabel: "正在启动反重力",
        rows: groupRunningRows,
        expandedGroupKeys: new Set(),
      }),
    ).toMatchObject({
      priority: "running",
      label: "正在运行 pnpm test",
      placement: "tail",
    });
  });

  test("strips ANSI escape codes and parses unified diffs into InlineDiffLine with word highlights", () => {
    expect(stripAnsi("\u001b[32mPASS\u001b[0m src/app.test.ts")).toBe("PASS src/app.test.ts");

    const parsed = parseUnifiedDiffLines(
      [
        "@@ -10,3 +10,3 @@",
        " const a = 1;",
        "-const step = 6;",
        "+const step = 3;",
        " export { a, step };",
      ].join("\n"),
    );
    expect(parsed.additions).toBe(1);
    expect(parsed.deletions).toBe(1);
    expect(parsed.lines).toHaveLength(4);
    expect(parsed.lines[1]).toMatchObject({
      lineNumber: 11,
      kind: "removed",
      text: "const step = 6;",
      highlight: [13, 14],
    });
    expect(parsed.lines[2]).toMatchObject({
      lineNumber: 11,
      kind: "added",
      text: "const step = 3;",
      highlight: [13, 14],
    });
  });

  test("buildTurnRows keeps activeTail on trailing activityGroup even across empty markdown placeholders", () => {
    const items: TurnItem[] = [
      { id: "r1", kind: "read", label: "README.md", status: "done", startMs: 0, completedAtMs: 50 },
      {
        id: "c1",
        kind: "command",
        label: "git status",
        status: "done",
        startMs: 60,
        completedAtMs: 120,
      },
      { id: "md0", kind: "markdown", text: "   ", streaming: true, startMs: 130 },
    ];
    const rows = buildTurnRows(items, { isGenerating: true });
    expect(rows[0]).toMatchObject({ type: "activityGroup", activeTail: true });
  });

  test("groupActivities coalesces consecutive checklist plan updates while preserving separated and prose plans", () => {
    const items: TurnItem[] = [
      {
        id: "p1",
        kind: "plan",
        standalone: true,
        planKind: "checklist",
        label: "更新任务进度 · 0/1",
        detail: "进行中 · 步骤一",
        status: "done",
        startMs: 1,
      },
      {
        id: "p2",
        kind: "plan",
        standalone: true,
        planKind: "checklist",
        label: "更新任务进度 · 0/3",
        detail: "进行中 · 步骤一\n待处理 · 步骤二\n待处理 · 步骤三",
        status: "done",
        startMs: 2,
      },
      read("r1", "src/app.ts"),
      {
        id: "p3",
        kind: "plan",
        standalone: true,
        planKind: "checklist",
        label: "更新任务进度 · 1/1",
        detail: "已完成 · 步骤一",
        status: "done",
        startMs: 4,
      },
      {
        id: "p4",
        kind: "plan",
        standalone: true,
        planKind: "checklist",
        label: "更新任务进度 · 1/3",
        detail: "已完成 · 步骤一\n进行中 · 步骤二\n待处理 · 步骤三",
        status: "done",
        startMs: 5,
      },
      {
        id: "p5",
        kind: "plan",
        standalone: true,
        planKind: "prose",
        label: "计划",
        detail: "先改时间线再测移动端",
        status: "done",
        startMs: 6,
      },
    ];
    const rows = groupActivities(items);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({
      type: "activity",
      id: "a:p1",
      count: 1,
      item: { id: "p1", kind: "plan", label: "更新任务进度 · 0/3" },
    });
    expect(rows[1]).toMatchObject({ type: "activity", item: { kind: "read" } });
    expect(rows[2]).toMatchObject({
      type: "activity",
      id: "a:p3",
      count: 1,
      item: { id: "p3", kind: "plan", label: "更新任务进度 · 1/3" },
    });
    expect(rows[3]).toMatchObject({
      type: "activity",
      id: "a:p5",
      count: 1,
      item: { id: "p5", kind: "plan", planKind: "prose", label: "计划" },
    });
  });

  test("computeActivityGroupSummary counts only settled tool items once any tool has settled", () => {
    const search = (id: string, status: "done" | "running" = "done"): ActivityTurnItem => ({
      id,
      kind: "search",
      label: `搜索 ${id}`,
      status,
      startMs: 1,
      ...(status === "done" ? { completedAtMs: 2 } : {}),
    });

    // Mixed settled + running explore group: running 3rd search is excluded from completedDetails
    const mixedExplore = computeActivityGroupSummary([
      search("s1", "done"),
      search("s2", "done"),
      cmd("c1", "pnpm test", "done"),
      search("s3", "running"),
    ]);
    expect(mixedExplore.hasSettledTools).toBe(true);
    expect(mixedExplore.completedAction).toBe("已探索");
    expect(mixedExplore.completedDetails).toBe("2 次搜索, 已运行 1 条命令");

    // Shell-only group with 1 done + 1 running command stays at 1 settled command
    const mixedShell = computeActivityGroupSummary([
      cmd("c1", "pnpm lint", "done"),
      cmd("c2", "pnpm test", "running"),
    ]);
    expect(mixedShell.hasSettledTools).toBe(true);
    expect(mixedShell.completedAction).toBe("已运行");
    expect(mixedShell.completedDetails).toBe("pnpm lint");

    // Edit-led group excludes in-flight edits from file count and diff stats
    const mixedEdit = computeActivityGroupSummary([
      edit("e1", "src/a.ts", 5, 2, { status: "done" }),
      edit("e2", "src/b.ts", 9, 4, { status: "running" }),
    ]);
    expect(mixedEdit.hasSettledTools).toBe(true);
    expect(mixedEdit.completedAction).toBe("已编辑");
    expect(mixedEdit.completedDetails).toBe("a.ts");
    expect(mixedEdit.completedFileChangeStats).toEqual({ additions: 5, deletions: 2 });

    // All-running group (0 settled tools) reports hasSettledTools: false so header shows loadingAction
    const allRunning = computeActivityGroupSummary([think("t1"), search("s1", "running")]);
    expect(allRunning.hasSettledTools).toBe(false);
    expect(allRunning.isPureThinking).toBe(false);
    expect(allRunning.loadingAction).toBe("正在探索");
  });

  test("reconcileTailStatusHysteresis suppresses sub-120ms flashes, enforces 250ms dwell, and interrupts immediately", () => {
    const planning: TailStatusResult = {
      priority: "planning",
      phase: "planning",
      label: "正在规划下一步",
      placement: "tail",
    };
    const runningA: TailStatusResult = {
      priority: "running",
      phase: "running",
      label: "正在搜索 rg foo",
      placement: "tail",
      activatesGroupKey: "ag:1",
    };
    const runningB: TailStatusResult = {
      priority: "running",
      phase: "running",
      label: "正在读取 bar.ts",
      placement: "tail",
      activatesGroupKey: "ag:1",
    };
    const thinking: TailStatusResult = {
      priority: "generating",
      phase: "generating",
      label: "思考中",
      placement: "tail",
      activatesGroupKey: "ag:1",
    };
    const suppressed: TailStatusResult = {
      priority: "generating",
      phase: "generating",
      label: "",
      placement: "suppressed",
    };
    const starting: TailStatusResult = {
      priority: "planning",
      phase: "starting",
      label: "正在启动 Codex",
      placement: "tail",
    };
    const stopping: TailStatusResult = {
      priority: "planning",
      phase: "stopping",
      label: "正在停止…",
      placement: "tail",
    };

    // 1. Sub-120ms tool pulse (17ms) never leaves planning
    let s = createTailStatusHysteresisState(planning, 0);
    let r = reconcileTailStatusHysteresis(s, runningA, 100);
    expect(r.state.displayed).toEqual(planning);
    expect(r.nextWakeMs).toBe(100 + TAIL_STATUS_ENTER_DELAY_MS);
    r = reconcileTailStatusHysteresis(r.state, planning, 117);
    expect(r.state.displayed).toEqual(planning);
    expect(r.nextWakeMs).toBeNull();

    // 2. Sub-120ms thinking pulse never leaves planning
    r = reconcileTailStatusHysteresis(r.state, thinking, 200);
    expect(r.state.displayed).toEqual(planning);
    expect(r.nextWakeMs).toBe(200 + TAIL_STATUS_ENTER_DELAY_MS);
    r = reconcileTailStatusHysteresis(r.state, planning, 250);
    expect(r.state.displayed).toEqual(planning);
    expect(r.nextWakeMs).toBeNull();

    // 3. Tool crossing 120ms promotes, then dwells at least 250ms before returning to planning
    r = reconcileTailStatusHysteresis(r.state, runningA, 1000);
    expect(r.state.displayed).toEqual(planning);
    r = reconcileTailStatusHysteresis(r.state, runningA, 1000 + TAIL_STATUS_ENTER_DELAY_MS);
    expect(r.state.displayed).toEqual(runningA);
    expect(r.nextWakeMs).toBeNull();

    // Tool finishes 10ms later -> held until 1120 + 250 = 1370
    r = reconcileTailStatusHysteresis(r.state, planning, 1130);
    expect(r.state.displayed).toEqual(runningA);
    expect(r.nextWakeMs).toBe(1120 + TAIL_STATUS_MIN_DWELL_MS);

    // Parallel/back-to-back fast tool B during dwell does not flash
    r = reconcileTailStatusHysteresis(r.state, runningB, 1140);
    expect(r.state.displayed).toEqual(runningA);
    r = reconcileTailStatusHysteresis(r.state, planning, 1157);
    expect(r.state.displayed).toEqual(runningA);
    expect(r.nextWakeMs).toBe(1120 + TAIL_STATUS_MIN_DWELL_MS);

    // At 1370ms dwell finishes -> returns to planning
    r = reconcileTailStatusHysteresis(r.state, planning, 1120 + TAIL_STATUS_MIN_DWELL_MS);
    expect(r.state.displayed).toEqual(planning);
    expect(r.nextWakeMs).toBeNull();

    // 4. High-priority / interrupting states bypass dwell immediately
    r = reconcileTailStatusHysteresis(r.state, runningA, 2000);
    r = reconcileTailStatusHysteresis(r.state, runningA, 2120);
    expect(r.state.displayed).toEqual(runningA);
    // Streaming prose (`suppressed`) interrupts immediately
    const interruptedByProse = reconcileTailStatusHysteresis(r.state, suppressed, 2130);
    expect(interruptedByProse.state.displayed).toEqual(suppressed);
    expect(interruptedByProse.nextWakeMs).toBeNull();
    // Stopping interrupts immediately
    const interruptedByStop = reconcileTailStatusHysteresis(r.state, stopping, 2130);
    expect(interruptedByStop.state.displayed).toEqual(stopping);
    expect(interruptedByStop.nextWakeMs).toBeNull();
    // Turn completion (`null`) interrupts immediately
    const interruptedByEnd = reconcileTailStatusHysteresis(r.state, null, 2130);
    expect(interruptedByEnd.state.displayed).toBeNull();
    expect(interruptedByEnd.nextWakeMs).toBeNull();

    // 5. Cold-start `starting` yields immediately on first activity
    s = createTailStatusHysteresisState(starting, 3000);
    r = reconcileTailStatusHysteresis(s, runningA, 3010);
    expect(r.state.displayed).toEqual(runningA);
    expect(r.nextWakeMs).toBeNull();
  });
});
