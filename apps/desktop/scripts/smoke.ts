import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FuseState, FuseV1Options, FuseVersion, getCurrentFuseWire } from "@electron/fuses";

const bundle = "dist/KotoMac.app";
const hosted = process.argv.includes("--hosted-app");
const packaged = process.argv.includes("--packaged");
if (hosted) {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.RUNNER_KIND, "github-hosted");
}
if (packaged || hosted) {
  const wire = await getCurrentFuseWire(bundle);
  assert.equal(wire.version, FuseVersion.V1);
  assert.equal(wire[FuseV1Options.RunAsNode], FuseState.DISABLE);
  assert.equal(wire[FuseV1Options.EnableNodeOptionsEnvironmentVariable], FuseState.DISABLE);
  assert.equal(wire[FuseV1Options.EnableNodeCliInspectArguments], FuseState.DISABLE);
  assert.equal(wire[FuseV1Options.GrantFileProtocolExtraPrivileges], FuseState.DISABLE);
  assert.equal(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], FuseState.ENABLE);
  assert.equal(wire[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE);
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
function checkSandbox(executable: string, args: string[]) {
  const probe = spawnSync(executable, [...args, "--koto-test-sandbox"], {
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
}

if (hosted) {
  checkSandbox(join(bundle, "Contents/MacOS/KotoMac"), []);
} else {
  const electron: string = createRequire(import.meta.url)("electron");
  const profile = await mkdtemp(join(tmpdir(), "koto-desktop-test-"));
  try {
    const args = ["scripts/check.cjs", profile, ...(packaged ? ["--packaged"] : [])];
    const result = spawnSync(electron, args, {
      stdio: "inherit",
      env,
      timeout: 45_000,
      killSignal: "SIGKILL",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error("桌面启动检查失败");
    checkSandbox(electron, args);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
