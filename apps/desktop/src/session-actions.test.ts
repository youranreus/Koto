import { expect, test } from "vitest";
import { parseIntent } from "./access.ts";

test("session controls require a selected target, explicit confirmation and structured branch data", () => {
  const key = { targetKey: "active", projectId: "p" };
  const draft = {
    ...key,
    kind: "draft",
    prompt: "go",
    harnessId: "codex",
    runtimeMode: "auto",
    createWorktree: { branch: "feature", createBranch: true, baseBranch: "main" },
  };
  const deletion = {
    ...key,
    kind: "deleteSession",
    sessionId: "s",
    confirmed: true,
    confirmedWorktreeId: "w",
  };
  for (const intent of [
    draft,
    deletion,
    { ...key, kind: "newSession" },
    { ...key, kind: "editFailed", failedId: "f-1" },
    { ...key, kind: "editFailed", sessionId: "s", failedId: "f-1" },
    {
      kind: "assistant",
      targetKey: "active",
      action: { kind: "editFailed", id: "op-1", confirmUnknown: false },
    },
    { ...key, kind: "strategy", sessionId: "s", thinkingLevel: "high" },
  ])
    expect(parseIntent(intent)).toEqual(intent);
  for (const invalid of [
    { ...deletion, confirmed: false },
    { ...deletion, force: true },
    { ...deletion, targetKey: undefined },
    { ...draft, worktreeId: "w" },
    { ...draft, createWorktree: { slug: "../outside" } },
    { ...draft, createWorktree: { branch: "main", runSetupCommand: "whoami" } },
    { ...draft, sessionId: "s" },
    { ...draft, runtimeMode: "unknown" },
  ])
    expect(() => parseIntent(invalid)).toThrow();
});
