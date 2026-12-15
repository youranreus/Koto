// Signing preparation only. Reuse the updater's complete local trust checks.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { newer } from "../../apps/desktop/src/update.ts";
import {
  bundleInspector,
  inspectLocalBundle,
  systemTool,
} from "../../apps/desktop/src/update-macos.ts";

export async function audit(
  mode: string,
  path: string,
  version: string,
  machineVersion: string,
  expectedPayload?: string,
) {
  assert(mode === "signed" || mode === "source" || mode === "notarized");
  if (mode === "source" || expectedPayload !== undefined)
    assert(expectedPayload && /^[a-f0-9]{64}$/.test(expectedPayload));
  assert(newer(version, "0.0.0") && newer(machineVersion, "0.0.0"));
  const files: string[] = [];
  const report = (name: string) => {
    files.push(join(path, "Contents", name));
  };
  const release =
    mode === "signed"
      ? await inspectLocalBundle(path, report)
      : await bundleInspector(report)(path);
  if (expectedPayload !== undefined) assert.equal(release.payload, expectedPayload);
  if (mode === "source") assert(newer(version, release.version));
  else assert.equal(release.version, version);
  const manifest = JSON.parse(
    await readFile(join(path, "Contents/Resources/koto-machine/manifest.json"), "utf8"),
  );
  assert(process.arch === "arm64" || process.arch === "x64");
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  assert.equal(manifest.version, machineVersion);
  assert.equal(manifest.platform, "darwin");
  assert.equal(manifest.arch, arch);
  assert.match(manifest.nodeVersion, /^26\.\d+\.\d+$/);
  // The updater reports seals only. Release signing also requires the host architecture
  // and a secure timestamp on every slice, including non-host slices.
  for (const file of files) {
    const slices = (await systemTool("/usr/bin/lipo", ["-archs", file])).stdout.trim().split(/\s+/);
    assert(slices.includes(arch), `missing architecture ${arch} in ${file}`);
    for (const slice of slices) {
      const info = await systemTool("/usr/bin/codesign", [
        "--display",
        "--verbose=4",
        "--arch",
        slice,
        file,
      ]);
      assert(
        /^Timestamp=(?!none)\S/m.test(info.stderr),
        `missing timestamp for ${slice} in ${file}`,
      );
    }
  }
  return release;
}

// Only the archived P6 negative control should pass this assertion.
export async function expectUnnotarized(path: string, version: string, machineVersion: string) {
  const tool = "/usr/sbin/spctl";
  const args = ["--assess", "--type", "execute", "--ignore-cache"];
  async function rejection(check: Promise<unknown>, flags: string[]) {
    try {
      await check;
    } catch (error) {
      const { cmd, code, stderr } = error as { cmd?: string; code?: number; stderr?: string };
      if (
        cmd !== [tool, ...args, ...flags, path].join(" ") ||
        code !== 3 ||
        stderr?.split("\n")[0] !== `${path}: rejected`
      )
        throw error;
      return stderr;
    }
    assert.fail("expected Gatekeeper rejection");
  }
  await rejection(audit("notarized", path, version, machineVersion), []);
  const verbose = ["-vvv"];
  const evidence = await rejection(systemTool(tool, [...args, ...verbose, path]), verbose);
  assert.match(evidence, /^source=Unnotarized Developer ID$/m);
  return evidence;
}

if (import.meta.main) {
  const [mode, path, version, machineVersion, expectedPayload] = process.argv.slice(2);
  assert(mode && path && version && machineVersion);
  console.log(await audit(mode, path, version, machineVersion, expectedPayload));
}
