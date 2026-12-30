import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { PrivateJsonFile } from "@koto/client-core";
import signature from "../native/signature.json" with { type: "json" };
import type { Release } from "./update.ts";
import { bundleFiles, bundleFs } from "./update-fs.ts";

const { lstatSync, realpathSync } = bundleFs;
const { open, readdir, readFile, readlink, realpath } = bundleFiles;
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
  return codeDirectory(path);
}
async function codeDirectory(path: string, arch: string[] = []) {
  const { stderr } = await systemTool("/usr/bin/codesign", [
    "--display",
    "--verbose=4",
    ...arch,
    path,
  ]);
  const seal = /^CDHash=([a-f\d]{40,64})$/m.exec(stderr)?.[1];
  if (!seal || !/^CodeDirectory .*flags=.*\bruntime\b/m.test(stderr)) throw Error();
  return seal;
}
// Verify code by file format, including non-executable files and extensionless helpers.
// Only the official SDK's native CLI retains its vendor identity.
const claude =
  /^Resources\/koto-machine\/app\/node_modules\/\.pnpm\/@anthropic-ai\+claude-agent-sdk-darwin-(arm64|x64)@\d+\.\d+\.\d+\/node_modules\/@anthropic-ai\/claude-agent-sdk-darwin-\1\/claude$/;
const anthropic =
  'anchor apple generic and identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
const thin = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe]);
const fat = new Set([0xcafebabe, 0xcafebabf, 0xbebafeca, 0xbfbafeca]);
async function magic(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4), 0, 4, 0);
    return bytesRead === 4 ? buffer.readUInt32BE() : 0;
  } finally {
    await file.close();
  }
}
// Recursive readdir can descend through pnpm and framework aliases. Validate
// links in place and visit the physical directory tree exactly once.
async function tree(root: string) {
  const directories = [root];
  const paths: string[] = [];
  for (const directory of directories) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory()) directories.push(path);
      else if (item.isSymbolicLink()) {
        if (relative(root, await realpath(path)).startsWith("..")) throw Error();
      } else if (!item.isFile()) throw Error();
      paths.push(path);
    }
  }
  return paths;
}
async function nestedSeals(contents: string, report?: (name: string, seal: string) => void) {
  const seals = new Map<string, string>();
  const files = await tree(contents);
  // Bound concurrent open files even for large pnpm trees.
  for (let i = 0; i < files.length; i += 32) {
    await Promise.all(
      files.slice(i, i + 32).map(async (path) => {
        if (!lstatSync(path).isFile()) return;
        const name = relative(contents, path);
        const header = await magic(path);
        const vendor = claude.test(name);
        if (!thin.has(header) && !fat.has(header)) {
          if (vendor || /\.(node|dylib|so)$/.test(name)) throw Error();
          return;
        }
        const requirement = vendor ? anthropic : team;
        let seal: string;
        if (fat.has(header)) {
          const { stdout } = await systemTool("/usr/bin/lipo", ["-archs", path]);
          const arches = stdout.trim().split(/\s+/);
          if (!arches.every((arch) => /^\w+$/.test(arch))) throw Error();
          await verify(path, requirement);
          const slices = [];
          for (const arch of arches) slices.push(await codeDirectory(path, ["--arch", arch]));
          seal = slices.join(",");
        } else seal = await runtime(path, requirement);
        seals.set(path, seal);
        report?.(name, seal);
      }),
    );
  }
  for (const name of [
    "MacOS/KotoMac",
    "Resources/koto-native.node",
    "Resources/koto-machine/bin/node",
    "Resources/koto-machine/koto-machine-launcher",
  ]) {
    if (!seals.has(join(contents, name))) throw Error();
  }
  return seals;
}

async function payloadDigest(contents: string, seals: Map<string, string>) {
  const root = join(contents, "Resources/koto-machine");
  const hash = createHash("sha256");
  hash.update(await readFile(join(contents, "Library/LaunchAgents/dev.koto.machine.plist")));
  for (const name of (await tree(root)).map((item) => relative(root, item)).sort()) {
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
export function bundleInspector(report?: (name: string, seal: string) => void) {
  const notarized = new Set<string>();
  return async (path: string) => {
    const release = await inspectLocalBundle(path, report);
    if (!notarized.has(release.seal)) {
      await systemTool("/usr/bin/codesign", ["--verify", "--check-notarization", path]);
      await systemTool("/usr/sbin/spctl", [
        "--assess",
        "--type",
        "execute",
        "--ignore-cache",
        path,
      ]);
      if ((await runtime(path, signature.requirement)) !== release.seal) throw Error();
      notarized.add(release.seal);
    }
    return release;
  };
}
export function inspectBundle(path: string) {
  return bundleInspector()(path);
}
export async function identifyUpdateTarget(path: string, version: string) {
  const contents = join(path, "Contents");
  const executable = join(contents, "MacOS/KotoMac");
  const plist = join(contents, "Info.plist");
  const ids = [path, executable, plist].map((file) => {
    const stat = lstatSync(file, { bigint: true });
    if (realpathSync(file) !== file || !(file === path ? stat.isDirectory() : stat.isFile()))
      throw Error();
    return [stat.dev, stat.ino, ...(file === path ? [] : [stat.ctimeNs])].join(":");
  });
  const { stdout } = await systemTool("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]);
  const info = JSON.parse(stdout);
  if (
    info.CFBundleIdentifier !== "dev.koto.mac" ||
    info.CFBundleExecutable !== "KotoMac" ||
    info.CFBundleShortVersionString !== version
  )
    throw Error();
  return { version, id: ids.join("/") };
}

// Local evidence only. Installation always requires bundleInspector and Gatekeeper.
export async function inspectLocalBundle(
  path: string,
  report?: (name: string, seal: string) => void,
): Promise<Release> {
  if (resolve(path) !== path || (await realpath(path)) !== path || !lstatSync(path).isDirectory())
    throw Error();
  const contents = join(path, "Contents");
  const seal = await runtime(path, signature.requirement);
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
  const seals = await nestedSeals(contents, report);
  const payload = await payloadDigest(contents, seals);
  if ((await runtime(path, signature.requirement)) !== seal) throw Error();
  return { version, payload, seal };
}

const phases = [
  "approved",
  "stopRequested",
  "stopCommitted",
  "exited",
  "unregistering",
  "unregistered",
  "exchanging",
  "exchanged",
  "rollingBack",
  "retained",
  "rolledBack",
  "restarting",
] as const;
export type UpdatePhase = (typeof phases)[number];
type Marker = { backup: string; version: string; phase?: UpdatePhase; proof?: string };
// Never load, move or execute a path from a receipt. A proof needs a matching relaunch.
export function updateReceipt(directory: string) {
  return new PrivateJsonFile<Marker | null>(directory, "update.json", (value) => {
    if (value === null) return null;
    const { backup, version, phase, proof } = value as Marker;
    if (phase !== undefined && !phases.includes(phase)) throw Error();
    if (
      typeof backup !== "string" ||
      !/^\.koto-update-[a-zA-Z0-9]{6}$/.test(backup) ||
      typeof version !== "string" ||
      !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)
    )
      throw Error();
    if (proof !== undefined) {
      if (phase !== "restarting" || typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof))
        throw Error();
      return { backup, version, phase, proof };
    }
    return phase ? { backup, version, phase } : { backup, version };
  });
}
