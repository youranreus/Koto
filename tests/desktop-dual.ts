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
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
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
import { samplePdf } from "../apps/desktop/browser/sample-pdf.ts";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { connectLoopback } from "../packages/client-core/src/index.ts";
import { attachmentMetadataSchema, sessionSnapshotSchema } from "../packages/protocol/src/index.ts";
import type { TransportConnection } from "../packages/transport/src/index.ts";
import {
  buildStandardApprovalOptions,
  copyArchive,
  createDefaultCodexCapabilities,
  desktop,
  enrollMachineWithHub,
  MachineDaemon,
  signed,
} from "./desktop-machine.ts";
import { runIsolatedDriver } from "./desktop-process.ts";

const stock: string = createRequire(join(desktop, "package.json"))("electron");
const sample = "跨重启附件\n";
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
  writeFileSync(join(repo, "same.txt"), label);
  writeFileSync(join(repo, "sample.pdf"), samplePdf());
  writeFileSync(join(repo, "large.txt"), "x".repeat(2200000) + label);
  writeFileSync(
    join(repo, "image.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const baseDir = join(home, label === "direct" ? ".koto" : "remote-machine");
  const { machineId } = await enrollMachineWithHub({
    baseDir,
    deviceName: "Same device",
    enrollUri: hub.issueLocalEnrollCode({ role: "machine" }).enrollUri,
  });
  const commands: string[] = [];
  let loaded = false;
  let sessionId: string | undefined;
  let attachmentId: string | undefined;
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
      sessionId ??= input.sessionId;
      assert.equal(input.sessionId, sessionId);
      commands.push(input.prompt);
      if (label === "other" && input.prompt === "upload offline attachment") {
        assert.equal(input.attachments?.length, 1);
        const file = input.attachments[0];
        assert.ok(file);
        assert.equal(file.filename, "offline.txt");
        assert.equal(readFileSync(file.filePath, "utf8"), sample);
        attachmentId = file.attachmentId;
      } else assert.equal(input.attachments?.length ?? 0, 0);
      if (label === "other" && input.prompt === "request permission") {
        assert.ok(callbacks.onPermissionRequest);
        const result = await callbacks.onPermissionRequest({
          kind: "permission",
          harnessSessionId: input.harnessSessionId,
          title: "Write result.txt",
          options: buildStandardApprovalOptions(),
        });
        assert.deepEqual(result, { outcome: "selected", decision: "accept", optionId: "accept" });
      }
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
  // Cut TLS when Machine has produced a successful reply, before it can reach
  // Hub. Preserve the original action ID to verify reconciliation after reconnect.
  let lostActionId: string | undefined;
  let disconnectBeforeReceipt: (() => void) | undefined;
  // Delay only the desktop's competing response at the Machine's network boundary.
  // Both clients submit against the pending card before either result is visible.
  let deliverDecline: (() => void) | undefined;
  function injectNetworkFaults(connection: TransportConnection) {
    const { channel } = connection;
    const subscribe = channel.onFrame.bind(channel);
    const send = channel.send.bind(channel);
    let receipt: { id: string; actionId: string } | undefined;
    channel.send = (raw) => {
      if (receipt && raw.kind === "text") {
        const frame = JSON.parse(raw.data);
        if (frame.type === "res" && frame.id === receipt.id) {
          assert.equal(frame.ok, true);
          assert.ok(disconnectBeforeReceipt);
          lostActionId = receipt.actionId;
          receipt = undefined;
          disconnectBeforeReceipt();
          disconnectBeforeReceipt = undefined;
          return;
        }
      }
      return send(raw);
    };
    channel.onFrame = (listener) =>
      subscribe((raw) => {
        if (raw.kind === "text") {
          const frame = JSON.parse(raw.data);
          if (
            disconnectBeforeReceipt &&
            frame.type === "req" &&
            frame.method === "session.prompt"
          ) {
            assert.ok(frame.clientActionId);
            assert.equal(frame.params.attachmentIds.length, 1);
            receipt = { id: frame.id, actionId: frame.clientActionId };
          }
          if (frame.type === "req" && frame.method === "session.runtime_request.respond") {
            assert.equal(frame.params.decision, "decline");
            assert.equal(deliverDecline, undefined);
            deliverDecline = () => listener(raw);
            return;
          }
        }
        listener(raw);
      });
  }
  // Count commands before idempotency can hide duplicate sends.
  class ObservedMachine extends MachineDaemon {
    loopbacks = 0;
    localConnections = new Set<TransportConnection>();
    writes: string[] = [];
    approvals: string[] = [];
    override attachConnection(connection: TransportConnection) {
      if (label === "other" && !connection.isLocal) injectNetworkFaults(connection);
      const mux = super.attachConnection(connection);
      if (connection.isLocal) {
        this.loopbacks++;
        this.localConnections.add(connection);
        connection.onClose(() => this.localConnections.delete(connection));
      }
      mux.onControlFrame((frame) => {
        if (frame.type === "req" && frame.method === "session.runtime_request.respond")
          this.approvals.push(connection.isLocal ? "local" : "hub");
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
  assert.equal(discovery.managedBy, "cli");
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
    await local.request(
      "project.register",
      {
        rootPath: repo,
        quickScripts: [
          { scriptId: "probe", name: "检查目录", command: "pwd >> probe-result; echo PROBE_OK" },
        ],
      },
      randomUUID(),
    );
  } finally {
    local.close();
  }
  async function withSnapshot(
    check: (
      snapshot: ReturnType<typeof sessionSnapshotSchema.parse>,
      peer: Awaited<ReturnType<typeof connectLoopback>>,
    ) => Promise<void> | void,
  ) {
    assert.ok(sessionId);
    const peer = await connectLoopback(discovery);
    try {
      await check(
        sessionSnapshotSchema.parse(await peer.request("session.snapshot", { sessionId })),
        peer,
      );
    } finally {
      peer.close();
    }
  }
  return {
    machineId,
    machine,
    dropAttachmentReceipt(disconnect: () => void) {
      disconnectBeforeReceipt = disconnect;
    },
    async approve() {
      const deadline = Date.now() + 5000;
      while (!deliverDecline && Date.now() < deadline) await delay(10);
      assert.ok(deliverDecline, "Expected a competing desktop decline");
      await withSnapshot(async ({ pendingRuntimeRequests }, peer) => {
        assert.equal(pendingRuntimeRequests.length, 1);
        const requestId = pendingRuntimeRequests[0]?.requestId;
        assert.ok(requestId);
        await peer.request(
          "session.runtime_request.respond",
          { sessionId, requestId, decision: "accept" },
          randomUUID(),
        );
      });
      deliverDecline();
    },
    async verifyHistory() {
      await withSnapshot((snapshot) => {
        assert.equal(snapshot.pendingRuntimeRequests.length, 0);
        assert.equal(snapshot.session.activeTurnId, undefined);
        assert.deepEqual(machine.approvals, label === "other" ? ["local", "hub"] : []);
        assert.equal(
          snapshot.recentEvents.filter((e) => e.event === "session.runtime_request.resolved")
            .length,
          label === "other" ? 1 : 0,
        );
        const users = snapshot.recentEvents.filter((e) => e.event === "session.user_message");
        const replies = snapshot.recentEvents.filter(
          (e) => e.event === "session.assistant_message",
        );
        assert.deepEqual(
          users.map((e) => e.payload.text),
          commands,
        );
        assert.deepEqual(
          replies.map((e) => e.payload.text),
          commands.map((text) => `done ${label} ${text}`),
        );
        assert.ok(
          users.every((e) => e.clientActionId && e.clientActionId === e.payload.clientActionId),
        );
        assert.equal(new Set(users.map((e) => e.clientActionId)).size, commands.length);
        if (label === "other") {
          assert.ok(attachmentId);
          assert.ok(lostActionId);
          assert.equal(users[1]?.clientActionId, lostActionId);
          const files = users[1]?.payload.attachments;
          assert.ok(Array.isArray(files));
          assert.equal(files.length, 1);
          assert.equal(attachmentMetadataSchema.parse(files[0]).attachmentId, attachmentId);
        }
        console.log(label, "confirmed sends and replies", users.length, replies.length);
      });
    },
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
    [
      fileURLToPath(new URL("./fixtures/dual-ui.cjs", import.meta.url)),
      home,
      phase,
      ...(signed ? ["--signed"] : []),
    ],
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
  if (signed) copyArchive(home);
  else build(home);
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
  const original = join(home, "offline.txt");
  writeFileSync(original, sample);
  await launch(home, "locked");
  rmSync(original);
  const profile = join(home, "Koto Desktop");
  const copies = readdirSync(profile, { recursive: true, encoding: "utf8" }).filter((path) =>
    path.includes("/attachments/"),
  );
  assert.equal(copies.length, 1);
  assert.ok(copies[0]);
  const copy = join(profile, copies[0]);
  assert.equal(statSync(copy).mode & 0o077, 0);
  assert.equal(readFileSync(copy, "utf8"), sample);
  gatewayServer.pause();
  async function resume() {
    gatewayServer.resume();
    await Promise.all([
      direct.machine.waitForHubSynced(12000),
      other.machine.waitForHubSynced(12000),
    ]);
  }
  other.dropAttachmentReceipt(gatewayServer.pause);
  await launch(home, "cold", {
    online: async () => {
      direct.verify([]);
      other.verify(["one"]);
      await resume();
    },
    reconcileAttachment: async () => {
      assert.ok(existsSync(copy));
      await resume();
    },
  });
  direct.verify([]);
  other.verify(["one", "upload offline attachment"]);
  assert.equal(existsSync(copy), false);
  assert.equal(direct.machine.loopbacks, loopbacks);
  await launch(home, "dual", { offline: gatewayServer.pause, recoverHub: resume });
  assert.ok(direct.machine.loopbacks > loopbacks);
  direct.verify(["alpha", "beta"]);
  other.verify(["one", "upload offline attachment"]);
  // A cached local ID is insufficient for a fresh launch. Keep both machines
  // online while hiding only the CLI discovery descriptor.
  const descriptor = join(home, ".koto/userdata/daemon.json");
  renameSync(descriptor, `${descriptor}.hidden`);
  await launch(home, "independent", {
    identify() {
      direct.verify(["alpha", "beta"]);
      other.verify(["one", "upload offline attachment"]);
      renameSync(`${descriptor}.hidden`, descriptor);
    },
    stopLocal() {
      assert.ok(direct.machine.getHubSyncClient()?.isSynced);
      renameSync(descriptor, `${descriptor}.hidden`);
      assert.ok(direct.machine.localConnections.size);
      for (const connection of direct.machine.localConnections) connection.close();
    },
    approve: other.approve,
    recoverLocal() {
      assert.ok(direct.machine.getHubSyncClient()?.isSynced);
      direct.verify(["alpha", "beta"]);
      renameSync(`${descriptor}.hidden`, descriptor);
    },
  });
  direct.verify(["alpha", "beta"]);
  other.verify(["one", "upload offline attachment", "request permission"]);
  await direct.verifyHistory();
  await other.verifyHistory();
  console.log(
    "HTTPS pairing, lost attachment receipt, identity gate, independent CLI/Hub reconnects, competing approval and exact writes passed",
  );
}
if (signed || process.argv[2] === "--child") {
  try {
    await scenario(process.cwd());
    if (signed) console.log("Signed dual routes passed");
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
