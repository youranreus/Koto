import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalDesktop } from "../apps/desktop/src/local.ts";
import { sessionDirectory } from "../apps/desktop/src/session-directory.ts";
import { FileLocalStorage, LocalClient } from "../packages/client-core/src/index.ts";
import { fixture } from "./session-sync-fixture.ts";

it("keeps the desktop parent selected during side draft, submit, release and replay", async () => {
  const f = await fixture();
  const main = new LocalClient({ storage: new FileLocalStorage(join(f.dir, "primary")) });
  await main.connect(f.remote);
  await main.requestSessions();
  await main.selectSession(f.streamId);
  const desktop = new LocalDesktop(main, { pick: async () => undefined }, () => {});
  const { projectId, machineId } = main.snapshot().session!;
  const open = () =>
    desktop.side(f.streamId, "draft", new FileLocalStorage(join(f.dir, "side")), () => {});
  const first = await open();
  const prompt = "side only";
  await first.desktop.run({ kind: "draft", projectId, prompt });
  first.release();
  const second = await open();
  expect(second.desktop.view().composer?.prompt).toBe(prompt);
  const submitted = await second.desktop.run({
    kind: "send",
    projectId,
    harnessId: "codex",
    prompt,
  });
  expect(submitted.error).toBeUndefined();
  expect(submitted.sessionId).toBeTruthy();
  second.release();
  await expect.poll(() => f.streams.size).toBe(1);
  [...f.streams.values()][0]!("hidden-reply");
  f.done.resolve();
  const third = await open();
  await expect.poll(() => third.desktop.view().rows.map((r) => r.text)).toContain("hidden-reply");
  expect(desktop.view().sessionId).toBe(f.streamId);
  const directory = sessionDirectory(
    [{ machineId, local: false, name: "远程", connected: true }],
    () => main.sessionDirectory(),
  );
  expect(directory.items.map((i) => i.sessionId)).not.toContain(submitted.sessionId);
  expect(directory.sides?.[0]?.sessionId).toBe(submitted.sessionId);
  third.release();
  desktop.close();
});

import { DesktopProfile } from "../apps/desktop/src/profile.ts";
import { DesktopWorkspace } from "../apps/desktop/src/workspace.ts";

it("retires desktop panel leases on same-device navigation and rejects out-of-date actions", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  const root = join(f.dir, "workspace");
  const profile = new DesktopProfile(root, {
    isEncryptionAvailable: () => false,
    encryptString: (t) => Buffer.from(t),
    decryptString: (b) => b.toString(),
  });
  const app = new DesktopWorkspace(
    root,
    profile,
    {
      connect: async () => f.b.local,
      open: async () => f.auth,
      enroll: async () => f.credential,
      pick: async () => undefined,
      clipboard: () => "",
      confirm: () => false,
    },
    () => {},
  );
  onTestFinished(() => app.close());
  const targetKey = app.currentView().targetKey ?? "";
  const connected = await app.run({ kind: "connect", targetKey });
  const projectId = connected.projects[0]?.id ?? "";
  await app.run({ kind: "loadSessions", targetKey });
  const select = (sessionId: string) =>
    app.run({ kind: "openProject", machineId: f.b.machineId, projectId, targetKey, sessionId });
  expect((await select(f.streamId)).sessionId).toBe(f.streamId);
  const side = await app.side({
    sessionId: f.streamId,
    targetKey,
    lease: "one",
    draftId: "side",
    close: false,
  });
  expect(side?.targetKey).toBeTruthy();
  const key = side!.targetKey!;
  const sent = await app.run({
    kind: "send",
    projectId,
    harnessId: "codex",
    prompt: "side",
    targetKey: key,
  });
  const image = {
    kind: "attachmentImage",
    targetKey: key,
    sessionId: sent.sessionId!,
    scope: "side",
    id: "missing",
    thumbnail: false,
  } as const;
  expect(sent.sessionId).toBeTruthy();
  await expect(app.files(image)).resolves.toMatchObject({ kind: "error" });
  await expect(app.files({ ...image, sessionId: f.streamId })).rejects.toThrow();
  expect((await select(f.statusId)).sessionId).toBe(f.statusId);
  await expect(app.files(image)).rejects.toThrow();
  await expect(
    app.run({ kind: "draft", projectId, targetKey: side?.targetKey ?? "", prompt: "stale" }),
  ).rejects.toThrow();
});
