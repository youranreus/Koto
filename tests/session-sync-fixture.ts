import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type {
  HarnessAdapter,
  HarnessPromptCallbacks,
} from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { buildStandardApprovalOptions } from "../apps/machine/src/harness/shared.ts";
import {
  enrollMachineWithHub,
  loadHubCredentials,
  saveHubCredentials,
} from "../apps/machine/src/hub-credentials.ts";
import { connectHub, enrollHub } from "../packages/client-core/src/hub.ts";
import { connectLoopback } from "../packages/client-core/src/index.ts";
import {
  projectListResultSchema,
  sessionCreateResultSchema,
} from "../packages/protocol/src/index.ts";

export const options = { allowInsecureLoopback: true };
export const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "koto-hub-client-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const server = new HubDaemon({
    dataDir: join(dir, "hub"),
    host: "127.0.0.1",
    port: 0,
    drainTimeoutMs: 1000,
  });
  await server.start();
  cleanup.push(() => server.shutdown({ drainTimeoutMs: 1000 }));
  const enrollUri = server.issueLocalEnrollCode({ role: "client" }).enrollUri;
  return { dir, server, enrollUri };
}
type Route = (
  hubUrl: string,
  leg: "machine" | "client",
) => Promise<{ hubUrl: string; wsUrl: string }>;
async function attach(
  server: HubDaemon,
  dir: string,
  label: string,
  adapter?: HarnessAdapter,
  hubAttachmentFetchFn?: typeof fetch,
  route?: Route,
) {
  const baseDir = join(dir, label);
  const { machineId, credentialsPath } = await enrollMachineWithHub({
    baseDir,
    enrollUri: server.issueLocalEnrollCode({ role: "machine" }).enrollUri,
    deviceName: label,
  });
  if (route) {
    const original = loadHubCredentials(credentialsPath);
    if (!original) throw Error("missing machine enrollment");
    saveHubCredentials(
      credentialsPath,
      { ...original, ...(await route(original.hubUrl, "machine")) },
      { force: true },
    );
  }
  const machine = new MachineDaemon({
    baseDir,
    port: 0,
    autoProbeHarnessesOnStart: false,
    ...(hubAttachmentFetchFn ? { hubAttachmentFetchFn } : {}),
    shell: "/bin/sh",
    shellCapturer: async () => ({ HOME: baseDir }),
    ...(adapter ? { harnessAdapters: new Map([[adapter.harnessId, adapter]]) } : {}),
  });
  const discovery = await machine.start();
  cleanup.push(() => machine.shutdown({ drainTimeoutMs: 1000 }));
  await machine.waitForHubSynced(5000);
  const local = await connectLoopback(discovery);
  cleanup.push(() => local.close());
  const project = join(dir, `${label}-repo`);
  mkdirSync(project);
  await local.request("project.register", { rootPath: project }, crypto.randomUUID());
  return { machineId, machine, project, local, discovery };
}

export async function fixture(
  hubAttachmentFetchFn?: typeof fetch,
  route?: Route,
  adapter?: HarnessAdapter,
) {
  const { server, dir, enrollUri } = await setup();
  const credential = await enrollHub(enrollUri, "baseline", options);
  if (route) Object.assign(credential, await route(credential.hubUrl, "client"));
  const done = Promise.withResolvers<void>();
  const failure = Promise.withResolvers<void>();
  const callbacks = new Map<string, HarnessPromptCallbacks>();
  const plans = new Map<string, (index: number) => void>();
  const streaming = new Map<string, () => void>();
  const streams = new Map<string, (chunk: string) => void>();
  const b = await attach(
    server,
    dir,
    "source",
    adapter ?? {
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
      async prompt({ prompt, harnessSessionId }, cb) {
        if (prompt === "permission") {
          if (!cb.onPermissionRequest) throw Error("permission unavailable");
          await cb.onPermissionRequest({
            harnessSessionId,
            kind: "permission",
            title: "Approval",
            options: buildStandardApprovalOptions(),
          });
          return { stopReason: "end_turn" };
        }
        callbacks.set(prompt, cb);
        plans.set(prompt, (index) => cb.onPlanUpdate?.({ explanation: String(index), steps: [] }));
        // Test teardown ends every turn. A user stop ends only the target.
        const stopped = Promise.withResolvers<void>();
        streaming.set(harnessSessionId, stopped.resolve);
        streams.set(prompt, (text) => cb.onTextDelta(text));
        await Promise.race([done.promise, stopped.promise, failure.promise]);
        streaming.delete(harnessSessionId);
        return { stopReason: "end_turn" };
      },
      async cancel(_, harnessSessionId) {
        streaming.get(harnessSessionId)?.();
      },
      async unloadSession() {},
      isSessionLoaded() {
        return true;
      },
      async dispose() {
        done.resolve();
      },
    },
    hubAttachmentFetchFn,
    route,
  );
  cleanup.push(() => done.resolve());
  const projectId = projectListResultSchema.parse(await b.local.request("project.list", {}))
    .projects[0]?.projectId;
  async function create(title: string) {
    return sessionCreateResultSchema.parse(
      await b.local.request(
        "session.create",
        { projectId, title, harnessId: adapter?.harnessId ?? "codex" },
        crypto.randomUUID(),
      ),
    ).session.sessionId;
  }
  const statusId = await create("status");
  const streamId = await create("stream");
  const auth = await connectHub(credential, options);
  cleanup.push(() => auth.close());
  const remote = await auth.openMachine(b.machineId);
  return {
    b,
    credential,
    auth,
    remote,
    statusId,
    streamId,
    streams,
    plans,
    callbacks,
    create,
    dir,
    server,
    done,
    failure,
  };
}
