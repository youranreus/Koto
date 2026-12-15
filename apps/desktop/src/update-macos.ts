import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { readdir, readFile, readlink, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { PrivateJsonFile } from "@koto/client-core";
import signature from "../native/signature.json" with { type: "json" };
import type { Release } from "./update.ts";

const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" };
const run = promisify(execFile);
export function systemTool(tool: string, args: string[]) {
  return run(tool, args, { env, cwd: "/", timeout: 120000, killSignal: "SIGKILL" });
}

// Node's ordinary rename cannot replace a non-empty directory atomically.
// Use the verified, embedded Node 26 runtime with no inherited preload options.
// A process interruption cannot leave a missing installed app between two moves.
export function exchangeBundles(node: string, installed: string, staged: string) {
  const before = lstatSync(installed);
  const after = lstatSync(staged);
  if (
    before.dev !== after.dev ||
    !before.isDirectory() ||
    !after.isDirectory() ||
    realpathSync(installed) !== installed ||
    realpathSync(staged) !== staged
  )
    throw Error();
  spawnSync(
    node,
    [
      "--no-warnings",
      "-e",
      `
 const {functions}=require("node:ffi").dlopen("/usr/lib/libSystem.B.dylib",{
  renamex_np:{arguments:["string","string","uint32"],return:"int32"}
 });
 if(functions.renamex_np(process.argv[1],process.argv[2],2)!==0) process.exitCode=1;
 `,
      "--",
      installed,
      staged,
    ],
    { env, cwd: "/", timeout: 15000, killSignal: "SIGKILL" },
  );
  // A child may exit abnormally after the kernel completed the exchange.
  if (lstatSync(installed).ino !== after.ino || lstatSync(staged).ino !== before.ino) throw Error();
}
const team = signature.requirement.replace('identifier "dev.koto.mac" and ', "");
async function verify(path: string, requirement: string) {
  await systemTool("/usr/bin/codesign", [
    "--verify",
    "--strict",
    "--deep",
    `-R=${requirement}`,
    path,
  ]);
}
export async function verifyImage(path: string) {
  await verify(path, team);
  await systemTool("/usr/bin/codesign", ["--verify", "--check-notarization", path]);
  await systemTool("/usr/sbin/spctl", [
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    "--ignore-cache",
    path,
  ]);
}
async function runtime(path: string, requirement: string) {
  await verify(path, requirement);
  const { stderr } = await systemTool("/usr/bin/codesign", ["--display", "--verbose=4", path]);
  const seal = /^CDHash=([a-f\d]{40,64})$/m.exec(stderr)?.[1];
  if (!seal || !/^CodeDirectory .*flags=.*\bruntime\b/m.test(stderr)) throw Error();
  return seal;
}
async function payloadDigest(contents: string, seals: Map<string, string>) {
  const root = join(contents, "Resources/koto-machine");
  const hash = createHash("sha256");
  hash.update(await readFile(join(contents, "Library/LaunchAgents/dev.koto.machine.plist")));
  for (const name of (await readdir(root, { recursive: true, withFileTypes: true }))
    .map((item) => relative(root, join(item.parentPath, item.name)))
    .sort()) {
    const path = join(root, name);
    const entry = lstatSync(path);
    const seal = seals.get(path);
    // Signing timestamps change the CMS envelope, even for identical service code.
    hash.update(JSON.stringify([name, entry.mode, seal ?? entry.size]));
    if (seal) continue;
    if (entry.isSymbolicLink()) {
      const target = await readlink(path);
      if (target.startsWith("/") || relative(root, await realpath(path)).startsWith(".."))
        throw Error();
      hash.update(target);
    } else if (entry.isFile()) hash.update(await readFile(path));
    else if (!entry.isDirectory()) throw Error();
  }
  return hash.digest("hex");
}
// Scope trust to this transaction. Always verify the code locally, even if the
// network drops after stopping the service or swapping the two bundles.
export function bundleInspector() {
  const notarized = new Set<string>();
  return (path: string) => inspect(path, notarized);
}
export function inspectBundle(path: string) {
  return bundleInspector()(path);
}
async function inspect(path: string, notarized: Set<string>): Promise<Release> {
  if (resolve(path) !== path || (await realpath(path)) !== path || !lstatSync(path).isDirectory())
    throw Error();
  const contents = join(path, "Contents");
  const seal = await runtime(path, signature.requirement);
  if (!notarized.has(seal)) {
    await systemTool("/usr/bin/codesign", ["--verify", "--check-notarization", path]);
    await systemTool("/usr/sbin/spctl", ["--assess", "--type", "execute", "--ignore-cache", path]);
  }
  const plist = join(contents, "Info.plist");
  const value = async (key: string) =>
    (await systemTool("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist])).stdout.trim();
  if (
    (await value("CFBundleExecutable")) !== "KotoMac" ||
    (await value("CFBundleIdentifier")) !== "dev.koto.mac"
  )
    throw Error();
  await systemTool("/usr/bin/plutil", [
    "-extract",
    "ElectronAsarIntegrity",
    "xml1",
    "-o",
    "-",
    plist,
  ]);
  const version = await value("CFBundleShortVersionString");
  const frameworks = join(contents, "Frameworks");
  const resources = join(contents, "Resources");
  const machine = join(resources, "koto-machine");
  for (const binary of [
    join(contents, "MacOS/KotoMac"),
    join(resources, "koto-native.node"),
    join(machine, "bin/node"),
    join(machine, "koto-machine-launcher"),
    join(machine, "app/apps/machine/src/cli.ts"),
    join(contents, "Library/LaunchAgents/dev.koto.machine.plist"),
  ]) {
    if (!lstatSync(binary).isFile() || (await realpath(binary)) !== binary) throw Error();
  }
  if ((await realpath(frameworks)) !== frameworks || (await realpath(machine)) !== machine)
    throw Error();
  const nested = await readdir(frameworks);
  if (
    !nested.includes("Electron Framework.framework") ||
    !nested.some((name) => name.endsWith(".app"))
  )
    throw Error();
  for (const item of nested) {
    if (item.endsWith(".framework") || item.endsWith(".app"))
      await runtime(join(frameworks, item), team);
  }
  const seals = new Map<string, string>();
  for (const binary of [
    join(resources, "koto-native.node"),
    join(machine, "bin/node"),
    join(machine, "koto-machine-launcher"),
  ]) {
    seals.set(binary, await runtime(binary, team));
  }
  for (const item of await readdir(machine, { recursive: true, withFileTypes: true })) {
    if (item.isFile() && /\.(node|dylib|so)$/.test(item.name)) {
      const file = join(item.parentPath, item.name);
      seals.set(file, await runtime(file, team));
    }
  }
  const payload = await payloadDigest(contents, seals);
  if ((await runtime(path, signature.requirement)) !== seal) throw Error();
  notarized.add(seal);
  return { version, payload, seal };
}

const phases = [
  "approved",
  "stopRequested",
  "exited",
  "unregistering",
  "unregistered",
  "exchanging",
  "exchanged",
  "rollingBack",
  "rolledBack",
  "restarting",
] as const;
export type UpdatePhase = (typeof phases)[number];
type Marker = { backup: string; version: string; phase?: UpdatePhase };
// This is a display-only recovery hint. Never load, move or execute a path from it.
export function updateReceipt(directory: string) {
  return new PrivateJsonFile<Marker | null>(directory, "update.json", (value) => {
    if (value === null) return null;
    const { backup, version, phase } = value as Marker;
    if (phase !== undefined && !phases.includes(phase)) throw Error();
    if (
      typeof backup !== "string" ||
      !/^\.koto-update-[a-zA-Z0-9]{6}$/.test(backup) ||
      typeof version !== "string" ||
      !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)
    )
      throw Error();
    return phase ? { backup, version, phase } : { backup, version };
  });
}
