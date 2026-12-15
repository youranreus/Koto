import { expect, it } from "vitest";
import { parseTerminal } from "./terminal-access.ts";
import { manifestActions, runOptions } from "./terminal-actions.ts";

it("uses only safe script names from the selected worktree and keeps directories out of shell commands", () => {
  expect(
    manifestActions(
      JSON.stringify({
        packageManager: "pnpm@12",
        scripts: { build: "echo ok", "--bad": "", "shell;echo": "", "run\ncat": "" },
      }),
    ),
  ).toEqual([{ name: "build", command: "pnpm run build", directory: "" }]);
  expect(runOptions({ name: "build", directory: "app's", command: "echo ok" })).toEqual({
    cwd: "app's",
    runCommand: "echo ok",
  });
  expect(() => runOptions({ name: "build", directory: "../other", command: "echo ok" })).toThrow();
});
it("rejects unknown arguments, raw command injection and invalid sizes", () => {
  const target = { targetKey: "m", sessionId: "s", scope: "e".repeat(64) };
  for (const arg of [
    { kind: "open", runCommand: "echo" },
    { kind: "run", command: "echo" },
    { kind: "resize", id: "id", rows: 1, cols: 1001 },
    { kind: "input", id: "id", data: new Uint8Array(1) },
  ])
    expect(() => parseTerminal([{ ...target, ...arg }])).toThrow();
});
