import { expect, test } from "vitest";
import { localIntent, page } from "./access.ts";

test("accepts six large UTF-8 pastes, without renderer-provided attachment IDs", () => {
  const sender = { mainFrame: { url: page } };
  const send = (pastedTexts: unknown, extra: object = {}) =>
    localIntent(sender, { sender, senderFrame: sender.mainFrame }, [
      { kind: "send", prompt: "", harnessId: "codex", projectId: "one", pastedTexts, ...extra },
    ]);
  const text = "文".repeat(10923);
  expect(send(Array(5).fill(text))).toMatchObject({ prompt: "", pastedTexts: Array(5).fill(text) });
  expect(send(["a".repeat(10 * 1024 * 1024)])).toMatchObject({ kind: "send" });
  expect(send(Array(6).fill(text))).toMatchObject({ kind: "send" });
  expect(send(["a".repeat(10 * 1024 * 1024 + 1)])).toMatchObject({ kind: "send" });
  for (const invalid of [[], ["a".repeat(32768)], [text, 0], "text", null, Array(1)]) {
    expect(() => send(invalid)).toThrow();
  }
  expect(() => send([text], { attachmentIds: ["arbitrary"] })).toThrow();
});
