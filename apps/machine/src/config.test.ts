import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyRpcConfigPatch, loadOrCreateMachineConfig, toMachineConfigView } from "./config.ts";
import {
  assertSufficientDiskSpace,
  ensureExclusiveSecretFile,
  MachineExitError,
  writeFileAtomic,
} from "./fs-atomic.ts";
import {
  ensureMachineDirectories,
  KOTO_EXIT_CODE_LOCK_OR_CONFIG,
  MIN_FREE_DISK_BYTES,
  resolveMachinePaths,
} from "./paths.ts";
import { saveShellEnvCache } from "./shell-env.ts";
import { MachineStore } from "./store.ts";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "koto-machine-config-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("machine directories, config isolation, and disk guard", () => {
  it("creates 0700 userdata/ and secrets/ directories and 0600 config.json with safe defaults", () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);

    expect(statSync(paths.userdataDir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.secretsDir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.auditDir).mode & 0o777).toBe(0o700);

    const config = loadOrCreateMachineConfig(paths.configPath);
    expect(config.localCeiling).toBe("auto-dispatch");
    expect(config.maxRuntimeMode).toBe("full-access");
    expect(config.mindMaxRuntimeMode).toBe("full-access");
    expect(config.allowRemoteTerminal).toBe(false);
    expect(statSync(paths.configPath).mode & 0o777).toBe(0o600);
  });

  it("forbids modifying localCeiling, maxRuntimeMode, mindMaxRuntimeMode, and allowRemoteTerminal via RPC", () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);
    const config = loadOrCreateMachineConfig(paths.configPath);

    for (const [key, value] of [
      ["localCeiling", "auto-dispatch"],
      ["maxRuntimeMode", "full-access"],
      ["mindMaxRuntimeMode", "auto"],
      ["allowRemoteTerminal", true],
    ] as const) {
      expect(() => applyRpcConfigPatch(paths.configPath, config, { [key]: value })).toThrow(
        /strictly read-only over RPC/,
      );
    }

    // Verify file on disk was untouched
    const reloaded = loadOrCreateMachineConfig(paths.configPath);
    expect(reloaded.localCeiling).toBe("auto-dispatch");
    expect(reloaded.maxRuntimeMode).toBe("full-access");
    expect(reloaded.allowRemoteTerminal).toBe(false);

    // Safe field update succeeds
    const renamed = applyRpcConfigPatch(paths.configPath, config, { name: "Studio Mac" });
    expect(renamed.name).toBe("Studio Mac");
    expect(JSON.parse(readFileSync(paths.configPath, "utf8")).name).toBe("Studio Mac");
  });

  it("persists local harness enabled switches, custom CLI path/args, and default model/thinking while preserving ADR-0005 guardrails", () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);
    const initial = loadOrCreateMachineConfig(paths.configPath);

    expect(initial.harnesses.antigravity.enabled).toBe(true);
    expect(initial.harnesses.codex.enabled).toBe(true);
    expect(initial.harnesses.claude.enabled).toBe(true);
    expect(initial.harnesses.acp.enabled).toBe(true);

    // Updating harness settings succeeds and persists across reload
    const updated = applyRpcConfigPatch(paths.configPath, initial, {
      harnesses: [
        {
          harnessId: "codex",
          enabled: false,
          cliPath: "/opt/homebrew/bin/codex",
          defaultModel: "gpt-6-luna",
          defaultThinkingLevel: "high",
        },
        {
          harnessId: "acp",
          enabled: true,
          cliPath: "/usr/local/bin/cursor-agent",
          cliArgs: ["acp"],
          defaultModel: "claude-opus-5-5",
          defaultThinkingLevel: "medium",
        },
      ],
    });

    expect(updated.harnesses.codex).toEqual({
      harnessId: "codex",
      enabled: false,
      cliPath: "/opt/homebrew/bin/codex",
      defaultModel: "gpt-6-luna",
      defaultThinkingLevel: "high",
    });
    expect(updated.harnesses.acp).toEqual({
      harnessId: "acp",
      enabled: true,
      cliPath: "/usr/local/bin/cursor-agent",
      cliArgs: ["acp"],
      defaultModel: "claude-opus-5-5",
      defaultThinkingLevel: "medium",
    });

    const reloaded = loadOrCreateMachineConfig(paths.configPath);
    expect(reloaded.harnesses.codex).toEqual(updated.harnesses.codex);
    expect(reloaded.harnesses.acp).toEqual(updated.harnesses.acp);
    expect(toMachineConfigView(reloaded).harnesses).toHaveLength(5);

    // Empty strings / empty args clear overrides cleanly
    const cleared = applyRpcConfigPatch(paths.configPath, reloaded, {
      harnesses: [
        {
          harnessId: "codex",
          enabled: true,
          cliPath: "   ",
          defaultModel: "",
          defaultThinkingLevel: "",
        },
        {
          harnessId: "acp",
          cliArgs: [],
        },
      ],
    });
    expect(cleared.harnesses.codex).toEqual({
      harnessId: "codex",
      enabled: true,
    });
    expect(cleared.harnesses.acp.cliArgs).toBeUndefined();
    expect(cleared.harnesses.acp.cliPath).toBe("/usr/local/bin/cursor-agent");

    // Combined patch touching any protected security key is strictly rejected atomically
    for (const [key, value] of [
      ["localCeiling", "auto-dispatch"],
      ["maxRuntimeMode", "full-access"],
      ["mindMaxRuntimeMode", "auto"],
      ["allowRemoteTerminal", true],
    ] as const) {
      expect(() =>
        applyRpcConfigPatch(paths.configPath, cleared, {
          [key]: value,
          harnesses: [{ harnessId: "claude", enabled: false }],
        }),
      ).toThrow(/strictly read-only over RPC/);
    }

    const afterRejected = loadOrCreateMachineConfig(paths.configPath);
    expect(afterRejected.harnesses.claude.enabled).toBe(true);
    expect(afterRejected.localCeiling).toBe("auto-dispatch");
    expect(afterRejected.maxRuntimeMode).toBe("full-access");
    expect(afterRejected.mindMaxRuntimeMode).toBe("full-access");
    expect(afterRejected.allowRemoteTerminal).toBe(false);

    // Unknown nested key inside harness patch is rejected
    expect(() =>
      applyRpcConfigPatch(paths.configPath, cleared, {
        harnesses: [{ harnessId: "claude", maxRuntimeMode: "full-access" }],
      }),
    ).toThrow();

    // Rich per-harness preferences: displayName, homeDir, env, hiddenModels, customModels
    const enriched = applyRpcConfigPatch(paths.configPath, cleared, {
      harnesses: [
        {
          harnessId: "codex",
          displayName: "工作 Codex",
          homeDir: "~/.codex-work",
          env: { OPENAI_BASE_URL: "https://api.example.test/v1", CUSTOM_FLAG: "1" },
          hiddenModels: ["gpt-legacy", "gpt-legacy"],
          customModels: [
            { id: "my-custom-model", name: "内部模型" },
            { id: "my-custom-model", name: "重复忽略" },
          ],
        },
      ],
    });
    expect(enriched.harnesses.codex).toEqual({
      harnessId: "codex",
      enabled: true,
      displayName: "工作 Codex",
      homeDir: "~/.codex-work",
      env: { OPENAI_BASE_URL: "https://api.example.test/v1", CUSTOM_FLAG: "1" },
      hiddenModels: ["gpt-legacy"],
      customModels: [{ id: "my-custom-model", name: "内部模型" }],
    });

    const clearedRich = applyRpcConfigPatch(paths.configPath, enriched, {
      harnesses: [
        {
          harnessId: "codex",
          displayName: "",
          homeDir: "  ",
          env: {},
          hiddenModels: [],
          customModels: [],
        },
      ],
    });
    expect(clearedRich.harnesses.codex).toEqual({
      harnessId: "codex",
      enabled: true,
    });
  });

  it("creates cold-start secrets exclusively without overwriting existing content", () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);

    const first = ensureExclusiveSecretFile(paths.machineIdPath, () => "machine-id-first");
    const second = ensureExclusiveSecretFile(paths.machineIdPath, () => "machine-id-second");

    expect(first).toBe("machine-id-first");
    expect(second).toBe("machine-id-first");
    expect(statSync(paths.machineIdPath).mode & 0o777).toBe(0o600);
  });

  it("blocks writes with exit code 78 when free disk space is below 64 MiB", () => {
    const home = makeTempHome();
    expect(() =>
      assertSufficientDiskSpace(home, {
        getFreeBytes: () => MIN_FREE_DISK_BYTES - 1,
      }),
    ).toThrow(MachineExitError);

    try {
      assertSufficientDiskSpace(home, {
        getFreeBytes: () => 10 * 1024 * 1024,
      });
    } catch (err) {
      expect(err).toBeInstanceOf(MachineExitError);
      expect((err as MachineExitError).exitCode).toBe(KOTO_EXIT_CODE_LOCK_OR_CONFIG);
      expect((err as MachineExitError).reason).toBe("insufficient_disk_space");
    }

    expect(
      assertSufficientDiskSpace(home, {
        getFreeBytes: () => MIN_FREE_DISK_BYTES,
      }),
    ).toBe(MIN_FREE_DISK_BYTES);
  });

  it("blocks runtime writeFileAtomic, saveShellEnvCache, and MachineStore writes when free space drops below 64 MiB", () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);

    let freeBytes = MIN_FREE_DISK_BYTES * 2;
    const diskSpaceCheck = { getFreeBytes: () => freeBytes };

    const store = new MachineStore({
      dbPath: paths.machineDbPath,
      machineId: "machine-disk-test",
      diskSpaceCheck,
    });

    // Initial write succeeds
    store.appendEvent("machine.status_changed", { ok: true });
    expect(store.getLatestSeq()).toBe(1);

    // Simulate runtime disk exhaustion
    freeBytes = MIN_FREE_DISK_BYTES - 1;

    expect(() =>
      writeFileAtomic(paths.configPath, '{"name":"blocked"}\n', { diskSpaceCheck }),
    ).toThrow(MachineExitError);

    expect(() =>
      saveShellEnvCache(
        paths.shellEnvCachePath,
        { capturedAt: new Date().toISOString(), shell: "/bin/zsh", env: {} },
        diskSpaceCheck,
      ),
    ).toThrow(MachineExitError);

    expect(() => store.appendEvent("machine.status_changed", { ok: false })).toThrow(
      MachineExitError,
    );
    expect(() => store.registerProject({ rootPath: "/tmp/blocked-repo" })).toThrow(
      MachineExitError,
    );
    expect(store.getLatestSeq()).toBe(1);

    // Pruning deletes rows to reclaim space and remains allowed even under low disk
    expect(() => store.pruneEvents(Date.now() + 10 * 24 * 60 * 60 * 1000)).not.toThrow();
    store.close();
  });
});
