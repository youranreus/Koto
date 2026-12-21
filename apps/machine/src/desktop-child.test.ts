import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";

test("forced desktop exit stops its bundled Machine and removes discovery", async () => {
  const home = mkdtempSync(join(tmpdir(), "koto-parent-"));
  const parent = spawn(
    process.execPath,
    [
      "-e",
      `
    const child = require("node:child_process").spawn(process.execPath,
      [process.argv[1], "serve", "--port", "0"], {
        env: {...process.env, KOTO_DESKTOP_PID: String(process.pid)}, stdio: "ignore"
      });
    console.log(child.pid);
  `,
      fileURLToPath(new URL("./cli.ts", import.meta.url)),
    ],
    {
      env: {
        HOME: home,
        KOTO_HOME: home,
        KOTO_MACHINE_MANAGED_BY: "app",
        KOTO_MACHINE_SKIP_SHELL_REFRESH: "1",
      },
    },
  );
  const pid = Number((await once(parent.stdout, "data"))[0]);
  if (!Number.isSafeInteger(pid) || pid <= 1) throw Error("Missing child PID");
  const discovery = join(home, "userdata/daemon.json");
  try {
    await vi.waitFor(() => expect(JSON.parse(readFileSync(discovery, "utf8")).pid).toBe(pid), {
      timeout: 8000,
    });
    parent.kill("SIGKILL");
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 4000 });
    expect(() => readFileSync(discovery)).toThrow(/ENOENT/);
  } finally {
    parent.kill();
    if (existsSync(discovery)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already exited */
      }
    }
    rmSync(home, { recursive: true, force: true });
  }
}, 15000);
