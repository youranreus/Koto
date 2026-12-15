import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { runIsolatedDriver } from "./desktop-process.ts";

it.skipIf(process.platform === "win32")(
  "timeout reaps the driver and its uncooperative child",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-timeout-"));
    const marker = join(dir, "child");
    try {
      const driver = `
      const { spawn } = require("node:child_process");
      spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{}); require('node:fs').writeFileSync('child',String(process.pid)); setTimeout(()=>{},5000)"], { stdio: "inherit" });
    `;
      await expect(runIsolatedDriver(process.execPath, ["-e", driver], dir, 1200)).rejects.toThrow(
        /timed out/,
      );
      assert.ok(existsSync(marker));
      const pid = Number(readFileSync(marker, "utf8"));
      await expect
        .poll(async () => {
          await delay(10);
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
            throw error;
          }
        })
        .toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
