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
  const result = spawnSync(
    electron,
    ["scripts/check.cjs", profile, ...(process.argv.includes("--packaged") ? ["--packaged"] : [])],
    {
      stdio: "inherit",
      env,
      timeout: 45_000,
      killSignal: "SIGKILL",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("桌面启动检查失败");
} finally {
  await rm(profile, { recursive: true, force: true });
}
