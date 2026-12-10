import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MachineExitError } from "./fs-atomic.ts";
import { SingleInstanceLock } from "./instance-lock.ts";
import {
  ensureMachineDirectories,
  KOTO_EXIT_CODE_LOCK_OR_CONFIG,
  resolveMachinePaths,
} from "./paths.ts";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "koto-machine-lock-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("SingleInstanceLock (daemon-owner.sqlite BEGIN EXCLUSIVE)", () => {
  it("acquires exclusive lock, rejects concurrent contender with exit code 78, and never unlinks lock file", () => {
    const home = makeTempHome();
    const paths = resolveMachinePaths(home);
    ensureMachineDirectories(paths);

    const first = SingleInstanceLock.acquire({
      dbPath: paths.daemonOwnerDbPath,
      ownerId: "owner-1",
      watchdogIntervalMs: 0,
    });
    expect(first.isHeld).toBe(true);
    expect(existsSync(paths.daemonOwnerDbPath)).toBe(true);
    expect(statSync(paths.daemonOwnerDbPath).mode & 0o777).toBe(0o600);

    let contenderErr: unknown;
    try {
      SingleInstanceLock.acquire({
        dbPath: paths.daemonOwnerDbPath,
        ownerId: "owner-2",
        watchdogIntervalMs: 0,
      });
    } catch (err) {
      contenderErr = err;
    }

    expect(contenderErr).toBeInstanceOf(MachineExitError);
    expect((contenderErr as MachineExitError).exitCode).toBe(KOTO_EXIT_CODE_LOCK_OR_CONFIG);
    expect((contenderErr as MachineExitError).reason).toBe("instance_lock_busy");

    // Release first lock — file MUST remain on disk (never unlinked)
    first.release();
    expect(first.isHeld).toBe(false);
    expect(existsSync(paths.daemonOwnerDbPath)).toBe(true);

    // Subsequent instance can now acquire cleanly
    const second = SingleInstanceLock.acquire({
      dbPath: paths.daemonOwnerDbPath,
      ownerId: "owner-2",
      watchdogIntervalMs: 0,
    });
    expect(second.isHeld).toBe(true);
    second.release();
  });
});
