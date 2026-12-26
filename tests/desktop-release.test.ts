import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(failure = "") {
  const root = mkdtempSync(join(tmpdir(), "koto-release-"));
  roots.push(root);
  function put(path: string, data = "") {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data, { mode: 0o755 });
  }
  const contents = "apps/desktop/dist/KotoMac.app/Contents";
  put(`${contents}/Resources/app.asar`);
  put(`${contents}/Frameworks/A.framework/A`);
  put(`${contents}/Frameworks/A.app/A`);
  put("apps/desktop/native/build.sh", 'touch "$1"');
  put("deploy/apple/dev.koto.machine.plist.template");
  for (const file of ["bin/node", "koto-machine-launcher", "app/apps/machine/src/cli.ts"])
    put(`payload/${file}`, "#!/bin/bash\nexit 0");
  put("deploy/scripts/build-machine-payload.sh", 'cp -R "$PWD/payload" "$2"');
  copyFileSync("deploy/scripts/sign-desktop.sh", join(root, "deploy/scripts/sign-desktop.sh"));
  for (const [cmd, body] of Object.entries({
    plutil:
      'case "$2" in CFBundleIdentifier) echo dev.koto.mac;; CFBundleURL*) echo koto;; requirement) echo required;; CFBundleShortVersionString) echo 1.2.3;; esac',
    codesign: 'echo "Identifier=test"',
    xcrun: "echo minos 13.5",
    shasum: ":",
    ditto: 'cp -R "$1" "$2"',
    node: 'if [[ "$2" == "$FAIL" ]]; then exit 18; fi',
  }))
    put(`tools/${cmd}`, `#!/bin/bash\necho "${cmd} $*" >> "$LOG"\n${body}`);
  const previous = "Old.app/Contents/Resources/koto-machine";
  for (const file of ["bin/node", "koto-machine-launcher", "app/apps/machine/src/cli.ts"])
    put(join(previous, file), '#!/bin/bash\necho loaded >> "$LOG"');
  function run(...args: string[]) {
    const result = spawnSync("/bin/bash", ["deploy/scripts/sign-desktop.sh", ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: `${root}/tools:/usr/bin:/bin`,
        TMPDIR: root,
        FAIL: failure,
        DEVELOPER_ID_APPLICATION: "Developer ID Application: Test (UT6A2M8G3J)",
        LOG: join(root, "log"),
      },
    });
    expect(result.status, result.stderr).toBe(failure ? 18 : 0);
    return readFileSync(join(root, "log"), "utf8").split("\n").filter(Boolean);
  }
  return { root, run };
}
test("only explicit release signing requests a timestamp on every signature", () => {
  const signature = (line: string) => line.startsWith("codesign --force");
  const offline = fixture().run("payload").filter(signature);
  expect(offline.length).toBeGreaterThan(4);
  expect(offline.every((line) => line.includes("--timestamp=none "))).toBe(true);
  const release = fixture().run("--release", "1.2.3", "1.0.0").filter(signature);
  expect(release.length).toBe(offline.length);
  expect(release.every((line) => line.includes("--timestamp "))).toBe(true);
}, 15_000);

test.each(["source", "signed"])(
  "stop at a failed %s audit before loading the runtime",
  (failure) => {
    const { root, run } = fixture(failure);
    const previous = join(root, "Old.app");
    const log = run("--release", "1.2.3", "1.0.0", previous, "a".repeat(64));
    expect(log).not.toContain("loaded");
    const signatures = log.filter((line) => line.startsWith("codesign --force"));
    expect(signatures.length > 0).toBe(failure === "signed");
    expect(signatures.every((line) => line.includes("/dist/KotoMac.app"))).toBe(true);
  },
);

test("payload keeps optional dependencies, verifies and re-signs Cursor helpers, and preserves Claude", () => {
  const buildScript = readFileSync("deploy/scripts/build-machine-payload.sh", "utf8");
  expect(buildScript).toContain(
    "pnpm install --frozen-lockfile --prod --ignore-scripts --filter @koto/machine...",
  );
  expect(buildScript).not.toContain("--no-optional");

  const { root, run } = fixture();
  const putBin = (rel: string) => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "macho-stub", { mode: 0o755 });
  };
  // Only Claude is exempt from the updater’s team requirement.
  putBin("payload/app/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude");
  putBin("payload/app/node_modules/@cursor/sdk-darwin-arm64/bin/rg");
  putBin("payload/app/node_modules/@cursor/sdk-darwin-arm64/bin/cursorsandbox");
  // 2. Ad-hoc signed Mach-O executable
  putBin("payload/app/node_modules/@cursor/sdk-darwin-arm64/bin/adhoc-helper");
  // 3. Unsigned Mach-O executable
  putBin("payload/app/node_modules/@cursor/sdk-darwin-arm64/bin/unsigned-helper");
  // 4. Native .node addon
  putBin("payload/app/node_modules/@cursor/sdk-darwin-arm64/vendor/tree-sitter/binding.node");

  // Override `file` and `codesign` stubs to simulate Mach-O binaries with different signature states
  writeFileSync(
    join(root, "tools/file"),
    `#!/bin/bash
case "$2" in
  *cursorsandbox|*/rg|*/claude|*adhoc-helper|*unsigned-helper|*binding.node) echo "Mach-O 64-bit executable arm64" ;;
  *) echo "POSIX shell script text executable" ;;
esac
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "tools/codesign"),
    `#!/bin/bash
echo "codesign $*" >> "$LOG"
case "$*" in
  *--verify*unsigned-helper*) exit 1 ;;
  *-dv*adhoc-helper*) echo "Signature=adhoc"; exit 0 ;;
  *) echo "Identifier=test"; exit 0 ;;
esac
`,
    { mode: 0o755 },
  );

  const log = run("payload");
  const signedLines = log.filter((line) => line.startsWith("codesign --force"));

  expect(signedLines.some((line) => line.endsWith("/claude"))).toBe(false);
  for (const helper of ["cursorsandbox", "rg"]) {
    const verify = log.findIndex(
      (line) =>
        line.startsWith("codesign --verify --strict") &&
        line.includes(`identifier "${helper}"`) &&
        line.includes("DCNK4UB866") &&
        line.endsWith(`/bin/${helper}`),
    );
    expect(verify).toBeGreaterThanOrEqual(0);
    expect(
      log.findIndex(
        (line) => line.startsWith("codesign --force") && line.endsWith(`/bin/${helper}`),
      ),
    ).toBeGreaterThan(verify);
  }
  expect(signedLines.some((l) => l.endsWith("/bin/adhoc-helper"))).toBe(true);
  expect(signedLines.some((l) => l.endsWith("/bin/unsigned-helper"))).toBe(true);
  expect(signedLines.some((l) => l.endsWith("/vendor/tree-sitter/binding.node"))).toBe(true);
});
