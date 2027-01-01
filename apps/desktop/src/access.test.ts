import { describe, expect, it } from "vitest";
import { parseIntent, readStatus } from "./access.ts";
import { serveAsset } from "./assets.ts";

describe("Desktop status request", () => {
  const mainFrame = { url: "koto-app://desktop/index.html" };
  const sender = { mainFrame };
  const request = { sender, senderFrame: mainFrame };
  it("only dispatches a parameterless request from our live main frame", async () => {
    const status = {
      service: "notRegistered",
      disk: "unknown",
      browsers: ["com.apple.Safari"],
    } as const;
    const snapshot = await readStatus(sender, request, [], async () => ({
      ...status,
      browsers: [...status.browsers],
    }));
    expect(snapshot).toEqual({
      service: "notRegistered",
      disk: "unknown",
      browserCount: 1,
    });
  });
  it("rejects foreign windows, child frames, navigation, missing frames and extra payloads before reading anything", async () => {
    let reads = 0;
    const probe = async () => {
      reads++;
      throw Error("unexpected read");
    };
    const other = { mainFrame: { ...mainFrame } };
    const remote = { mainFrame: { url: "https://example.org" } };
    for (const [owner, event, args] of [
      [sender, { ...request, sender: other }, []],
      [undefined, request, []],
      [sender, { ...request, senderFrame: other.mainFrame }, []],
      [sender, { ...request, senderFrame: null }, []],
      [remote, { sender: remote, senderFrame: remote.mainFrame }, []],
      [sender, request, [{ path: "/etc/hosts" }]],
      [sender, request, ["credentials"]],
    ] as const) {
      await expect(readStatus(owner, event, args, probe)).rejects.toThrow("拒绝访问");
    }
    expect(reads).toBe(0);
  });
});

describe("read-only desktop resources", () => {
  it("returns only explicitly typed local resources with a strict policy", async () => {
    const page = await serveAsset(new Request("koto-app://desktop/index.html"), async (file) =>
      Buffer.from(file),
    );
    expect(await page.text()).toBe("index.html");
    expect(page.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(page.headers.get("Content-Type")).toContain("text/html");
    const csp = page.headers.get("Content-Security-Policy");
    expect(csp).toContain("connect-src koto-preview://document");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-src koto-html:");
    expect(csp).not.toMatch(/unsafe-|https?:|file:/);
  });
  it("denies non-GET and unknown paths without opening a file", async () => {
    for (const [url, method] of [
      ["koto-app://desktop/index.html", "POST"],
      ["koto-app://desktop/index.html?token=a", "GET"],
      ["koto-app://desktop/main.cjs", "GET"],
      ["koto-app://desktop/%2e%2e%2fcredentials", "GET"],
      ["koto-app://other/index.html", "GET"],
      ["file:///tmp/index.html", "GET"],
      ["https://example.org", "GET"],
    ] as const) {
      const response = await serveAsset(new Request(url, { method }), async () => {
        throw Error("unexpected read");
      });
      expect(response.status).toBe(403);
    }
  });
});

describe("multi-machine intents", () => {
  it("keeps target bindings on all routed actions, never accepts credentials, local paths or arbitrary addresses", () => {
    const targetKey = "scope-2";
    for (const intent of [
      { kind: "pair" },
      { kind: "mode", mode: "remote" },
      { kind: "mode", mode: "embedded" },
      { kind: "mode", mode: "cli" },
      { kind: "switch", machineId: "m" },
      { kind: "reconnectHub" },
      { kind: "takeover" },
      { kind: "connect" },
      { kind: "prompt", sessionId: "s", prompt: "继续" },
      { kind: "draft", sessionId: "s", projectId: "p", prompt: "草稿" },
    ]) {
      const request = { ...intent, targetKey };
      expect(parseIntent(request)).toEqual(request);
      for (const extra of [
        { token: "secret" },
        { path: "/" },
        { address: "localhost" },
        { targetKey: "" },
      ])
        expect(() => parseIntent({ ...request, ...extra })).toThrow();
    }
    for (const request of [
      { kind: "pair", uri: "koto://enroll" },
      { kind: "mode", mode: "dual" },
      { kind: "prompt", sessionId: "s", prompt: " " },
      { kind: "prompt", sessionId: "", prompt: "Hi" },
      { kind: "switch", machineId: " " },
      { kind: "draft", sessionId: 3, projectId: "p", prompt: "hi" },
      { kind: "send", projectId: "p", harnessId: "h", sessionId: "s", prompt: "hi" },
    ])
      expect(() => parseIntent({ ...request, targetKey })).toThrow();
  });
});

describe("composer intents", () => {
  const target = { targetKey: "device-1", projectId: "p" };
  const followup = { ...target, sessionId: "s" };
  it("accepts only target-bound operations and never lets the page supply bytes, paths or quoted content", () => {
    for (const request of [
      { ...target, kind: "attachFile" },
      { ...followup, kind: "pasteAttachment" },
      { ...target, kind: "removeAttachment", attachmentId: "copy" },
      { ...followup, kind: "quoteMessage", seq: 2 },
      { ...followup, kind: "removeReference", seq: 2 },
      { ...target, kind: "retryFailed", failedId: "f" },
      { ...target, kind: "reviewCreation", actionId: "a" },
      { ...followup, kind: "discardFailed", failedId: "f" },
    ]) {
      expect(parseIntent(request)).toEqual(request);
      const { targetKey: _, ...unbound } = request;
      expect(() => parseIntent(unbound)).toThrow();
      for (const extra of [
        { path: "/tmp" },
        { bytes: [0] },
        { text: "fake" },
        { sessionId: "" },
        { projectId: "" },
      ])
        expect(() => parseIntent({ ...request, ...extra })).toThrow();
    }
    for (const invalid of [
      { ...target, kind: "quoteMessage", seq: 2 },
      { ...followup, kind: "quoteMessage", seq: -1 },
      { ...followup, kind: "removeReference", seq: 1.5 },
      { ...target, kind: "removeAttachment", attachmentId: "" },
      { ...target, kind: "retryFailed", failedId: "" },
    ])
      expect(() => parseIntent(invalid)).toThrow();
  });
});

it("binds file-only and quote-only submissions to exact nonempty lists, never raw metadata", () => {
  const first = { targetKey: "m", kind: "send", projectId: "p", harnessId: "h", prompt: "" };
  const reply = { targetKey: "m", kind: "prompt", sessionId: "s", prompt: "" };
  for (const item of [
    { ...first, attachmentIds: ["1", "2", "3", "4", "5", "6"] },
    { ...first, attachmentIds: ["1", "2", "3", "4", "5"], pastedTexts: ["x".repeat(32769)] },
    { ...first, attachmentIds: ["1"] },
    { ...reply, referenceSeqs: [2] },
    { ...reply, attachmentIds: ["1", "2"], referenceSeqs: [2, 3] },
    { targetKey: "m", kind: "retryTurn", sessionId: "s", prompt: "重试消息" },
    { targetKey: "m", kind: "retryTurn", sessionId: "s", prompt: "", attachmentIds: ["att-1"] },
  ])
    expect(parseIntent(item)).toEqual(item);
  for (const item of [
    { ...first, attachmentIds: [] },
    { ...first, attachmentIds: ["1", "1"] },
    { ...first, referenceSeqs: [1] },
    { ...first, kind: "draft", attachmentIds: ["1"] },
    { ...first, attachments: [{ path: "/tmp" }] },
    { ...reply, references: [{ seq: 2, text: "fake" }] },
    { ...reply, referenceSeqs: [2, 2] },
    { ...reply, referenceSeqs: [1.5] },
    { ...reply, referenceSeqs: [0] },
    { ...reply, referenceSeqs: [2], attachmentIds: [""] },
    { kind: "send", projectId: "p", harnessId: "h", prompt: "", attachmentIds: ["1"] },
    { kind: "retryTurn", sessionId: "s", prompt: "unbound" },
    { targetKey: "m", kind: "retryTurn", sessionId: "s", prompt: " " },
    { targetKey: "m", kind: "retryTurn", sessionId: "s", prompt: "hi", attachmentIds: ["1", "1"] },
  ])
    expect(() => parseIntent(item)).toThrow();
});
