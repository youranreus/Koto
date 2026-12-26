// Transaction exercise on private copies only. Never install, launch, or register either fixture.
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  openAsBlob,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import signature from "../apps/desktop/native/signature.json" with { type: "json" };
import { installUpdate, recoverUpdate, type Slot } from "../apps/desktop/src/update.ts";
import { assetUrl, sources } from "../apps/desktop/src/update-feed.ts";
import {
  bundleInspector,
  exchangeBundles,
  inspectLocalBundle,
  systemTool,
  verifyImage,
} from "../apps/desktop/src/update-macos.ts";
import { readFeed, receiveImage, verifyDigest } from "../apps/desktop/src/update-source.ts";
import { seedUpdateData } from "./desktop-update-data.ts";

const base = realpathSync(".git/p6");
assert.ok(base.startsWith("/private/tmp/"));
const name = `KotoMac-${process.arch}.dmg`;
const image = join(base, name);
const originalBundle = join(base, "1/KotoMac.app");
const nextBundle = join(base, "2/KotoMac.app");
const production = process.argv[2] === "--production";
assert.ok(production || process.argv[2] === "--offline");
const team = signature.requirement.replace('identifier "dev.koto.mac" and ', "");
function audit(bundle: string) {
  const report = (file: string, seal: string) => console.log(bundle, seal, file);
  return production ? bundleInspector(report)(bundle) : inspectLocalBundle(bundle, report);
}
const checks = await Promise.allSettled([
  audit(originalBundle),
  audit(nextBundle),
  production ? verifyImage(image) : Promise.resolve(),
] as const);
for (const check of checks) {
  if (check.status === "rejected") console.error(check.reason);
  else if (check.value) console.log(check.value);
}
const [before, after, dmg] = checks;
if (before.status !== "fulfilled" || after.status !== "fulfilled" || dmg.status !== "fulfilled")
  throw Error("Bundle or disk image inspection failed");
const previous = before.value;
const candidate = after.value;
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
  async function source(url: Parameters<typeof fetch>[0]) {
    requests++;
    if (url === sources[0])
      return Response.json({
        version: candidate.version,
        arch: "arm64",
        size: bytes.size,
        sha: "sha256:" + (await sha(image)),
        notes: "签名升级",
        date: new Date().toISOString(),
        history: [],
        urls: [assetUrl(candidate.version, "arm64")],
      });
    assert.equal(url, `https://github.com/youranreus/Koto/releases/download/v0.0.2/${name}`);
    assert.ok(confirmed);
    return new Response(interrupt ? bytes.slice(0, 1024) : bytes, {
      headers: { "content-length": String(bytes.size) },
    });
  }
  const sha = async (path: string) =>
    (await systemTool("/usr/bin/shasum", ["-a", "256", path])).stdout.split(" ")[0];
  const feed = await readFeed(source);
  assert.equal(requests, 1);
  assert.equal(feed.version, candidate.version);
  confirmed = true;
  const release = { path: join(root, name) };
  const download = () =>
    receiveImage(feed, release.path, new AbortController().signal, () => {}, source);
  await assert.rejects(download);
  assert.deepEqual(readdirSync(root), [name]);
  await assert.rejects(verifyDigest(feed, release.path));
  interrupt = false;
  await download();
  await verifyDigest(feed, release.path);
  const hash = await sha(release.path);
  assert.equal(hash, await sha(image));
  await systemTool("/usr/bin/hdiutil", ["verify", release.path]);
  await systemTool("/usr/bin/codesign", ["--verify", "--strict", `-R=${team}`, release.path]);
  if (production) await verifyImage(release.path);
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
  const checkData = seedUpdateData(root);
  checkData();
  const copy = (slot: Slot) =>
    systemTool("/usr/bin/ditto", [slot === "installed" ? originalBundle : nextBundle, paths[slot]]);
  const inspect = production ? bundleInspector() : inspectLocalBundle;
  const read = (slot: Slot) => inspect(paths[slot]);
  await copy("staged");
  for (const [scenario, expected] of [
    ["no previous", ""],
    ["tampered", ""],
    ["decline", "confirm"],
    ["timeout", "confirm drain"],
    ["swap failure", "confirm keep swap"],
    ["service recovery", "confirm drain swap probe swap resume"],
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
    let service: "accepting" | "draining" | "stopped" = "accepting";
    const changedPayload = scenario === "timeout" || scenario === "service recovery";
    const result = await installUpdate({
      current: () => true,
      async inspect(slot) {
        const release = await read(slot);
        // Inject an incompatible service by seal so the change follows the candidate across swaps.
        return changedPayload && release.seal === candidate.seal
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
        assert.equal(changed, changedPayload);
        if (changed) {
          service = "draining";
          if (scenario === "timeout") {
            service = "accepting";
            return { ok: false, message: "timeout" };
          }
          service = "stopped";
        }
        return { ok: true, message: "" };
      },
      swap() {
        events.push("swap");
        if (scenario === "swap failure") throw Error("injected exchange failure");
        exchangeBundles(process.execPath, paths.installed, paths.staged);
        checkData();
      },
      async launch() {
        events.push("probe");
        if (scenario === "interrupted" || scenario === "service recovery")
          throw Error("injected launch failure");
      },
      resume() {
        events.push("resume");
        if (changedPayload) assert.equal(service, "stopped");
        service = "accepting";
        return true;
      },
      scheduleRestart() {
        events.push("restart");
      },
    });
    assert.equal(events.join(" "), expected);
    assert.equal(result.ok, scenario === "compatible");
    if (scenario === "no previous") assert.match(result.message, /重新安装/);
    else assert.deepEqual(await read("installed"), result.ok ? candidate : previous);
    if (events.includes("swap"))
      assert.deepEqual(await read("staged"), result.ok ? previous : candidate);
    checkData();
    assert.equal(service, "accepting");
    console.log(
      scenario,
      events.join(" "),
      result.message,
      "service stub:",
      service,
      "Machine session, queued turn, draft and pending action intact",
    );
  }
  // Simulate manual recovery after a restart failed outside the updater.
  const events: string[] = [];
  const restored = await recoverUpdate({
    inspect: read,
    confirm(installed, backup) {
      assert.deepEqual(installed, candidate);
      assert.deepEqual(backup, previous);
      events.push("confirm");
      return true;
    },
    checkIdle(changed) {
      assert.equal(changed, false);
      events.push("idle");
    },
    swap() {
      events.push("swap");
      exchangeBundles(process.execPath, paths.installed, paths.staged);
    },
  });
  assert.equal(restored.ok, true);
  assert.deepEqual(events, ["confirm", "idle", "swap"]);
  assert.deepEqual(await read("installed"), previous);
  assert.deepEqual(await read("staged"), candidate);
  checkData();
  console.log(
    "Manual recovery with idle service stub",
    events.join(" "),
    previous.version,
    "restored, data intact",
  );
}
