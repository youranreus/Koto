import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const electron: string = createRequire(import.meta.url)("electron");
const profile = await mkdtemp(join(tmpdir(), "koto-desktop-test-"));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
try {
  const args = [
    "scripts/check.cjs",
    profile,
    ...(process.argv.includes("--packaged") ? ["--packaged"] : []),
  ];
  const result = spawnSync(electron, args, {
    stdio: "inherit",
    env,
    timeout: 45_000,
    killSignal: "SIGKILL",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("桌面启动检查失败");
  const probe = spawnSync(electron, [...args, "--koto-test-sandbox"], {
    encoding: "utf8",
    env,
    timeout: 35_000,
    killSignal: "SIGKILL",
  });
  if (probe.error) throw probe.error;
  if (probe.status !== 0 || !probe.stdout.includes("Koto sandbox passed")) {
    console.error(probe.stderr);
    throw Error("沙盒检查失败");
  }
  console.log(probe.stdout.trim());
} finally {
  await rm(profile, { recursive: true, force: true });
}
