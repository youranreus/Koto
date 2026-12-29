import { expect, test, vi } from "vitest";
import { parseSettings, settingsGesture } from "./settings-access.ts";
import { assistantSettings } from "./settings-main.ts";

test("assistant settings allow display name changes and reject runtime configuration", () => {
  const input = { kind: "updateAssistant", targetKey: "mac", patch: { displayName: "小雨" } };
  expect(parseSettings([input])).toEqual(input);
  for (const patch of [
    { model: "gpt" },
    { apiKey: "private", apiKeyProvider: "openai" },
    { soulMarkdown: "private" },
  ]) {
    expect(() => parseSettings([{ ...input, patch }])).toThrow();
  }
});

test("path picker restricts fields and binds the gesture to the requested path kind", () => {
  const request = { kind: "pickToolPath", targetKey: "mac", field: "cliPath" } as const;
  expect(parseSettings([request])).toEqual(request);
  expect(settingsGesture(request)).not.toBe(settingsGesture({ ...request, field: "homeDir" }));
  expect(() => parseSettings([{ ...request, path: "/tmp" }])).toThrow();
  expect(() => parseSettings([{ ...request, field: "env" }])).toThrow();
});

test("settings IPC rejects unknown fields, unsafe values, and key updates without explicit service", () => {
  const request = { kind: "tool", targetKey: "mac", patch: { harnessId: "codex", enabled: true } };
  expect(parseSettings([request])).toEqual(request);
  const richTool = {
    kind: "tool",
    targetKey: "mac",
    patch: {
      harnessId: "codex",
      displayName: "工作 Codex",
      homeDir: "~/.codex-work",
      env: { OPENAI_BASE_URL: "https://api.example.test" },
      hiddenModels: ["gpt-old"],
      customModels: [{ id: "my-model", name: "自定义" }],
    },
  };
  expect(parseSettings([richTool])).toEqual(richTool);
  for (const value of [
    { ...request, machineId: "remote" },
    { ...request, patch: { ...request.patch, allowRemoteTerminal: true } },
    { ...request, patch: { ...request.patch, cliArgs: ["a\0b"] } },
    { ...request, patch: { ...request.patch, env: { "123BAD": "1" } } },
    { ...request, patch: { ...request.patch, env: { "A=B": "1" } } },
    { ...request, patch: { ...request.patch, customModels: [{ id: "" }] } },
    { kind: "updateAssistant", targetKey: "mac", patch: { apiKey: "oops" } },
    {
      kind: "updateAssistant",
      targetKey: "mac",
      patch: { apiKey: "a\nb", apiKeyProvider: "codex" },
    },
    { kind: "service", targetKey: "mac", action: "start" },
    { kind: "service", targetKey: "mac", action: "reset", force: true },
  ])
    expect(() => parseSettings([value])).toThrow();
});

test("update controls reject paths, URLs and unbound installation requests", () => {
  const background = { kind: "update", targetKey: "device", action: "background" } as const;
  expect(settingsGesture(parseSettings([background]))).toBeUndefined();
  expect(() => parseSettings([{ ...background, version: "1.0.9" }])).toThrow();
  for (const action of ["skip", "install", "download", "resume"] as const) {
    const input = { kind: "update" as const, action, targetKey: "device", version: "1.0.9" };
    expect(parseSettings([input])).toEqual(input);
    expect(settingsGesture(input)).not.toEqual(settingsGesture({ ...input, version: "1.1.0" }));
    expect(() => parseSettings([{ ...input, path: "bad" }])).toThrow();
  }
  for (const action of ["check", "local"]) {
    const input = { kind: "update", targetKey: "device", action };
    expect(parseSettings([input])).toEqual(input);
    for (const field of [
      { path: "file" },
      { url: "https://example.org" },
      { action: "install" },
      { action: "force" },
      { action: "rollback" },
    ])
      expect(() => parseSettings([{ ...input, ...field }])).toThrow();
  }
});

test("settings IPC accepts Grok Build (cursor) patches and harnessAuth lifecycle requests", () => {
  const cursorPatch = {
    kind: "tool" as const,
    targetKey: "mac",
    patch: {
      harnessId: "cursor" as const,
      enabled: true,
      displayName: "我的 Grok Build",
      env: { CURSOR_API_KEY: "key-test", CURSOR_API_ENDPOINT: "https://api.cursor.sh" },
      defaultModel: "grok-code-fast",
      defaultThinkingLevel: "high",
    },
  };
  expect(parseSettings([cursorPatch])).toEqual(cursorPatch);

  const authStart = {
    kind: "harnessAuth" as const,
    targetKey: "remote-1",
    action: "start" as const,
    harnessId: "cursor" as const,
  };
  const authPoll = {
    kind: "harnessAuth" as const,
    targetKey: "remote-1",
    action: "poll" as const,
    harnessId: "cursor" as const,
    loginId: "login-123",
  };
  const authCancel = {
    kind: "harnessAuth" as const,
    targetKey: "remote-1",
    action: "cancel" as const,
    harnessId: "cursor" as const,
    loginId: "login-123",
  };
  const authLogout = {
    kind: "harnessAuth" as const,
    targetKey: "remote-1",
    action: "logout" as const,
    harnessId: "cursor" as const,
  };
  expect(parseSettings([authStart])).toEqual(authStart);
  expect(parseSettings([authPoll])).toEqual(authPoll);
  expect(parseSettings([authCancel])).toEqual(authCancel);
  expect(parseSettings([authLogout])).toEqual(authLogout);

  // Poll must not require a synchronous click gesture so background polling works while browser is focused.
  expect(settingsGesture(authPoll)).toBeUndefined();
  expect(settingsGesture(authStart)).toBe(
    JSON.stringify(["remote-1", "harnessAuth", "start", "cursor"]),
  );
  expect(settingsGesture(authCancel)).toBe(
    JSON.stringify(["remote-1", "harnessAuth", "cancel", "cursor"]),
  );
  expect(settingsGesture(authLogout)).toBe(
    JSON.stringify(["remote-1", "harnessAuth", "logout", "cursor"]),
  );

  for (const invalid of [
    { kind: "harnessAuth", targetKey: "mac", action: "poll", harnessId: "cursor" },
    { kind: "harnessAuth", targetKey: "mac", action: "poll", harnessId: "cursor", loginId: "   " },
    { kind: "harnessAuth", targetKey: "mac", action: "start", harnessId: "unknown" },
    { kind: "harnessAuth", targetKey: "mac", action: "start", harnessId: "cursor", extra: true },
    { kind: "harnessAuth", targetKey: "mac", action: "logout", harnessId: "cursor", loginId: "x" },
  ]) {
    expect(() => parseSettings([invalid])).toThrow();
  }
});

test("pairing generates a one-time command using the trusted Hub origin", async () => {
  const request = vi.fn(async () => ({ code: "123456", expiresAt: "2026-12-29T00:00:00.000Z" }));
  const result = await assistantSettings(
    { connected: true, request },
    { kind: "pairAssistant", targetKey: "mac" },
    "https://example.com/",
  );
  expect(result).toMatchObject({
    command: "koto-pa connect --hub https://example.com --code 123456",
  });
  expect(request).toHaveBeenCalledWith("mind.binding.pair", {}, expect.any(String));
});

test("assistant permission changes require a gesture for this binding, target and value", () => {
  const request = {
    kind: "updateAssistant",
    targetKey: "mac",
    patch: { bindingId: "one", machineId: "A", enabled: true },
  };
  const key = settingsGesture(parseSettings([request]));
  for (const patch of [
    { ...request.patch, bindingId: "two" },
    { ...request.patch, machineId: "B" },
    { ...request.patch, enabled: false },
    { bindingId: "one", trustedChannels: true },
  ]) {
    expect(settingsGesture(parseSettings([{ ...request, patch }]))).not.toEqual(key);
  }
  expect(() => parseSettings([{ ...request, patch: { trustedChannels: true } }])).toThrow();
});

test("assistant avatar gestures bind the image and binding and forward resets to Hub", async () => {
  const avatar =
    "data:image/jpeg;base64,/9j/2wBDAAYGBgYHBgcICAcKCwoLCg8ODAwODxYQERAREBYiFRkVFRkVIh4kHhweJB42KiYmKjY+NDI0PkxERExfWl98fKf/2wBDAQYGBgYHBgcICAcKCwoLCg8ODAwODxYQERAREBYiFRkVFRkVIh4kHhweJB42KiYmKjY+NDI0PkxERExfWl98fKf/wgARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAVAQEBAAAAAAAAAAAAAAAAAAAGCP/aAAwDAQACEAMQAAAAnQDVT//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8Af//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Af//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Af//Z";
  const input = {
    kind: "updateAssistant",
    targetKey: "mac",
    patch: { bindingId: "one", avatar },
  } as const;
  const reset = { ...input, patch: { bindingId: "one", avatar: null } };
  const key = settingsGesture(parseSettings([input]));
  expect(key).toBeDefined();
  expect(settingsGesture(parseSettings([reset]))).not.toEqual(key);
  expect(
    settingsGesture(parseSettings([{ ...input, patch: { bindingId: "two", avatar } }])),
  ).not.toEqual(key);
  for (const patch of [
    { avatar },
    { bindingId: "one", avatar: "https://example.com/a.jpeg" },
    { bindingId: "one", avatar: avatar + "A".repeat(90000) },
    { ...input.patch, trustedChannels: true },
  ])
    expect(() => parseSettings([{ ...input, patch }])).toThrow();

  for (const action of [input, reset]) {
    const request = vi.fn(async () => ({
      status: "online",
      displayName: "小雨",
      bindingId: "one",
      capabilities: [],
      ...(action.patch.avatar && { avatar }),
    }));
    const result = await assistantSettings({ connected: true, request }, action);
    expect(request).toHaveBeenCalledWith("mind.binding.update", action.patch, expect.any(String));
    expect("assistant" in result && result.assistant.avatar).toBe(action.patch.avatar ?? undefined);
  }
});
