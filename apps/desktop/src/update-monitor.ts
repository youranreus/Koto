// Bundled separately and streamed from the verified candidate to its Node runtime.
// Only a live parent can arm this process. Never accept a plan from disk.
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PrivateJsonFile } from "@koto/client-core";
import { exchangeBundles, inspectLocalBundle, systemTool, updateReceipt } from "./update-macos.ts";
import { matchRestart } from "./update-restart.ts";
import type { RestartPlan } from "./update-supervisor.ts";

const installed = "/Applications/KotoMac.app";
const executable = join(installed, "Contents/MacOS/KotoMac");
export async function monitorRestart(
  plan: RestartPlan & { parent: number },
  parentPid = () => process.ppid,
) {
  const { system, backup, proof, argument, version } = plan;
  const receipt = updateReceipt(system);
  function authorized() {
    const marker = receipt.load();
    return (
      marker?.backup === backup &&
      marker.proof === proof &&
      matchRestart([argument], version, marker)
    );
  }
  if (!authorized() || plan.parent !== parentPid()) return;
  const directory = join("/Applications", backup);
  const old = join(directory, "KotoMac.app");
  const identity = (path: string) => {
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isDirectory() || realpathSync(path) !== path) throw Error();
    return stat.dev + ":" + stat.ino;
  };
  const initial = [directory, old, installed].map(identity);
  const intact = () =>
    [directory, old, installed].every((path, i) => identity(path) === initial[i]);
  const gate = join(system, proof + ".started");
  const complete = join(system, proof + ".complete");
  process.send?.("armed");
  const protocol = await systemTool("/usr/bin/plutil", [
    "-extract",
    "KotoUpdateProtocol",
    "raw",
    "-o",
    "-",
    join(installed, "Contents/Info.plist"),
  ]).catch(() => null);
  while (parentPid() === plan.parent) await delay(30);
  if (!authorized() || !intact()) return;
  const launched = Date.now();
  const child = spawn(executable, [argument], { stdio: "ignore", cwd: "/" });
  let exited = false;
  child.once("error", () => {
    exited = true;
  });
  child.once("exit", () => {
    exited = true;
  });
  child.unref();
  for (let i = 0; i < 1200; i++) {
    if (existsSync(complete)) {
      if (intact() && receipt.load() === null) {
        try {
          const ready = Number(readFileSync(complete, "utf8")) || lstatSync(complete).mtimeMs;
          const totalMs = ready - plan.started - plan.waitingMs;
          new PrivateJsonFile(system, "update-timing.json", (value) => value).save({
            version,
            ...plan.preparation,
            waitingMs: plan.waitingMs,
            installMs: launched - plan.started - plan.waitingMs,
            startupMs: ready - launched,
            totalMs,
            serviceMs: lstatSync(complete).mtimeMs - ready,
          });
        } catch {
          /* Timing is optional. */
        }
        await rm(old, { recursive: true, force: true });
        await rm(gate, { force: true });
        await rm(complete, { force: true });
        await rmdir(directory);
      }
      return;
    }
    if (exited) break;
    await delay(100);
  }
  // Slow start, incompatible data, unknown ownership or a changed service
  // require manual recovery. Never terminate an app on a performance timeout.
  if (
    !exited ||
    !plan.originalSeal ||
    !plan.unchanged ||
    protocol?.stdout.trim() !== "1" ||
    existsSync(gate) ||
    !authorized() ||
    !intact()
  )
    return;
  const [original, next] = await Promise.all([
    inspectLocalBundle(old),
    inspectLocalBundle(installed),
  ]);
  if (
    original.seal !== plan.originalSeal ||
    next.seal !== plan.installedSeal ||
    original.payload !== next.payload ||
    !authorized() ||
    !intact()
  )
    return;
  writeFileSync(gate, "rollback", { flag: "wx", mode: 0o600 });
  receipt.save({ backup, version, phase: "rollingBack" });
  exchangeBundles(join(old, "Contents/Resources/koto-machine/bin/node"), installed, old);
  if (
    identity(installed) !== initial[1] ||
    (await inspectLocalBundle(installed)).seal !== original.seal
  )
    return;
  receipt.save({ backup, version, phase: "rolledBack" });
  spawn(executable, [], { stdio: "ignore", cwd: "/", detached: true }).unref();
}
