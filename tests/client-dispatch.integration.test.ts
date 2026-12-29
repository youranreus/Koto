import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startTestMcp } from "../apps/hub/src/context/test-helpers/mcp-http.ts";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import {
  DispatchClient,
  parseDispatchAction,
} from "../packages/client-core/src/dispatch-client.ts";
import { connectHub, connectLoopback, enrollHub } from "../packages/client-core/src/index.ts";
import { projectRegisterResultSchema } from "../packages/protocol/src/index.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dispatch-client-")));
  cleanup.push(() => rmSync(dir, { force: true, recursive: true }));
  const server = new HubDaemon({ dataDir: join(dir, "hub"), host: "127.0.0.1", port: 0 });
  await server.start();
  cleanup.push(() => server.shutdown({ drainTimeoutMs: 1000 }));
  const prompts: string[] = [];
  async function attach(name: string) {
    const baseDir = join(dir, name);
    const { machineId } = await enrollMachineWithHub({
      baseDir,
      enrollUri: server.issueLocalEnrollCode({ role: "machine" }).enrollUri,
      deviceName: name,
    });
    writeFileSync(
      join(baseDir, "userdata", "config.json"),
      JSON.stringify({
        name,
        localCeiling: "approve-required",
        maxRuntimeMode: "full-access",
        mindMaxRuntimeMode: "auto-accept-edits",
        loopbackPort: 0,
      }),
    );
    const adapter: HarnessAdapter = {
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
      async prompt({ prompt }) {
        prompts.push(prompt);
        return { stopReason: "end_turn" };
      },
      async cancel() {},
      async unloadSession() {},
      isSessionLoaded() {
        return true;
      },
      async dispose() {},
    };
    const machine = new MachineDaemon({
      baseDir,
      port: 0,
      autoProbeHarnessesOnStart: false,
      shellCapturer: async () => ({}),
      harnessAdapters: new Map([["codex", adapter]]),
    });
    const discovery = await machine.start();
    cleanup.push(() => machine.shutdown({ drainTimeoutMs: 1000 }));
    await machine.waitForHubSynced(5000);
    const local = await connectLoopback(discovery);
    cleanup.push(() => local.close());
    const project = join(dir, `${name}-repo`);
    mkdirSync(project);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project, stdio: "ignore" });
    git("init", "-b", "main");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@invalid.test",
      "commit",
      "--allow-empty",
      "-m",
      "first",
    );
    await local.request(
      "machine.policy.update",
      { authorizationLevel: "approve-required", mindMaxRuntimeMode: "auto-accept-edits" },
      crypto.randomUUID(),
    );
    const {
      project: { projectId },
    } = projectRegisterResultSchema.parse(
      await local.request("project.register", { rootPath: project }, crypto.randomUUID()),
    );
    await expect.poll(() => server.getStore().getProject(projectId)).toBeDefined();
    return { machineId, projectId, machine, project, local };
  }
  const options = { allowInsecureLoopback: true };
  async function open() {
    const auth = await enrollHub(
      server.issueLocalEnrollCode({ role: "client" }).enrollUri,
      "test",
      options,
    );
    const hub = await connectHub(auth, options);
    cleanup.push(() => hub.close());
    const client = new DispatchClient(dir);
    cleanup.push(() => client.disconnect());
    if (!hub.services) throw Error("no services");
    await client.connect(hub.services);
    return { client, services: hub.services };
  }
  async function propose(projectId: string) {
    const info = await startTestMcp(server);
    if (!info) throw Error("no test server");
    const reply = await fetch(info.mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${info.authToken}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "create_coding_session",
          arguments: {
            projectId,
            harnessId: "codex",
            prompt: "first",
            sourceMindSessionId: "assistant",
          },
        },
      }),
    });
    const data = (await reply.json()) as { result: { structuredContent: { proposalId: string } } };
    expect(data.result.structuredContent).toHaveProperty("proposalId");
    return data.result.structuredContent.proposalId;
  }
  return { attach, open, propose, prompts, dir };
}
it("requires a scoped IPC action and refuses additional or ambiguous fields", () => {
  expect(() =>
    parseDispatchAction({ kind: "panic", scope: "global", machineId: "m", confirmed: true }),
  ).toThrow();
  expect(() =>
    parseDispatchAction({
      kind: "respond",
      decision: "reject",
      proposalId: "a",
      prompt: "x",
      token: "bad",
    }),
  ).toThrow();
});
it("arbitrates competing decisions at Hub and only runs the winning edited prompt", async () => {
  const { open, attach, propose, prompts } = await setup();
  const { projectId } = await attach("one");
  const [{ client: a }, { client: b }] = await Promise.all([open(), open()]);
  const proposalId = await propose(projectId);
  for (const client of [a, b])
    await expect.poll(() => client.snapshot().proposals[0]?.proposalId).toBe(proposalId);
  const decide = (client: DispatchClient, prompt: string) =>
    client.run({
      kind: "approve",
      token: client.snapshot().token,
      proposalId,
      prompt,
      runtimeMode: "approval-required",
    });
  const results = await Promise.allSettled([decide(a, "edit-A"), decide(b, "edit-B")]);
  for (const client of [a, b])
    expect(client.snapshot().proposals[0]?.sourceMindSessionId).toBe("assistant");
  expect([a.snapshot().notice, b.snapshot().notice]).toContain("已在另一台设备处理。");
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect
    .poll(() => prompts)
    .toEqual([results[0]?.status === "fulfilled" ? "edit-A" : "edit-B"]);
  for (const client of [a, b])
    await expect.poll(() => client.snapshot().proposals[0]?.status).toBe("approved");
}, 15000);
it("keeps offline rejection available, verifies late receipts without replay and rejects stale clients", async () => {
  const { attach, open, propose } = await setup();
  const a = await attach("one");
  const { client, services } = await open();
  const token = client.snapshot().token;
  const proposalId = await propose(a.projectId);
  await a.machine.shutdown({ drainTimeoutMs: 1000 });
  await expect.poll(() => client.snapshot().machines[0]?.online).toBe(false);
  await expect(
    client.run({
      kind: "approve",
      token,
      proposalId,
      prompt: "approve",
      runtimeMode: "approval-required",
    }),
  ).rejects.toThrow();
  const request = services.request.bind(services);
  const spy = vi.spyOn(services, "request").mockImplementation(async (method, params, id) => {
    const value = await request(method, params, id);
    if (method === "dispatch.proposal.respond") throw Error("lost");
    return value;
  });
  await expect(client.run({ kind: "reject", token, proposalId })).rejects.toThrow();
  expect(client.snapshot().proposals[0]?.status).toBe("rejected");
  await client.connect(services);
  await expect(client.run({ kind: "reject", token, proposalId })).rejects.toThrow();
  expect(spy.mock.calls.filter(([m]) => m === "dispatch.proposal.respond")).toHaveLength(1);
}, 15000);
it("only stops the selected machine or explicitly all machines and checks each release", async () => {
  const { attach, open } = await setup();
  const one = await attach("one");
  await attach("two");
  const { client } = await open();
  const token = client.snapshot().token;
  for (const target of [
    { scope: "machine" as const, machineId: one.machineId },
    { scope: "global" as const },
  ]) {
    await client.run({ kind: "panic", token, target, lock: true, confirmed: true });
    expect(client.snapshot().globalLocked).toBe(target.scope === "global");
    expect(client.snapshot().machines.filter((m) => m.locked)).toHaveLength(
      target.scope === "global" ? 2 : 1,
    );
    await client.run({ kind: "panic", token, target, lock: false, confirmed: true });
    await expect.poll(() => client.snapshot().machines.filter((m) => m.locked)).toHaveLength(0);
    expect(client.snapshot().globalLocked).toBe(false);
  }
}, 15000);
it("previews unsaved files, checks the exact trusted target, and opens one linked child", async () => {
  const { attach, open, prompts } = await setup();
  const one = await attach("first");
  const two = await attach("second");
  const { client, services } = await open();
  const token = client.snapshot().token;
  const created = (await one.local.request(
    "session.create",
    {
      projectId: one.projectId,
      harnessId: "codex",
      title: "Source",
      prompt: "retain the earlier discussion",
    },
    crypto.randomUUID(),
  )) as { session: { sessionId: string } };
  const sessionId = created.session.sessionId;
  writeFileSync(join(one.project, "uncommitted.txt"), "change");
  const source = { machineId: one.machineId, sessionId };
  await expect
    .poll(async () =>
      (
        (await services.request("hub.session.transcript", source)) as {
          entries: { event: string }[];
        }
      ).entries.map((e) => e.event),
    )
    .toContain("session.turn.completed");
  await vi.waitFor(() => client.run({ kind: "preview", token, ...source }));
  const preview = client.snapshot().preview;
  if (!preview) throw Error("no preview");
  expect(preview.hasUncommittedChanges).toBe(true);
  const target = {
    token,
    previewId: preview.previewId,
    targetMachineId: two.machineId,
    targetProjectId: two.projectId,
    targetHarnessId: "codex" as const,
  };
  const prepare = {
    kind: "prepare" as const,
    ...target,
    autoStartTurn: true,
    createWorktree: { branch: "handoff-preview", createBranch: true },
    note: "Check this",
  };
  await expect(client.run({ ...prepare, targetProjectId: one.projectId })).rejects.toThrow();
  await client.run({
    kind: "options",
    token,
    previewId: preview.previewId,
    targetMachineId: two.machineId,
    targetProjectId: two.projectId,
  });
  expect(client.snapshot().options?.git).toBe(true);
  expect(client.snapshot().preview?.sessionId).toBe(sessionId);
  execFileSync("git", ["switch", "-c", "feature"], { cwd: two.project, stdio: "ignore" });
  const selected = {
    sourceSessionId: sessionId,
    sourceMachineId: one.machineId,
    targetProjectId: two.projectId,
    targetMachineId: two.machineId,
    targetHarnessId: "codex",
    useMainWorkspace: true,
    note: "Check this",
  };
  const { renderedPrompt } = (await services.request("hub.session.handoff.preview", selected)) as {
    renderedPrompt: string;
  };
  expect(renderedPrompt).toContain("retain the earlier discussion");
  expect(renderedPrompt).toContain("Check this");
  expect(renderedPrompt).not.toContain("**Target Branch**: `main`");
  await expect(
    services.request(
      "hub.session.handoff",
      { ...selected, expectedPrompt: "modified" },
      crypto.randomUUID(),
    ),
  ).rejects.toThrow();
  await client.run(prepare);
  const brief = client.snapshot().prepared;
  if (!brief) throw Error("no brief");
  expect(brief.renderedPrompt).toContain("handoff-preview");
  expect(brief.renderedPrompt).toContain("Check this");
  const handoff = {
    kind: "handoff" as const,
    token,
    confirmationId: brief.confirmationId,
    confirmed: true as const,
  };
  await expect(client.run({ ...handoff, confirmationId: crypto.randomUUID() })).rejects.toThrow();
  await client.run(handoff);
  await expect.poll(() => prompts.at(-1)).toBe(brief.renderedPrompt);
  const child = client.snapshot().links.find((item) => item.parent.sessionId === sessionId)?.child;
  expect(child).toMatchObject({ machineId: two.machineId, projectId: two.projectId });
  await expect(client.run(handoff)).rejects.toThrow();
  await client.run({ kind: "preview", token, ...source });
  await two.machine.shutdown({ drainTimeoutMs: 1000 });
  await expect
    .poll(() => client.snapshot().machines.find((m) => m.machineId === two.machineId)?.online)
    .toBe(false);
  await expect(
    client.run({ ...prepare, previewId: client.snapshot().preview?.previewId ?? "" }),
  ).rejects.toThrow();
  expect(client.snapshot().preview?.sessionId).toBe(sessionId);
  expect(client.snapshot().links).toHaveLength(1);
  const count = prompts.length;
  await client.run({
    kind: "prepare",
    token,
    previewId: client.snapshot().preview?.previewId ?? "",
    targetMachineId: one.machineId,
    targetProjectId: one.projectId,
    targetHarnessId: "codex",
    autoStartTurn: false,
  });
  const local = client.snapshot().prepared;
  if (!local) throw Error("missing local brief");
  await client.run({ ...handoff, confirmationId: local.confirmationId });
  expect(prompts).toHaveLength(count);
  expect(
    client
      .snapshot()
      .links.some((l) => l.child.machineId === one.machineId && l.parent.sessionId === sessionId),
  ).toBe(true);
}, 15000);

it.each([
  ["cancelled", "派发请求已取消。"],
  ["expired", "派发请求已过期。"],
])(
  "distinguishes %s from a decision by another client",
  async (currentStatus, message) => {
    const { open, propose, attach } = await setup();
    const target = await attach("one");
    const { client, services } = await open();
    const proposalId = await propose(target.projectId);
    await expect.poll(() => client.snapshot().proposals[0]?.proposalId).toBe(proposalId);
    const request = services.request.bind(services);
    vi.spyOn(services, "request").mockImplementation(async (method, params, id) => {
      if (method === "dispatch.proposal.respond")
        throw Object.assign(Error(currentStatus), {
          code: "already_resolved",
          details: { currentStatus, proposalId },
        });
      return request(method, params, id);
    });
    await expect(
      client.run({ kind: "reject", token: client.snapshot().token, proposalId }),
    ).rejects.toThrow(message);
    expect(client.snapshot().notice).toBe(message);
  },
  15000,
);
it("does not create another child after a failed first turn and exposes the created session", async () => {
  const { open, attach, dir } = await setup();
  const a = await attach("one"),
    b = await attach("two");
  const { client, services } = await open();
  const created = (await a.local.request(
    "session.create",
    { projectId: a.projectId, harnessId: "codex", title: "Source", prompt: "Source" },
    crypto.randomUUID(),
  )) as { session: { sessionId: string } };
  const source = { machineId: a.machineId, sessionId: created.session.sessionId };
  const token = client.snapshot().token;
  await expect
    .poll(async () =>
      (
        (await services.request("hub.session.transcript", source)) as {
          entries: { event: string }[];
        }
      ).entries.map((e) => e.event),
    )
    .toContain("session.turn.completed");
  const read = { kind: "preview" as const, token, ...source };
  await vi.waitFor(() => client.run(read));
  const preview = client.snapshot().preview;
  if (!preview) throw Error("no preview");
  await client.run({
    kind: "prepare",
    token,
    previewId: preview.previewId,
    targetMachineId: b.machineId,
    targetProjectId: b.projectId,
    targetHarnessId: "codex",
    autoStartTurn: true,
  });
  const prepared = client.snapshot().prepared;
  if (!prepared) throw Error("no brief");
  const prompt = vi
    .spyOn(b.machine.getSessionManager(), "promptSession")
    .mockRejectedValueOnce(Error("first turn failed"));
  const confirm = {
    kind: "handoff" as const,
    token,
    confirmationId: prepared.confirmationId,
    confirmed: true as const,
  };
  await expect(client.run(confirm)).rejects.toThrow("派生会话");
  await expect
    .poll(() => client.snapshot().links.filter((l) => l.parent.sessionId === source.sessionId))
    .toHaveLength(1);
  await expect(client.run(confirm)).rejects.toThrow();
  await expect(client.run(read)).rejects.toThrow("核对");
  const recovery = client.snapshot().unverified?.[0];
  expect(recovery).toMatchObject(source);
  client.disconnect();
  const restored = new DispatchClient(dir);
  cleanup.push(() => restored.disconnect());
  await restored.connect(services);
  const reload = { ...read, token: restored.snapshot().token };
  await expect(restored.run(reload)).rejects.toThrow("核对");
  await restored.run({ ...reload, reviewedId: recovery?.id });
  expect(restored.snapshot().preview?.sessionId).toBe(source.sessionId);
  expect(restored.snapshot().unverified).toEqual([]);
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(restored.snapshot().links).toHaveLength(1);
}, 15000);
