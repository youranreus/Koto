// Run after building @koto/desktop. Stock Electron only, never an installed application.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
import { fileURLToPath } from "node:url";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { connectLoopback } from "../packages/client-core/src/index.ts";
import { runtimeMode, runtimeScenario } from "./fixtures/runtime-ui.ts";

const desktop = fileURLToPath(new URL("../apps/desktop/", import.meta.url));
const electron: string = createRequire(join(desktop, "package.json"))("electron");
const scenario = runtimeMode(process.argv.slice(2));
const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-local-ui-")));
const repo = join(home, "project");
const machineRoot = join(home, ".koto");
let cwd: string | undefined;
let attempts = 0;
const stop = new AbortController();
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
    await gate("sent");
    if (runtime) return runtime.prompt(input, callbacks);
    callbacks.onTextDelta("writing");
    callbacks.onToolCall({ toolCallId: "edit", title: "write file", status: "completed" });
    writeFileSync(join(repo, "result.txt"), input.prompt, { flag: "wx" });
    await gate("streamed");
    callbacks.onTextDelta(" done");
    await gate("segmented");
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
const machine = new MachineDaemon({
  baseDir: machineRoot,
  port: 0,
  shellCapturer: async () => ({}),
  autoProbeHarnessesOnStart: false,
  autoConnectHub: false,
  streamThrottleMaxBytes: 1,
  harnessAdapters: new Map([["codex", adapter]]),
});

async function launch(mode: "first" | "reopen") {
  const flags = scenario ? ["--runtime", scenario] : crash ? ["--crash"] : [];
  const child = spawn(electron, [join(desktop, "scripts/local-ui.cjs"), home, mode, ...flags], {
    cwd: home,
    env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    stdio: "inherit",
    timeout: 30000,
    killSignal: "SIGKILL",
  });
  const [code, signal] = await once(child, "close");
  assert.equal(code, 0, `Electron ${mode} failed (${signal ?? code})`);
  assert.ok(existsSync(join(home, mode)), `Missing UI confirmation: ${mode}`);
  assert.equal(attempts, 1);
  if (runtime) return runtime.verify();
  assert.equal(readFileSync(join(repo, "result.txt"), "utf8"), "edit this project");
}

try {
  mkdirSync(repo);
  cpSync(join(desktop, "dist/app"), join(home, "app"), { recursive: true });
  const discovery = await machine.start();
  const local = await connectLoopback(discovery);
  try {
    await local.request("project.register", { rootPath: repo }, randomUUID());
    if (runtime) {
      runtime.connect(local);
      await machine.getHarnessCatalogManager().refreshCatalog(["codex"]);
      await launch("first");
    }
  } finally {
    local.close();
  }
  if (!runtime) {
    await machine.getHarnessCatalogManager().refreshCatalog(["codex"]);
    await launch("first");
    await launch("reopen");
    console.log("Desktop local first turn passed, one edit across two launches");
  }
} finally {
  stop.abort();
  try {
    await machine.shutdown({ drainTimeoutMs: 1000 });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
