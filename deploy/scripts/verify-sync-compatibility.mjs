// Run with Node's native TypeScript loader so each daemon imports its own
// workspace packages, including the archived wire schemas and transport.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

assert(process.argv[2], "Pass an extracted baseline checkout with its own pnpm install");
const current = realpathSync(resolve(import.meta.dirname, "../.."));
const previous = realpathSync(process.argv[2]);
assert.notEqual(current, previous);
for (const file of [
  "apps/hub/src/daemon.ts",
  "apps/machine/src/daemon.ts",
  "packages/client-core/src/hub.ts",
  "pnpm-lock.yaml",
]) {
  const archived = execFileSync(
    "git",
    ["show", "b6172a084a11f9a330f1089e65e24de3d409848d:" + file],
    { cwd: current, maxBuffer: 16 * 1024 * 1024 },
  );
  assert(readFileSync(join(previous, file)).equals(archived), "Unexpected baseline: " + file);
}
const roots = { old: previous, new: current };
for (const root of Object.values(roots)) {
  for (const component of ["apps/machine", "apps/hub", "packages/client-core"]) {
    const require = createRequire(join(root, component, "package.json"));
    for (const name of ["protocol", "transport"]) {
      assert.equal(
        realpathSync(require.resolve("@koto/" + name)),
        join(root, "packages", name, "src/index.ts"),
      );
    }
  }
}
const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-mixed-")));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, "config");
process.env.XDG_DATA_HOME = join(home, "data");
for (const name of Object.keys(process.env)) if (name.startsWith("KOTO_")) delete process.env[name];
const load = (version, path) => import(pathToFileURL(join(roots[version], path)).href);
const options = { allowInsecureLoopback: true };
async function until(label, check) {
  const deadline = performance.now() + 6000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(label);
    await sleep(20);
  }
}

async function interruptUpload(credential) {
  const { uploadAttachmentParts } = await load("new", "packages/transport/src/index.ts");
  const bytes = Buffer.alloc(10 * 1024 * 1024 + 1, 19);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const url = new URL("/api/v1/attachments", credential.hubUrl).toString();
  const upload = {
    url,
    token: credential.credential,
    filename: "resume.bin",
    mimeType: "application/octet-stream",
    source: "upload",
    sizeBytes: bytes.length,
    sha256,
  };
  let firstLength;
  const interrupted = new Error("source unavailable");
  await assert.rejects(
    uploadAttachmentParts({
      ...upload,
      read: async (offset, n) => {
        if (offset > 0) throw interrupted;
        firstLength = n;
        return bytes.subarray(0, n);
      },
    }),
    (e) => e === interrupted,
  );
  return async () => {
    const offsets = [];
    const response = await uploadAttachmentParts({
      ...upload,
      read: async (offset, n) => {
        offsets.push(offset);
        return bytes.subarray(offset, offset + n);
      },
    });
    assert.equal(offsets[0], firstLength);
    assert(response.ok);
    const { attachment } = await response.json();
    assert.equal(attachment.sha256, sha256);
    const download = await fetch(url + "/" + attachment.attachmentId, {
      headers: { Authorization: "Bearer " + credential.credential },
    });
    assert(download.ok);
    assert.equal(
      createHash("sha256")
        .update(Buffer.from(await download.arrayBuffer()))
        .digest("hex"),
      sha256,
    );
  };
}

async function run(h, m, c, rollout = false) {
  const { HubDaemon } = await load(h, "apps/hub/src/daemon.ts");
  const { MachineDaemon } = await load(m, "apps/machine/src/daemon.ts");
  const { enrollMachineWithHub } = await load(m, "apps/machine/src/hub-credentials.ts");
  const { createDefaultCodexCapabilities } = await load(
    m,
    "apps/machine/src/harness/codex-adapter.ts",
  );
  const { connectHub, enrollHub } = await load(c, "packages/client-core/src/hub.ts");
  const { connectLoopback } = await load(c, "packages/client-core/src/index.ts");
  const dir = mkdtempSync(join(home, "case-"));
  const baseDir = join(dir, "machine");
  const rootPath = join(dir, "project");
  mkdirSync(rootPath);
  const hub = new HubDaemon({
    dataDir: join(dir, "hub"),
    host: "127.0.0.1",
    port: 0,
    hermesEnabled: false,
    drainTimeoutMs: 500,
  });
  const cleanup = [];
  const done = Promise.withResolvers();
  let emit;
  try {
    await hub.start();
    cleanup.push(() => hub.shutdown({ drainTimeoutMs: 500 }));
    const credential = await enrollHub(
      hub.issueLocalEnrollCode({ role: "client" }).enrollUri,
      "compat",
      options,
    );
    const { machineId } = await enrollMachineWithHub({
      baseDir,
      deviceName: "compat",
      enrollUri: hub.issueLocalEnrollCode({ role: "machine" }).enrollUri,
    });
    const machine = new MachineDaemon({
      baseDir,
      port: 0,
      autoProbeHarnessesOnStart: false,
      shell: "/bin/sh",
      shellCapturer: async () => ({ HOME: baseDir }),
      harnessAdapters: new Map([
        [
          "codex",
          {
            harnessId: "codex",
            getDefaultCapabilities: createDefaultCodexCapabilities,
            async createSession() {
              return {
                harnessId: "codex",
                harnessSessionId: crypto.randomUUID(),
                capabilities: createDefaultCodexCapabilities(),
              };
            },
            async resumeSession() {
              throw Error("unexpected resume");
            },
            async prompt(_, cb) {
              emit = (text) => cb.onTextDelta(text);
              await done.promise;
              return { stopReason: "end_turn" };
            },
            async cancel() {
              done.resolve();
            },
            async unloadSession() {},
            isSessionLoaded() {
              return true;
            },
            async dispose() {
              done.resolve();
            },
          },
        ],
      ]),
    });
    const discovery = await machine.start();
    cleanup.push(() => machine.shutdown({ drainTimeoutMs: 500 }));
    await machine.waitForHubSynced(5000);
    const local = await connectLoopback(discovery);
    cleanup.push(() => local.close());
    await local.request("project.register", { rootPath }, crypto.randomUUID());
    const { projects } = await local.request("project.list", {});
    const {
      session: { sessionId },
    } = await local.request(
      "session.create",
      { projectId: projects[0].projectId, harnessId: "codex", title: "before" },
      crypto.randomUUID(),
    );
    if (rollout) process.env.KOTO_HUB_SYNC_RESUME_DEVICES = credential.deviceId;
    const client = await connectHub(credential, options);
    cleanup.push(() => client.close());
    const status = () => client.directory().sessions?.find((s) => s.sessionId === sessionId);
    await until("initial directory", () => status()?.title === "before");
    const remote = await client.openMachine(machineId);
    await local.request("session.rename", { sessionId, title: "after" }, crypto.randomUUID());
    await until("rename", () => status()?.title === "after");
    await remote.request("session.settle", { sessionId }, crypto.randomUUID());
    assert.equal(
      (await local.request("session.snapshot", { sessionId })).session.status,
      "settled",
    );
    await until("settle", () => status()?.status === "settled");
    await local.request("session.reopen", { sessionId }, crypto.randomUUID());
    await until("reopen", () => status()?.status === "idle");
    const file = await remote.uploadAttachment({
      filename: "tiny.txt",
      source: "upload",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("tiny"),
    });
    assert(file.attachment.attachmentId);
    const fallbackVersion = c === "new" ? "old" : "new";
    const fallback = await load(fallbackVersion, "packages/client-core/src/hub.ts");
    const peerVersion = rollout ? c : fallbackVersion;
    const peerCore = await load(peerVersion, "packages/client-core/src/hub.ts");
    const peerCredential = await peerCore.enrollHub(
      hub.issueLocalEnrollCode({ role: "client" }).enrollUri,
      "peer",
      options,
    );
    if (rollout) {
      process.env.KOTO_HUB_SYNC_REPLICA_DEVICES = peerCredential.deviceId;
    }
    const peer = await peerCore.connectHub(peerCredential, options);
    cleanup.push(() => peer.close());
    const peerMachine = await peer.openMachine(machineId);
    await local.request("session.prompt", { sessionId, prompt: "run" }, crypto.randomUUID());
    await until("start", () => emit !== undefined && status()?.status === "running");
    const startSeq = status().sessionSeq;
    let peerSnapshot,
      peerStream = "";
    cleanup.push(
      await peerMachine.subscribe(
        sessionId,
        (frame) => {
          if (frame.event === "turn.text_delta") peerStream += frame.payload.delta;
          if (frame.event === "turn_draft_snapshot") peerStream = frame.payload.text;
        },
        (s) => {
          peerSnapshot = s;
        },
      ),
    );
    let snapshot,
      delta = "";
    cleanup.push(
      await remote.subscribe(
        sessionId,
        (frame) => {
          if (frame.event === "turn.text_delta") delta += frame.payload.delta;
          if (frame.event === "turn_draft_snapshot") delta = frame.payload.text;
        },
        (s) => {
          snapshot = s;
        },
      ),
    );
    emit("你好👋");
    await until(
      "live text or legacy polling",
      () => delta === "你好👋" || snapshot?.draftSnapshot?.text === "你好👋",
    );
    const path = delta === "你好👋" ? "stream" : "snapshot";
    await until(
      "peer text",
      () => peerStream === "你好👋" || peerSnapshot?.draftSnapshot?.text === "你好👋",
    );
    const peerPath = peerStream === "你好👋" ? "stream" : "snapshot";
    assert.equal(path, h === "new" && c === "new" ? "stream" : "snapshot");
    assert.equal(
      peerPath,
      h === "new" && peerVersion === "new" && !rollout ? "stream" : "snapshot",
    );
    if (rollout) {
      const peerRead = await peerMachine.request("session.snapshot", { sessionId });
      assert.equal(peerRead.source, "activeReplica");
      const primaryRead = await remote.request("session.snapshot", { sessionId });
      assert.notEqual(primaryRead.source, "activeReplica");
      assert.equal(primaryRead.draftSnapshot.text, peerRead.draftSnapshot.text);
    }
    done.resolve();
    await until(
      "turn complete",
      () =>
        status()?.status === "idle" && status()?.sessionSeq > startSeq && !status()?.activeTurnId,
    );
    await until("final reply", () =>
      snapshot?.recentEvents.some(
        (e) => e.event === "session.assistant_message" && e.payload.text === "你好👋",
      ),
    );
    await until("peer reply", () =>
      peerSnapshot?.recentEvents.some(
        (e) => e.event === "session.assistant_message" && e.payload.text === "你好👋",
      ),
    );
    const resume = h === "new" && c === "new" ? await interruptUpload(credential) : undefined;
    if (rollout) {
      process.env.KOTO_HUB_SYNC_UPLOAD_DEVICES = peerCredential.deviceId;
      const start = (auth) =>
        fetch(new URL("/api/v1/attachments/uploads", auth.hubUrl), {
          method: "POST",
          headers: { Authorization: "Bearer " + auth.credential },
          body: JSON.stringify({
            filename: "new.bin",
            source: "upload",
            mimeType: "application/octet-stream",
            sizeBytes: 100,
            sha256: "a".repeat(64),
          }),
        });
      assert.equal((await start(credential)).status, 409);
      assert.equal((await start(peerCredential)).status, 201);
    }
    client.close();
    const reopened = await fallback.connectHub(credential, options);
    cleanup.push(() => reopened.close());
    const other = await reopened.openMachine(machineId);
    const read = await other.request("session.snapshot", { sessionId });
    assert.equal(read.session.title, "after");
    assert.equal(
      read.recentEvents.filter(
        (e) => e.event === "session.assistant_message" && e.payload.text === "你好👋",
      ).length,
      1,
    );
    await other.request("session.rename", { sessionId, title: "again" }, crypto.randomUUID());
    assert.equal((await local.request("session.snapshot", { sessionId })).session.title, "again");
    if (resume) {
      reopened.close();
      await resume();
    }
    if (rollout) {
      const { WssOutboundAdapter } = await load("new", "packages/transport/src/index.ts");
      const baseline = peer.directory();
      peer.close();
      const adapter = new WssOutboundAdapter({
        url: peerCredential.wsUrl,
        allowInsecureLoopbackWs: true,
        deviceId: peerCredential.deviceId,
        token: peerCredential.credential,
        role: "client",
        capabilities: ["sessionResumeV2", "readProgressV1"],
        autoReconnect: false,
      });
      const connection = await adapter.connect();
      cleanup.push(() => connection.close());
      assert(!connection.handshake.negotiatedCapabilities.includes("sessionResumeV2"));
      assert(connection.handshake.negotiatedCapabilities.includes("readProgressV1"));
      const mux = connection.createStreamMux();
      await assert.rejects(
        mux.subscribeConfirmed({
          channel: "events",
          id: crypto.randomUUID(),
          epochId: baseline.epochId,
          afterSeq: baseline.hubSeq,
        }),
        (e) => e.code === "resync_required" && !!e.details?.snapshot,
      );
    }
    return { primary: path, peer: peerPath, resumed: !!resume };
  } finally {
    done.resolve();
    for (const stop of cleanup.reverse()) await stop();
  }
}

try {
  for (const h of ["old", "new"])
    for (const m of ["old", "new"])
      for (const c of ["old", "new"]) {
        const key = [h, m, c].join("/");
        try {
          console.log(key, "PASS", await run(h, m, c));
        } catch (error) {
          console.error(
            key,
            "FAIL",
            error.code ?? error.message,
            error.stack
              ?.split("\n")
              .filter((x) => x.includes("verify-sync-compatibility"))
              .slice(0, 2),
          );
          process.exitCode = 1;
        }
      }
  console.log("rollout", "PASS", await run("new", "new", "new", true));
} finally {
  rmSync(home, { recursive: true, force: true });
}
