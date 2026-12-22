import { expect, test } from "vitest";
import { page } from "./access.ts";
import { systemIntent } from "./system-access.ts";

const owner = { mainFrame: { url: page } };
const event = { sender: owner, senderFrame: owner.mainFrame };
test("only the active document can request exact system actions", () => {
  const valid = { kind: "terminal", action: "login", harness: "codex" };
  expect(systemIntent(owner, event, [valid])).toEqual(valid);
  expect(() => systemIntent(owner, { ...event, senderFrame: { url: page } }, [valid])).toThrow();
  expect(() => systemIntent(owner, event, [valid, valid])).toThrow();
  for (const request of [
    null,
    { ...valid, command: "exit" },
    { ...valid, harness: "constructor" },
    { ...valid, action: "run" },
    { kind: "web", url: "https://example.org" },
    { kind: "privacy", pane: "network" },
    { kind: "privacy", pane: "automation" },
    { kind: "file", sessionId: "s", targetKey: "a", path: "../secret", editor: "cursor" },
    { kind: "reveal", scope: "a".repeat(64), sessionId: "s", targetKey: "a", path: "../secret" },
    { kind: "reveal", scope: "a".repeat(64), sessionId: "s", targetKey: "a", path: "a\\b" },
    { kind: "menu", enabled: ["unknown"], modal: false, activeSession: false },
  ]) {
    expect(() => systemIntent(owner, event, [request])).toThrow();
  }
  const reveal = {
    kind: "reveal",
    scope: "a".repeat(64),
    sessionId: "s",
    targetKey: "a",
    path: "apps/desktop/dist/KotoMac.app",
  };
  expect(systemIntent(owner, event, [reveal])).toEqual(reveal);
});

test("menu labels allow long Unicode names within the bounded system text channel", () => {
  const menu = {
    kind: "menu",
    enabled: [],
    modal: false,
    activeSession: false,
    assistantName: "🌟".repeat(33),
  };
  expect(systemIntent(owner, event, [menu])).toEqual(menu);
  for (const assistantName of ["a".repeat(8193), "注入\n名称"]) {
    expect(() => systemIntent(owner, event, [{ ...menu, assistantName }])).toThrow();
  }
});
