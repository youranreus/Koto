import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { connectHub, enrollHub, MindClient } from "../packages/client-core/src/index.ts";
import { parseTaskAction, TaskClient } from "../packages/client-core/src/tasks.ts";
import { pairAssistant } from "./test-mind.ts";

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
  });
  const { httpUrl } = await hub.start();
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
    const update = label === "sender" ? await pairAssistant(httpUrl, services) : undefined;
    await mind.connect(services);

    const tasks = new TaskClient(mind);
    await tasks.connect(services);
    return { tasks, services, mind, update };
  }
  const { tasks, mind, update } = await connect("sender");
  const peer = await connect("other");
  update?.("新标题");
  for (const client of [tasks, peer.tasks])
    await vi.waitFor(() => expect(client.snapshot().tasks[0]?.title).toBe("新标题"));
  const {
    scope,
    tasks: [task],
  } = tasks.snapshot();
  if (!task) throw Error("missing task");
  mind.saveDraft("保留");
  for (let i = 0; i < 2; i++)
    await tasks.run({ kind: "attach", scope, taskId: task.taskId, updatedAt: task.updatedAt });
  expect(mind.snapshot().draft.references.map((r) => r.uri)).toEqual([task.uri]);
  expect(mind.snapshot().draft.text).toBe("保留");
  expect(mind.snapshot().messages).toEqual([]);
});
