import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertIsolatedDevConfig,
  connectDevMachine,
  discoverDevMachine,
  ensureIsolatedWorkspace,
  prepareDevInstanceDirectories,
  resetDevInstance,
  resolveDevInstanceConfig,
} from "./dev-instance.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("dev-instance isolation, discovery, and reset", () => {
  it("resolves unified isolated paths for distinct named instances", () => {
    const base = makeTempDir("koto-dev-base-");
    const alpha = resolveDevInstanceConfig({ instance: "alpha", instancesBaseDir: base }, {});
    const beta = resolveDevInstanceConfig({ instance: "beta", instancesBaseDir: base }, {});

    expect(alpha.instance).toBe("alpha");
    expect(alpha.harnessMode).toBe("test");
    expect(alpha.discoveryHome).toBe(join(alpha.instanceRoot, "machine-home"));
    expect(alpha.machineBaseDir).toBe(join(alpha.discoveryHome, ".koto"));
    expect(alpha.desktopUserDataDir).toBe(join(alpha.instanceRoot, "desktop-data"));
    expect(alpha.workspaceDir).toBe(join(alpha.instanceRoot, "workspace"));
    expect(alpha.logsDir).toBe(join(alpha.instanceRoot, "logs"));

    expect(beta.instanceRoot).not.toBe(alpha.instanceRoot);
    expect(beta.discoveryHome).not.toBe(alpha.discoveryHome);
    expect(beta.desktopUserDataDir).not.toBe(alpha.desktopUserDataDir);
  });

  it("rejects invalid instance names and any config overlapping daily home or Koto Desktop profile", () => {
    const base = makeTempDir("koto-dev-guard-");
    expect(() =>
      resolveDevInstanceConfig({ instance: "../escape", instancesBaseDir: base }, {}),
    ).toThrow();

    const dailyHome = userInfo().homedir;
    expect(() =>
      assertIsolatedDevConfig(
        {
          instance: "bad",
          harnessMode: "test",
          instanceRoot: dailyHome,
          discoveryHome: dailyHome,
          machineBaseDir: join(dailyHome, ".koto"),
          desktopUserDataDir: join(base, "desktop-data"),
          workspaceDir: join(base, "workspace"),
          logsDir: join(base, "logs"),
          configFilePath: join(base, "dev-instance.json"),
        },
        {
          dailyHome,
          dailyDesktopDataDir: join(dailyHome, "Library/Application Support/Koto Desktop"),
        },
      ),
    ).toThrow(/日常实例/);

    const dailyDesktop = join(dailyHome, "Library/Application Support/Koto Desktop");
    expect(() =>
      assertIsolatedDevConfig(
        {
          instance: "bad-profile",
          harnessMode: "test",
          instanceRoot: base,
          discoveryHome: join(base, "machine-home"),
          machineBaseDir: join(base, "machine-home", ".koto"),
          desktopUserDataDir: dailyDesktop,
          workspaceDir: join(base, "workspace"),
          logsDir: join(base, "logs"),
          configFilePath: join(base, "dev-instance.json"),
        },
        { dailyHome, dailyDesktopDataDir: dailyDesktop },
      ),
    ).toThrow(/日常/);
  });

  it("stops connection without falling back to daily instance when dev discovery file is absent", async () => {
    const base = makeTempDir("koto-dev-missing-");
    const config = resolveDevInstanceConfig(
      { instance: "isolated-missing", instancesBaseDir: base },
      {},
    );

    const discovered = await discoverDevMachine(config);
    expect(discovered).toBeUndefined();

    await expect(connectDevMachine(config, "cli", "connect")).rejects.toThrow(
      /未发现开发后台服务.*不会回退到日常实例/,
    );
    await expect(connectDevMachine(config, "embedded", "enable")).rejects.toThrow(/独立外部 CLI/);
  });

  it("enforces production discovery permission rules on dev discovery directory", async () => {
    const base = makeTempDir("koto-dev-perm-");
    const config = resolveDevInstanceConfig({ instance: "perm", instancesBaseDir: base }, {});
    mkdirSync(join(config.machineBaseDir, "userdata"), { recursive: true, mode: 0o777 });
    // Force group/world readable mode on userdata so production readDiscovery rejects it.
    const { chmodSync } = await import("node:fs");
    chmodSync(join(config.machineBaseDir, "userdata"), 0o755);
    writeFileSync(join(config.machineBaseDir, "userdata", "daemon.json"), "{}", { mode: 0o600 });

    await expect(discoverDevMachine(config)).rejects.toThrow(/权限|归属/);
  });

  it("resets only the selected dev instance while preserving sibling isolated instances", async () => {
    const base = makeTempDir("koto-dev-reset-");
    const first = resolveDevInstanceConfig({ instance: "one", instancesBaseDir: base }, {});
    const second = resolveDevInstanceConfig({ instance: "two", instancesBaseDir: base }, {});

    for (const cfg of [first, second]) {
      mkdirSync(join(cfg.desktopUserDataDir, "connections"), { recursive: true });
      mkdirSync(join(cfg.machineBaseDir, "userdata"), { recursive: true, mode: 0o700 });
      mkdirSync(cfg.logsDir, { recursive: true });
      writeFileSync(
        join(cfg.desktopUserDataDir, "connections", "desktop.json"),
        `{"id":"${cfg.instance}"}`,
      );
      writeFileSync(join(cfg.machineBaseDir, "userdata", "machine.db"), cfg.instance);
      writeFileSync(join(cfg.logsDir, "desktop-main.log"), cfg.instance);
      ensureIsolatedWorkspace(cfg.workspaceDir);
    }

    const result = await resetDevInstance(first);
    expect(result.instance).toBe("one");
    expect(existsSync(first.desktopUserDataDir)).toBe(false);
    expect(existsSync(first.machineBaseDir)).toBe(false);
    expect(existsSync(first.logsDir)).toBe(false);
    // Workspace files are preserved by default unless includeWorkspace is true.
    expect(existsSync(join(first.workspaceDir, "README.md"))).toBe(true);

    // Sibling isolated instance must remain completely untouched.
    expect(
      readFileSync(join(second.desktopUserDataDir, "connections", "desktop.json"), "utf8"),
    ).toBe('{"id":"two"}');
    expect(readFileSync(join(second.machineBaseDir, "userdata", "machine.db"), "utf8")).toBe("two");
    expect(readFileSync(join(second.logsDir, "desktop-main.log"), "utf8")).toBe("two");
  });

  it("creates a real initial git repository in an empty isolated workspace", () => {
    const base = makeTempDir("koto-dev-ws-");
    const ws = join(base, "workspace");
    const seeded = ensureIsolatedWorkspace(ws);
    expect(seeded.seeded).toBe(true);
    expect(existsSync(join(ws, ".git"))).toBe(true);
    expect(existsSync(join(ws, "README.md"))).toBe(true);
    expect(existsSync(join(ws, "src", "demo.ts"))).toBe(true);

    // Second call is idempotent and does not overwrite existing files.
    writeFileSync(join(ws, "README.md"), "custom change\n");
    const second = ensureIsolatedWorkspace(ws);
    expect(second.seeded).toBe(false);
    expect(readFileSync(join(ws, "README.md"), "utf8")).toBe("custom change\n");
  });

  it("rejects unsafe workspaceDir and refuses to wipe an external workspace on reset", async () => {
    const base = makeTempDir("koto-dev-ext-");
    const dailyHome = userInfo().homedir;
    expect(() =>
      resolveDevInstanceConfig(
        { instance: "bad-ws", instancesBaseDir: base, workspaceDir: dailyHome },
        {},
        { dailyHome },
      ),
    ).toThrow(/开发项目目录禁止/);

    const externalRepo = makeTempDir("koto-external-repo-");
    writeFileSync(join(externalRepo, "keep.txt"), "important");
    const cfg = resolveDevInstanceConfig(
      { instance: "ext-ws", instancesBaseDir: base, workspaceDir: externalRepo },
      {},
    );
    await expect(resetDevInstance(cfg, { includeWorkspace: true })).rejects.toThrow(/外部项目/);
    expect(readFileSync(join(externalRepo, "keep.txt"), "utf8")).toBe("important");
  });

  it("inherits persisted harnessMode from dev-instance.json when not explicitly overridden", () => {
    const base = makeTempDir("koto-dev-inherit-");
    const machineCfg = resolveDevInstanceConfig(
      { instance: "real-one", instancesBaseDir: base, harnessMode: "real" },
      {},
    );
    prepareDevInstanceDirectories(machineCfg);

    const connectCfg = resolveDevInstanceConfig(
      { instance: "real-one", instancesBaseDir: base },
      {},
    );
    expect(connectCfg.harnessMode).toBe("real");

    const explicitOverride = resolveDevInstanceConfig(
      { instance: "real-one", instancesBaseDir: base, harnessMode: "test" },
      {},
    );
    expect(explicitOverride.harnessMode).toBe("test");
  });
});
