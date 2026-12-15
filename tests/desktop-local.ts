// Run after building @koto/desktop. Stock Electron only, never an installed application.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { connectLoopback } from "../packages/client-core/src/index.ts";
import { sessionSnapshotSchema } from "../packages/protocol/src/index.ts";
import type { TransportConnection } from "../packages/transport/src/index.ts";
import {
  copyArchive,
  createDefaultCodexCapabilities,
  desktop,
  MachineDaemon,
  signed,
} from "./desktop-machine.ts";
import { artifact } from "./desktop-metrics.ts";
import { runtimeMode, runtimeScenario } from "./fixtures/runtime-ui.ts";

const fromDesktop = createRequire(join(desktop, "package.json"));
const electron: string = fromDesktop("electron");
const measure = process.argv.includes("--measure");
if (measure) assert.deepEqual(process.argv.slice(2), ["--measure"]);
const scenario = runtimeMode(process.argv.slice(signed ? 3 : 2));
const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-local-ui-")));
const repo = join(home, "project");
const machineRoot = join(home, ".koto");
let cwd: string | undefined;
let attempts = 0;
let startedSession: string | undefined;
const stop = new AbortController();
const outage = process.argv.includes("--outage");
const loseReceipt = process.argv.includes("--lose-receipt");
const crash = process.argv.includes("--crash");

async function gate(name: string) {
  const deadline = Date.now() + 15000;
  while (!existsSync(join(home, name))) {
    if (Date.now() >= deadline) throw new Error(`UI did not observe ${name}`);
    await delay(20, undefined, { signal: stop.signal });
  }
}

const runtime = scenario ? runtimeScenario(scenario, repo, gate) : undefined;
const adapter: HarnessAdapter = {
  harnessId: "codex",
  getDefaultCapabilities: createDefaultCodexCapabilities,
  async probe() {
    return {
      status: "ready",
      models: [{ id: "fixture", name: "Test model", supportedThinkingLevels: [] }],
      capabilities: createDefaultCodexCapabilities(),
    };
  },
  async createSession(input) {
    assert.equal(input.cwd, repo);
    assert.equal(input.model, "fixture");
    if (crash) await gate("pending");
    if (loseReceipt) {
      assert.equal(startedSession, undefined);
      startedSession = input.sessionId;
      writeFileSync(join(home, "accepted"), "", { flag: "wx" });
      await gate("disconnected");
    }
    cwd = input.cwd;
    return {
      harnessId: "codex",
      harnessSessionId: "local-ui",
      capabilities: createDefaultCodexCapabilities(),
    };
  },
  async resumeSession() {
    throw new Error("Unexpected Harness resume");
  },
  async prompt(input, callbacks) {
    attempts++;
    assert.equal(cwd, repo);
    if (!loseReceipt) await gate("sent");
    if (runtime) return runtime.prompt(input, callbacks);
    callbacks.onTextDelta("writing");
    callbacks.onToolCall({ toolCallId: "edit", title: "write file", status: "completed" });
    writeFileSync(join(repo, "result.txt"), input.prompt, { flag: "wx" });
    if (!loseReceipt) await gate("streamed");
    callbacks.onTextDelta(" done");
    if (!loseReceipt) await gate("segmented");
    return { stopReason: "end_turn" };
  },
  async cancel() {
    runtime?.cancel();
    stop.abort();
  },
  async unloadSession() {},
  isSessionLoaded() {
    return cwd !== undefined;
  },
  async dispose() {},
};
// Observe both launches at the inbound stream, before idempotent RPC dispatch.
const writes: string[] = [];
class ObservedMachine extends MachineDaemon {
  override attachConnection(connection: TransportConnection) {
    const mux = super.attachConnection(connection);
    mux.onControlFrame((frame) => {
      if (
        frame.type === "req" &&
        (frame.method === "session.create" || frame.method === "session.prompt")
      ) {
        writes.push(frame.method);
      }
    });
    return mux;
  }
}

const newMachine = () =>
  new ObservedMachine({
    baseDir: machineRoot,
    managedBy: "app",
    port: 0,
    shellCapturer: async () => ({}),
    autoProbeHarnessesOnStart: false,
    autoConnectHub: false,
    streamThrottleMaxBytes: 1,
    harnessAdapters: new Map([["codex", adapter]]),
  });

let machine = newMachine();

type Discovery = Awaited<ReturnType<typeof machine.start>>;
async function finishAfterDisconnect(discovery: Discovery) {
  assert.equal(attempts, 0, "First launch must close with a submission in flight");
  assert.ok(startedSession);
  writeFileSync(join(home, "disconnected"), "", { flag: "wx" });
  // Wait for an authoritative result while no desktop process exists.
  const observer = await connectLoopback(discovery);
  try {
    const until = Date.now() + 6000;
    for (;;) {
      const snapshot = sessionSnapshotSchema.parse(
        await observer.request("session.snapshot", { sessionId: startedSession }),
      );
      if (
        !snapshot.session.activeTurnId &&
        snapshot.recentEvents.some((event) => event.event === "session.assistant_message")
      ) {
        const users = snapshot.recentEvents.filter(
          (event) => event.event === "session.user_message",
        );
        assert.equal(users.length, 1);
        assert.ok(users[0]?.clientActionId);
        assert.equal(users[0].clientActionId, users[0].payload.clientActionId);
        assert.equal(attempts, 1);
        break;
      }
      assert.ok(Date.now() < until, "Missing authoritative reply after disconnect");
      await delay(25);
    }
  } finally {
    observer.close();
  }
}

async function launch(mode: "first" | "reopen", discovery: Discovery) {
  const flags = scenario ? ["--runtime", scenario] : crash ? ["--crash"] : [];
  if (outage) flags.push("--outage");
  if (signed) flags.push("--signed");
  if (loseReceipt) flags.push("--lose-receipt");
  if (measure) flags.push("--measure");
  const launchTimeout = 30000;
  const start = process.hrtime.bigint();
  const child = spawn(electron, [join(desktop, "scripts/local-ui.cjs"), home, mode, ...flags], {
    cwd: home,
    env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    stdio: "inherit",
    timeout: launchTimeout,
    killSignal: "SIGKILL",
  });
  const closed = once(child, "close");
  async function afterMarker(marker: string, action: () => void | Promise<void>) {
    try {
      await Promise.race([
        gate(marker),
        closed.then(([code, signal]) => {
          throw Error(`Electron exited before ${marker} (${signal ?? code})`);
        }),
      ]);
      await action();
    } catch (error) {
      child.kill("SIGKILL");
      await closed;
      throw error;
    }
  }
  if (measure) {
    await afterMarker(mode, () => {
      const loaded = BigInt(readFileSync(join(home, mode), "utf8"));
      assert(loaded > start);
      // Leave time to acknowledge the renderer's six-second wait and reap the child.
      const elapsed = Number((process.hrtime.bigint() - start) / 1000000n);
      const timeout = Math.min(4000, launchTimeout - elapsed - 1000);
      assert(timeout > 0, "No time left to sample Electron");
      const snapshot = JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(import.meta.dirname, "desktop-metrics.ts"),
            "rss",
            String(child.pid),
            String(process.pid),
          ],
          { encoding: "utf8", timeout, killSignal: "SIGKILL" },
        ),
      );
      assert(snapshot.client.members.length > 1);
      console.log(
        JSON.stringify({ mode, finishLoadMs: Number(loaded - start) / 1e6, ...snapshot }),
      );
      writeFileSync(join(home, `${mode}-sampled`), "", { flag: "wx" });
    });
  }
  if (outage && mode === "first") {
    await afterMarker("ready-for-outage", async () => {
      await machine.shutdown({ drainTimeoutMs: 1000 });
      machine = newMachine();
      const resumed = await machine.start();
      assert.equal(resumed.machineId, discovery.machineId);
      assert.equal(resumed.epochId, discovery.epochId);
      await machine.getHarnessCatalogManager().refreshCatalog(["codex"]);
      writeFileSync(join(home, "restarted"), "", { flag: "wx" });
    });
  }
  const [code, signal] = await closed;
  assert.equal(code, 0, `Electron ${mode} failed (${signal ?? code})`);
  assert.ok(existsSync(join(home, mode)), `Missing UI confirmation: ${mode}`);
  if (loseReceipt && mode === "first") {
    return finishAfterDisconnect(discovery);
  }
  assert.equal(attempts, 1);
  if (runtime) return runtime.verify();
  assert.equal(readFileSync(join(repo, "result.txt"), "utf8"), "edit this project");
}

try {
  mkdirSync(repo);
  if (signed) copyArchive(home);
  else if (measure) {
    // Use the exact ASAR writer used by the locked packager without creating a macOS bundle.
    const asar = createRequire(fromDesktop.resolve("@electron/packager"))("@electron/asar");
    const archive = join(home, "app.asar");
    await asar.createPackage(join(desktop, "dist/app"), archive);
    console.log(JSON.stringify({ asar: await artifact(archive) }));
  } else cpSync(join(desktop, "dist/app"), join(home, "app"), { recursive: true });
  const discovery = await machine.start();
  assert.equal(discovery.managedBy, "app");
  const local = await connectLoopback(discovery);
  try {
    await local.request("project.register", { rootPath: repo }, randomUUID());
    if (runtime) {
      runtime.connect(local);
      await machine.getHarnessCatalogManager().refreshCatalog(["codex"]);
      await launch("first", discovery);
    }
  } finally {
    local.close();
  }
  if (!runtime) {
    await machine.getHarnessCatalogManager().refreshCatalog(["codex"]);
    await launch("first", discovery);
    await launch("reopen", discovery);
    console.log("Desktop local first turn passed, one edit across two launches");
  }
  assert.deepEqual(writes, ["session.create"], "Unexpected RPC write before idempotency");
  console.log("Inbound requests before idempotency: session.create=1 session.prompt=0");
} finally {
  stop.abort();
  try {
    await machine.shutdown({ drainTimeoutMs: 1000 });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (signed) console.log("Signed Node and Machine with packaged ASAR passed");
