import { expect, test, vi } from "vitest";
import { parseSettings, settingsGesture } from "./settings-access.ts";
import { assistantSettings } from "./settings-main.ts";

test("Hub settings expose presence only, clear an explicit provider and never return stored key material", async () => {
  const settings = {
    displayName: "小助",
    model: "model",
    provider: "anthropic",
    apiKeyConfigured: true,
    apiKeyMasked: "private",
    apiKeySource: "user",
    providerKeys: [
      { provider: "anthropic", configured: true, maskedKey: "private", source: "user" },
    ],
    soulMarkdown: "记住",
    managedProfile: "user",
    managedLockedKeys: [],
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
  const request = vi.fn(async () => ({
    settings,
    sidecar: { status: "ready", restartCount: 0, lastError: "private" },
  }));
  const hub = { connected: true, request };
  const result = await assistantSettings(hub);
  expect(result.providers).toEqual([{ provider: "anthropic", configured: true }]);
  expect(JSON.stringify(result)).not.toContain("private");
  const patch = { apiKey: "", apiKeyProvider: "anthropic" };
  await assistantSettings(hub, patch);
  expect(request).toHaveBeenCalledWith("mind.settings.update", patch, expect.any(String));
  await expect(assistantSettings(hub, { apiKey: "oops" })).rejects.toThrow();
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

test("unsupported and conflicting key targets never reach a legacy Hub", async () => {
  const hub = { connected: true, request: vi.fn() };
  for (const provider of ["中文", "unknown", "openai!", "constructor", "openai"]) {
    for (const apiKey of ["fixture", ""]) {
      const patch = {
        provider,
        apiKeyProvider: provider === "openai" ? "anthropic" : provider,
        apiKey,
      };
      expect(() => parseSettings([{ kind: "updateAssistant", targetKey: "mac", patch }])).toThrow();
      await expect(assistantSettings(hub, patch)).rejects.toThrow();
      expect(hub.request).not.toHaveBeenCalled();
    }
  }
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
