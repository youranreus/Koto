import { describe, expect, test } from "vitest";
import type { View } from "../../src/access.ts";
import { resolveActivityStatus, toolActivity } from "./tool-activity.ts";

type Row = View["rows"][number];

describe("tool-activity: Grok Build real tool normalization", () => {
  test("classifies Codex commandActions into read, ls, search, and preserves shell output & exitCode", () => {
    const readRow: Row = {
      id: "t:tool:1",
      kind: "step",
      text: "已完成 · cat src/app.ts",
      toolCallId: "1",
      toolKind: "execute",
      toolTitle: "/bin/zsh -lc 'cat src/app.ts'",
      toolStatus: "completed",
      status: "success",
      toolData: {
        command: "/bin/zsh -lc 'cat src/app.ts'",
        cwd: "/repo",
        commandActions: [
          { type: "read", command: "cat src/app.ts", name: "app.ts", path: "src/app.ts" },
        ],
        output: "\u001b[32mexport const x = 1;\u001b[0m\n",
        exitCode: 0,
      },
    };
    const readItem = toolActivity(readRow);
    expect(readItem).toMatchObject({
      kind: "read",
      path: "src/app.ts",
      output: "export const x = 1;\n",
      exitCode: 0,
    });

    const searchRow: Row = {
      id: "t:tool:2",
      kind: "step",
      text: "执行中 · rg foo src",
      toolCallId: "2",
      toolKind: "execute",
      toolTitle: "rg foo src",
      toolStatus: "in_progress",
      status: "running",
      toolData: {
        command: "rg foo src",
        commandActions: [{ type: "search", command: "rg foo src", query: "foo", path: "src" }],
      },
    };
    expect(toolActivity(searchRow)).toMatchObject({
      kind: "search",
      subLabel: "foo",
      path: "src",
    });

    const failedCmd: Row = {
      id: "t:tool:3",
      kind: "step",
      text: "失败 · pnpm test",
      toolCallId: "3",
      toolKind: "execute",
      toolTitle: "pnpm test",
      toolStatus: "failed",
      status: "failed",
      toolData: {
        command: "pnpm test",
        cwd: "/repo",
        output: "FAIL src/a.test.ts",
        exitCode: 1,
      },
    };
    expect(toolActivity(failedCmd)).toMatchObject({
      kind: "command",
      command: "pnpm test",
      cwd: "/repo",
      output: "FAIL src/a.test.ts",
      exitCode: 1,
    });
    expect(resolveActivityStatus(failedCmd, false)).toBe("error");
  });

  test("parses Codex fileChange unified diffs into exact line counts and inline diff lines", () => {
    const editRow: Row = {
      id: "t:tool:4",
      kind: "step",
      text: "已完成 · Apply file changes",
      toolCallId: "4",
      toolKind: "edit",
      toolTitle: "Apply file changes",
      toolStatus: "completed",
      status: "success",
      toolData: {
        changes: [
          {
            path: "src/demo.ts",
            kind: "update",
            diff: "@@ -1,2 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n",
          },
        ],
      },
    };
    const item = toolActivity(editRow);
    expect(item).toMatchObject({
      kind: "edit",
      path: "src/demo.ts",
      added: 2,
      removed: 1,
      created: false,
      deleted: false,
    });
    expect(item.diffLines?.length).toBe(4);
    expect(item.fileChanges?.[0]).toMatchObject({
      path: "src/demo.ts",
      kind: "update",
      added: 2,
      removed: 1,
    });
  });

  test("preserves MCP server, tool, JSON arguments, progress, and errors", () => {
    const mcpRow: Row = {
      id: "t:tool:5",
      kind: "step",
      text: "执行中 · github/list_issues",
      toolCallId: "5",
      toolKind: "mcp",
      toolTitle: "github/list_issues",
      toolStatus: "in_progress",
      status: "running",
      toolData: {
        server: "github",
        tool: "list_issues",
        arguments: { state: "open" },
        progress: "Fetching page 1…",
      },
    };
    const item = toolActivity(mcpRow);
    expect(item).toMatchObject({
      kind: "mcp",
      mcpServer: "github",
      mcpTool: "list_issues",
      progressMessage: "Fetching page 1…",
    });
    expect(item.rawInputText).toContain('"state": "open"');
  });

  test("distinguishes aborted and declined/skipped statuses accurately", () => {
    const aborted: Row = {
      id: "t:tool:6",
      kind: "step",
      text: "已取消 · sleep 60",
      toolKind: "execute",
      toolTitle: "sleep 60",
      toolStatus: "aborted",
      status: "failed",
    };
    expect(resolveActivityStatus(aborted, false)).toBe("aborted");

    const declined: Row = {
      id: "t:tool:7",
      kind: "step",
      text: "失败 · edit src/demo.ts",
      toolKind: "edit",
      toolTitle: "edit src/demo.ts",
      toolStatus: "declined",
      status: "failed",
      toolData: { declined: true },
    };
    expect(resolveActivityStatus(declined, false)).toBe("skipped");
  });
});
