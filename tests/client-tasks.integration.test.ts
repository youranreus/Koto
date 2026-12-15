import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { connectHub, enrollHub, MindClient } from "../packages/client-core/src/index.ts";
import { parseTaskAction, TaskClient } from "../packages/client-core/src/tasks.ts";

it("only accepts scoped, confirmed task operations", () => {
  expect(() =>
    parseTaskAction({ kind: "delete", taskId: "t", scope: "s", updatedAt: "t" }),
  ).toThrow();
  expect(() => parseTaskAction({ kind: "create", title: " ", scope: "s" })).toThrow();
  expect(() => parseTaskAction({ kind: "refresh", method: "kanban.task.delete" })).toThrow();
  expect(parseTaskAction({ kind: "refresh" })).toEqual({ kind: "refresh" });
});
it("tracks authoritative changes across clients and only attaches a task once", async ({
  onTestFinished,
}) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kanban-")));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const hub = new HubDaemon({
    dataDir: join(dir, "hub"),
    host: "127.0.0.1",
    port: 0,
    hermesEnabled: true,
    hermesBin: process.execPath,
    hermesEnsureArgs: [
      resolve("apps/hub/src/hermes/test-helpers/fake-hermes-bin.mjs"),
      "gateway",
      "ensure",
      "--json",
    ],
    hermesHome: join(dir, "home"),
    hermesManagedDir: resolve("hermes/managed"),
    hermesGatewaySocketPath: join(dir, "gw.sock"),
  });
  await hub.start();
  onTestFinished(async () => {
    await hub.shutdown({ drainTimeoutMs: 1000 });
  });
  async function connect(label: string) {
    const options = { allowInsecureLoopback: true };
    const auth = await enrollHub(
      hub.issueLocalEnrollCode({ role: "client" }).enrollUri,
      label,
      options,
    );
    const conn = await connectHub(auth, options);
    onTestFinished(() => conn.close());
    const services = conn.services;
    if (!services) throw Error("missing services");
    const mind = new MindClient(join(dir, label), auth.hubId, auth.deviceId);
    await mind.connect(services);
    const tasks = new TaskClient(mind);
    await tasks.connect(services);
    return { tasks, services, mind };
  }
  const { tasks, mind, services } = await connect("sender");
  const peer = await connect("other");
  const scope = tasks.snapshot().scope;
  const fields = {
    title: "调试任务",
    priority: "high",
    labels: ["日志"],
    description: "详情",
  } as const;
  await tasks.run({ kind: "create", scope, ...fields, labels: ["日志"], status: "todo" });
  const get = () => {
    const task = tasks.snapshot().tasks[0];
    if (!task) throw Error("task missing");
    return task;
  };
  const target = () => ({ scope, taskId: get().taskId, updatedAt: get().updatedAt });
  expect(get().title).toBe(fields.title);
  const first = target();
  await vi.waitFor(() => expect(peer.tasks.snapshot().tasks[0]?.title).toBe(fields.title));
  await tasks.run({ ...target(), kind: "edit", ...fields, labels: [], title: "新标题" });
  await expect(tasks.run({ ...first, kind: "delete", confirmed: true })).rejects.toThrow();
  await tasks.run({ ...target(), kind: "change", status: "in_progress" });
  expect(get().status).toBe("in_progress");
  await tasks.run({ ...target(), kind: "comment", body: "跟进" });
  expect(get().comments[0]?.body).toBe("跟进");
  const until = new Date(Date.now() + 7200000).toISOString();
  await tasks.run({ ...target(), kind: "schedule", until, reason: "等待" });
  expect(get().scheduledUntil).toBeTruthy();
  await tasks.run({ ...target(), kind: "clear" });
  expect(get().scheduledUntil).toBeUndefined();
  mind.saveDraft("保留");
  for (let i = 0; i < 2; i++) await tasks.run({ ...target(), kind: "attach" });
  expect(mind.snapshot().draft.references.map((r) => r.uri)).toEqual([get().uri]);
  expect(mind.snapshot().draft.text).toBe("保留");
  expect(mind.snapshot().messages).toEqual([]);
  const before = target();
  tasks.disconnect();
  await expect(tasks.run({ ...before, kind: "delete", confirmed: true })).rejects.toThrow();
  await tasks.connect(services);
  await expect(tasks.run({ ...before, kind: "delete", confirmed: true })).rejects.toThrow();
  await tasks.run({ ...target(), scope: tasks.snapshot().scope, kind: "delete", confirmed: true });
  expect(tasks.snapshot().tasks).toEqual([]);
}, 15000);
