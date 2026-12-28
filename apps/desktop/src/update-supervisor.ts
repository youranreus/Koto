import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateReceipt } from "./update-macos.ts";

export type RestartPlan = {
  system: string;
  backup: string;
  argument: string;
  proof: string;
  version: string;
  originalSeal: string;
  installedSeal: string;
  started: number;
  waitingMs: number;
  preparation?: { verifyMs: number; prepareMs: number };
  unchanged: boolean;
};

// Never let the new process touch workspace data while rollback can still
// claim the transaction. A second, manual launch must also close this gate.
export function enterWorkspace(system: string) {
  const file = updateReceipt(system);
  let marker: ReturnType<typeof file.load>;
  try {
    marker = file.load();
  } catch {
    return;
  }
  if (!marker?.proof) return;
  const path = join(system, marker.proof + ".started");
  try {
    writeFileSync(path, "started", { flag: "wx", mode: 0o600 });
  } catch {
    if (readFileSync(path, "utf8") !== "started") throw Error();
  }
}

export function superviseRestart(plan: RestartPlan, script: Buffer) {
  return new Promise<void>((resolve, reject) => {
    const node = join(
      "/Applications",
      plan.backup,
      "KotoMac.app/Contents/Resources/koto-machine/bin/node",
    );
    const helper = spawn(node, ["--no-warnings", "--input-type=commonjs", "-"], {
      cwd: "/",
      detached: true,
      stdio: ["pipe", "ignore", "ignore", "ipc"],
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: process.env.HOME,
        USER: process.env.USER,
        LOGNAME: process.env.LOGNAME,
        TMPDIR: process.env.TMPDIR,
        SHELL: process.env.SHELL,
        LANG: process.env.LANG,
      },
    });
    let armed = false;
    let failed = false;
    function fail() {
      if (armed || failed) return;
      failed = true;
      clearTimeout(timer);
      helper.kill();
      reject(Error("更新助手未能启动"));
    }
    const timer = setTimeout(fail, 10000);
    helper.once("error", fail);
    helper.once("exit", fail);
    helper.stdin?.on("error", fail);
    helper.once("message", (message) => {
      if (failed || message !== "ready") return fail();
      helper.once("message", (reply) => {
        if (failed || reply !== "armed") return fail();
        armed = true;
        clearTimeout(timer);
        helper.disconnect();
        helper.unref();
        resolve();
      });
      helper.send({ ...plan, parent: process.pid }, (error) => {
        if (error) fail();
      });
    });
    helper.stdin?.end(script);
  });
}
