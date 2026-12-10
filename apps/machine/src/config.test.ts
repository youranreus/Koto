import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyRpcConfigPatch, loadOrCreateMachineConfig } from "./config.ts";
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
    expect(config.localCeiling).toBe("read-only");
    expect(config.maxRuntimeMode).toBe("approval-required");
    expect(config.mindMaxRuntimeMode).toBe("approval-required");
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
    expect(reloaded.localCeiling).toBe("read-only");
    expect(reloaded.maxRuntimeMode).toBe("approval-required");
    expect(reloaded.allowRemoteTerminal).toBe(false);

    // Safe field update succeeds
    const renamed = applyRpcConfigPatch(paths.configPath, config, { name: "Studio Mac" });
    expect(renamed.name).toBe("Studio Mac");
    expect(JSON.parse(readFileSync(paths.configPath, "utf8")).name).toBe("Studio Mac");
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
