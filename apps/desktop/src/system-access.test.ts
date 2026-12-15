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
    { kind: "file", sessionId: "s", targetKey: "a", path: "../secret", editor: "cursor" },
    { kind: "menu", enabled: ["unknown"], modal: false, activeSession: false },
  ]) {
    expect(() => systemIntent(owner, event, [request])).toThrow();
  }
});
