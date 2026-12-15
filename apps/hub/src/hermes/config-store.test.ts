import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertUserConfigurableKey,
  atomicWriteFile,
  HermesConfigStore,
  maskApiKey,
} from "./config-store.ts";

describe("HermesConfigStore", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createTempHome(): string {
    const dir = mkdtempSync(join(tmpdir(), "koto-hermes-cfg-"));
    dirs.push(dir);
    return dir;
  }

  it("seeds first-boot model, provider, API key, and SOUL.md from env, and masks API key on read", () => {
    const home = createTempHome();
    const store = new HermesConfigStore({ hermesHome: home });

    const seed = store.applyFirstBootEnvSeed({
      KOTO_MIND_PROVIDER: "anthropic",
      KOTO_MIND_MODEL: "claude-sonnet-4-6",
      KOTO_MIND_REASONING_EFFORT: "medium",
      KOTO_MIND_API_KEY: "sk-ant-api03-very-secret-1234",
      KOTO_MIND_SOUL: "# Mind\nBe sharp and concise.",
    });

    expect(seed.seeded).toBe(true);
    expect(seed.appliedFields).toContain("model");
    expect(seed.appliedFields).toContain("ANTHROPIC_API_KEY");
    expect(seed.appliedFields).toContain("soulMarkdown");

    const settings = store.getSettings();
    expect(settings.provider).toBe("anthropic");
    expect(settings.model).toBe("claude-sonnet-4-6");
    expect(settings.reasoningEffort).toBe("medium");
    expect(settings.apiKeyConfigured).toBe(true);
    expect(settings.apiKeyMasked).toBe("sk-a****1234");
    expect(settings.apiKeySource).toBe("env_seed");
    expect(settings.soulMarkdown).toBe("# Mind\nBe sharp and concise.");
    // Never leak raw secret in settings JSON
    expect(JSON.stringify(settings)).not.toContain("very-secret");
    // .env file has 0600 permissions
    expect(statSync(store.dotEnvPath).mode & 0o777).toBe(0o600);
  });

  it("never reassigns the original generic seed after switching services or clearing keys", () => {
    const hermesHome = createTempHome();
    const boot = (extra = {}) => {
      const store = new HermesConfigStore({ hermesHome });
      store.applyFirstBootEnvSeed({
        KOTO_MIND_PROVIDER: "anthropic",
        KOTO_MIND_API_KEY: "fixture-generic",
        ...extra,
      });
      return store;
    };
    boot().updateSettings({ provider: "openai", displayName: "小助" });
    expect(boot().getSettings().apiKeyConfigured).toBe(false);
    const specific = { OPENAI_API_KEY: "fixture-specific" };
    const restarted = boot(specific);
    expect(restarted.getSettings().apiKeyMasked).toBe(maskApiKey(specific.OPENAI_API_KEY));
    expect(restarted.getSettings().displayName).toBe("小助");
    restarted.updateSettings({ apiKeyProvider: "openai", apiKey: "" });
    restarted.updateSettings({ apiKeyProvider: "anthropic", apiKey: "" });
    expect(
      boot(specific)
        .getSettings()
        .providerKeys.some((key) => key.configured),
    ).toBe(false);
    expect(
      boot({ KOTO_MIND_PROVIDER: "deepseek" })
        .getSettings()
        .providerKeys.some((key) => key.configured),
    ).toBe(false);
  });

  it("prefers a dedicated seed and ignores a generic key with no explicit environment service", () => {
    const store = new HermesConfigStore({ hermesHome: createTempHome() });
    store.applyFirstBootEnvSeed({
      KOTO_MIND_PROVIDER: "anthropic",
      KOTO_MIND_API_KEY: "fixture-generic",
      ANTHROPIC_API_KEY: "fixture-specific",
    });
    expect(store.getSettings().apiKeyMasked).toBe(maskApiKey("fixture-specific"));
    const unnamed = new HermesConfigStore({ hermesHome: createTempHome() });
    unnamed.applyFirstBootEnvSeed({ KOTO_MIND_API_KEY: "fixture-generic" });
    expect(unnamed.getSettings().providerKeys).toEqual([]);
  });

  it("persists user updates and NEVER overwrites them on restart with different env seed values", () => {
    const home = createTempHome();
    const firstBoot = new HermesConfigStore({ hermesHome: home });
    firstBoot.applyFirstBootEnvSeed({
      KOTO_MIND_PROVIDER: "anthropic",
      KOTO_MIND_MODEL: "claude-sonnet-4-6",
      KOTO_MIND_API_KEY: "sk-ant-seed-0001",
      KOTO_MIND_SOUL: "Seed Soul",
    });

    // User modifies settings via Client
    const updated = firstBoot.updateSettings({
      provider: "openai",
      model: "gpt-5.4",
      reasoningEffort: "high",
      apiKey: "sk-proj-user-key-9999",
      soulMarkdown: "User Customized Soul",
    });
    expect(updated.settings.provider).toBe("openai");
    expect(updated.settings.model).toBe("gpt-5.4");
    expect(updated.settings.apiKeyMasked).toBe("sk-p****9999");
    expect(updated.settings.apiKeySource).toBe("user");
    expect(updated.settings.soulMarkdown).toBe("User Customized Soul");

    // Simulate Hub restart with conflicting env seed values
    const restarted = new HermesConfigStore({ hermesHome: home });
    const reseed = restarted.applyFirstBootEnvSeed({
      KOTO_MIND_PROVIDER: "anthropic",
      KOTO_MIND_MODEL: "claude-haiku-4-5",
      KOTO_MIND_REASONING_EFFORT: "low",
      KOTO_MIND_API_KEY: "sk-ant-override-attempt-7777",
      OPENAI_API_KEY: "sk-proj-override-attempt-8888",
      KOTO_MIND_SOUL: "Attempted Seed Overwrite",
    });

    expect(reseed.seeded).toBe(false);
    const afterRestart = restarted.getSettings();
    expect(afterRestart.provider).toBe("openai");
    expect(afterRestart.model).toBe("gpt-5.4");
    expect(afterRestart.reasoningEffort).toBe("high");
    expect(afterRestart.apiKeyMasked).toBe("sk-p****9999");
    expect(afterRestart.apiKeySource).toBe("user");
    expect(afterRestart.soulMarkdown).toBe("User Customized Soul");
    expect(readFileSync(restarted.dotEnvPath, "utf8")).toContain(
      "OPENAI_API_KEY=sk-proj-user-key-9999",
    );
    expect(readFileSync(restarted.dotEnvPath, "utf8")).not.toContain("override-attempt");
    const persistedYaml = readFileSync(restarted.configYamlPath, "utf8");
    expect(persistedYaml).toContain('agent:\n  reasoning_effort: "high"');
    expect(persistedYaml).not.toContain(
      'model:\n  default: "gpt-5.4"\n  provider: "openai"\n  reasoning_effort:',
    );
  });

  it("blocks access to HERMES_MANAGED_DIR locked keys and redacts short keys safely", () => {
    for (const locked of [
      "platforms.telegram.enabled",
      "webapp.enabled",
      "dashboard.public_url",
      "kanban.auto_decompose",
      "kanban.review_dispatch",
      "security.allow_lazy_installs",
      "gateway.allow_all_users",
    ]) {
      expect(() => assertUserConfigurableKey(locked)).toThrowError();
      try {
        assertUserConfigurableKey(locked);
      } catch (err) {
        expect(isKotoTransportError(err) && err.kotoError.code === "forbidden").toBe(true);
      }
    }

    expect(() => assertUserConfigurableKey("model.default")).not.toThrow();
    expect(maskApiKey("short")).toBe("****");
    expect(maskApiKey("sk-1234567890abcd")).toBe("sk-1****abcd");
  });

  it("does not guess the key target from existing credentials", () => {
    const store = new HermesConfigStore({ hermesHome: createTempHome() });
    store.updateSettings({ apiKeyProvider: "anthropic", apiKey: "first" });
    store.updateSettings({ apiKeyProvider: "openai", apiKey: "second" });
    expect(() => store.updateSettings({ apiKey: "" })).toThrow();
    expect(store.getSettings().providerKeys.filter((p) => p.configured)).toHaveLength(2);
  });

  it("rejects ambiguous key writes and clears before changing any setting", () => {
    const store = new HermesConfigStore({ hermesHome: createTempHome() });
    store.updateSettings({ provider: "openai", apiKey: "initial-value" });
    const original = readFileSync(store.dotEnvPath, "utf8");
    for (const apiKeyProvider of ["中文", "openai!", "constructor", "unknown", "google", " "]) {
      for (const apiKey of ["replacement", ""]) {
        expect(() =>
          store.updateSettings({ provider: "openai", apiKeyProvider, apiKey, model: "changed" }),
        ).toThrow();
        expect(readFileSync(store.dotEnvPath, "utf8")).toBe(original);
        expect(store.getSettings().model).not.toBe("changed");
      }
    }
    store.updateSettings({ provider: "中文" });
    expect(store.getSettings().apiKeyConfigured).toBe(false);
    expect(() => store.updateSettings({ apiKey: "" })).toThrow();
    expect(readFileSync(store.dotEnvPath, "utf8")).toBe(original);
  });

  it("skips unrecognized seed targets and preserves legacy named keys on clear", () => {
    const store = new HermesConfigStore({ hermesHome: createTempHome() });
    store.applyFirstBootEnvSeed({ KOTO_MIND_PROVIDER: "中文", KOTO_MIND_API_KEY: "unused" });
    store.updateSettings({ provider: "openai" });
    expect(store.getSettings().apiKeyConfigured).toBe(false);
    store.updateSettings({ apiKeyProvider: "gemini", apiKey: "fixture" });
    expect(store.updateSettings({ provider: "google" }).settings.apiKeyConfigured).toBe(true);
    store.updateSettings({ apiKeyProvider: "google", apiKey: "" });
    expect(store.getSettings().apiKeyConfigured).toBe(false);
  });

  it("round-trips escaped double-quoted .env values without corrupting escapes", () => {
    const home = createTempHome();
    const store = new HermesConfigStore({ hermesHome: home });
    const trickyKey = 'sk-key with "quotes" \\ #hash-end99';

    store.updateSettings({
      provider: "openai",
      apiKey: trickyKey,
    });

    // Updating an unrelated provider re-reads and re-serializes .env; original value must stay intact
    store.updateSettings({
      apiKeyProvider: "anthropic",
      apiKey: "sk-ant-second-1234",
    });

    const rawEnv = readFileSync(store.dotEnvPath, "utf8");
    expect(rawEnv).toContain(`OPENAI_API_KEY=${JSON.stringify(trickyKey)}`);

    const settings = store.getSettings();
    expect(settings.apiKeyMasked).toBe(maskApiKey(trickyKey));
  });

  it("handles whitespace around ':' and preserves unknown keys and comments in config.yaml", () => {
    const home = createTempHome();
    const store = new HermesConfigStore({ hermesHome: home });

    // Case 1: inline `model : val` with whitespace before ':'
    writeFileSync(
      store.configYamlPath,
      [
        "# Top-level user comment",
        "model : claude-opus-4-1 # inline comment",
        "",
        "memory:",
        "  enabled: true",
      ].join("\n"),
      "utf8",
    );
    expect(store.getSettings().model).toBe("claude-opus-4-1");

    // Case 2: nested model block with unknown sub-keys, nested list, and comments
    writeFileSync(
      store.configYamlPath,
      [
        "# User config header",
        "model:",
        "  # Keep this model comment",
        "  default : claude-sonnet-4-6 # preferred",
        "  provider : anthropic",
        "  temperature: 0.25",
        "  fallback_models:",
        "    - gpt-4o",
        "",
        "# Other user section",
        "terminal:",
        "  shell: /bin/zsh",
      ].join("\n"),
      "utf8",
    );

    const before = store.getSettings();
    expect(before.model).toBe("claude-sonnet-4-6");
    expect(before.provider).toBe("anthropic");

    store.updateSettings({
      model: "claude-opus-4-6",
      reasoningEffort: "high",
    });

    const savedYaml = readFileSync(store.configYamlPath, "utf8");
    expect(savedYaml).toContain('default: "claude-opus-4-6"');
    expect(savedYaml).toContain('provider: "anthropic"');
    expect(savedYaml).toContain('reasoning_effort: "high"');
    expect(savedYaml).toContain("# Keep this model comment");
    expect(savedYaml).toContain("temperature: 0.25");
    expect(savedYaml).toContain("fallback_models:");
    expect(savedYaml).toContain("    - gpt-4o");
    expect(savedYaml).toContain("# User config header");
    expect(savedYaml).toContain("# Other user section");
    expect(savedYaml).toContain("terminal:");
    expect(savedYaml).toContain("  shell: /bin/zsh");
  });

  it("cleans up .tmp.* files if atomicWriteFile fails during rename", () => {
    const home = createTempHome();
    const blockingDir = join(home, "target-is-dir");
    mkdirSync(blockingDir);

    expect(() => atomicWriteFile(blockingDir, "secret-content", 0o600)).toThrow();
    const leftoverTmp = readdirSync(home).filter((name) => name.includes(".tmp."));
    expect(leftoverTmp).toHaveLength(0);
  });

  it("persists, trims, and clears custom assistant displayName in seed state", () => {
    const home = createTempHome();
    const store = new HermesConfigStore({ hermesHome: home });

    expect(store.getSettings().displayName).toBeUndefined();

    const updated = store.updateSettings({ displayName: "  小K  " });
    expect(updated.settings.displayName).toBe("小K");

    const reloaded = new HermesConfigStore({ hermesHome: home });
    expect(reloaded.getSettings().displayName).toBe("小K");

    const cleared = reloaded.updateSettings({ displayName: "   " });
    expect(cleared.settings.displayName).toBeUndefined();
    expect(new HermesConfigStore({ hermesHome: home }).getSettings().displayName).toBeUndefined();
  });
});
