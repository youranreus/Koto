// Offline transaction exercise only. Never install, launch, or register either fixture.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openAsBlob,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import signature from "../apps/desktop/native/signature.json" with { type: "json" };
import { installUpdate, type Slot } from "../apps/desktop/src/update.ts";
import {
  exchangeBundles,
  inspectBundle,
  systemTool,
  verifyImage,
} from "../apps/desktop/src/update-macos.ts";
import { downloadRelease } from "../apps/desktop/src/update-source.ts";

const base = realpathSync(".git/p6");
assert.ok(base.startsWith("/private/tmp/"));
const name = `KotoMac-${process.arch}.dmg`;
const image = join(base, name);
const originalBundle = join(base, "1/KotoMac.app");
const nextBundle = join(base, "2/KotoMac.app");
if (process.argv[2] === "--production") {
  const checks = await Promise.allSettled([
    inspectBundle(originalBundle),
    inspectBundle(nextBundle),
    verifyImage(image),
  ]);
  for (const result of checks) {
    if (result.status === "rejected") {
      console.error(result.reason);
      process.exitCode = 1;
    } else console.log("Production inspection passed", result.value);
  }
  process.exit(process.exitCode ?? 0);
}
assert.equal(process.argv[2], "--offline");
const team = signature.requirement.replace('identifier "dev.koto.mac" and ', "");
async function verify(path: string, requirement: string) {
  await systemTool("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    `-R=${requirement}`,
    path,
  ]);
  const { stderr } = await systemTool("/usr/bin/codesign", ["-dvvv", path]);
  assert.match(stderr, /^CodeDirectory .*\(runtime\)/m);
  const hash = /^CDHash=(\w+)$/m.exec(stderr)?.[1];
  assert.ok(hash);
  return hash;
}

function* files(root: string): Generator<string> {
  for (const item of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, item.name);
    yield path;
    if (item.isDirectory()) yield* files(path);
  }
}

async function audit(bundle: string) {
  const seal = await verify(bundle, signature.requirement);
  const contents = join(bundle, "Contents");
  const version = (
    await systemTool("/usr/bin/plutil", [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      join(contents, "Info.plist"),
    ])
  ).stdout.trim();
  const machine = join(contents, "Resources/koto-machine");
  const digest = createHash("sha256").update(
    readFileSync(join(contents, "Library/LaunchAgents/dev.koto.machine.plist")),
  );
  for (const path of [...files(contents)].sort()) {
    const name = relative(contents, path);
    const stat = lstatSync(path);
    let cdhash: string | undefined;
    if (
      stat.isFile() &&
      (stat.mode & 0o111 || /\.(node|so|dylib)$/.test(name)) &&
      (await systemTool("/usr/bin/file", ["-b", path])).stdout.includes("Mach-O")
    ) {
      const vendor = name.startsWith("Resources/koto-machine/app/") && name.endsWith("/claude");
      cdhash = await verify(path, vendor ? team.replace("UT6A2M8G3J", "Q6L2SF6YDW") : team);
      console.log(version, cdhash, name);
    }
    if (name.startsWith("Resources/koto-machine/")) {
      digest.update(JSON.stringify([name, stat.mode, cdhash ?? stat.size]));
      if (stat.isSymbolicLink()) {
        assert.ok(!relative(machine, realpathSync(path)).startsWith(".."));
        digest.update(readlinkSync(path));
      } else if (stat.isFile() && !cdhash) digest.update(readFileSync(path));
    }
  }
  const release = { version, seal, payload: digest.digest("hex") };
  console.log(release);
  return release;
}
const previous = await audit(originalBundle);
const candidate = await audit(nextBundle);
assert.equal(previous.version, "0.0.1");
assert.equal(candidate.version, "0.0.2");
assert.notEqual(previous.seal, candidate.seal);
assert.equal(previous.payload, candidate.payload);

const root = mkdtempSync(join(base, "exercise-"));
async function exerciseDownload() {
  const bytes = await openAsBlob(image);
  let confirmed = false;
  let requests = 0;
  let interrupt = true;
  async function source(url: string) {
    requests++;
    if (url === "https://api.github.com/repos/youranreus/Koto/releases/latest")
      return Response.json({ tag_name: "v0.0.2" });
    assert.equal(url, `https://github.com/youranreus/Koto/releases/download/v0.0.2/${name}`);
    assert.ok(confirmed);
    return new Response(interrupt ? bytes.slice(0, 1024) : bytes, {
      headers: { "content-length": String(bytes.size) },
    });
  }
  const check = () =>
    downloadRelease(
      root,
      previous.version,
      (version) => {
        assert.equal(version, candidate.version);
        return confirmed;
      },
      source,
    );
  assert.equal(await check(), undefined);
  assert.equal(requests, 1);
  confirmed = true;
  await assert.rejects(check);
  assert.deepEqual(readdirSync(root), []);
  interrupt = false;
  const release = await check();
  assert.ok(release);
  assert.equal(release.version, candidate.version);
  const sha = async (path: string) =>
    (await systemTool("/usr/bin/shasum", ["-a", "256", path])).stdout.split(" ")[0];
  const hash = await sha(release.path);
  assert.equal(hash, await sha(image));
  await systemTool("/usr/bin/hdiutil", ["verify", release.path]);
  await systemTool("/usr/bin/codesign", ["--verify", "--strict", `-R=${team}`, release.path]);
  console.log("Declined, truncated, then downloaded signed image", hash);
}
try {
  await exerciseDownload();
  await exerciseTransactions();
} finally {
  rmSync(root, { recursive: true, force: true });
}

async function exerciseTransactions() {
  const paths = { installed: join(root, "KotoMac.app"), staged: join(root, "stage/KotoMac.app") };
  mkdirSync(join(root, "stage"));
  const data = join(root, "session.json");
  const original = '{"session":"local-fixture","draft":"keep","pending":[7]}';
  writeFileSync(data, original);
  const copy = (slot: Slot) =>
    systemTool("/usr/bin/ditto", [slot === "installed" ? originalBundle : nextBundle, paths[slot]]);
  const read = async (slot: Slot) => {
    const seal = await verify(paths[slot], signature.requirement);
    const known = [previous, candidate].find((release) => release.seal === seal);
    assert.ok(known);
    return known;
  };
  await copy("staged");
  for (const [scenario, expected] of [
    ["no previous", ""],
    ["tampered", ""],
    ["decline", "confirm"],
    ["timeout", "confirm drain"],
    ["interrupted", "confirm keep swap probe swap resume"],
    ["compatible", "confirm keep swap probe restart"],
  ] as const) {
    if (scenario === "tampered") {
      await copy("installed");
      appendFileSync(join(paths.staged, "Contents/Resources/app.asar"), "corrupt");
      await assert.rejects(read("staged"), /codesign/);
    }
    if (scenario === "decline") {
      rmSync(paths.staged, { recursive: true });
      await copy("staged");
    }
    const events: string[] = [];
    const result = await installUpdate({
      current: () => true,
      async inspect(slot) {
        const release = await read(slot);
        // The timeout case injects an incompatible service at the preflight boundary.
        return scenario === "timeout" && slot === "staged"
          ? { ...release, payload: "changed" }
          : release;
      },
      confirm(version) {
        assert.equal(version, candidate.version);
        events.push("confirm");
        return scenario !== "decline";
      },
      async prepare(changed) {
        events.push(changed ? "drain" : "keep");
        return changed ? { ok: false, message: "timeout" } : { ok: true, message: "" };
      },
      swap() {
        events.push("swap");
        exchangeBundles(process.execPath, paths.installed, paths.staged);
      },
      async launch() {
        events.push("probe");
        if (scenario === "interrupted") throw Error("injected launch failure");
      },
      resume() {
        events.push("resume");
        return true;
      },
      scheduleRestart() {
        events.push("restart");
      },
    });
    assert.equal(events.join(" "), expected);
    assert.equal(result.ok, scenario === "compatible");
    if (scenario === "no previous") assert.match(result.message, /重新安装/);
    else assert.equal(await read("installed"), result.ok ? candidate : previous);
    if (events.includes("swap"))
      assert.equal(await read("staged"), result.ok ? previous : candidate);
    assert.equal(readFileSync(data, "utf8"), original);
    console.log(scenario, events.join(" "), result.message);
  }
}
