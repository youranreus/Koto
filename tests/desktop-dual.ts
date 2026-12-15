// Run with Node 26 on macOS. The outer watchdog owns this entire temporary process group.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer, setDefaultCACertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import { connectLoopback } from "../packages/client-core/src/index.ts";
import type { TransportConnection } from "../packages/transport/src/index.ts";
import { runIsolatedDriver } from "./desktop-process.ts";

const desktop = fileURLToPath(new URL("../apps/desktop/", import.meta.url));
const stock: string = createRequire(join(desktop, "package.json"))("electron");
const host = "127.0.0.1";
const stop: (() => unknown)[] = [];

function build(home: string) {
  const root = join(home, "apps/desktop");
  cpSync(join(desktop, "../../tsconfig.base.json"), join(home, "tsconfig.base.json"));
  symlinkSync(join(desktop, "../../packages"), join(home, "packages"), "dir");
  for (const name of [
    "tsconfig.json",
    "src",
    "native/signature.json",
    "package.json",
    "scripts/build.ts",
  ]) {
    cpSync(join(desktop, name), join(root, name), { recursive: true });
  }
  symlinkSync(join(desktop, "node_modules"), join(root, "node_modules"), "dir");
  execFileSync(process.execPath, ["scripts/build.ts"], { cwd: root, timeout: 20000 });
}

// A real TLS terminator in front of the throwaway Hub. Only this process and its
// temporary Electron children trust this certificate, without bypassing TLS.
async function gateway(home: string) {
  const cert = join(home, "gateway.pem");
  const key = join(home, "gateway.key");
  writeFileSync(
    join(home, "tls.conf"),
    "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=localhost\n[v3]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n",
  );
  execFileSync(
    "/usr/bin/openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-config",
      join(home, "tls.conf"),
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { timeout: 10000, stdio: "ignore" },
  );
  setDefaultCACertificates([readFileSync(cert, "utf8")]);
  let backend = 0;
  let online = true;
  const sockets = new Set<Socket>();
  const proxy = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (client) => {
    if (!online || !backend) return client.destroy();
    const server = connect(backend, host);
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        sockets.delete(socket);
        client.destroy();
        server.destroy();
      });
    }
    client.pipe(server).pipe(client);
  });
  proxy.listen(0, host);
  await once(proxy, "listening");
  const address = proxy.address();
  assert.ok(address && typeof address === "object");
  function pause() {
    online = false;
    for (const socket of sockets) socket.destroy();
  }
  stop.push(() => {
    pause();
    proxy.close();
  });
  const publicUrl = `https://${host}:${address.port}`;
  const hub = new HubDaemon({
    dataDir: join(home, "hub"),
    host,
    port: 0,
    publicUrl,
    drainTimeoutMs: 500,
  });
  backend = (await hub.start()).port;
  stop.push(() => hub.shutdown({ drainTimeoutMs: 500 }));
  return {
    hub,
    pause,
    resume: () => {
      online = true;
    },
  };
}

async function setupMachine(home: string, hub: HubDaemon, label: "direct" | "other") {
  const repo = join(home, label, "project");
  mkdirSync(repo, { recursive: true });
  const baseDir = join(home, label === "direct" ? ".koto" : "remote-machine");
  const { machineId } = await enrollMachineWithHub({
    baseDir,
    deviceName: "Same device",
    enrollUri: hub.issueLocalEnrollCode({ role: "machine" }).enrollUri,
  });
  const commands: string[] = [];
  let loaded = false;
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async probe() {
      return { status: "ready", models: [], capabilities: createDefaultCodexCapabilities() };
    },
    async createSession(input) {
      assert.equal(input.cwd, repo);
      loaded = true;
      return {
        harnessId: "codex",
        harnessSessionId: label,
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async prompt(input, callbacks) {
      assert.ok(loaded);
      commands.push(input.prompt);
      writeFileSync(join(repo, "result.txt"), `${input.prompt}\n`, { flag: "a" });
      callbacks.onTextDelta(`done ${label} ${input.prompt}`);
      return { stopReason: "end_turn" };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async cancel() {},
    async unloadSession() {
      loaded = false;
    },
    isSessionLoaded() {
      return loaded;
    },
    async dispose() {},
  };
  // Count commands before idempotency can hide duplicate sends.
  class ObservedMachine extends MachineDaemon {
    loopbacks = 0;
    writes: string[] = [];
    override attachConnection(connection: TransportConnection) {
      const mux = super.attachConnection(connection);
      if (connection.isLocal) this.loopbacks++;
      mux.onControlFrame((frame) => {
        if (
          frame.type === "req" &&
          (frame.method === "session.create" || frame.method === "session.prompt")
        ) {
          this.writes.push(`${connection.isLocal ? "local" : "hub"} ${frame.method}`);
        }
      });
      return mux;
    }
  }
  const machine = new ObservedMachine({
    baseDir,
    port: 0,
    shellCapturer: async () => ({}),
    autoProbeHarnessesOnStart: false,
    harnessAdapters: new Map([["codex", adapter]]),
  });
  const discovery = await machine.start();
  let stopped = false;
  async function close() {
    if (!stopped) await machine.shutdown({ drainTimeoutMs: 500 });
    stopped = true;
  }
  stop.push(close);
  await machine.waitForHubSynced(5000);
  await machine.getHarnessCatalogManager().refreshCatalog(["codex"]);
  const local = await connectLoopback(discovery);
  try {
    await local.request("project.register", { rootPath: repo }, randomUUID());
  } finally {
    local.close();
  }
  return {
    machineId,
    close,
    machine,
    verify(expected: string[]) {
      const route = label === "direct" ? "local" : "hub";
      assert.deepEqual(
        machine.writes,
        expected.length
          ? [`${route} session.create`, ...expected.slice(1).map(() => `${route} session.prompt`)]
          : [],
      );
      assert.deepEqual(commands, expected);
      const path = join(repo, "result.txt");
      assert.equal(
        existsSync(path) ? readFileSync(path, "utf8") : "",
        expected.map((text) => `${text}\n`).join(""),
      );
    },
  };
}

async function launch(home: string, phase: string, signals: Record<string, () => unknown> = {}) {
  const child = spawn(
    stock,
    [fileURLToPath(new URL("./fixtures/dual-ui.cjs", import.meta.url)), home, phase],
    {
      cwd: home,
      env: { ...process.env, NODE_EXTRA_CA_CERTS: join(home, "gateway.pem") },
      stdio: "inherit",
      timeout: 45000,
      killSignal: "SIGKILL",
    },
  );
  const closed = once(child, "close");
  try {
    for (const [name, action] of Object.entries(signals)) {
      while (!existsSync(join(home, name))) {
        const exited = await Promise.race([closed, delay(30)]);
        if (exited) throw Error(`Electron closed before ${name}`);
      }
      await action();
      writeFileSync(join(home, `${name}-done`), "");
    }
    assert.equal((await closed)[0], 0);
    assert.ok(existsSync(join(home, `${phase}-passed`)));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
}

async function scenario(home: string) {
  assert.match(basename(home), /^koto-dual-[a-zA-Z0-9]{6}$/);
  assert.equal(home, realpathSync(process.env.HOME ?? ""));
  assert.equal(home, process.cwd());
  assert.equal(statSync(home).mode & 0o077, 0);
  build(home);
  const gatewayServer = await gateway(home);
  const { hub } = gatewayServer;
  const direct = await setupMachine(home, hub, "direct");
  const other = await setupMachine(home, hub, "other");
  writeFileSync(
    join(home, "scenario.json"),
    JSON.stringify({
      link: hub.issueLocalEnrollCode({ role: "client" }).enrollUri,
      direct: direct.machineId,
      other: other.machineId,
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(home, "key"), randomBytes(32), { mode: 0o600 });
  const loopbacks = direct.machine.loopbacks;
  await launch(home, "pair");
  direct.verify([]);
  other.verify(["one"]);
  await launch(home, "locked");
  gatewayServer.pause();
  async function resume() {
    gatewayServer.resume();
    await Promise.all([
      direct.machine.waitForHubSynced(12000),
      other.machine.waitForHubSynced(12000),
    ]);
  }
  await launch(home, "cold", {
    online: async () => {
      direct.verify([]);
      other.verify(["one"]);
      await resume();
    },
  });
  direct.verify([]);
  other.verify(["one", "two"]);
  assert.equal(direct.machine.loopbacks, loopbacks);
  await launch(home, "dual", { offline: gatewayServer.pause });
  assert.ok(direct.machine.loopbacks > loopbacks);
  direct.verify(["alpha", "beta"]);
  other.verify(["one", "two"]);
  await resume();
  await launch(home, "independent", { stopLocal: direct.close });
  direct.verify(["alpha", "beta"]);
  other.verify(["one", "two", "three"]);
  console.log(
    "HTTPS pairing, offline cold start, drafts, CLI/Hub isolation and exact writes passed",
  );
}
if (process.argv[2] === "--child") {
  try {
    await scenario(process.cwd());
  } finally {
    for (const cleanup of stop.reverse()) await cleanup();
  }
} else {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-dual-")));
  try {
    console.log(
      await runIsolatedDriver(
        process.execPath,
        [fileURLToPath(import.meta.url), "--child"],
        home,
        120000,
      ),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
