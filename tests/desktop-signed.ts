// Exercise the sealed resources with a temporary profile. Never launch or register KotoMac.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import signature from "../apps/desktop/native/signature.json" with { type: "json" };

const bundle = fileURLToPath(new URL("../apps/desktop/dist/KotoMac.app", import.meta.url));
const resources = join(bundle, "Contents/Resources");
const node = join(resources, "koto-machine/bin/node");
const driver = fileURLToPath(new URL("./desktop-local.ts", import.meta.url));
function verify() {
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    `-R=${signature.requirement}`,
    bundle,
  ]);
}
verify();
for (const name of [
  "app.asar",
  "koto-machine/bin/node",
  "koto-machine/app/apps/machine/src/daemon.ts",
]) {
  console.log(
    createHash("sha256")
      .update(readFileSync(join(resources, name)))
      .digest("hex"),
    name,
  );
}
const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-signed-")));
try {
  for (const flags of [
    [],
    ["--crash"],
    ["--outage"],
    ["--lose-receipt"],
    ["--runtime", "allow"],
    ["--runtime", "session"],
    ["--runtime", "always"],
    ["--runtime", "peer"],
    ["--runtime", "ask"],
    ["--runtime", "text"],
    ["--runtime", "multi"],
    ["--runtime", "decline"],
    ["--runtime", "stop"],
  ]) {
    console.log("Scenario", flags.join(" ") || "first turn");
    const output = execFileSync(node, [driver, "--signed", ...flags], {
      cwd: home,
      env: { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
      encoding: "utf8",
      timeout: 75000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "inherit"],
    });
    console.log(output.trim());
    assert.match(output, /Signed Node and Machine with packaged ASAR passed/);
  }
} finally {
  rmSync(home, { recursive: true, force: true });
  verify();
}
