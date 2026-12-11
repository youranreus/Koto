import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { assertUserConfigurableKey, HermesConfigStore, maskApiKey } from "./config-store.ts";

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
});
